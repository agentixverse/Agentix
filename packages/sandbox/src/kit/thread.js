/**
 * `agentix:thread`, the one module a thread is written against (docs/reference/threads/kit/overview.mdx).
 * Supplied to every sandbox; a release holds only its author's code.
 *
 * It owns the worker's one socket (rooms "The transport"). The host opens one WebSocket on it, at `/kit`,
 * and both sides send JSON messages on it, each with a `t`:
 *
 *   host → thread   `rooms`   which of its rooms have listeners, each with its `last`  → onRooms(rooms, env)
 *                   `list`    a room's list, newest first (or an error), with its times → on(room, body, env, error, at)
 *                   `call`    a call to one of its tools, with an `id`                 → answered with `answer`
 *   thread → host   `publish` a list, newest first (or an error), in one of its rooms, with its times
 *                   `answer`  the answer to the host's call, by `id`
 *                   `subscribe` a raised `last` on a room in `listens`
 *
 * The thread never sees the socket. Everything it does happens while it handles a message from the host,
 * so every send is on the same connection.
 *
 * Build plan 6.2b. Spec: kit/overview, kit/thread, kit/publish, kit/subscribe, kit/says.
 */

/** Thrown to say why a thread can't answer, in one of its four kinds (kit/says). */
export class Says extends Error {
  constructor(message, { kind, retry_after_ms } = {}) {
    super(message);
    this.kind = kind;
    if (retry_after_ms !== undefined) this.retry_after_ms = retry_after_ms;
  }
}

const KINDS = new Set(["rate_limited", "unauthorized", "venue_down", "refused"]);

let socket = null;
// What a thread in front may stop: on a paper orb the paper venue speaks for money, not the thread behind it.
let guard = null;

// A message past one frame goes as parts, `{ t: "part", id, i, of, s }`, and is joined at the other end.
const PART_CHARS = 512 * 1024;
let nextPart = 1;
const parts = new Map();

function send(message) {
  if (!socket) throw new Error("agentix:thread: there is no host to send to yet");
  const text = JSON.stringify(message);
  if (text.length <= PART_CHARS) return socket.send(text);
  const id = nextPart++;
  const of = Math.ceil(text.length / PART_CHARS);
  for (let i = 0; i < of; i++) socket.send(JSON.stringify({ t: "part", id, i, of, s: text.slice(i * PART_CHARS, (i + 1) * PART_CHARS) }));
}

/** A whole message, or null while its parts are still arriving. */
function joined(message) {
  if (message.t !== "part") return message;
  const got = parts.get(message.id) ?? [];
  got[message.i] = message.s;
  parts.set(message.id, got);
  if (got.filter((x) => x !== undefined).length < message.of) return null;
  parts.delete(message.id);
  return JSON.parse(got.join(""));
}

/** What a thread said, in the one error shape. Anything but a `Says` of the four kinds has no kind: the host counts it as the thread failing. */
function said(error) {
  if (error instanceof Says && KINDS.has(error.kind)) {
    return { kind: error.kind, message: error.message, ...(error.retry_after_ms !== undefined ? { retry_after_ms: error.retry_after_ms } : {}) };
  }
  return { message: error instanceof Error ? error.message : String(error) };
}

/**
 * Sends a list in one of its own rooms, newest first: index 0 is the latest (kit/publish). It replaces the
 * room's last list whole. `time` is when index 0 was true at its source; `visible_at`, when the thread could
 * first know it, where that differs. The host checks the room, the list and each item.
 */
export function publish(room, body, { time, visible_at } = {}) {
  if (guard && !guard(room)) return;
  send({ t: "publish", room, body, time, ...(visible_at !== undefined ? { visible_at } : {}) });
}

/** Says, in one of its rooms, why it can't publish a list (rooms "Errors"). */
export function publishError(room, error) {
  if (guard && !guard(room)) return;
  send({ t: "publish", room, error: said(error) });
}

/** Changes the count it wants on a room in `listens` (kit/subscribe). */
export function subscribe(room, { last } = {}) {
  if (!Number.isSafeInteger(last) || last < 1) throw new TypeError("last must be a whole number from 1");
  send({ t: "subscribe", room, last });
}

const INVOCATION = Symbol("agentix.wallet.invocation");

/**
 * Returns a standard EIP-1193 provider (`{ request({ method, params }), on, removeListener }`)
 * backed by `env.wallet` for a single CAIP-2 EVM network (`eip155:<chainId>`).
 * Each request is sent in CAIP-27's shape `{ scope: network, request: { method, params } }`.
 * When called inside a door tool invocation, the invocation header is attached automatically.
 */
export function evm(wallet, network) {
  if (!wallet || typeof wallet.request !== "function") {
    throw new TypeError("evm(env.wallet, network) requires a wallet binding with request({ scope, request })");
  }
  if (typeof network !== "string" || !/^eip155:\d+$/.test(network)) {
    throw new TypeError(
      `evm(env.wallet, network) requires a CAIP-2 EVM network (e.g. "eip155:177"), got ${JSON.stringify(network)}`,
    );
  }
  const invocationId = wallet[INVOCATION];
  return {
    request(args) {
      const scoped = { scope: network, request: args };
      return invocationId ? wallet.request(scoped, invocationId) : wallet.request(scoped);
    },
    on() {},
    removeListener() {},
  };
}

function bytesToBase64(bytes) {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function encodeCompactU16(len) {
  const out = [];
  let rem = len;
  do {
    let b = rem & 0x7f;
    rem >>= 7;
    if (rem > 0) b |= 0x80;
    out.push(b);
  } while (rem > 0);
  return Uint8Array.from(out);
}

function serializeSolanaTxToBase64(tx) {
  if (typeof tx === "string") return tx;
  if (tx instanceof Uint8Array) return bytesToBase64(tx);
  if (tx && tx.messageBytes instanceof Uint8Array) {
    // Full @solana/kit compiled Transaction ({ messageBytes, signatures }) -> Solana wire format.
    if (tx.signatures && typeof tx.signatures === "object") {
      const entries = Object.values(tx.signatures);
      const countBytes = encodeCompactU16(entries.length);
      const wire = new Uint8Array(countBytes.length + entries.length * 64 + tx.messageBytes.length);
      wire.set(countBytes, 0);
      let offset = countBytes.length;
      for (const sig of entries) {
        if (sig instanceof Uint8Array && sig.length === 64) {
          wire.set(sig, offset);
        }
        offset += 64;
      }
      wire.set(tx.messageBytes, offset);
      return bytesToBase64(wire);
    }
    return bytesToBase64(tx.messageBytes);
  }
  return bytesToBase64(new TextEncoder().encode(JSON.stringify(tx)));
}

/**
 * Returns a Solana Wallet Standard + `@solana/kit` signer client backed by `env.wallet`
 * for a single CAIP-2 Solana network (`solana:<genesis>`).
 * - `connect()` discovers the orb account (`standard:connect`) and updates `address`.
 * - `request({ method, params })` runs approved-network read RPC or Wallet Standard calls.
 * - `signAndSendTransactions(txs, config)` signs and submits via `solana:signAndSendTransaction`.
 * - `signTransactions(txs, config)` signs without broadcasting via `solana:signTransaction` (co-signed flows).
 */
export function solana(wallet, network, signerAddress = "") {
  if (!wallet || typeof wallet.request !== "function") {
    throw new TypeError("solana(env.wallet, network) requires a wallet binding with request({ scope, request })");
  }
  if (typeof network !== "string" || !/^solana:[1-9A-HJ-NP-Za-km-z]{16,44}$/.test(network)) {
    throw new TypeError(
      `solana(env.wallet, network) requires a CAIP-2 Solana network (e.g. "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp"), got ${JSON.stringify(network)}`,
    );
  }
  const invocationId = wallet[INVOCATION];
  const sendRequest = (request) => {
    const scoped = { scope: network, request };
    return invocationId ? wallet.request(scoped, invocationId) : wallet.request(scoped);
  };
  const client = {
    address: signerAddress,
    async connect() {
      const res = await sendRequest({ method: "standard:connect", params: [] });
      const accounts = Array.isArray(res?.accounts) ? res.accounts : [];
      if (accounts[0]?.address) {
        client.address = accounts[0].address;
      }
      return accounts;
    },
    request(args) {
      return sendRequest(args);
    },
    async signAndSendTransactions(transactions, config) {
      const results = [];
      for (const tx of transactions) {
        const txBase64 = serializeSolanaTxToBase64(tx);
        const res = await sendRequest({
          method: "solana:signAndSendTransaction",
          params: [{ transaction: txBase64, ...(config ? { options: config } : {}) }],
        });
        results.push(res?.signature ?? res);
      }
      return results;
    },
    async signTransactions(transactions, config) {
      const results = [];
      for (const tx of transactions) {
        const txBase64 = serializeSolanaTxToBase64(tx);
        const res = await sendRequest({
          method: "solana:signTransaction",
          params: [{ transaction: txBase64, ...(config ? { options: config } : {}) }],
        });
        results.push(res);
      }
      return results;
    },
  };
  return client;
}

function bindCallEnv(env, invocationId) {
  if (!invocationId || !env || !env.wallet) return env;
  const baseWallet = env.wallet;
  const boundWallet = {
    [INVOCATION]: invocationId,
    request(args, explicitId) {
      return baseWallet.request(args, explicitId ?? invocationId);
    },
  };
  return new Proxy(env, {
    get(target, prop, receiver) {
      if (prop === "wallet") return boundWallet;
      return Reflect.get(target, prop, receiver);
    },
  });
}

/**
 * The default export: what the thread serves and its handlers (kit/thread). `tools` are its own, `serves`
 * what its capabilities owe; a call names either. The returned worker keeps the definition, so the paper
 * venue can stand in front of it on a paper orb.
 */
export function thread(definition) {
  const { tools = {}, serves = {}, onRooms, on } = definition;
  // The last definition made is the worker's: a thread in front is made after the one it imports.
  // A guard, once set, stays: a thread behind the paper venue can't clear it by making itself again.
  guard = definition.guard ?? guard;
  const effectiveServes = { ...serves };
  if (typeof effectiveServes.quote === "function" && typeof effectiveServes.quotes !== "function") {
    effectiveServes.quotes = async (input, env) => {
      const lists = Array.isArray(input?.lists) ? input.lists : [];
      const at = input?.at;
      const items = [];
      for (const assets of lists) {
        try {
          const q = await effectiveServes.quote(at === undefined ? { assets } : { assets, at }, env);
          items.push({ assets, quote: q });
        } catch (error) {
          items.push({ assets, error: error instanceof Error ? error.message : String(error) });
        }
      }
      return { items };
    };
  }
  const handlers = { ...effectiveServes, ...tools };

  async function heard(message, env) {
    if (message.t === "rooms") {
      await onRooms?.(message.rooms, env);
    } else if (message.t === "list") {
      const at = message.time === undefined ? null : { time: message.time, ...(message.visible_at !== undefined ? { visible_at: message.visible_at } : {}) };
      if (on) await on(message.room, message.body ?? [], env, message.error ?? null, at);
    } else if (message.t === "call") {
      const handler = handlers[message.tool];
      try {
        if (!handler) throw new Says(`this thread has no tool ${message.tool}`, { kind: "refused" });
        const callEnv = bindCallEnv(env, message.invocation_id);
        send({ t: "answer", id: message.id, output: await handler(message.input, callEnv) });
      } catch (error) {
        send({ t: "answer", id: message.id, error: said(error) });
      }
    }
  }

  current = { heard };
  return {
    definition,
    async fetch(request, env) {
      const { pathname } = new URL(request.url);
      if (pathname === "/kit/hello") return Response.json({ kit: 1, tools: Object.keys(tools), serves: Object.keys(effectiveServes) });
      if (pathname !== "/kit" || request.headers.get("Upgrade") !== "websocket") return new Response("this thread speaks agentix:thread", { status: 404 });
      // The socket lives in the thread's one Durable Object, which is never evicted: everything the thread
      // does, a venue's push included, happens there, on the same connection (rules "The transport").
      if (env.KIT) return env.KIT.get(env.KIT.idFromName("kit")).fetch(request);
      return accept(env);
    },
  };
}

let current = null;

function accept(env) {
  const [client, server] = Object.values(new WebSocketPair());
  server.accept();
  socket = server;
  server.addEventListener("message", (event) => {
    let message;
    try {
      message = joined(JSON.parse(String(event.data)));
    } catch {
      return;
    }
    if (!message) return;
    // One message's trouble is that message's: the next still arrives.
    current.heard(message, env).catch((error) => console.error(`agentix:thread: ${message.t} failed: ${error?.message ?? error}`));
  });
  server.addEventListener("close", () => {
    if (socket === server) socket = null;
  });
  return new Response(null, { status: 101, webSocket: client });
}

/**
 * The Durable Object a thread runs in, with `preventEviction`, so it can hold a venue's connection between
 * messages. The sandbox exports it from its entry; a thread never names it.
 */
export class KitObject {
  constructor(state, env) {
    this.env = env;
  }
  fetch() {
    return accept(this.env);
  }
}

function withEmpty(empty, data) {
  const base = {};
  if (empty && typeof empty === "object") {
    for (const [k, v] of Object.entries(empty)) {
      base[k] = v && typeof v === "object" && !Array.isArray(v) ? { ...v } : v;
    }
  }
  return { ...base, ...(data ?? {}) };
}

/**
 * Read a thread's isolated storage record merged with `empty` defaults.
 */
export async function recorded(storage, empty = {}) {
  const { data } = await storage.read();
  return withEmpty(empty, data);
}

/**
 * Conditional compare-and-swap update on a thread's isolated storage.
 * - If `change(cur)` throws, the error propagates immediately with no write.
 * - If `change(cur)` returns `{ skip: true, value }`, aborts without writing and returns `value`.
 * - If `change(cur)` returns `{ next, value? }`, writes `next` and returns `value` (or `next`).
 * - Otherwise writes the returned object and returns it.
 */
export async function record(storage, change, empty = {}) {
  for (let tries = 0; tries < 20; tries++) {
    const { data, version } = await storage.read();
    const cur = withEmpty(empty, data);
    const res = change(cur);
    if (res && typeof res === "object" && res.skip === true) {
      return res.value;
    }
    const hasNext = res && typeof res === "object" && "next" in res;
    const next = hasNext ? res.next : res;
    if (await storage.write(next, version)) {
      return hasNext && "value" in res ? res.value : next;
    }
    await new Promise((r) => setTimeout(r, Math.random() * 20 * (tries + 1)));
  }
  throw new Says("its own record is too busy", { kind: "venue_down" });
}

// ── Shared market / candle helper on versioned `env.store` ───────────────────

const BAR_UNITS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
const BAR_CHUNK = 500;

/** Duration of a bar interval (e.g. "1m", "1h", "1d") in milliseconds. */
export const msOf = (interval) => Number(interval.slice(0, -1)) * BAR_UNITS[interval.slice(-1)];

/** The asset list a room name's one word stands for: parts joined by `-`, each with `%`, `-`, `.` and `*` escaped. */
export function assetsOfWord(word) {
  return word.split("-").map((part) => (part.includes("+") ? part.split("+").map(decodeURIComponent) : decodeURIComponent(part)));
}

/** A bar as an item of its room: its time is its open time, and it is known when it closes. */
export const barItem = (t, ms, body) => ({ time: t, visible_at: t + ms, body });

function chunkKey(source, interval, assets, start) {
  if (typeof source !== "string" || !source.trim()) {
    throw new TypeError("source must be a non-empty string");
  }
  return `bars/${encodeURIComponent(source)}/${interval}/${JSON.stringify(assets)}/${start}`;
}

async function mergeChunk(store, key, incomingItems) {
  for (let tries = 0; tries < 20; tries++) {
    const { value, version } = await store.read(key);
    const existing = JSON.parse(value ?? "[]");
    const byTime = new Map(existing.map((i) => [i.time, i]));
    let changed = false;
    for (const i of incomingItems) {
      if (!byTime.has(i.time)) {
        byTime.set(i.time, i);
        changed = true;
      }
    }
    const merged = [...byTime.values()].sort((a, b) => a.time - b.time);
    if (!changed) return merged;
    const ok = await store.put(key, JSON.stringify(merged), version);
    if (ok) return merged;
    await new Promise((r) => setTimeout(r, Math.random() * 20 * (tries + 1)));
  }
  throw new Says("bar store is too busy", { kind: "venue_down" });
}

/**
 * Closed bars in [from, to), oldest first, from the versioned store, with any gap filled by
 * `fetchVenue(from, to)` (which answers items), and kept unless `keepFetched` is false.
 * Without a store, straight from the venue.
 */
export async function keptBars(store, { source, assets, interval, from, to }, fetchVenue, { keepFetched = true, now = Date.now() } = {}) {
  const ms = msOf(interval);
  const end = Math.min(to, Math.floor(now / ms) * ms); // only closed bars
  if (end <= from) return [];
  if (!store) return (await fetchVenue(from, end)).filter((i) => i.time >= from && i.time < end);
  const span = BAR_CHUNK * ms;
  const out = [];
  for (let start = Math.floor(from / span) * span; start < end; start += span) {
    const key = chunkKey(source, interval, assets, start);
    const { value } = await store.read(key);
    const kept = JSON.parse(value ?? "[]");
    const lo = Math.max(from, start);
    const hi = Math.min(end, start + span);
    const have = new Set(kept.map((i) => i.time));
    let missing = false;
    for (let t = Math.ceil(lo / ms) * ms; t < hi; t += ms) if (!have.has(t)) missing = true;
    let items = kept;
    if (missing) {
      const fetched = await fetchVenue(lo, hi);
      if (fetched.length && keepFetched) {
        items = await mergeChunk(store, key, fetched);
      } else {
        const byTime = new Map(kept.map((i) => [i.time, i]));
        for (const i of fetched) if (!byTime.has(i.time)) byTime.set(i.time, i);
        items = [...byTime.values()].sort((a, b) => a.time - b.time);
      }
    }
    for (const i of items) if (i.time >= lo && i.time < hi) out.push(i);
  }
  return out;
}

/** Keeps bars just published in the versioned store, so `bars` serves what the room said (bar rule 4). */
export async function keep(store, { source, assets, interval }, items) {
  if (!store || !items.length) return;
  const span = BAR_CHUNK * msOf(interval);
  const byChunk = new Map();
  for (const i of items) {
    const start = Math.floor(i.time / span) * span;
    byChunk.set(start, [...(byChunk.get(start) ?? []), i]);
  }
  for (const [start, adding] of byChunk) {
    const key = chunkKey(source, interval, assets, start);
    await mergeChunk(store, key, adding);
  }
}

/**
 * A bar room's message from the store's bars, oldest first: the newest `last`, newest first, each with its
 * open time, and the envelope's times from the newest (bar rules 1 and 3). `publish(room, ...barList(...))`.
 */
export function barList(items, last) {
  const newest = items.slice(-last).reverse();
  const top = newest[0];
  return [newest.map((i) => ({ time: i.time, ...i.body })), top ? { time: top.time, ...(top.visible_at !== undefined ? { visible_at: top.visible_at } : {}) } : { time: Date.now() }];
}

/**
 * The thread's side of its market rooms. `rooms` is what `onRooms` last said. On a clock message, each
 * bar room of that interval publishes its recent closed bars, and on `quoteClock` each quote room its
 * newest quote. A room nobody joined isn't published (kit/thread rule 1).
 */
export function marketRooms({ name, bars, quote, quoteClock }) {
  let rooms = [];
  const seeded = new Map();

  async function publishRoom(r, env, publish, now = Date.now()) {
    if (!r.name.startsWith(`market.${name}.`)) return;
    const assets = assetsOfWord(r.assets);
    const barMatch = /\.bar\.([1-9][0-9]*[smhdw])$/.exec(r.name);
    if (barMatch) {
      const interval = barMatch[1];
      const ms = msOf(interval);
      const to = Math.floor(now / ms) * ms;
      const list = await bars({ assets, interval, from: to - r.last * ms, to }, env);
      if (list.length) publish(r.name, ...barList(list, r.last));
    } else if (r.name.endsWith(".quote") && quote) {
      const q = await quote({ assets }, env);
      publish(r.name, [q], { time: q.as_of });
    }
  }

  return {
    async onRooms(next, env, publish) {
      rooms = next;
      const active = new Set(next.map((r) => r.name));
      for (const k of [...seeded.keys()]) if (!active.has(k)) seeded.delete(k);
      if (!env || !publish) return;
      const toSeed = next.filter((r) => (seeded.get(r.name) ?? 0) < r.last);
      await Promise.allSettled(
        toSeed.map(async (r) => {
          await publishRoom(r, env, publish, Date.now());
          seeded.set(r.name, r.last);
        }),
      );
    },
    async on(room, ticks, env, publish) {
      if (!room.startsWith("clock.")) return;
      const interval = room.slice("clock.".length);
      const tick = ticks[0]?.time ?? Date.now();
      for (const r of rooms) {
        if (!r.name.startsWith(`market.${name}.`)) continue;
        const assets = assetsOfWord(r.assets);
        if (r.name.endsWith(`.bar.${interval}`)) {
          const ms = msOf(interval);
          const list = await bars({ assets, interval, from: tick - r.last * ms, to: tick }, env);
          if (list.length) publish(r.name, ...barList(list, r.last));
        } else if (r.name.endsWith(".quote") && interval === quoteClock) {
          const q = await quote({ assets }, env);
          publish(r.name, [q], { time: q.as_of });
        }
      }
    },
  };
}
