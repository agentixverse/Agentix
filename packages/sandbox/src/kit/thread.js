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
 *                   `answer`  the answer to a call of its own, by `id`
 *   thread → host   `publish` a list, newest first (or an error), in one of its rooms, with its times
 *                   `call`    a call of its own, to a tool in `calls`, with an `id`
 *                   `answer`  the answer to the host's call, by `id`
 *                   `subscribe` a raised `last` on a room in `listens`
 *
 * The thread never sees the socket. Everything it does happens while it handles a message from the host,
 * so every send is on the same connection.
 *
 * Build plan 6.2b. Spec: kit/overview, kit/thread, kit/publish, kit/subscribe, kit/call, kit/says.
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
let nextId = 1;
const waiting = new Map();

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

/** Asks a tool named in `calls`, and gives its answer; a failure is thrown as `Says` with its kind (kit/call). */
export function call(tool, input) {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    waiting.set(id, { resolve, reject });
    send({ t: "call", id, tool, input });
  });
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

/**
 * Returns a `@solana/kit` `TransactionSendingSigner` (`{ address, signAndSendTransactions }`)
 * backed by `env.wallet` for a single CAIP-2 Solana network (`solana:<genesis>`).
 * Sends Wallet Standard `solana:signAndSendTransaction` in CAIP-27's `{ scope, request }` shape.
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
  return {
    address: signerAddress,
    async signAndSendTransactions(transactions, config) {
      const results = [];
      for (const tx of transactions) {
        const txBase64 =
          typeof tx === "string"
            ? tx
            : tx?.messageBytes instanceof Uint8Array
              ? Buffer.from(tx.messageBytes).toString("base64")
              : Buffer.from(JSON.stringify(tx)).toString("base64");
        const scoped = {
          scope: network,
          request: {
            method: "solana:signAndSendTransaction",
            params: [{ transaction: txBase64, ...(config ? { options: config } : {}) }],
          },
        };
        const res = await (invocationId ? wallet.request(scoped, invocationId) : wallet.request(scoped));
        results.push(res?.signature ?? res);
      }
      return results;
    },
  };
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
    } else if (message.t === "answer") {
      const w = waiting.get(message.id);
      if (!w) return;
      waiting.delete(message.id);
      if (message.error) w.reject(new Says(message.error.message, message.error));
      else w.resolve(message.output);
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
    for (const w of waiting.values()) w.reject(new Says("the host went away", { kind: "venue_down" }));
    waiting.clear();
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
