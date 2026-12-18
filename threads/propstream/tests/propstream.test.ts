import { beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
// `agentix:thread` resolves, through this thread's tsconfig `paths`, to the real kit every sandbox is given.
import { Manifest } from "../../../packages/sandbox/src/threads/manifest";
import { readReleaseFolder } from "../../../packages/sandbox/src/registry/releases";
import { checkPanelHtml, checkReleaseUi } from "../../../host/src/threads-ui";
import { buildThread } from "../../../host/src/agx/build";
import { COMPACT_EVERY, decodeMap, DIRTY_PREFIX, encodeMap, hydrate, scopedStore, SNAPSHOT_KEY, StoreKeeper, toBase64, type Channel, type FiberNode, type Payment } from "../src/fiber-adapter";
import { SEED_SECRET, VIEW_KEYS, type ArenaStatus, type View } from "../src/types";
import { authKeyOf, loadSeed } from "../src/wallet";
// The Arena server's own verifier (Worker 4, read only): what a signed request must pass.
import { Ed25519Auth } from "../../../deploy/propstream/server/src/http";

const DIR = join(import.meta.dir, "..");
const manifestJson = JSON.parse(readFileSync(join(DIR, "agx.json"), "utf8"));

let kit: typeof import("../../../packages/sandbox/src/kit/thread.js");
let worker: typeof import("../src/core");
beforeAll(async () => {
  kit = await import("../../../packages/sandbox/src/kit/thread.js");
  worker = await import("../src/core");
});

// ── Test doubles for what a sandbox and the outside world give the thread. ──

function memoryStore() {
  const data = new Map<string, string>();
  return {
    data,
    async get(key: string) {
      return data.get(key) ?? null;
    },
    async put(key: string, value: string) {
      data.set(key, String(value));
      return true;
    },
    async delete(key: string) {
      data.delete(key);
    },
    async list(prefix = "") {
      return [...data.keys()].filter((k) => k.startsWith(prefix)).sort();
    },
  };
}

function memorySecrets() {
  const data = new Map<string, string>();
  let puts = 0;
  return {
    data,
    get puts() {
      return puts;
    },
    async get(name: string) {
      return data.get(name) ?? null;
    },
    async put(name: string, value: string) {
      puts++;
      data.set(name, value);
    },
  };
}

/** A Fiber node double: a real bincode store map, channels set by the test, payments recorded. */
function fakeNode(opts: { channels: readonly Channel[]; pay?: Payment["status"] }) {
  const map = new Map<string, Uint8Array>();
  const dirty = new Map<string, Uint8Array | null>();
  const calls = { started: [] as { seed: string; ckbKey: string }[], paid: [] as string[], invoices: [] as bigint[], imported: [] as Uint8Array[] };
  const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
  const write = (k: string, v: string) => {
    const bytes = new TextEncoder().encode(v);
    map.set(Buffer.from(k).toString("hex"), bytes);
    dirty.set(Buffer.from(k).toString("hex"), bytes);
  };
  const node: FiberNode & { calls: typeof calls; map: typeof map; write: typeof write } = {
    calls,
    map,
    write,
    importSnapshot(bytes) {
      calls.imported.push(bytes);
      for (const [k, v] of decodeMap(bytes, false)) map.set(k, v!);
    },
    async start({ seed, ckbKey }) {
      calls.started.push({ seed: hex(seed), ckbKey: hex(ckbKey) });
      write("node/started", String(calls.started.length));
    },
    async nodeInfo() {
      return { pubkey: "02" + "ab".repeat(32) };
    },
    async newInvoice({ amount_shannons }) {
      calls.invoices.push(amount_shannons);
      return { invoice: `fibt${amount_shannons}`, payment_hash: `0xinv${calls.invoices.length}` };
    },
    async sendPayment({ invoice }) {
      calls.paid.push(invoice);
      write(`payment/${invoice}`, "sent");
      return { payment_hash: `0xpay${calls.paid.length}`, status: opts.pay ?? "success" };
    },
    async getPayment({ payment_hash }) {
      return { payment_hash, status: "success" };
    },
    async listChannels() {
      return [...opts.channels];
    },
    exportSnapshot: () => encodeMap(map),
    takeDirty() {
      const out = new Map(dirty);
      dirty.clear();
      // bincode BTreeMap<Vec<u8>, Option<Vec<u8>>>, as the patch's take_dirty; the test writes only Some values.
      const parts: number[] = [];
      const u64 = (n: number) => {
        const b = new Uint8Array(8);
        new DataView(b.buffer).setBigUint64(0, BigInt(n), true);
        parts.push(...b);
      };
      u64(out.size);
      for (const [k, v] of [...out].sort(([a], [b]) => (a < b ? -1 : 1))) {
        const kb = Buffer.from(k, "hex");
        u64(kb.length);
        parts.push(...kb);
        parts.push(1);
        u64(v!.length);
        parts.push(...v!);
      }
      return new Uint8Array(parts);
    },
    async stop() {},
  };
  return node;
}

const CKB = 100_000_000n;
const PUB = "02" + "ab".repeat(32);

/** An Arena double speaking the contract arena-client.ts calls. */
const SIGNED = new Set(["/api/rounds/join", "/api/rounds/confirm", "/api/claim", "/api/trade", "/api/cancel", "/api/status", "/api/statement"]);

/** An Arena double speaking the contract arena-client.ts calls; signed routes pass the server's real Ed25519Auth. */
function fakeArena(clock: { t: number }, init: Partial<{ phase: ArenaStatus["round"]["phase"]; joined: boolean; claimable: bigint; tapeAge: number; down: boolean }> = {}) {
  const s = {
    phase: "cool_off" as ArenaStatus["round"]["phase"],
    joined: false,
    claimable: 0n,
    tapeAge: 1000,
    down: false,
    lastResult: null as ArenaStatus["last_result"],
    /** Answer the next status calls with 429, with this Retry-After in seconds (null: none given). */
    limited: 0,
    retryAfter: null as number | null,
    ...init,
  };
  const auth = new Ed25519Auth(() => clock.t);
  const calls: { path: string; body: any; player: string | null; query: string }[] = [];
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
  const fetchFn = async (url: string, req?: RequestInit) => {
    if (s.down) throw new TypeError("fetch failed: connection refused");
    const u = new URL(url);
    const text = req?.body ? String(req.body) : "";
    const body = text ? JSON.parse(text) : undefined;
    const player = SIGNED.has(u.pathname) ? await auth.verify(new Request(url, { method: req?.method, headers: req?.headers, ...(text ? { body: text } : {}) }), text) : null;
    calls.push({ path: u.pathname, body, player, query: u.search });
    if (SIGNED.has(u.pathname) && !player) return json({ status: "rejected", reason: "unauthorized" }, 401);
    if (u.pathname === "/api/arena/status" && s.limited > 0) {
      s.limited--;
      return new Response(JSON.stringify({ status: "rejected", reason: "slow down" }), { status: 429, headers: s.retryAfter === null ? {} : { "retry-after": String(s.retryAfter) } });
    }
    switch (u.pathname) {
      case "/api/arena/status":
        return json({
          round: { id: "r7", phase: s.phase, phase_ends_at: 1_000_000 + 90_000, buy_in_shannons: String(100n * CKB), players: 3 },
          player: u.searchParams.get("player")
            ? { joined: s.joined, rank: s.joined ? 2 : null, equity: "10123.45", return_pct: "0.012345", trades: s.joined ? 1 : 0, qualified: s.joined }
            : null,
          last_result: s.lastResult,
          claimable_shannons: s.claimable.toString(),
          tape_age_ms: s.tapeAge,
          max_stale_ms: 30_000,
        } satisfies ArenaStatus);
      case "/api/rounds/join":
        return json({ round_id: "r7", invoice: "fibt-buyin-r7", amount_shannons: String(100n * CKB) });
      case "/api/rounds/confirm":
        s.joined = true;
        return json({ joined: true });
      case "/api/claim": {
        const paid = s.claimable;
        s.claimable = 0n;
        return json({ paid_shannons: paid.toString(), payment_hash: "0xclaim", round_id: "r6" });
      }
      case "/api/trade":
        return json({ action_id: body.action_id, state: "filled", price: "150.5", simulated: true });
      case "/api/cancel":
        return json({ action_id: body.action_id, state: "cancelled" });
      case "/api/status":
        return json({ action_id: body.action_id, state: "filled", price: "150.5", simulated: true });
      case "/api/statement":
        return json({ as_of: clock.t, balances: [], simulated: true });
      default:
        return json({ status: "rejected", reason: `no route ${u.pathname}` }, 404);
    }
  };
  return { s, calls, fetchFn };
}

function setup(o: { channels?: readonly Channel[]; budget?: string; arena?: Parameters<typeof fakeArena>[1]; pay?: Payment["status"]; secrets?: ReturnType<typeof memorySecrets>; store?: ReturnType<typeof memoryStore>; noFiber?: boolean; clock?: { t: number } } = {}) {
  const node = fakeNode({ channels: o.channels ?? [{ channel_id: "c1", local_balance: 500n * CKB, ready: true }], pay: o.pay });
  const clock = o.clock ?? { t: 1_000_000 };
  const arena = fakeArena(clock, o.arena);
  const env = {
    secrets: o.secrets ?? memorySecrets(),
    store: o.store ?? memoryStore(),
    THREAD_ENV: { PROPSTREAM_BUDGET_CKB: o.budget ?? "1000" },
  };
  // Each read of the clock moves it 1 ms, so no two signed requests share a timestamp (the server refuses replays).
  const t = worker.createPropstream({ fiber: () => (o.noFiber ? null : node), fetch: arena.fetchFn, now: () => clock.t++ });
  const def = t.definition as any;
  const tool = (name: string): Promise<View> => def.tools[name]({}, env);
  return { node, arena, env, def, tool, clock };
}

const ORDER = { action_id: "a1", "perp::isolated": { assets: ["propstream:SOL", "propstream:USD"], side: "long", type: "market", qty: { amount: "1", asset: "propstream:SOL", decimals: 0 } } };

// ── 1. Manifest and build ──

describe("manifest and build", () => {
  test("agx.json passes the registry's manifest rules", () => {
    expect(Manifest.safeParse(manifestJson).success).toBe(true);
  });

  test("agx build makes logic/worker.js with 0 blocking flags; the only flag is the local-dev Arena warning", async () => {
    const res = await buildThread(DIR);
    expect(res.blockingFlags).toEqual([]);
    expect(res.scan.flags).toEqual(["http://127.0.0.1:4949: this reaches something on your machine or network, and only works in dev mode"]);
  });
});

// ── 2. Panels ──

describe("panels", () => {
  const schema = manifestJson.tools.arena_status.output;
  // Attributes in the markup only: `[data-state="ready"]` in the <style> block is a state's value, not a key.
  const keysOf = (html: string, attr: string) =>
    [...html.replace(/<style>[\s\S]*?<\/style>/, "").matchAll(new RegExp(`${attr}="([^"]+)"`, "g"))].map((m) => m[1]!);

  test("the release's panels pass the host's checker (the same call an install makes)", () => {
    const files = readReleaseFolder(DIR, Manifest.parse(manifestJson));
    expect(() => checkReleaseUi(manifestJson, files)).not.toThrow();
  });

  for (const file of ["ui/orb.html", "ui/card.html"]) {
    test(`${file}: sanitizer clean, every binding is in arena_status's output, every ask is a tool`, () => {
      const html = readFileSync(join(DIR, file), "utf8");
      expect(() => checkPanelHtml(html)).not.toThrow();
      const keys = [...keysOf(html, "data-bind"), ...keysOf(html, "data-if"), ...keysOf(html, "data-state")];
      expect(keys.length).toBeGreaterThan(5);
      for (const k of keys) expect(Object.keys(schema.properties)).toContain(k);
      for (const ask of keysOf(html, "data-ask")) {
        expect(ask.startsWith("tool:")).toBe(true);
        expect(Object.keys(manifestJson.tools)).toContain(ask.slice(5));
      }
    });
  }

  test("every panel tool declares the one view schema, and the view has exactly its keys and types", async () => {
    for (const t of Object.values(manifestJson.tools) as any[]) expect(t.output).toEqual(schema);
    expect(Object.keys(schema.properties).sort()).toEqual([...VIEW_KEYS].sort());
    const { tool } = setup();
    const view = await tool("arena_status");
    expect(Object.keys(view).sort()).toEqual([...VIEW_KEYS].sort());
    for (const [k, v] of Object.entries(view)) {
      const want = schema.properties[k].type;
      expect(want === "integer" ? Number.isInteger(v) : typeof v === want).toBe(true);
    }
  });
});

// ── 3. Seed ──

describe("the seed", () => {
  test("is made once, kept in env.secrets, reused after a restart, and never in any output", async () => {
    const secrets = memorySecrets();
    const store = memoryStore();
    const first = setup({ secrets, store });
    const outputs: unknown[] = [];
    for (const name of Object.keys(manifestJson.tools)) outputs.push(await first.tool(name));
    const seed = secrets.data.get(SEED_SECRET)!;
    expect(seed).toMatch(/^[0-9a-f]{64}$/);
    expect(first.node.calls.started).toEqual([expect.objectContaining({ seed })]);

    const second = setup({ secrets, store }); // a fresh isolate: same secrets and store
    outputs.push(await second.tool("arena_status"));
    outputs.push(await second.def.serves.trade(ORDER, second.env));
    expect(second.node.calls.started[0]!.seed).toBe(seed);
    expect(secrets.puts).toBe(1);

    const ckbKey = first.node.calls.started[0]!.ckbKey;
    const said = JSON.stringify(outputs) + JSON.stringify([...store.data]);
    expect(said).not.toContain(seed);
    expect(said).not.toContain(ckbKey);
    expect((outputs[0] as View).node_pubkey).toBe(PUB);
  });

  test("a malformed kept seed is refused, never replaced", async () => {
    const secrets = memorySecrets();
    secrets.data.set(SEED_SECRET, "not-a-seed");
    const { tool } = setup({ secrets });
    await expect(tool("arena_status")).rejects.toThrow(/malformed/);
    expect(secrets.data.get(SEED_SECRET)).toBe("not-a-seed");
  });

  test("with no fiber.wasm the seed is still made, the wallet says fiber_not_built, and nothing is paid", async () => {
    const { tool, env, arena } = setup({ noFiber: true });
    const view = await tool("join_round");
    expect(env.secrets.data.get(SEED_SECRET)).toMatch(/^[0-9a-f]{64}$/);
    expect(view.wallet_state).toBe("fiber_not_built");
    expect(view.is_fiber_not_built).toBe(true);
    expect(view.has_error).toBe(true);
    expect(arena.calls.some((c) => c.path === "/api/rounds/join")).toBe(false);
  });
});

// ── 4. Money guard ──

describe("insufficient funds", () => {
  for (const [why, o] of [
    ["the budget left", { budget: "50" }],
    ["the channel balance", { channels: [{ channel_id: "c1", local_balance: 100n * CKB, ready: true }] }],
  ] as const) {
    test(`${why} short of buy-in + fees: paused_insufficient_funds, no join, no payment`, async () => {
      const { tool, arena, node, def, env } = setup(o);
      const view = await tool("join_round");
      expect(view.wallet_state).toBe("paused_insufficient_funds");
      expect(view.is_insufficient_funds).toBe(true);
      expect(view.in_round).toBe(false);
      expect(view.spent_ckb).toBe("0");
      expect(arena.calls.some((c) => c.path === "/api/rounds/join")).toBe(false);
      expect(node.calls.paid).toEqual([]);
      // the trade the round never let it make
      expect(await def.serves.trade(ORDER, env)).toEqual({ action_id: "a1", state: "rejected", reason: "not_in_active_round" });
      expect(arena.calls.some((c) => c.path === "/api/trade")).toBe(false);
    });
  }

  test("no budget set spends nothing (the default cap is 0)", async () => {
    const { tool, env, node } = setup();
    delete (env.THREAD_ENV as any).PROPSTREAM_BUDGET_CKB;
    const view = await tool("join_round");
    expect(view.budget_cap_ckb).toBe("0");
    expect(view.is_insufficient_funds).toBe(true);
    expect(node.calls.paid).toEqual([]);
  });

  test("auto-renew under the guard never joins on the clock either", async () => {
    const { tool, def, env, arena } = setup({ budget: "50" });
    await tool("toggle_auto_renew");
    await def.on("clock.1m", [], env);
    expect(arena.calls.some((c) => c.path === "/api/rounds/join")).toBe(false);
  });
});

// ── 5. Happy path ──

describe("a round, end to end", () => {
  test("join pays the buy-in over Fiber, trades forward as perp::isolated, and a wake claims the winnings", async () => {
    const { tool, arena, node, def, env } = setup();
    const joined = await tool("join_round");
    expect(node.calls.paid).toEqual(["fibt-buyin-r7"]);
    const auth = await authOf(env);
    expect(arena.calls.find((c) => c.path === "/api/rounds/join")).toMatchObject({ body: { node_pubkey: PUB }, player: auth });
    expect(arena.calls.find((c) => c.path === "/api/rounds/confirm")).toMatchObject({ body: { round_id: "r7", payment_hash: "0xpay1" }, player: auth });
    expect(joined).toMatchObject({ in_round: true, wallet_state: "ready", spent_ckb: "100", remaining_ckb: "900", rank: "#2", is_qualified: true, has_error: false });

    await tool("join_round"); // already in: nothing paid twice
    expect(node.calls.paid).toHaveLength(1);

    arena.s.phase = "active";
    const report = await def.serves.trade(ORDER, env);
    expect(report).toEqual({ action_id: "a1", state: "filled", price: "150.5", simulated: true });
    expect(arena.calls.find((c) => c.path === "/api/trade")).toMatchObject({ body: ORDER, player: auth });

    arena.s.phase = "cool_off";
    arena.s.claimable = 190n * CKB;
    arena.s.lastResult = { round_id: "r6", outcome: "won", delta_shannons: String(90n * CKB), placement: 1 };
    await def.on("clock.1m", [], env);
    expect(node.calls.invoices).toEqual([190n * CKB]);
    expect(arena.calls.find((c) => c.path === "/api/claim")).toMatchObject({ body: { invoice: `fibt${190n * CKB}` }, player: auth });

    const after = await tool("arena_status");
    expect(after).toMatchObject({ has_last_result: true, last_outcome: "Won · claimed", last_delta_ckb: "+90 CKB", last_placement: "#1", has_claimable: false, claimable_ckb: "0" });
    expect(node.calls.invoices).toHaveLength(1); // claimed once
  });

  test("a buy-in still in flight is confirmed on the next wake, and counted once", async () => {
    const { tool, arena, def, env } = setup({ pay: "inflight" });
    const first = await tool("join_round");
    expect(first.in_round).toBe(false);
    expect(arena.calls.some((c) => c.path === "/api/rounds/confirm")).toBe(false);
    await def.on("clock.1m", [], env);
    const view = await tool("arena_status");
    expect(view.in_round).toBe(true);
    expect(view.spent_ckb).toBe("100");
  });

  test("a failed buy-in gives the budget back and says why", async () => {
    const { tool } = setup({ pay: "failed" });
    const view = await tool("join_round");
    expect(view).toMatchObject({ in_round: false, spent_ckb: "0", has_error: true });
    expect(view.error_message).toContain("payment failed");
  });

  test("the node's store survives a restart: deltas on clock.5s, then a compacted snapshot (scoped per instance)", async () => {
    const store = memoryStore();
    const secrets = memorySecrets();
    const a = setup({ store, secrets });
    await a.tool("join_round");
    await a.def.on("clock.5s", [], a.env);
    const playerScope = (await authKeyOf(await loadSeed(secrets))).publicKeyHex;
    const scoped = scopedStore(store, playerScope);
    expect((await scoped.list(DIRTY_PREFIX)).length).toBeGreaterThan(0);
    const kept = (await hydrate(scoped))!;
    expect(decodeMap(kept, false)).toEqual(new Map([...a.node.map].map(([k, v]) => [k, v])));

    // A second instance sharing the exact same thread_store with a different seed never sees A's Fiber store or state.
    const other = setup({ store, secrets: memorySecrets() });
    await other.tool("arena_status");
    expect(other.node.calls.imported).toHaveLength(0);

    const b = setup({ store, secrets });
    await b.tool("arena_status");
    expect(b.node.calls.imported).toHaveLength(1);
    expect(b.node.map.get(Buffer.from("payment/fibt-buyin-r7").toString("hex"))).toEqual(new TextEncoder().encode("sent"));

    const keeper = new StoreKeeper(scoped);
    for (let i = 0; i < COMPACT_EVERY + 1; i++) {
      b.node.write(`k${i}`, "v");
      await keeper.flush(b.node);
    }
    // It compacted once deltas reached COMPACT_EVERY; later writes are deltas on that snapshot. Together: the whole store.
    expect(await scoped.get(SNAPSHOT_KEY)).not.toBeNull();
    expect((await scoped.list(DIRTY_PREFIX)).length).toBeLessThan(COMPACT_EVERY);
    expect(toBase64((await hydrate(scoped))!)).toBe(toBase64(b.node.exportSnapshot()));
  });
});

// ── 6. The venue down ──

describe("venue_down", () => {
  test("an Arena that doesn't answer is Says venue_down on serves, and a banner on the panel", async () => {
    const { arena, def, env, tool } = setup({ arena: { down: true } });
    const err = await def.serves.trade(ORDER, env).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(kit.Says);
    expect(err.kind).toBe("venue_down");
    const q = await def.serves.quote({ assets: ["propstream:SOL", "propstream:USD"] }, env).catch((e: unknown) => e);
    expect(q.kind).toBe("venue_down");
    const view = await tool("arena_status");
    expect(view).toMatchObject({ has_error: true, has_round: false });
    expect(view.error_message).toContain("isn't answering");
    expect(arena.calls).toEqual([]);
  });

  test("a stale price tape is venue_down before any order goes out", async () => {
    const { arena, def, env } = setup({ arena: { tapeAge: 45_000, phase: "active", joined: true } });
    const err = await def.serves.trade(ORDER, env).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(kit.Says);
    expect(err.kind).toBe("venue_down");
    expect(err.message).toContain("45000 ms old");
    expect(arena.calls.some((c) => c.path === "/api/trade")).toBe(false);
  });
});

// ── 7. Signed requests (m4b) ──

/** The auth public key the thread must sign with: Ed25519 from SHA-256(seed ‖ "propstream:auth"), per RFC 8410. */
async function authOf(env: { secrets: { data: Map<string, string> } }): Promise<string> {
  const seed = Buffer.from(env.secrets.data.get(SEED_SECRET)!, "hex");
  const authSeed = new Uint8Array(await crypto.subtle.digest("SHA-256", Buffer.concat([seed, Buffer.from("propstream:auth")])));
  const pkcs8 = Buffer.concat([Buffer.from("302e020100300506032b657004220420", "hex"), authSeed]);
  const key = await crypto.subtle.importKey("pkcs8", pkcs8, { name: "Ed25519" }, true, ["sign"]);
  const jwk = await crypto.subtle.exportKey("jwk", key);
  return Buffer.from(jwk.x!, "base64url").toString("hex");
}

describe("signed Arena requests", () => {
  test("every player route is signed with the seed's auth key and passes the server's Ed25519Auth", async () => {
    const { tool, arena, def, env } = setup();
    await tool("join_round");
    arena.s.phase = "active";
    await def.serves.trade(ORDER, env);
    await def.serves.cancel({ action_id: "c1", target: "a1" }, env);
    await def.serves.status({ action_id: "a1" }, env);
    await def.serves.statement({}, env);
    arena.s.claimable = 5n * CKB;
    await tool("claim_winnings");
    const auth = await authOf(env);
    const signed = arena.calls.filter((c) => SIGNED.has(c.path));
    expect(new Set(signed.map((c) => c.path))).toEqual(SIGNED);
    for (const c of signed) expect(c.player).toBe(auth);
    // public reads name the player by the same key
    for (const c of arena.calls.filter((c) => c.path === "/api/arena/status")) expect(c.query).toBe(`?player=${auth}`);
  });

  test("the auth key is the same after a restart, differs from the node key, and is never in any output", async () => {
    const secrets = memorySecrets();
    const store = memoryStore();
    const a = setup({ secrets, store });
    const out: unknown[] = [await a.tool("join_round")];
    const b = setup({ secrets, store });
    out.push(await b.tool("arena_status"));
    const auth = await authOf(a.env);
    expect(b.arena.calls.find((c) => c.path === "/api/arena/status")!.query).toBe(`?player=${auth}`);
    expect(auth).not.toBe(PUB);
    const seed = Buffer.from(secrets.data.get(SEED_SECRET)!, "hex");
    const authSeed = Buffer.from(await crypto.subtle.digest("SHA-256", Buffer.concat([seed, Buffer.from("propstream:auth")]))).toString("hex");
    const said = JSON.stringify(out) + JSON.stringify([...store.data]) + JSON.stringify(a.arena.calls) + JSON.stringify(b.arena.calls);
    expect(said).not.toContain(authSeed);
    expect(said).not.toContain(seed.toString("hex"));
  });

  test("a request the Arena can't verify is Says unauthorized on serves", async () => {
    const { def, env, arena } = setup({ arena: { phase: "active", joined: true } });
    const real = arena.fetchFn;
    // a man in the middle changes the body after signing
    const tampered = async (url: string, req?: RequestInit) =>
      real(url, url.endsWith("/api/trade") ? { ...req, body: String(req!.body).replace('"long"', '"short"') } : req);
    const t = worker.createPropstream({ fiber: () => setup().node, fetch: tampered, now: () => Date.now() });
    const err = await (t.definition as any).serves.trade(ORDER, env).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(kit.Says);
    expect(err.kind).toBe("unauthorized");
  });
});

// ── 8. Rule 11: the clock waits after rate_limited (errors.mdx rules 7, 8, 11) ──

describe("clock backoff", () => {
  const statusCalls = (arena: ReturnType<typeof setup>["arena"]) => arena.calls.filter((c) => c.path === "/api/arena/status").length;

  test("the venue's Retry-After holds routine clock reads, capped at 5 minutes; a panel tool still asks", async () => {
    const { def, env, arena, clock, tool } = setup();
    arena.s.limited = 1;
    arena.s.retryAfter = 600; // 10 min: capped at 5
    await def.on("clock.1m", [], env);
    const after429 = statusCalls(arena);
    clock.t += 4 * 60_000;
    await def.on("clock.1m", [], env);
    expect(statusCalls(arena)).toBe(after429); // still waiting
    await tool("arena_status"); // a person asking is not a routine read
    expect(statusCalls(arena)).toBe(after429 + 1);
    clock.t += 61_000; // past the 5-minute cap
    await def.on("clock.1m", [], env);
    expect(statusCalls(arena)).toBe(after429 + 2);
  });

  test("with no Retry-After the wait starts at 1 s, doubles to at most 60 s, and resets after a success", async () => {
    const { def, env, arena, clock } = setup();
    const waits: number[] = [];
    for (let i = 0; i < 8; i++) {
      arena.s.limited = 1;
      await def.on("clock.1m", [], env);
      const n = statusCalls(arena);
      let waited = 0;
      // step the clock until the clock reads again
      while (statusCalls(arena) === n) {
        clock.t += 500;
        waited += 500;
        arena.s.limited = 1;
        await def.on("clock.1m", [], env);
        if (waited > 120_000) throw new Error("never retried");
      }
      waits.push(waited);
      // that retry was itself limited: undo it for the next round of the loop by succeeding once
    }
    expect(waits.slice(0, 7)).toEqual([1000, 2000, 4000, 8000, 16000, 32000, 60000]);
    // a success resets it
    arena.s.limited = 0;
    clock.t += 61_000;
    await def.on("clock.1m", [], env);
    arena.s.limited = 1;
    await def.on("clock.1m", [], env);
    const n = statusCalls(arena);
    clock.t += 1000;
    await def.on("clock.1m", [], env);
    expect(statusCalls(arena)).toBe(n + 1);
  });

  test("clock.5s keeps flushing the node's store while the Arena says wait", async () => {
    const { def, env, arena, node, clock } = setup();
    await def.on("clock.1m", [], env); // boots the node
    arena.s.limited = 1;
    arena.s.retryAfter = 30;
    await def.on("clock.1m", [], env);
    node.write("during-wait", "x");
    clock.t += 5_000;
    await def.on("clock.5s", [], env);
    const playerScope = (await authKeyOf(await loadSeed(env.secrets))).publicKeyHex;
    expect((await scopedStore(env.store, playerScope).list(DIRTY_PREFIX)).length).toBeGreaterThan(0);
  });
});
