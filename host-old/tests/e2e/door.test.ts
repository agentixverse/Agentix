// Flow 04: the door, against a venue that misbehaves on purpose, in real workerd, with a real
// host process and real kills. Every invariant is checked against the venue's own book, not
// against what Agentix believes.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { ACTION_IN_FLIGHT } from "../../src/lifecycle/machines";
import { socketFolderPath } from "../../src/sandbox/sandboxes";
import { sandboxPids, stopHost } from "../fixtures/stop";
import { startTrade } from "../fixtures/start-trade";
import { tradingWorld, type TradingWorld } from "../fixtures/trading-world";
import { migrate } from "../../src/infrastructure/database";
import { admitBranchClose, admitClose, admitEntry, admitStop, checkStart, committedByMission, journalRefusal, requireDeclared, Refused } from "../../src/trading/door";
import { readTrade } from "../../src/modes";
import { Instrument } from "../../src/threads/market";
import { createTrading } from "../../src/trading/trading";
import { quoteOfPrice } from "../../src/trading/positions";

/** What the orb's open missions hold and could still add, in one asset. */
const committedOn = (db: Database, orbId: number, asset: string) => committedByMission(db, orbId).filter((m) => m.held.asset === asset).reduce((n, m) => n + BigInt(m.held.amount), 0n);
import { append } from "../../src/trading/journal";
import { fillLegs, post } from "../../src/trading/books";
import { installEverythingOver } from "../fixtures/install";

// A realistic default for a file that boots a host (testing rule 2); a test that needs longer says why.
setDefaultTimeout(30_000);

const FIXTURE = join(import.meta.dir, "../fixtures/host.ts");
const THREADS = join(import.meta.dir, "../../../threads");
const FAULT = join(import.meta.dir, "../fixtures/fault-threads");
const hosts: { proc: ReturnType<typeof Bun.spawn>; dir: string; events: any[] }[] = [];
const dirs: string[] = [];
const worlds: TradingWorld[] = [];
// Runs after every test, even one that threw or timed out. A host still up is stopped the way the app stops:
// SIGTERM, then its exit, and any worker or socket folder it left fails the test, naming it. A host that is already
// dead was killed, by the test (kill()) or by Bun when the test timed out. It never ran its stop, so its leftovers
// are cleaned up here without a report. The timeout covers a graceful stop of two hosts (see stopHost).
afterEach(async () => {
  for (const w of worlds.splice(0)) await w.close().catch(() => {});
  const failures: string[] = [];
  const stopped = new Set<string>();
  for (const { proc, dir, events } of hosts.splice(0)) {
    if (proc.signalCode !== null) {
      // Killed: its leftovers are cleaned here and below, quietly. A killed host never ran its composers' stop, so
      // their socket folders, which it logged as it started each one, go too (as test-host.ts does for its hosts).
      for (const e of events) if (e.event === "composer.started" && typeof e.sockets === "string" && /^agx-c-[0-9a-f]{10}$/.test(basename(e.sockets))) rmSync(e.sockets, { recursive: true, force: true });
      continue;
    }
    stopped.add(dir);
    if (!(await stopHost(proc))) failures.push(`host ${proc.pid} did not stop on SIGTERM`);
  }
  for (const dir of dirs.splice(0)) {
    const pids = sandboxPids(dir);
    if (pids.length && stopped.has(dir)) failures.push(`workers survived a graceful stop in ${dir}: ${pids.join(", ")}`);
    for (const pid of pids) {
      try {
        process.kill(pid, "SIGKILL");
      } catch (error: any) {
        if (error.code !== "ESRCH") throw error;
      }
    }
    const socket = socketFolderPath(dir);
    if (existsSync(socket)) {
      if (stopped.has(dir)) failures.push(`socket folder survived a graceful stop in ${dir}: ${socket}`);
      rmSync(socket, { recursive: true, force: true });
    }
  }
  if (failures.length) throw new Error(failures.join("\n"));
}, 60_000);
let n = 0;
const cmd = () => `cmd-door-${Date.now()}-${n++}`;
const QTY = (amount = "10") => ({ amount, asset: "paper:eth", decimals: 0 });

function threadsDir() {
  const t = mkdtempSync(join(tmpdir(), "agentix-dt-"));
  cpSync(THREADS, t, { recursive: true });
  cpSync(FAULT, t, { recursive: true });
  return t;
}

async function host(dir: string, threads: string, env: Record<string, string> = {}) {
  const proc = Bun.spawn(["bun", "run", FIXTURE], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_DRAIN_MS: "1500", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "150", SWEEP_MS: "60", ...env },
    stdout: "pipe",
    stderr: "ignore",
  });
  const events: any[] = [];
  hosts.push({ proc, dir, events });
  let port = 0;
  let onOpen!: () => void;
  const opened = new Promise<void>((r) => (onOpen = r));
  (async () => {
    let tail = "";
    for await (const c of proc.stdout as ReadableStream<Uint8Array>) {
      tail += new TextDecoder().decode(c);
      const lines = tail.split("\n");
      tail = lines.pop()!;
      for (const l of lines) {
        try {
          const e = JSON.parse(l);
          events.push(e);
          if (e.event === "listening") port = e.port;
          if (e.event === "host" && e.state === "open") onOpen();
        } catch {}
      }
    }
  })();
  await Promise.race([opened, Bun.sleep(15_000).then(() => { throw new Error(`host didn't open: ${JSON.stringify(events.slice(-5))}`); })]);
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { proc, call, events, kill: async () => (proc.kill("SIGKILL"), await proc.exited) };
}
type Host = Awaited<ReturnType<typeof host>>;

async function until(check: () => Promise<boolean>, ms = 8000, what = "") {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await Bun.sleep(20);
  }
  throw new Error(`timed out waiting ${what}`);
}

async function setup(env: Record<string, string> = {}, extensions = ["fault-dex"]) {
  const dir = mkdtempSync(join(tmpdir(), "agentix-d-"));
  dirs.push(dir);
  const threads = threadsDir();
  const h = await host(dir, threads, env);
  const sector = (await h.call("POST", "/sectors", { command_id: cmd(), name: "Desk", mode: "paper" })).body;
  await installEverythingOver(h.call, sector.id);
  const orb = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", ...(extensions.includes("paper-dex") ? { network: "paper-net", starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }] } : { network: "fault-net" }), extensions })).body;
  await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", 8000, "connected");
  return { dir, threads, h, sector, orb };
}
// 7.1 part 2: door-invariant tests run in-process against trading (no HTTP POST /missions, which is gone).
// Only the crash-recovery describes keep spawning fixtures/host.ts (through startTrade).
async function setupLocal(env: Record<string, string> = {}, extensions = ["fault-dex"]) {
  const w = await tradingWorld({ extensions, env });
  worlds.push(w);
  dirs.push(w.dir);
  const h = { call: w.call, kill: w.kill, w } as any;
  return { dir: w.dir, threads: w.dir, h, sector: w.sector, orb: w.orb };
}
const start = (h: Host, orb: any, assets: readonly string[], amount = "10", commandId?: string) =>
  (h as any).w
    ? (h as any).w.start(assets, amount, commandId, orb.id)
    : startTrade(h, orb, { spot: { assets, side: "buy", qty: QTY(amount) } }, commandId);
// A stop is armed on a position, so it is refused while the mission is still opening (decideStop). An entry whose
// reply comes after the host's call budget leaves the mission opening when start() returns, so a test that arms a
// stop waits for the fill first, instead of racing it.
const started = async (h: Host, orb: any, assets: readonly string[]) => {
  const m = (await start(h, orb, assets)).body;
  await settled(h, m.id, "live");
  return m;
};
// You press the kill switch on something in a sector.
const press = (h: Host, sector: any, scope: unknown, level: string, why: string) => h.call("POST", `/sectors/${sector.id}/kill`, { scope, level, why });
const mission = async (h: Host, id: number) => (await h.call("GET", `/missions/${id}`)).body;
const settled = (h: Host, id: number, state: string, ms = 8000) =>
  until(async () => {
    const m = await mission(h, id);
    return m.state === state && !m.pending;
  }, ms, `mission ${id} to be ${state} and settled`);

// Bun's default is 5 s, and a host test waits longer by design. setup() waits up to 15 s for the host to open and
// 8 s for the orb to connect; each settled(), started() or until() waits up to 8 s more; a host booted again waits up
// to 15 s; a call given a budget (CALL_MS) can wait that long. A test's timeout is the sum of what it can wait for,
// rounded up to 5 s, so under load a slow host ends the test by its own wait, not by Bun's default.
const budget = (waits: number, { boots = 0, callMs = 0 } = {}) => Math.ceil((23_000 + 8_000 * waits + 15_000 * boots + callMs) / 5_000) * 5_000;

/** The venue's own book, straight from the thread's storage. */
function venue(dir: string, orbId: number, thread = "fault-dex") {
  const db = new Database(join(dir, "agentix.db"), { readonly: true });
  const row = db.query("SELECT data FROM thread_storage WHERE thread = ? AND orb_id = ?").get(thread, orbId) as { data: string } | null;
  db.close();
  return row ? JSON.parse(row.data) : { executed: {}, positions: {} };
}

// The model's properties, against reality. A violation anywhere fails the test by name.
function checkInvariants(dir: string, orbId: number) {
  const db = new Database(join(dir, "agentix.db"), { readonly: true });
  const book = venue(dir, orbId);
  db.run("BEGIN"); // one snapshot: the host is still running while this reads
  const actions = db.query("SELECT * FROM actions WHERE orb_id = ?").all(orbId) as any[];
  const fills = (id: string) =>
    (db.query("SELECT content FROM journal WHERE type = 'fill' AND cause = ?").all(id) as { content: string }[]).reduce(
      (t, r) => t + BigInt(JSON.parse(r.content).qty.amount),
      0n
    );
  const IN_FLIGHT: readonly string[] = ACTION_IN_FLIGHT;
  for (const a of actions) {
    const executed = BigInt(book.executed?.[a.id] ?? "0");
    if (a.state === "failed" && executed !== 0n && !String(a.reason).startsWith("written off")) {
      throw new Error(`S2: ${a.id} is failed but the venue executed ${executed}`);
    }
    if (a.state === "done" && fills(a.id) !== executed) throw new Error(`S3: ${a.id} is done: recorded ${fills(a.id)}, venue executed ${executed}`);
  }
  const missions = db.query("SELECT * FROM missions WHERE id IN (SELECT DISTINCT mission_id FROM actions WHERE orb_id = ?)").all(orbId) as any[];
  const perPair = new Map<string, bigint>();
  for (const m of missions) {
    const own = actions.filter((a) => a.mission_id === m.id);
    let pos = 0n;
    for (const a of own) {
      const spot = JSON.parse(a.trade ?? "{}").spot;
      if (spot?.side === "buy") pos += fills(a.id);
      else if (spot?.side === "sell") pos -= fills(a.id);
    }
    if (pos < 0n) throw new Error(`S1: mission ${m.id} went negative: ${pos}`);
    // Build plan 1.2: the books hold the same position the fills add up to.
    const booked = (db.query("SELECT amount FROM postings WHERE account = ?").all(`position:${m.id}`) as { amount: string }[]).reduce((t, r) => t + BigInt(r.amount), 0n);
    if (booked !== pos) throw new Error(`Books: mission ${m.id}: the books hold ${booked}, its fills add up to ${pos}`);
    if (m.state === "closed" && pos !== 0n) throw new Error(`S4: mission ${m.id} closed holding ${pos}`);
    if (m.state === "closed" && own.some((a) => IN_FLIGHT.includes(a.state))) throw new Error(`S4: mission ${m.id} closed with an action in flight`);
    // S5 is withdrawn (state-machine.mdx:516): several open missions may hold one coin.
    const entry = own.find((a) => JSON.parse(a.trade ?? "{}").spot?.side === "buy");
    const pair = entry ? JSON.stringify(JSON.parse(entry.trade).spot.assets) : `mission-${m.id}`;
    perPair.set(pair, (perPair.get(pair) ?? 0n) + pos);
  }
  const quiet = !actions.some((a) => IN_FLIGHT.includes(a.state));
  for (const [assets, raw] of Object.entries(book.positions ?? {})) {
    const held = BigInt(raw as string);
    if (held < 0n) throw new Error(`S1: the venue is short ${held} on ${assets}`);
    if (quiet && held !== (perPair.get(assets) ?? 0n)) throw new Error(`S13: ${assets}: venue ${held}, fills say ${perPair.get(assets)}`);
  }
  db.run("COMMIT");
  db.close();
  return { actions, missions };
}

describe("a round trip", () => {
  test("open, then close: fills in the journal, closed, venue flat", async () => {
    const { h, orb, dir, sector } = await setupLocal();
    const m = (await start(h, orb, ["x:ok-ok", "x:USDC"])).body;
    expect(m.state).toBe("live");
    expect(m.position).toBe("10");
    const closed = (await h.call("POST", `/missions/${m.id}/close`, { part: 1 })).body;
    expect(closed.state).toBe("closed");
    expect(closed.position).toBe("0");
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-ok", "x:USDC"])]).toBe("0");
    // Reconciliation hears each fill and writes on its own account, so it isn't counted.
    const journal = (await h.call("GET", `/sectors/${sector.id}/journal`)).body as any[];
    const types = journal.map((e: any) => e.type).filter((t: string) => !t.startsWith("reconcile"));
    // The mission's own story, in order; what is measured is told beside it (composer/expectations.2).
    expect(types.filter((t: string) => !t.startsWith("expectation."))).toEqual(["mission.started", "fill", "mission.live", "mission.closing", "fill", "mission.closed"]);
    // fault-dex quotes 1 and fills the buy at 100: its slippage is far past the default limit of 60 bps, so the buy's
    // own action is missed by limit (rules 2 and 5), and nothing else changes (rule 8).
    const buyAction = journal.find((e: any) => e.type === "fill").content.action_id;
    const missed = journal.filter((e: any) => e.type === "expectation.missed" && e.cause === buyAction && e.content?.measure === "slippage_bps");
    expect(missed).toHaveLength(1);
    expect(missed[0].content).toMatchObject({ by: "limit", limit: 60 });
    expect(missed[0].content.value).toBeGreaterThan(60);
    checkInvariants(dir, orb.id);
  }, budget(0));

  test("a report the thread publishes settles the action, with no reply and no sweep (build plan 1.3)", async () => {
    const { h, orb, dir } = await setupLocal({ SWEEP_MS: "100000000" });
    const m = (await start(h, orb, ["x:pushed-ok", "x:USDC"])).body;
    await settled(h, m.id, "live");
    const now = await mission(h, m.id);
    expect(now.state).toBe("live");
    expect(now.position).toBe("10");
    expect(now.actions[0].state).toBe("done");
    checkInvariants(dir, orb.id);
  }, budget(0, { callMs: 600 }));

  test("with the real paper-dex: a fill carries units, a fee and the venue's own P&L", async () => {
    const { h, orb, sector } = await setupLocal({ CALL_MS: "3000" }, ["paper-dex"]);
    const qty = { amount: "250000000000000000", asset: "paper:eth", decimals: 18 };
    const m = (await (h as any).w.startQty(["paper:eth", "paper:usdc"], qty, undefined, orb.id)).body;
    await settled(h, m.id, "live");
    await h.call("POST", `/missions/${m.id}/close`, { part: 1 });
    await settled(h, m.id, "closed");
    const fills = (await h.call("GET", `/sectors/${sector.id}/journal`)).body.filter((e: any) => e.type === "fill");
    expect(fills.length).toBe(2);
    expect(fills[0].content.qty.asset).toBe("paper:eth");
    expect(fills[0].content.simulated).toBe(true);
    expect(fills[1].content.pnl.asset).toBe("paper:usdc");
    expect(fills[0].content.fee.amount).toMatch(/^\d+$/);
  }, budget(2, { callMs: 3000 }));

  test("a huge trade on paper-dex can't turn into a number the door refuses", async () => {
    const { h, sector } = await setupLocal({ CALL_MS: "3000" }, ["paper-dex"]);
    const orb = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Rich", network: "paper-net", starting: [{ amount: `1${"0".repeat(40)}`, asset: "paper:usdc", decimals: 6 }], extensions: ["paper-dex"] })).body;
    await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", 8000, "connected");
    const qty = { amount: "250000000000000000000000", asset: "paper:eth", decimals: 0 };
    const m = (await (h as any).w.startQty(["paper:eth", "paper:usdc"], qty, undefined, orb.id)).body;
    await settled(h, m.id, "live");
    await h.call("POST", `/missions/${m.id}/close`, { part: 1 });
    await settled(h, m.id, "closed");
  }, budget(3, { callMs: 3000 }));
});

describe("what can go wrong at the venue", () => {
  test("the reply is lost: unknown, then asked, one fill, no second order (11 F01)", async () => {
    const { h, orb, dir } = await setupLocal();
    const m = (await start(h, orb, ["x:lost_reply-ok", "x:USDC"])).body;
    await settled(h, m.id, "live");
    const now = await mission(h, m.id);
    expect(now.actions.length).toBe(1);
    expect(now.position).toBe("10");
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:lost_reply-ok", "x:USDC"])]).toBe("10");
    checkInvariants(dir, orb.id);
  }, budget(1));

  test("the request is lost: asked, not found, failed, the mission keeps looking", async () => {
    const { h, orb, dir } = await setupLocal();
    const m = (await start(h, orb, ["x:lost_request-ok", "x:USDC"])).body;
    // missions.mdx:45 (rule 9) and context/reports/6.7c.md:26 (D4): a failed first entry keeps the mission in exploring.
    await until(async () => (await mission(h, m.id)).actions[0].state === "failed", 8000, "action failed");
    expect((await mission(h, m.id)).state).toBe("exploring");
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:lost_request-ok", "x:USDC"])]).toBeUndefined();
    expect((await start(h, orb, ["x:lost_request-ok", "x:USDC"])).status).toBe(201); // S5 is withdrawn: one coin may be held by several missions.
    checkInvariants(dir, orb.id);
  }, budget(1));

  test("a slow message, answered not found, then arrives: refused by the burned id", async () => {
    const { h, orb, dir } = await setupLocal();
    const m = (await start(h, orb, ["x:slow-ok", "x:USDC"])).body;
    // missions.mdx:45 (rule 9) and context/reports/6.7c.md:26 (D4): stays exploring after not_found.
    await until(async () => (await mission(h, m.id)).actions[0].state === "failed", 8000, "action failed");
    expect((await mission(h, m.id)).state).toBe("exploring");
    await Bun.sleep(900);
    expect(venue(dir, orb.id).executed[(await mission(h, m.id)).actions[0].id]).toBeUndefined();
    checkInvariants(dir, orb.id);
  }, budget(1));

  test("the venue rejects the entry: the mission keeps looking with no fills", async () => {
    const { h, orb, dir } = await setupLocal();
    const m = (await start(h, orb, ["x:reject-ok", "x:USDC"])).body;
    // missions.mdx:45 (rule 9) and context/reports/6.7c.md:26 (D4): a rejected first entry keeps the mission in exploring.
    expect(m.state).toBe("exploring");
    expect(m.position).toBe("0");
    checkInvariants(dir, orb.id);
  }, budget(0));

  test("close 10, the venue fills 5: stays closing, and closes the rest (11 F02)", async () => {
    const { h, orb, dir } = await setupLocal();
    const m = (await start(h, orb, ["x:ok-partial", "x:USDC"])).body;
    await h.call("POST", `/missions/${m.id}/close`, { part: 1 });
    await settled(h, m.id, "closed");
    const end = await mission(h, m.id);
    expect(end.actions.filter((a: any) => a.kind === "trade" && a.trade?.spot?.side === "sell").map((a: any) => a.filled)).toEqual(["5", "5"]);
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-partial", "x:USDC"])]).toBe("0");
    checkInvariants(dir, orb.id);
  }, budget(1));

  test("the venue rejects a close: the mission keeps trying until flat", async () => {
    const { h, orb, dir } = await setupLocal();
    const m = (await start(h, orb, ["x:ok-reject", "x:USDC"])).body;
    const after = (await h.call("POST", `/missions/${m.id}/close`, { part: 1 })).body;
    expect(after.state).toBe("closing");
    await settled(h, m.id, "closed");
    checkInvariants(dir, orb.id);
  }, budget(1));

  test("a reply with the wrong side isn't applied; asking gets the truth (failures.mdx)", async () => {
    const { h, orb, dir, sector } = await setupLocal();
    const m = (await start(h, orb, ["x:liar-ok", "x:USDC"])).body;
    await settled(h, m.id, "live");
    const journal = (await h.call("GET", `/sectors/${sector.id}/journal`)).body;
    expect(journal.some((e: any) => e.type === "fill.not_applied")).toBe(true);
    expect(journal.filter((e: any) => e.type === "fill").length).toBe(1);
    checkInvariants(dir, orb.id);
  }, budget(1));

  test("a reply about other assets isn't applied either; asking gets the truth", async () => {
    const { h, orb, dir, sector } = await setupLocal();
    const m = (await start(h, orb, ["x:wrong_assets-ok", "x:USDC"])).body;
    await settled(h, m.id, "live");
    const journal = (await h.call("GET", `/sectors/${sector.id}/journal`)).body;
    expect(journal.find((e: any) => e.type === "fill.not_applied")?.content.reason).toContain("the report names x:other / x:USDC");
    expect(journal.filter((e: any) => e.type === "fill").length).toBe(1);
    checkInvariants(dir, orb.id);
  }, budget(1));

  test("a thread that keeps reporting wrongly gets its orb a reduce kill after three times, and says so", async () => {
    const { h, orb, sector } = await setupLocal();
    const m = (await start(h, orb, ["x:always_liar-ok", "x:USDC"])).body;
    await until(async () => (await h.call("GET", `/sectors/${sector.id}/kills`)).body.some((x: any) => x.reason === "keeps_lying"), 8000, "a keeps_lying kill");
    const now = await mission(h, m.id);
    expect(now.position).toBe("0");
    expect(now.actions[0].state).toBe("unknown");
    expect((await start(h, orb, ["x:ok-ok", "x:USDC"])).status).toBe(409);
  }, budget(1));

  test("a report of more than was asked isn't applied", async () => {
    const { h, orb, dir } = await setupLocal();
    const m = (await start(h, orb, ["x:wrong_fill-ok", "x:USDC"])).body;
    await settled(h, m.id, "live");
    expect((await mission(h, m.id)).position).toBe("10");
    checkInvariants(dir, orb.id);
  }, budget(1));
});

describe("closing safely", () => {
  test("twenty closes at once never flip it short (11 F02)", async () => {
    const { h, orb, dir } = await setupLocal();
    const m = (await start(h, orb, ["x:ok-ok", "x:USDC"])).body;
    await Promise.all(Array.from({ length: 20 }, () => h.call("POST", `/missions/${m.id}/close`, { part: 1 })));
    await settled(h, m.id, "closed");
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-ok", "x:USDC"])]).toBe("0");
    checkInvariants(dir, orb.id);
  }, budget(1));

  test("a close with one still out only covers what's left", async () => {
    const { h, orb, dir } = await setupLocal({ SWEEP_MS: "100000" });
    const m = (await start(h, orb, ["x:ok-lost_reply", "x:USDC"])).body;
    await h.call("POST", `/missions/${m.id}/close`, { part: 1 });
    const again = (await h.call("POST", `/missions/${m.id}/close`, { part: 1 })).body;
    expect(again.closable).toBe("0");
    expect(again.actions.filter((a: any) => a.kind === "trade" && a.trade?.spot?.side === "sell").length).toBe(1);
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-lost_reply", "x:USDC"])]).toBe("0");
  }, budget(0));

  test("a close can't be more than is held, and a partial stays live", async () => {
    const { h, orb, dir } = await setupLocal();
    const m = (await start(h, orb, ["x:ok-ok", "x:USDC"])).body;
    // The route's contract is a fraction (screens rule 7); the door refuses
    // a part above 1 (laws/permutations, close-more-than). An oversized
    // absolute quantity is the bridge's path and is refused at the door
    // (close-part.test.ts).
    expect((await h.call("POST", `/missions/${m.id}/close`, { part: 1.1 })).status).toBe(409);
    const part = (await h.call("POST", `/missions/${m.id}/close`, { part: 0.4 })).body;
    expect([part.state, part.position]).toEqual(["live", "6"]);
    checkInvariants(dir, orb.id);
  }, budget(0));

  test("a resting stop is cancelled before closing, so both can't fire", async () => {
    const { h, orb, dir } = await setupLocal();
    const m = await started(h, orb, ["x:ok-ok", "x:USDC"]);
    const armed = (await h.call("POST", `/missions/${m.id}/stop`, { trigger_price: "0" })).body;
    expect(armed.actions.find((a: any) => a.kind === "trade" && a.trade?.spot?.type === "stop_loss").state).toBe("resting");
    await h.call("POST", `/missions/${m.id}/close`, { part: 1 });
    await settled(h, m.id, "closed");
    const end = await mission(h, m.id);
    expect(end.actions.map((a: any) => a.kind === "cancel" ? "cancel" : a.trade?.spot?.side === "buy" ? "open" : a.trade?.spot?.type === "stop_loss" ? "stop" : "close")).toEqual(["open", "stop", "cancel", "close"]);
    expect(end.actions.find((a: any) => a.kind === "trade" && a.trade?.spot?.type === "stop_loss").state).toBe("done");
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-ok", "x:USDC"])]).toBe("0");
    checkInvariants(dir, orb.id);
  }, budget(2));

  test("closing around a stop finishes in one request, without waiting for a sweep", async () => {
    const { h, orb, dir } = await setupLocal({ SWEEP_MS: "100000000", CALL_MS: "2000" });
    const m = await started(h, orb, ["x:ok-ok", "x:USDC"]);
    await h.call("POST", `/missions/${m.id}/stop`, { trigger_price: "0" });
    const closed = (await h.call("POST", `/missions/${m.id}/close`, { part: 1 })).body;
    expect(closed.state).toBe("closed");
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-ok", "x:USDC"])]).toBe("0");
    checkInvariants(dir, orb.id);
  }, budget(1, { callMs: 2000 }));

  test("a stop that fires at the venue lands as a fill, and the mission closes", async () => {
    const { h, orb, dir } = await setupLocal();
    const m = await started(h, orb, ["x:ok-ok", "x:USDC"]);
    await h.call("POST", `/missions/${m.id}/stop`, { trigger_price: "0.99" });
    await settled(h, m.id, "closed");
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-ok", "x:USDC"])]).toBe("0");
    checkInvariants(dir, orb.id);
  }, budget(2));

  test("no reduce or second stop around a resting stop", async () => {
    const { h, orb } = await setupLocal();
    const m = await started(h, orb, ["x:ok-ok", "x:USDC"]);
    await h.call("POST", `/missions/${m.id}/stop`, { trigger_price: "0" });
    expect((await h.call("POST", `/missions/${m.id}/close`, { part: 0.2 })).status).toBe(409);
    expect((await h.call("POST", `/missions/${m.id}/stop`, { trigger_price: "0" })).status).toBe(409);
  }, budget(1));
});

describe("policy and kills", () => {
  // A policy limit is in USD. fault-dex prices every asset at $1, so a unit is a dollar here, and an
  // entry is measured 1% high: 10 units is $10.10.
  const USD = (dollars: number) => ({ asset: "fiat:usd", amount: String(Math.round(dollars * 100) * 1_000_000) });
  test("two missions can't both spend the last of a limit, even with one unknown", async () => {
    const { h, orb, dir } = await setupLocal({ SWEEP_MS: "100000" });
    await h.call("PUT", `/orbs/${orb.id}/policy`, { max_position: USD(11) });
    const a = (await start(h, orb, ["x:lost_reply-ok", "x:USDC"], "10")).body;
    expect(a.actions[0].state).toBe("unknown");
    const b = await start(h, orb, ["x:ok-ok", "x:USDC"], "1");
    expect(b.status).toBe(409);
    expect(b.body.error).toContain("limit");
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-ok", "x:USDC"])]).toBeUndefined();
  }, budget(0));

  test("two in-flight spend buys can't pass the last of a position limit together (9.4c)", async () => {
    const { h, orb } = await setupLocal({ SWEEP_MS: "100000" });
    await h.call("PUT", `/orbs/${orb.id}/policy`, { max_position: USD(11) });
    const spend = () =>
      (h as any).w.startTrade({ spot: { assets: ["x:lost_reply-ok", "x:USDC"], side: "buy", type: "market", quote_qty: { amount: "10000000", asset: "paper:usdc", decimals: 6 } } });
    const a = (await spend()).body;
    expect(a.actions[0].state).toBe("unknown");
    const b = await spend();
    expect(b.status).toBe(409);
    expect(b.body.error).toContain("limit");
  }, budget(0));

  test("twenty at once against a limit: exposure never passes it", async () => {
    const { h, orb, dir } = await setupLocal();
    await h.call("PUT", `/orbs/${orb.id}/policy`, { max_position: USD(3.5) });
    await Promise.all(Array.from({ length: 20 }, (_, i) => start(h, orb, [`x:ok-ok${i}`, "x:USDC"], "1")));
    const held = Object.values(venue(dir, orb.id).positions as Record<string, string>).reduce((t, x) => t + BigInt(x), 0n);
    // Never past it. A USD limit prices every open position before the door's transaction, so one
    // that opened meanwhile can't be priced and refuses the rest: more say no, never more say yes.
    expect(held).toBeGreaterThan(0n);
    expect(held).toBeLessThanOrEqual(3n);
  }, budget(0));

  test("the policy says which pairs, and how much per trade", async () => {
    const { h, orb } = await setupLocal();
    await h.call("PUT", `/orbs/${orb.id}/policy`, { assets: [["x:ok-ok", "x:USDC"]], max_per_trade: USD(5.5) });
    expect((await start(h, orb, ["x:other", "x:USDC"], "1")).status).toBe(409);
    expect((await start(h, orb, ["x:ok-ok", "x:USDC"], "6")).status).toBe(409);
    expect((await start(h, orb, ["x:ok-ok", "x:USDC"], "5")).status).toBe(201);
  }, budget(0));

  test("a sector's limit on open missions", async () => {
    const { h, orb, sector } = await setupLocal();
    await h.call("PUT", `/sectors/${sector.id}/policy`, { max_open_missions: 1 });
    expect((await start(h, orb, ["x:ok-ok", "x:USDC"], "1")).status).toBe(201);
    expect((await start(h, orb, ["x:ok-other", "x:USDC"], "1")).status).toBe(409);
  }, budget(0));

  test("a reduce kill stops new missions, and closes still pass", async () => {
    const { h, orb, dir, sector } = await setupLocal();
    const m = (await start(h, orb, ["x:ok-ok", "x:USDC"])).body;
    const k = (await press(h, sector, { kind: "orb", id: orb.id }, "reduce", "I want to look")).body;
    expect((await start(h, orb, ["x:ok-b", "x:USDC"])).status).toBe(409);
    expect((await h.call("POST", `/missions/${m.id}/close`, { part: 1 })).body.state).toBe("closed");
    await h.call("POST", `/sectors/${sector.id}/lift`, { id: k.id });
    expect((await start(h, orb, ["x:ok-b", "x:USDC"])).status).toBe(201);
    checkInvariants(dir, orb.id);
  }, budget(0));

  test("two reasons: lifting one doesn't clear the other", async () => {
    const { h, orb, sector } = await setupLocal();
    const first = (await press(h, sector, { kind: "orb", id: orb.id }, "reduce", "one")).body;
    await press(h, sector, { kind: "orb", id: orb.id }, "reduce", "two");
    await h.call("POST", `/sectors/${sector.id}/lift`, { id: first.id });
    expect((await h.call("GET", `/sectors/${sector.id}/kills`)).body.length).toBe(1);
    expect((await start(h, orb, ["x:ok-ok", "x:USDC"])).status).toBe(409);
  }, budget(0));

  test("flatten closes everything, and nothing opens behind it", async () => {
    const { h, orb, dir, sector } = await setupLocal();
    const a = (await start(h, orb, ["x:ok-ok", "x:USDC"])).body;
    const b = (await start(h, orb, ["x:ok-two", "x:USDC"])).body;
    await press(h, sector, { kind: "sector", id: sector.id }, "flatten", "daily loss");
    await settled(h, a.id, "closed");
    await settled(h, b.id, "closed");
    expect((await start(h, orb, ["x:ok-three", "x:USDC"])).status).toBe(409);
    checkInvariants(dir, orb.id);
  }, budget(2));

  test("two missions on one coin both start, and neither is blocked", async () => {
    const { h, orb, sector } = await setupLocal();
    const first = await start(h, orb, ["x:ok-ok", "x:USDC"]);
    const second = await start(h, orb, ["x:ok-ok", "x:USDC"]);
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body.id).not.toBe(first.body.id);
    const types = (await h.call("GET", `/sectors/${sector.id}/journal`)).body.map((e: any) => e.type);
    expect(types).not.toContain("blocked");
  }, budget(0));

  test("fault 5: the same start twice at once makes one mission, and the repeat answers as not created", async () => {
    const { h, orb } = await setupLocal();
    const id = cmd();
    const [a, b] = await Promise.all([start(h, orb, ["x:ok-ok", "x:USDC"], "10", id), start(h, orb, ["x:ok-ok", "x:USDC"], "10", id)]);
    expect([a.status, b.status].sort()).toEqual([200, 201]);
    expect(a.body.id).toBe(b.body.id);
  }, budget(0));

  test("twenty starts on one pair at once: several missions, one coin", async () => {
    // Twenty trades contend for one thread's storage, so one can take longer than the usual 150 ms to answer.
    // Past its budget it would be asked about before the venue wrote it, and fail as never arrived.
    const { dir, h, orb } = await setupLocal({ CALL_MS: "3000" });
    const results = await Promise.all(Array.from({ length: 20 }, () => start(h, orb, ["x:ok-ok", "x:USDC"])));
    expect(results.filter((r) => r.status === 201).map((r) => r.body.id)).toHaveLength(20);
    // All twenty entries may sit in flight at once; the invariant that matters is the coin's total once they fill.
    await Promise.all(results.map((r) => settled(h, r.body.id, "live")));
    const missions = await Promise.all(results.map((r) => mission(h, r.body.id)));
    expect(missions.map((m) => m.state)).toEqual(expect.arrayContaining(["live"]));
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-ok", "x:USDC"])]).toBe("200");
  }, budget(1, { callMs: 3000 }));

  test("an orb that isn't connected can't act, and a thread with no trade kind can't", async () => {
    const { h, sector } = await setupLocal();
    const none = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Bare", network: "paper-net", starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }] })).body;
    await until(async () => (await h.call("GET", `/orbs/${none.id}`)).body.state === "connected");
    const r = await start(h, none, ["x:ok-ok", "x:USDC"]);
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("declares trade");
  }, budget(1));

  test("the journal can't be edited, and final states stay final, even by raw SQL", async () => {
    const { dir, h, orb } = await setupLocal();
    const m = (await start(h, orb, ["x:ok-ok", "x:USDC"])).body;
    await h.call("POST", `/missions/${m.id}/close`, { part: 1 });
    await h.kill();
    const db = new Database(join(dir, "agentix.db"));
    expect(() => db.run("UPDATE journal SET content = '{}'")).toThrow("append-only");
    expect(() => db.run("DELETE FROM journal")).toThrow("append-only");
    expect(() => db.run("UPDATE actions SET state = 'failed'")).toThrow("final");
    expect(() => db.run("UPDATE missions SET state = 'live'")).toThrow("closed");
    db.close();
  }, budget(0));

  test("money still depends on it: no detach or archive with a mission open", async () => {
    const { h, orb } = await setupLocal();
    const m = (await start(h, orb, ["x:ok-ok", "x:USDC"])).body;
    const dex = orb.threads.find((t: any) => t.name === "fault-dex");
    expect((await h.call("DELETE", `/orbs/${orb.id}/threads/${dex.id}`)).status).toBe(409);
    expect((await h.call("POST", `/orbs/${orb.id}/archive`)).status).toBe(409);
    await h.call("POST", `/missions/${m.id}/close`, { part: 1 });
    expect((await h.call("POST", `/orbs/${orb.id}/archive`)).status).toBe(200);
  }, budget(0));
});

describe("crashes", () => {
  const killAfter = async (h: Host, check: () => boolean) => {
    await until(async () => check(), 8000, "the moment to kill");
    await h.kill();
  };

  test("kill -9 with a reply lost: asked at boot, one fill, before the door opens", async () => {
    const { dir, threads, h, orb } = await setup({ SWEEP_MS: "100000", CALL_MS: "5000" });
    const pending = start(h, orb, ["x:lost_reply-ok", "x:USDC"]).catch(() => null);
    await killAfter(h, () => Object.keys(venue(dir, orb.id).executed ?? {}).length === 1);
    await pending;
    const b = await host(dir, threads);
    const m = (await b.call("GET", "/missions/1")).body;
    expect(m.state).toBe("live");
    expect(m.position).toBe("10000000000000000000");
    expect(m.actions.length).toBe(1);
    checkInvariants(dir, orb.id);
  }, budget(0, { boots: 1, callMs: 5000 }));

  test("kill -9 with a request lost: asked at boot, failed, the mission ends", async () => {
    const { dir, threads, h, orb } = await setup({ SWEEP_MS: "100000", CALL_MS: "5000" });
    const pending = start(h, orb, ["x:lost_request-ok", "x:USDC"]).catch(() => null);
    await killAfter(h, () => Object.keys(venue(dir, orb.id).used ?? {}).length === 1);
    await pending;
    const b = await host(dir, threads);
    const m = (await b.call("GET", "/missions/1")).body;
    expect(m.state).toBe("closed");
    expect(m.actions[0].state).toBe("failed");
    checkInvariants(dir, orb.id);
  }, budget(0, { boots: 1, callMs: 5000 }));

  test("a stop fires while the host is down: the next boot finds the fill", async () => {
    const { dir, threads, h, orb } = await setup({ SWEEP_MS: "100000" });
    await h.kill();
    const w0 = await tradingWorld({ dir });
    worlds.push(w0);
    const m = (await w0.start(["x:ok-ok", "x:USDC"], "10", undefined, orb.id)).body;
    worlds.splice(worlds.indexOf(w0), 1);
    await w0.kill();
    const b1 = await host(dir, threads, { SWEEP_MS: "100000" });
    await b1.call("POST", `/missions/${m.id}/stop`, { trigger_price: "0.99" });
    await b1.kill();
    const b = await host(dir, threads);
    const end = (await b.call("GET", `/missions/${m.id}`)).body;
    expect(end.state).toBe("closed");
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-ok", "x:USDC"])]).toBe("0");
    checkInvariants(dir, orb.id);
  }, budget(1, { boots: 1 }));

  test("a requested action found at boot is failed, and never sent", async () => {
    const { dir, threads, h, orb } = await setup({ SWEEP_MS: "100000" });
    await h.kill();
    const db = new Database(join(dir, "agentix.db"));
    db.run(`INSERT INTO missions (sector_id, started_by, state, command_id, command_hash, created_at)
            VALUES (1, 'user', 'exploring', 'x', 'x', 1)`);
    db.run(`INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at)
            VALUES ('act_never', 1, ${orb.id}, 1, ${orb.threads.find((t: any) => t.name === "fault-dex").id}, 'trade', '{"spot":{"assets":["x:ok-ok","x:USDC"],"side":"buy","qty":{"amount":"10","asset":"paper:eth","decimals":0},"type":"market"}}', 'act_never', 'requested', 'user', 1)`);
    db.close();
    const b = await host(dir, threads);
    const m = (await b.call("GET", "/missions/1")).body;
    expect(m.state).toBe("closed");
    expect(m.actions[0].state).toBe("failed");
    expect(venue(dir, orb.id).executed?.act_never).toBeUndefined();
  }, budget(0, { boots: 1 }));

  test("a mission that never tried its entry ends at boot and frees the pair", async () => {
    const { dir, threads, h, orb } = await setup({ SWEEP_MS: "100000" });
    await h.kill();
    const db = new Database(join(dir, "agentix.db"));
    db.run(`INSERT INTO missions (sector_id, started_by, state, command_id, command_hash, created_at)
            VALUES (1, 'user', 'exploring', 'y', 'y', 1)`);
    db.close();
    const b = await host(dir, threads);
    expect((await b.call("GET", "/missions/1")).body.state).toBe("closed");
    expect((await start(b, orb, ["x:ok-ok", "x:USDC"])).status).toBe(201);
  }, budget(0, { boots: 1 }));
});

describe("a thread that can't answer at boot", () => {
  // A release whose worker hangs on everything but saying what it speaks.
  const HUNG = `export default { async fetch(request) {
    const { id, method } = await request.json();
    if (method === "server/discover") return Response.json({ jsonrpc: "2.0", id, result: { supportedVersions: ["2026-07-28"] } });
    return new Promise(() => {});
  } };`;

  test("its orb is fenced, the door opens anyway, other orbs trade, and it recovers", async () => {
    const { dir, threads, h, orb, sector } = await setup({ SWEEP_MS: "100000", CALL_MS: "100" });
    const other = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Other", network: "fault-net", extensions: ["fault-dex"] })).body;
    await until(async () => (await h.call("GET", `/orbs/${other.id}`)).body.state === "connected");
    const stuck = (await start(h, orb, ["x:lost_reply-ok", "x:USDC"])).body;
    expect(stuck.actions[0].state).toBe("unknown");
    await h.kill();

    // Its release's bytes are swapped for a hung worker, as if the venue connection had died.
    const db = new Database(join(dir, "agentix.db"));
    const { release_hash } = db.query("SELECT release_hash FROM threads WHERE orb_id = ? AND name = 'fault-dex'").get(orb.id) as { release_hash: string };
    db.close();
    const stored = join(dir, "releases", release_hash, "logic/worker.js");
    const real = readFileSync(stored, "utf8");
    // Any change to the bytes refuses to run, which is itself "can't answer".
    await Bun.write(stored, HUNG);

    // Reboot locally on the same dir: recovery at boot asks about the stuck action, the thread
    // can't answer, and the orb is fenced with unresolved_at_boot.
    const w1 = await tradingWorld({ dir, env: { SWEEP_MS: "60", CALL_MS: "100" } });
    worlds.push(w1);
    const b = { call: w1.call, kill: w1.kill, w: w1 } as any;
    const kills = (await b.call("GET", `/sectors/${sector.id}/kills`)).body;
    expect(kills.map((x: any) => x.reason)).toContain("unresolved_at_boot");
    expect((await b.call("POST", `/missions/${stuck.id}/close`, { part: 1 })).status).toBe(409);
    // The door refuses new starts on the fenced orb. (Deployments' explorations admit nothing at
    // creation, so this route goes through startMission directly.)
    expect((await start(b, orb, ["x:ok-x", "x:USDC"])).status).toBe(409);
    expect(stuck.id).toBeGreaterThan(0);
    await Bun.write(stored, real);
    // With the bytes back, the live sweep asks about the stuck action and lifts the freeze; the
    // stuck trade goes live. (No reboot here: this is the recovery path, not a reopening.)
    await until(async () => !(await b.call("GET", `/sectors/${sector.id}/kills`)).body.some((x: any) => x.reason === "unresolved_at_boot"), 8000, "the freeze to lift");
    expect((await b.call("GET", `/missions/${stuck.id}`)).body.state).toBe("live");
    checkInvariants(dir, orb.id);
  }, budget(2, { boots: 1, callMs: 100 }));

  test("you can write off an unknown, on the record; only an unknown", async () => {
    const { h, orb, sector } = await setupLocal({ SWEEP_MS: "100000" });
    const m = (await start(h, orb, ["x:lost_request-ok", "x:USDC"])).body;
    const id = m.actions[0].id;
    expect(m.actions[0].state).toBe("unknown");
    const done = (await h.call("POST", `/actions/${id}/write_off`, { note: "that venue is gone" })).body;
    expect(done.state).toBe("failed");
    // missions.mdx:45 (rule 9) and context/reports/6.7c.md:26 (D4): writing off an unknown entry keeps the mission in exploring.
    expect((await mission(h, m.id)).state).toBe("exploring");
    expect((await h.call("POST", `/actions/${id}/write_off`, { note: "again" })).status).toBe(409);
    const journal = (await h.call("GET", `/sectors/${sector.id}/journal`)).body;
    expect(journal.find((e: any) => e.type === "action.written_off").by.kind).toBe("user");
  }, budget(0));
});

describe("the fuzzer", () => {
  const FAULTS = ["ok", "partial", "reject", "lost_reply", "lost_request", "slow", "liar", "wrong_fill"];
  function rng(seed: number) {
    let s = seed >>> 0;
    return (n: number) => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s % n;
    };
  }

  // Random commands, faults and kills, then everything is asked to finish. Every property is
  // checked after every crash, and against the venue's book at the end.
  // Its waits: setup (23 s), a host booted again after each kill (up to 15 s, a handful per seed), and a settle of up to
  // 25 s per mission at the end. Quiet runs took 4 to 12 s; 90 s leaves room for a loaded machine.
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    test(`seed ${seed}`, async () => {
      const r = rng(seed * 7919);
      const { dir, orb, sector, h: first } = await setupLocal();
      let h = first;
      const missions: number[] = [];
      for (let step = 0; step < 40; step++) {
        const roll = r(100);
        try {
          if (roll < 40) {
            const assets = [`x:${FAULTS[r(FAULTS.length)]}-${FAULTS[r(FAULTS.length)]}`, `x:U${r(4)}`];
            const res = await start(h, orb, assets, String(2 + r(8)));
            if (res.status === 201) missions.push(res.body.id);
          } else if (roll < 65 && missions.length) {
            const id = missions[r(missions.length)]!;
            await h.call("POST", `/missions/${id}/close`, r(3) === 0 ? { part: 0.1 } : { part: 1 });
          } else if (roll < 80 && missions.length) {
            await h.call("POST", `/missions/${missions[r(missions.length)]!}/stop`, { trigger_price: r(2) ? "0" : "1" });
          } else if (roll < 88) {
            await Bun.sleep(r(150));
          } else if (roll < 94) {
            await h.kill();
            checkInvariants(dir, orb.id);
            const w2 = await tradingWorld({ dir });
            worlds.push(w2);
            h = { call: w2.call, kill: w2.kill, w: w2 } as any;
            checkInvariants(dir, orb.id);
          } else {
            await press(h, sector, { kind: "orb", id: orb.id }, "reduce", "fuzz");
            const kills = (await h.call("GET", `/sectors/${sector.id}/kills`)).body;
            for (const x of kills) await h.call("POST", `/sectors/${sector.id}/lift`, { id: x.id });
          }
        } catch (error) {
          if (/S\d+:/.test(String(error))) throw error;
        }
        checkInvariants(dir, orb.id);
      }

      // Everything must be able to finish.
      for (const id of missions) await h.call("POST", `/missions/${id}/close`, { part: 1 });
      for (const id of missions) await settled(h, id, "closed", 25_000);
      const { actions } = checkInvariants(dir, orb.id);
      expect(actions.every((a) => ["done", "failed"].includes(a.state))).toBe(true);
      for (const held of Object.values(venue(dir, orb.id).positions as Record<string, string>)) expect(held).toBe("0");
    }, 90_000);
  }
});

// The permutations page's "an entry still out, in what's committed": its size less what has
// filled, never its whole size twice and never nothing (build plan 0.5).
describe("what's committed on an orb", () => {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const now = Date.now();
  // The migrations make the one user.
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
  db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
  db.run("INSERT INTO thread_registry (id, hash, name, version, manifest, state, found_at) VALUES (1, 'h', 'fault-dex', '1.0.0', '{}', 'installed', ?)", [now]);
  db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (1, 1, 'h', 'fault-dex', 'extension', 'attached', ?)", [now]);
  const mission = (id: number, assets: readonly string[]) =>
    db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (?, 1, 'user', 'live', ?, 'x', ?)", [id, `c-m${id}`, now]);
  const entry = (id: string, missionId: number, amount: string, state: string, asset = "paper:eth") =>
    db.run(
      "INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, 1, ?, 1, 'trade', ?, ?, ?, 'user', ?)",
      [id, missionId, JSON.stringify({ spot: { assets: ["x:A", "x:B"], side: "buy", qty: { amount, asset, decimals: 0 }, type: "market" } }), id, state, now]
    );
  // A fill goes into the journal and the books together, as the door's record of it does.
  const fill = (actionId: string, missionId: number, amount: string, asset = "paper:eth") => {
    const qty = { amount, asset, decimals: 0 };
    const seq = append(db, { sector_id: 1, mission_id: missionId, type: "fill", by: { kind: "door" }, cause: actionId, content: { action_id: actionId, mission_id: missionId, assets: ["x:A", "x:B"], trade: { spot: { assets: ["x:A", "x:B"], side: "buy", qty, type: "market" } }, qty, price: "100", simulated: true } });
    post(db, { sectorId: 1, orbId: 1, seq, entry: `fill:${actionId}:${seq}`, legs: fillLegs({ missionId, opens: true, qty }) });
  };

  test("an entry still resting counts what it could still add: its size less what has filled", () => {
    mission(1, ["x:a", "x:USDC"]);
    entry("act_resting", 1, "10", "resting");
    fill("act_resting", 1, "4");
    // 4 held, and 6 more could still fill.
    expect(committedOn(db, 1, "paper:eth")).toBe(10n);
  });

  test("a finished entry counts only what it holds, and another asset never adds in", () => {
    mission(2, ["x:b", "x:USDC"]);
    entry("act_done", 2, "10", "done");
    fill("act_done", 2, "3");
    mission(3, ["x:c", "x:USDC"]);
    entry("act_other", 3, "50", "resting", "paper:btc");
    // 10 from the resting entry above, 3 held here; the btc entry is in another asset.
    expect(committedOn(db, 1, "paper:eth")).toBe(13n);
    expect(committedOn(db, 1, "paper:btc")).toBe(50n);
  });

  test("two in-flight spend buys commit their spend in the quote, never the base", () => {
    const fresh = new Database(":memory:", { strict: true });
    migrate(fresh);
    const t0 = Date.now();
    fresh.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-sx', 'Desk', 'paper', 'active', ?)", [t0]);
    fresh.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-ox', 'paper-net', 'Main', 'connected', ?)", [t0]);
    fresh.run("INSERT INTO thread_registry (id, hash, name, version, manifest, state, found_at) VALUES (1, 'h', 'fault-dex', '1.0.0', '{}', 'installed', ?)", [t0]);
    fresh.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (1, 1, 'h', 'fault-dex', 'extension', 'attached', ?)", [t0]);
    fresh.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 'user', 'live', 'c-mx', 'x', ?)", [t0]); // a mission's orb is on its trades (0039)
    for (const [id, state] of [["sp_a", "resting"], ["sp_b", "sent"]] as const)
      fresh.run(
        "INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, 1, 1, 1, 'trade', ?, ?, ?, 'user', ?)",
        [id, JSON.stringify({ spot: { assets: ["x:A", "x:B"], side: "buy", type: "market", quote_qty: { amount: "100", asset: "paper:usdc", decimals: 6 }, base: { asset: "paper:eth", decimals: 0 } } }), id, state, t0]
      );
    expect(committedOn(fresh, 1, "paper:usdc")).toBe(200n);
    expect(committedOn(fresh, 1, "paper:eth")).toBe(0n);
  });

  test("a partially filled spend commits its held base and the spend that hasn't filled yet (9.4c review)", () => {
    const fresh = new Database(":memory:", { strict: true });
    migrate(fresh);
    const t0 = Date.now();
    fresh.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-sp', 'Desk', 'paper', 'active', ?)", [t0]);
    fresh.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-op', 'paper-net', 'Main', 'connected', ?)", [t0]);
    fresh.run("INSERT INTO thread_registry (id, hash, name, version, manifest, state, found_at) VALUES (1, 'h', 'fault-dex', '1.0.0', '{}', 'installed', ?)", [t0]);
    fresh.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (1, 1, 'h', 'fault-dex', 'extension', 'attached', ?)", [t0]);
    fresh.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 'user', 'live', 'c-mp', 'x', ?)", [t0]); // a mission's orb is on its trades (0039)
    const trade = JSON.stringify({ spot: { assets: ["x:A", "x:B"], side: "buy", type: "market", quote_qty: { amount: "100", asset: "paper:usdc", decimals: 6 }, base: { asset: "paper:eth", decimals: 0 } } });
    fresh.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('sp_p', 1, 1, 1, 1, 'trade', ?, 'sp_p', 'resting', 'user', ?)", [trade, t0]);
    const qty = { amount: "50", asset: "paper:eth", decimals: 0 };
    const spend = JSON.parse(trade);
    const seq = append(fresh, { sector_id: 1, mission_id: 1, type: "fill", by: { kind: "door" }, cause: "sp_p", content: { action_id: "sp_p", mission_id: 1, assets: ["x:A", "x:B"], trade: spend, qty, price: "100", simulated: true, moved: [{ ...qty }, { amount: "-30", asset: "paper:usdc", decimals: 6 }], fee: { amount: "10", asset: "paper:usdc", decimals: 6 } } });
    post(fresh, { sectorId: 1, orbId: 1, seq, entry: `fill:sp_p:${seq}`, legs: fillLegs({ missionId: 1, opens: true, qty }) });
    // The fill spent 30 of the quote, less the 10 quote fee: 20 sits under the spend. Spend left = 80.
    expect(committedOn(fresh, 1, "paper:usdc")).toBe(80n);
    // And the 50 of base it already got is still counted, whole.
    expect(committedOn(fresh, 1, "paper:eth")).toBe(50n);
  });

  test("a fill's worth at a price: exact integer math, never negative exponents, ceiling only when dividing", () => {
    // 100 units at 100, quote has 6 decimals: 10000 whole quote = 10^10 units.
    expect(quoteOfPrice({ amount: "100", asset: "paper:eth", decimals: 0 }, "100", 6)).toBe(10000n * 10n ** 6n);
    // 1 unit at 100.5, quote 6 decimals: 100.5 quote = 100500000 units, ceiling.
    expect(quoteOfPrice({ amount: "1", asset: "paper:eth", decimals: 0 }, "100.5", 6)).toBe(100500000n);
    // Fine price against coarse quote decimals multiplies out (no negative exponent).
    expect(quoteOfPrice({ amount: "1000000", asset: "paper:eth", decimals: 2 }, "0.005", 2)).toBe(5000n);
  });
});

describe("6.8a: the door counts trades", () => {
  const USER = { kind: "user" } as const;
  const FAULT_DEX = JSON.parse(readFileSync(join(import.meta.dir, "../fixtures/fault-threads/fault-dex/agx.json"), "utf8")) as any;
  function world(manifest = FAULT_DEX, sectorMode = "paper") {
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', ?, 'active', ?)", [sectorMode, now]);
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper-net', 'Main', 'connected', ?)", [now]);
    db.run("INSERT INTO thread_registry (id, hash, name, version, manifest, state, found_at) VALUES (1, 'h', 'fault-dex', '1.0.0', ?, 'installed', ?)", [JSON.stringify(manifest), now]);
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (1, 1, 'h', 'fault-dex', 'extension', 'attached', ?)", [now]);
    const net = { ...FAULT_DEX, name: "paper-net", capabilities: {} };
    db.run("INSERT INTO thread_registry (id, hash, name, version, manifest, state, found_at) VALUES (2, 'h-net', 'paper-net', '1.0.0', ?, 'installed', ?)", [JSON.stringify(net), now]);
    db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (2, 1, 'h-net', 'paper-net', 'network', 'attached', ?)", [now]);
    return db;
  }
  const now = Date.now();
  const ASSETS = ["paper:eth", "paper:usdc"] as const;
  const tradeJson = (side: "buy" | "sell", amount: string, type = "market") => JSON.stringify({ spot: { assets: [...ASSETS], side, qty: { amount, asset: "paper:eth", decimals: 0 }, type } });
  function mission(db: Database, id = 1, state = "live") {
    db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (?, 1, 'user', ?, ?, 'x', ?)", [id, state, `c-68a-${id}`, now]);
  }
  function entry(db: Database, id: string, missionId: number, amount: string, state = "done", side: "buy" | "sell" = "buy", tradeId?: string) {
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, 1, ?, 1, 'trade', ?, ?, ?, 'user', ?)", [id, missionId, tradeJson(side, amount), tradeId ?? id, state, now]);
  }
  function fill(db: Database, actionId: string, missionId: number, amount: string, side: "buy" | "sell" = "buy") {
    const qty = { amount, asset: "paper:eth", decimals: 0 };
    const seq = append(db, { sector_id: 1, mission_id: missionId, type: "fill", by: { kind: "door" }, cause: actionId, content: { action_id: actionId, mission_id: missionId, assets: [...ASSETS], trade: JSON.parse(tradeJson(side, amount)), qty, price: "100", simulated: true } });
    post(db, { sectorId: 1, orbId: 1, seq, entry: `fill:${actionId}:${seq}`, legs: fillLegs({ missionId, opens: side === "buy", qty }) });
  }
  function refusalOf(fn: () => unknown): Refused {
    try { fn(); } catch (error) { if (error instanceof Refused) return error; throw error; }
    throw new Error("expected a Refused, got none");
  }

  test("1 held and 0.6 in flight, a close of the whole coin sends 0.4", () => {
    const db = world();
    mission(db);
    entry(db, "t-entry", 1, "10");
    fill(db, "t-entry", 1, "10");
    entry(db, "t-close", 1, "6", "sent", "sell", "t-entry");
    const sent = admitClose(db, 1, USER);
    expect(sent).toHaveLength(1);
    expect((sent![0]!.trade as any).spot.qty.amount).toBe("4");
    expect(sent![0]!.trade_id).toBe("t-entry");
  });

  test("FIFO: 0.4 then 0.6, a sell of 0.5 sends 0.4 and 0.1 against the older and newer trades", () => {
    const db = world();
    mission(db);
    entry(db, "t-old", 1, "4");
    fill(db, "t-old", 1, "4");
    entry(db, "t-new", 1, "6");
    fill(db, "t-new", 1, "6");
    const sent = admitClose(db, 1, USER, 5n);
    expect(sent!.map((a) => [a.trade_id, (a.trade as any).spot.qty.amount])).toEqual([["t-old", "4"], ["t-new", "1"]]);
  });

  test("the pair hold refuses the next buy on the coin while a buy is unknown, and still sells", () => {
    const db = world();
    mission(db);
    entry(db, "t-live", 1, "1");
    fill(db, "t-live", 1, "1");
    entry(db, "t-unknown", 1, "1", "unknown");
    const buy = readTrade({ spot: { assets: [...ASSETS], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 }, type: "market" } });
    const refusal = refusalOf(() => admitEntry(db, 1, 1, buy, USER));
    expect(refusal.step).toBe("mission");
    expect(refusal.message).toContain("an open on");
    db.run("UPDATE actions SET state = 'failed' WHERE id = 't-unknown'");
    const second = admitEntry(db, 1, 1, buy, USER);
    expect(second.trade_id).toBe(second.id);
    const sold = admitClose(db, 1, USER, undefined, undefined, "t-live");
    expect(sold).toHaveLength(1);
  });

  test("a second buy in a live mission is a second trade", () => {
    const db = world();
    mission(db);
    const first = admitEntry(db, 1, 1, readTrade({ spot: { assets: [...ASSETS], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 }, type: "market" } }), USER);
    expect(first.trade_id).toBe(first.id);
    fill(db, first.id, 1, "1");
    const second = admitEntry(db, 1, 1, readTrade({ spot: { assets: [...ASSETS], side: "buy", qty: { amount: "2", asset: "paper:eth", decimals: 0 }, type: "market" } }), USER);
    expect(second.trade_id).toBe(second.id);
    expect(second.trade_id).not.toBe(first.trade_id);
  });

  test("two missions on one coin both start", () => {
    const db = world();
    mission(db, 1);
    mission(db, 2);
    expect(() => checkStart(db, { orb_id: 1, assets: [...ASSETS], mode: "spot" })).not.toThrow();
  });

  test("two stops of 0.7 on 1 held refuse the second; the remaining 0.3 is admitted", () => {
    const db = world();
    mission(db);
    entry(db, "t-entry", 1, "10");
    fill(db, "t-entry", 1, "10");
    const instrument = Instrument.parse({ assets: [...ASSETS], display: "ETH/USDC", kind: "spot", base: "paper:eth", quote: "paper:usdc", quote_decimals: 6, settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth", qty_decimals: 18, contract_size: "1", contract_asset: "paper:eth", lot_step: "0.1", min_qty: "0.1", tick_size: "0.01" });
    const first = admitStop(db, 1, "1", USER, instrument, 7n);
    expect((first.trade as any).spot.qty.amount).toBe("7");
    expect(refusalOf(() => admitStop(db, 1, "1", USER, instrument, 7n)).step).toBe("policy");
    const rest = admitStop(db, 1, "1", USER, instrument, 3n);
    expect((rest.trade as any).spot.qty.amount).toBe("3");
  });

  test("a limit passes a thread that declares it, and paper simulates it (9.4b); an attachment needs brackets", () => {
    const listed = JSON.parse(JSON.stringify(FAULT_DEX));
    listed.capabilities.trade.spot.order_types = ["market", "limit", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit", "oco"];
    listed.capabilities.trade.spot.brackets = true;
    const live = world(listed, "live");
    const threadId = (live.query("SELECT id FROM threads").get() as { id: number }).id;
    expect(() => requireDeclared(live, threadId, { mode: "spot", type: "limit" })).not.toThrow();
    const paper = world(listed, "paper");
    expect(() => requireDeclared(paper, threadId, { mode: "spot", type: "limit" })).not.toThrow();
    listed.capabilities.trade.spot.brackets = false;
    const noBrackets = world(listed, "live");
    expect(refusalOf(() => requireDeclared(noBrackets, threadId, { mode: "spot", type: "market", brackets: true })).step).toBe("kind");
  });

  // threads/paper-venue.mdx (the door checks both declarations) and laws/door.mdx rule 4: at the door, at run time,
  // apart from any check made when it was deployed: an order paper can't simulate, or one the thread doesn't declare,
  // is refused by name before anything is minted or sent.
  test("at the door: an order paper can't simulate, and one the thread doesn't declare, are refused by name", () => {
    const listed = JSON.parse(JSON.stringify(FAULT_DEX));
    listed.capabilities.trade.spot.order_types = ["market", "limit", "stop_loss", "stop_loss_limit", "oco"];
    const paper = world(listed, "paper");
    const threadId = (paper.query("SELECT id FROM threads").get() as { id: number }).id;
    for (const type of ["stop_loss_limit", "oco"] as const) {
      const refused = refusalOf(() => requireDeclared(paper, threadId, { mode: "spot", type }));
      expect([refused.step, refused.message]).toEqual(["kind", `paper doesn't simulate ${type} orders`]);
    }
    const marketOnly = JSON.parse(JSON.stringify(FAULT_DEX));
    marketOnly.capabilities.trade.spot.order_types = ["market"];
    const live = world(marketOnly, "live");
    const liveThread = (live.query("SELECT id, name FROM threads").get() as { id: number; name: string });
    const stop = refusalOf(() => requireDeclared(live, liveThread.id, { mode: "spot", type: "stop_loss" }));
    expect([stop.step, stop.message]).toEqual(["kind", `${liveThread.name} doesn't declare stop_loss orders`]);
    expect((live.query("SELECT COUNT(*) AS n FROM actions").get() as { n: number }).n).toBe(0);
  });

  test("a trigger off the tick is refused naming the tick, and 2400.01 goes through unchanged", () => {
    const db = world();
    mission(db);
    entry(db, "t-entry", 1, "10");
    fill(db, "t-entry", 1, "10");
    const instrument = Instrument.parse({ assets: [...ASSETS], display: "ETH/USDC", kind: "spot", base: "paper:eth", quote: "paper:usdc", quote_decimals: 6, settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth", qty_decimals: 18, contract_size: "1", contract_asset: "paper:eth", lot_step: "0.01", min_qty: "0.01", tick_size: "0.01" });
    const refusal = refusalOf(() => admitStop(db, 1, "2400.004", USER, instrument));
    expect(refusal.step).toBe("instrument");
    expect(refusal.message).toContain("0.01");
    const ok = admitStop(db, 1, "2400.01", USER, instrument);
    expect((ok.trade as any).spot.trigger_price).toBe("2400.01");
  });

  test("a resting stop the venue rejects ends failed; a cancel ends done", () => {
    const db = world();
    mission(db);
    entry(db, "t-entry", 1, "10");
    fill(db, "t-entry", 1, "10");
    const stop = admitStop(db, 1, "1", USER);
    db.run("UPDATE actions SET state = 'resting' WHERE id = ?", [stop.id]);
    const trading = createTrading({ db: () => db, sandboxes: {} as any, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
    trading.reported(1, { action_id: stop.id, state: "rejected", reason: "the venue says no" });
    const stop2 = admitStop(db, 1, "1", USER);
    db.run("UPDATE actions SET state = 'resting' WHERE id = ?", [stop2.id]);
    const cancels = admitClose(db, 1, USER);
    db.run("UPDATE actions SET state = 'sent' WHERE id = ?", [cancels![0]!.id]);
    trading.reported(1, { action_id: cancels![0]!.id, state: "cancelled" });
    expect((db.query("SELECT state FROM actions WHERE id = ?").get(stop.id) as { state: string }).state).toBe("failed");
    expect((db.query("SELECT state FROM actions WHERE id = ?").get(cancels![0]!.id) as { state: string }).state).toBe("done");
  });

  test("fault 4: a resting stop the venue rejects moves resting → failed, a move the machine allows", () => {
    const db = world();
    mission(db);
    entry(db, "t-entry", 1, "10");
    fill(db, "t-entry", 1, "10");
    const stop = admitStop(db, 1, "1", USER);
    db.run("UPDATE actions SET state = 'resting' WHERE id = ?", [stop.id]);
    const trading = createTrading({ db: () => db, sandboxes: {} as any, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
    expect(() => trading.reported(1, { action_id: stop.id, state: "rejected", reason: "the venue says no" })).not.toThrow();
    expect((db.query("SELECT state FROM actions WHERE id = ?").get(stop.id) as { state: string }).state).toBe("failed");
  });

  test("an unsolicited fill for a coin two missions hold is journaled at orb scope, naming both", () => {
    const db = world();
    mission(db, 1);
    mission(db, 2);
    entry(db, "m1-entry", 1, "1");
    fill(db, "m1-entry", 1, "1");
    entry(db, "m2-entry", 2, "1");
    fill(db, "m2-entry", 2, "1");
    const trading = createTrading({ db: () => db, sandboxes: {} as any, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
    trading.reported(1, { action_id: "no-such-action", state: "filled", side: "sell", filled: { amount: "1", asset: "paper:eth", decimals: 0 }, price: "100", at: now });
    const row = db.query("SELECT mission_id, content FROM journal WHERE type = 'fill.not_applied'").get() as { mission_id: number | null; content: string };
    expect(row.mission_id).toBeNull();
    expect(JSON.parse(row.content).reason).toContain("missions 1, 2");
    expect(JSON.parse(row.content).reason).toContain("not assigned");
  });
  test("a stop names its trade, so a stop on SOL is sized against SOL", () => {
    const db = world();
    mission(db);
    entry(db, "t-eth", 1, "10");
    fill(db, "t-eth", 1, "10");
    const sol = { amount: "7", asset: "paper:sol", decimals: 0 };
    const solTrade = { spot: { assets: ["paper:sol", "paper:usdc"], side: "buy", qty: sol, type: "market" } };
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('t-sol', 1, 1, 1, 1, 'trade', ?, 't-sol', 'done', 'user', ?)", [JSON.stringify(solTrade), now]);
    const seq = append(db, { sector_id: 1, mission_id: 1, type: "fill", by: { kind: "door" }, cause: "t-sol", content: { action_id: "t-sol", mission_id: 1, assets: ["paper:sol", "paper:usdc"], trade: solTrade, qty: sol, price: "100", simulated: true } });
    post(db, { sectorId: 1, orbId: 1, seq, entry: `fill:t-sol:${seq}`, legs: fillLegs({ missionId: 1, opens: true, qty: sol, moved: [sol] }) });
    const stop = admitStop(db, 1, "1", USER, null, undefined, "t-sol");
    expect(stop.trade_id).toBe("t-sol");
    expect((stop.trade as any).spot.qty.amount).toBe("7");
    const refusal = refusalOf(() => admitStop(db, 1, "1", USER));
    expect(refusal.step).toBe("mission");
    expect(refusal.message).toContain("names no trade");
  });

  test("a stop naming a trade on another coin than its coin is refused", () => {
    const db = world();
    mission(db);
    entry(db, "t-eth", 1, "10");
    fill(db, "t-eth", 1, "10");
    const sol = { amount: "7", asset: "paper:sol", decimals: 0 };
    const solTrade = { spot: { assets: ["paper:sol", "paper:usdc"], side: "buy", qty: sol, type: "market" } };
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('t-sol', 1, 1, 1, 1, 'trade', ?, 't-sol', 'done', 'user', ?)", [JSON.stringify(solTrade), now]);
    const seq = append(db, { sector_id: 1, mission_id: 1, type: "fill", by: { kind: "door" }, cause: "t-sol", content: { action_id: "t-sol", mission_id: 1, assets: ["paper:sol", "paper:usdc"], trade: solTrade, qty: sol, price: "100", simulated: true } });
    post(db, { sectorId: 1, orbId: 1, seq, entry: `fill:t-sol:${seq}`, legs: fillLegs({ missionId: 1, opens: true, qty: sol, moved: [sol] }) });
    const refusal = refusalOf(() => admitStop(db, 1, "1", USER, null, undefined, "t-sol", undefined, ["paper:eth", "paper:usdc"] as any));
    expect(refusal.step).toBe("mission");
    expect(refusal.message).toContain("not a trade of mission");
    const ok = admitStop(db, 1, "1", USER, null, undefined, "t-sol", undefined, ["paper:sol", "paper:usdc"] as any);
    expect(ok.trade_id).toBe("t-sol");
  });

  test("a stop larger than any one trade is refused, naming the largest", () => {
    const db = world();
    mission(db);
    entry(db, "t-a", 1, "6");
    fill(db, "t-a", 1, "6");
    entry(db, "t-b", 1, "6");
    fill(db, "t-b", 1, "6");
    const refusal = refusalOf(() => admitStop(db, 1, "1", USER, null, 7n));
    expect(refusal.step).toBe("policy");
    expect(refusal.message).toContain("no single trade holds 7; the largest holds 6");
  });

  test("closing walks every coin in the mission", () => {
    const db = world();
    mission(db);
    entry(db, "t-eth", 1, "10");
    fill(db, "t-eth", 1, "10");
    const sol = { amount: "7", asset: "paper:sol", decimals: 0 };
    const solTrade = { spot: { assets: ["paper:sol", "paper:usdc"], side: "buy", qty: sol, type: "market" } };
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('t-sol', 1, 1, 1, 1, 'trade', ?, 't-sol', 'done', 'user', ?)", [JSON.stringify(solTrade), now]);
    const seq = append(db, { sector_id: 1, mission_id: 1, type: "fill", by: { kind: "door" }, cause: "t-sol", content: { action_id: "t-sol", mission_id: 1, assets: ["paper:sol", "paper:usdc"], trade: solTrade, qty: sol, price: "100", simulated: true } });
    post(db, { sectorId: 1, orbId: 1, seq, entry: `fill:t-sol:${seq}`, legs: fillLegs({ missionId: 1, opens: true, qty: sol, moved: [sol] }) });
    const closes = admitClose(db, 1, USER);
    expect(closes!.map((a) => [a.trade_id, (a.trade as any).spot.qty.amount])).toEqual([["t-eth", "10"], ["t-sol", "7"]]);
    const trading = createTrading({ db: () => db, sandboxes: {} as any, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
    for (const close of closes!) { db.run("UPDATE actions SET state = 'sent' WHERE id = ?", [close.id]); trading.reported(1, { action_id: close.id, state: "filled", side: "sell", filled: (close.trade as any).spot.qty, price: "100" }); }
    expect((db.query("SELECT state FROM missions WHERE id = 1").get() as { state: string }).state).toBe("closed");
  });

  test("a branch close sells everything each of its trades holds", () => {
    const db = world();
    mission(db);
    entry(db, "t-old", 1, "4");
    fill(db, "t-old", 1, "4");
    entry(db, "t-new", 1, "6");
    fill(db, "t-new", 1, "6");
    const closes = admitBranchClose(db, 1, USER, ["t-old", "t-new"]);
    expect(closes.map((a) => [a.trade_id, (a.trade as any).spot.qty.amount])).toEqual([["t-old", "4"], ["t-new", "6"]]);
  });

  test("an unsolicited 0.4 sell takes a close of 1 to 0.6", () => {
    const db = world();
    mission(db);
    entry(db, "t-entry", 1, "10");
    fill(db, "t-entry", 1, "10");
    const trading = createTrading({ db: () => db, sandboxes: {} as any, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
    trading.reported(1, { action_id: "no-such-action", state: "filled", side: "sell", filled: { amount: "4", asset: "paper:eth", decimals: 0 }, price: "100", at: now });
    const closes = admitClose(db, 1, USER);
    expect(closes).toHaveLength(1);
    expect((closes![0]!.trade as any).spot.qty.amount).toBe("6");
  });

  function spendEntry(db: Database, id: string, missionId: number, spendAmount: string) {
    db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, 1, ?, 1, 'trade', ?, ?, 'resting', 'user', ?)",
      [id, missionId, JSON.stringify({ spot: { assets: [...ASSETS], side: "buy", type: "market", quote_qty: { amount: spendAmount, asset: "paper:usdc", decimals: 6 }, base: { asset: "paper:eth", decimals: 0 } } }), id, now]);
  }

  // 9.4c R1: a quote fee is never subtracted from a price-derived notional; the notional alone decides.
  test("a no-moved fill whose notional is one past the spend mismatches even with a quote fee in the report", () => {
    const db = world();
    mission(db);
    spendEntry(db, "spend_notional", 1, "100000000"); // 100 usdc of spend
    const trading = createTrading({ db: () => db, sandboxes: {} as any, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
    // 100 units at 1.00000001: notional 100.000001 usdc = spend + 1. The 0.5 usdc fee would hide the over-spend if taken out of the price.
    trading.reported(1, { action_id: "spend_notional", state: "filled", side: "buy", filled: { amount: "100", asset: "paper:eth", decimals: 0 }, price: "1.00000001", fee: { amount: "500000", asset: "paper:usdc", decimals: 6 }, at: now });
    const row = db.query("SELECT content FROM journal WHERE type = 'fill.not_applied' AND cause = 'spend_notional'").get() as { content: string } | undefined;
    expect(row).toBeDefined();
    expect(JSON.parse(row!.content).reason).toContain("the fill spends 100000001");
  });

  test("a no-moved fill whose notional is under its quote fee is still accepted: the fee never shrinks the price measure", () => {
    const db = world();
    mission(db);
    spendEntry(db, "spend_small", 1, "100000000");
    const trading = createTrading({ db: () => db, sandboxes: {} as any, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
    // 1 unit at 0.5: notional 0.5 usdc, fee 1 usdc. The fee subtracted from the price would drive the measure under zero.
    trading.reported(1, { action_id: "spend_small", state: "filled", side: "buy", filled: { amount: "1", asset: "paper:eth", decimals: 0 }, price: "0.5", fee: { amount: "1000000", asset: "paper:usdc", decimals: 6 }, at: now });
    expect(db.query("SELECT content FROM journal WHERE type = 'fill.not_applied' AND cause = 'spend_small'").get()).toBeNull();
    expect(db.query("SELECT content FROM journal WHERE type = 'fill' AND cause = 'spend_small'").get()).toBeDefined();
  });

  // 9.4c R1: moved legs across partial fills must stay inside the spend together, not one report at a time.
  test("two partial fills that together spend more than the order mismatches on the second", () => {
    const db = world();
    mission(db);
    spendEntry(db, "spend_partial", 1, "100000000"); // 100 usdc of spend
    const trading = createTrading({ db: () => db, sandboxes: {} as any, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
    trading.reported(1, { action_id: "spend_partial", state: "resting", side: "buy", filled: { amount: "1", asset: "paper:eth", decimals: 0 }, price: "100", moved: [{ amount: "-70000000", asset: "paper:usdc", decimals: 6 }, { amount: "1", asset: "paper:eth", decimals: 0 }], at: now });
    expect(db.query("SELECT content FROM journal WHERE type = 'fill.not_applied' AND cause = 'spend_partial'").get()).toBeNull();
    trading.reported(1, { action_id: "spend_partial", state: "resting", side: "buy", filled: { amount: "2", asset: "paper:eth", decimals: 0 }, price: "100", moved: [{ amount: "-60000000", asset: "paper:usdc", decimals: 6 }, { amount: "1", asset: "paper:eth", decimals: 0 }], at: now });
    const row = db.query("SELECT content FROM journal WHERE type = 'fill.not_applied' AND cause = 'spend_partial'").get() as { content: string } | undefined;
    expect(row).toBeDefined();
    expect(JSON.parse(row!.content).reason).toContain("the fill spends 130000000");
  });

  // 9.4c R1: money reported in whole-units other than the spend's own isn't the spend's money (minor: helper's coverage note).
  test("a quote moved leg in the wrong decimals mismatches, and so does a quote fee", () => {
    const db = world();
    mission(db);
    spendEntry(db, "spend_dec_a", 1, "100000000");
    spendEntry(db, "spend_dec_b", 1, "100000000");
    const trading = createTrading({ db: () => db, sandboxes: {} as any, log: () => {}, drainMs: 0, valuation: {} as any, evaluate: (async () => ({ outcome: "quiet" })) as any, dataDir: "/tmp" });
    trading.reported(1, { action_id: "spend_dec_a", state: "resting", side: "buy", filled: { amount: "1", asset: "paper:eth", decimals: 0 }, price: "100", moved: [{ amount: "-70000000", asset: "paper:usdc", decimals: 2 }, { amount: "1", asset: "paper:eth", decimals: 0 }], at: now });
    const a = db.query("SELECT content FROM journal WHERE type = 'fill.not_applied' AND cause = 'spend_dec_a'").get() as { content: string } | undefined;
    expect(a).toBeDefined();
    expect(JSON.parse(a!.content).reason).toContain("in 2 decimals");
    trading.reported(1, { action_id: "spend_dec_b", state: "filled", side: "buy", filled: { amount: "1", asset: "paper:eth", decimals: 0 }, price: "100", fee: { amount: "500000", asset: "paper:usdc", decimals: 2 }, at: now });
    const b = db.query("SELECT content FROM journal WHERE type = 'fill.not_applied' AND cause = 'spend_dec_b'").get() as { content: string } | undefined;
    expect(b).toBeDefined();
    expect(JSON.parse(b!.content).reason).toContain("in 2 decimals");
  });
});


describe("6.9 M3: door caps count per lane, sector counts both", () => {
  const USER = { kind: "user" } as const;
  const MANIFEST = readFileSync(join(import.meta.dir, "../fixtures/fault-threads/fault-dex/agx.json"), "utf8");
  const tradeJson = (assets: readonly string[], side = "buy", amount = "1") => JSON.stringify({ spot: { assets: [...assets], side, qty: { amount, asset: "paper:eth", decimals: 0 }, type: "market" } });

  function twoOrbWorld() {
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
    for (const [orb, rel] of [[1, "rel-a"], [2, "rel-b"]] as const) {
      db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (?, 1, ?, 'paper-net', 'Main', 'connected', ?)", [orb, `c-o${orb}`, now]);
      db.run("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, '1.0.0', ?, 'installed', ?)", [rel, `fault-dex-${orb}`, MANIFEST, now]);
      db.run("INSERT INTO threads (id, orb_id, release_hash, name, role, state, created_at) VALUES (?, ?, ?, 'fault-dex', 'extension', 'attached', ?)", [orb, orb, rel, now]);
    }
    const missionOn = (id: number, orb: number, assets: readonly string[], held: string, _home: { missionOrb?: number; missionThread?: number } = {}) => {
      void _home;
      db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (?, 1, 'user', 'live', ?, 'x', ?)", [id, `c-m${id}`, now]);
      db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, 1, ?, ?, ?, 'trade', ?, ?, 'done', 'user', ?)", [`act_e${id}`, orb, id, orb, tradeJson(assets, "buy", held), `act_e${id}`, now]);
      const qty = { amount: held, asset: "paper:eth", decimals: 0 };
      const seq = append(db, { sector_id: 1, mission_id: id, type: "fill", by: { kind: "door" }, cause: `act_e${id}`, content: { action_id: `act_e${id}`, mission_id: id, assets, trade: JSON.parse(tradeJson(assets, "buy", held)), qty, price: "100", simulated: true } });
      post(db, { sectorId: 1, orbId: orb, seq, entry: `fill:act_e${id}:${seq}`, legs: fillLegs({ missionId: id, opens: true, qty }) });
    };
    return { db, missionOn };
  }

  test("a close carries the trade's orb, not the request's (sell's orb is its trade's orb)", () => {
    const { db, missionOn } = twoOrbWorld();
    missionOn(1, 1, ["x:a", "x:USDC"], "5");
    missionOn(2, 2, ["x:b", "x:USDC"], "4", { missionOrb: 1, missionThread: 1 });
    const closed = admitClose(db, 2, USER, undefined, undefined, "act_e2");
    expect(closed).toHaveLength(1);
    expect(closed![0]!.orb_id).toBe(2);
    expect(closed![0]!.thread_id).toBe(2);
    expect((closed![0]!.trade as any).spot.qty.amount).toBe("4");
  });

  const buy = readTrade({ spot: { assets: ["x:a", "x:USDC"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 }, type: "market" } });

  test("lane 1's orb cap doesn't refuse lane 2", () => {
    const { db, missionOn } = twoOrbWorld();
    missionOn(1, 1, ["x:a", "x:USDC"], "5");
    db.run("UPDATE orbs SET policy = '{\"max_trades_per_day\":1}' WHERE id = 1");
    expect(() => admitEntry(db, 1, 1, buy, USER)).toThrow(Refused);
    expect(admitEntry(db, 1, 2, buy, USER).orb_id).toBe(2);
  });

  test("a sector cap refuses both lanes", () => {
    const { db, missionOn } = twoOrbWorld();
    missionOn(1, 1, ["x:a", "x:USDC"], "5");
    db.run("UPDATE sectors SET policy = '{\"max_trades_per_day\":1}' WHERE id = 1");
    expect(() => admitEntry(db, 1, 1, buy, USER)).toThrow(Refused);
    expect(() => admitEntry(db, 1, 2, buy, USER)).toThrow(Refused);
  });
});
