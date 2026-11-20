// Flow 04: the door, against a venue that misbehaves on purpose, in real workerd, with a real
// host process and real kills. Every invariant is checked against the venue's own book, not
// against what Agentix believes.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACTION_IN_FLIGHT } from "../src/lifecycle/machines";
import { socketFolderPath } from "../src/sandbox/sandboxes";
import { sandboxPids, stopHost } from "./fixtures/stop";
import { migrate } from "../src/infrastructure/database";
import { committedByMission } from "../src/trading/door";

/** What the orb's open missions hold and could still add, in one asset. */
const committedOn = (db: Database, orbId: number, asset: string) => committedByMission(db, orbId).filter((m) => m.held.asset === asset).reduce((n, m) => n + BigInt(m.held.amount), 0n);
import { append } from "../src/trading/journal";
import { fillLegs, post } from "../src/trading/books";

const FIXTURE = join(import.meta.dir, "fixtures/host.ts");
const THREADS = join(import.meta.dir, "../../threads");
const FAULT = join(import.meta.dir, "fixtures/fault-threads");
const hosts: { proc: ReturnType<typeof Bun.spawn>; dir: string }[] = [];
const dirs: string[] = [];
// Runs after every test, even one that threw or timed out. A host still up is stopped the way the app stops:
// SIGTERM, then its exit, and any worker or socket folder it left fails the test, naming it. A host that is already
// dead was killed, by the test (kill()) or by Bun when the test timed out. It never ran its stop, so its leftovers
// are cleaned up here without a report. The timeout covers a graceful stop of two hosts (see stopHost).
afterEach(async () => {
  const failures: string[] = [];
  const stopped = new Set<string>();
  for (const { proc, dir } of hosts.splice(0)) {
    if (proc.signalCode !== null) continue; // killed: its leftovers are cleaned below, quietly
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
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "150", SWEEP_MS: "60", ...env },
    stdout: "pipe",
    stderr: "ignore",
  });
  hosts.push({ proc, dir });
  let port = 0;
  const events: any[] = [];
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
  const orb = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", ...(extensions.includes("paper-dex") ? { network: "paper-net", starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }] } : { network: "fault-net" }), extensions })).body;
  await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", 8000, "connected");
  return { dir, threads, h, sector, orb };
}
const start = (h: Host, orb: any, assets: readonly string[], amount = "10", command_id = cmd()) =>
  h.call("POST", "/missions", { command_id, orb_id: orb.id, trade: { spot: { assets, side: "buy", qty: QTY(amount) } } });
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
  const missions = db.query("SELECT * FROM missions WHERE orb_id = ?").all(orbId) as any[];
  const perPair = new Map<string, bigint>();
  const open = new Map<string, number>();
  for (const m of missions) {
    const own = actions.filter((a) => a.mission_id === m.id);
    let pos = 0n;
    for (const a of own) {
      if (a.effect === "open") pos += fills(a.id);
      if (a.effect === "close" || a.effect === "stop") pos -= fills(a.id);
    }
    if (pos < 0n) throw new Error(`S1: mission ${m.id} went negative: ${pos}`);
    // Build plan 1.2: the books hold the same position the fills add up to.
    const booked = (db.query("SELECT amount FROM postings WHERE account = ?").all(`position:${m.id}`) as { amount: string }[]).reduce((t, r) => t + BigInt(r.amount), 0n);
    if (booked !== pos) throw new Error(`Books: mission ${m.id}: the books hold ${booked}, its fills add up to ${pos}`);
    if (m.state === "closed" && pos !== 0n) throw new Error(`S4: mission ${m.id} closed holding ${pos}`);
    if (m.state === "closed" && own.some((a) => IN_FLIGHT.includes(a.state))) throw new Error(`S4: mission ${m.id} closed with an action in flight`);
    if (m.state !== "closed") open.set(m.assets, (open.get(m.assets) ?? 0) + 1);
    if ((open.get(m.assets) ?? 0) > 1) throw new Error(`S5: two open missions on ${m.assets}`);
    perPair.set(m.assets, (perPair.get(m.assets) ?? 0n) + pos);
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
    const { h, orb, dir, sector } = await setup();
    const m = (await start(h, orb, ["x:ok-ok", "x:USDC"])).body;
    expect(m.state).toBe("live");
    expect(m.position).toBe("10");
    const closed = (await h.call("POST", `/missions/${m.id}/close`, {})).body;
    expect(closed.state).toBe("closed");
    expect(closed.position).toBe("0");
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-ok", "x:USDC"])]).toBe("0");
    // Reconciliation hears each fill and writes on its own account, so it isn't counted.
    const types = (await h.call("GET", `/sectors/${sector.id}/journal`)).body.map((e: any) => e.type).filter((t: string) => !t.startsWith("reconcile"));
    expect(types).toEqual(["mission.started", "fill", "mission.live", "mission.closing", "fill", "mission.closed"]);
    checkInvariants(dir, orb.id);
  }, budget(0));

  test("a report the thread publishes settles the action, with no reply and no sweep (build plan 1.3)", async () => {
    const { h, orb, dir } = await setup({ SWEEP_MS: "100000000", CALL_MS: "600" });
    const m = (await start(h, orb, ["x:pushed-ok", "x:USDC"])).body;
    const now = await mission(h, m.id);
    expect(now.state).toBe("live");
    expect(now.position).toBe("10");
    expect(now.actions[0].state).toBe("done");
    checkInvariants(dir, orb.id);
  }, budget(0, { callMs: 600 }));

  test("with the real paper-dex: a fill carries units, a fee and the venue's own P&L", async () => {
    const { h, orb, sector } = await setup({ CALL_MS: "3000" }, ["paper-dex"]);
    const qty = { amount: "250000000000000000", asset: "paper:eth", decimals: 18 };
    const m = (await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, trade: { spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty } } })).body;
    await settled(h, m.id, "live");
    await h.call("POST", `/missions/${m.id}/close`, {});
    await settled(h, m.id, "closed");
    const fills = (await h.call("GET", `/sectors/${sector.id}/journal`)).body.filter((e: any) => e.type === "fill");
    expect(fills.length).toBe(2);
    expect(fills[0].content.qty.asset).toBe("paper:eth");
    expect(fills[0].content.simulated).toBe(true);
    expect(fills[1].content.pnl.asset).toBe("paper:usdc");
    expect(fills[0].content.fee.amount).toMatch(/^\d+$/);
  }, budget(2, { callMs: 3000 }));

  test("a huge trade on paper-dex can't turn into a number the door refuses", async () => {
    const { h, sector } = await setup({ CALL_MS: "3000" }, ["paper-dex"]);
    const orb = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Rich", network: "paper-net", starting: [{ amount: `1${"0".repeat(40)}`, asset: "paper:usdc", decimals: 6 }], extensions: ["paper-dex"] })).body;
    await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", 8000, "connected");
    const qty = { amount: "250000000000000000000000", asset: "paper:eth", decimals: 0 };
    const m = (await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, trade: { spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty } } })).body;
    await settled(h, m.id, "live");
    await h.call("POST", `/missions/${m.id}/close`, {});
    await settled(h, m.id, "closed");
  }, budget(3, { callMs: 3000 }));
});

describe("what can go wrong at the venue", () => {
  test("the reply is lost: unknown, then asked, one fill, no second order (11 F01)", async () => {
    const { h, orb, dir } = await setup();
    const m = (await start(h, orb, ["x:lost_reply-ok", "x:USDC"])).body;
    await settled(h, m.id, "live");
    const now = await mission(h, m.id);
    expect(now.actions.length).toBe(1);
    expect(now.position).toBe("10");
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:lost_reply-ok", "x:USDC"])]).toBe("10");
    checkInvariants(dir, orb.id);
  }, budget(1));

  test("the request is lost: asked, not found, failed, the mission keeps looking", async () => {
    const { h, orb, dir } = await setup();
    const m = (await start(h, orb, ["x:lost_request-ok", "x:USDC"])).body;
    // missions.mdx:45 (rule 9) and context/reports/6.7c.md:26 (D4): a failed first entry keeps the mission in exploring.
    await until(async () => (await mission(h, m.id)).actions[0].state === "failed", 8000, "action failed");
    expect((await mission(h, m.id)).state).toBe("exploring");
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:lost_request-ok", "x:USDC"])]).toBeUndefined();
    expect((await start(h, orb, ["x:lost_request-ok", "x:USDC"])).status).toBe(409);
    checkInvariants(dir, orb.id);
  }, budget(1));

  test("a slow message, answered not found, then arrives: refused by the burned id", async () => {
    const { h, orb, dir } = await setup();
    const m = (await start(h, orb, ["x:slow-ok", "x:USDC"])).body;
    // missions.mdx:45 (rule 9) and context/reports/6.7c.md:26 (D4): stays exploring after not_found.
    await until(async () => (await mission(h, m.id)).actions[0].state === "failed", 8000, "action failed");
    expect((await mission(h, m.id)).state).toBe("exploring");
    await Bun.sleep(900);
    expect(venue(dir, orb.id).executed[(await mission(h, m.id)).actions[0].id]).toBeUndefined();
    checkInvariants(dir, orb.id);
  }, budget(1));

  test("the venue rejects the entry: the mission keeps looking with no fills", async () => {
    const { h, orb, dir } = await setup();
    const m = (await start(h, orb, ["x:reject-ok", "x:USDC"])).body;
    // missions.mdx:45 (rule 9) and context/reports/6.7c.md:26 (D4): a rejected first entry keeps the mission in exploring.
    expect(m.state).toBe("exploring");
    expect(m.position).toBe("0");
    checkInvariants(dir, orb.id);
  }, budget(0));

  test("close 10, the venue fills 5: stays closing, and closes the rest (11 F02)", async () => {
    const { h, orb, dir } = await setup();
    const m = (await start(h, orb, ["x:ok-partial", "x:USDC"])).body;
    await h.call("POST", `/missions/${m.id}/close`, {});
    await settled(h, m.id, "closed");
    const end = await mission(h, m.id);
    expect(end.actions.filter((a: any) => a.effect === "close").map((a: any) => a.filled)).toEqual(["5", "5"]);
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-partial", "x:USDC"])]).toBe("0");
    checkInvariants(dir, orb.id);
  }, budget(1));

  test("the venue rejects a close: the mission keeps trying until flat", async () => {
    const { h, orb, dir } = await setup();
    const m = (await start(h, orb, ["x:ok-reject", "x:USDC"])).body;
    const after = (await h.call("POST", `/missions/${m.id}/close`, {})).body;
    expect(after.state).toBe("closing");
    await settled(h, m.id, "closed");
    checkInvariants(dir, orb.id);
  }, budget(1));

  test("a reply with the wrong side isn't applied; asking gets the truth (failures.mdx)", async () => {
    const { h, orb, dir, sector } = await setup();
    const m = (await start(h, orb, ["x:liar-ok", "x:USDC"])).body;
    await settled(h, m.id, "live");
    const journal = (await h.call("GET", `/sectors/${sector.id}/journal`)).body;
    expect(journal.some((e: any) => e.type === "fill.not_applied")).toBe(true);
    expect(journal.filter((e: any) => e.type === "fill").length).toBe(1);
    checkInvariants(dir, orb.id);
  }, budget(1));

  test("a reply about other assets isn't applied either; asking gets the truth", async () => {
    const { h, orb, dir, sector } = await setup();
    const m = (await start(h, orb, ["x:wrong_assets-ok", "x:USDC"])).body;
    await settled(h, m.id, "live");
    const journal = (await h.call("GET", `/sectors/${sector.id}/journal`)).body;
    expect(journal.find((e: any) => e.type === "fill.not_applied")?.content.reason).toContain("the report names x:other / x:USDC");
    expect(journal.filter((e: any) => e.type === "fill").length).toBe(1);
    checkInvariants(dir, orb.id);
  }, budget(1));

  test("a thread that keeps reporting wrongly gets its orb a reduce kill after three times, and says so", async () => {
    const { h, orb, sector } = await setup();
    const m = (await start(h, orb, ["x:always_liar-ok", "x:USDC"])).body;
    await until(async () => (await h.call("GET", `/sectors/${sector.id}/kills`)).body.some((x: any) => x.reason === "keeps_lying"), 8000, "a keeps_lying kill");
    const now = await mission(h, m.id);
    expect(now.position).toBe("0");
    expect(now.actions[0].state).toBe("unknown");
    expect((await start(h, orb, ["x:ok-ok", "x:USDC"])).status).toBe(409);
  }, budget(1));

  test("a report of more than was asked isn't applied", async () => {
    const { h, orb, dir } = await setup();
    const m = (await start(h, orb, ["x:wrong_fill-ok", "x:USDC"])).body;
    await settled(h, m.id, "live");
    expect((await mission(h, m.id)).position).toBe("10");
    checkInvariants(dir, orb.id);
  }, budget(1));
});

describe("closing safely", () => {
  test("twenty closes at once never flip it short (11 F02)", async () => {
    const { h, orb, dir } = await setup();
    const m = (await start(h, orb, ["x:ok-ok", "x:USDC"])).body;
    await Promise.all(Array.from({ length: 20 }, () => h.call("POST", `/missions/${m.id}/close`, {})));
    await settled(h, m.id, "closed");
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-ok", "x:USDC"])]).toBe("0");
    checkInvariants(dir, orb.id);
  }, budget(1));

  test("a close with one still out only covers what's left", async () => {
    const { h, orb, dir } = await setup({ SWEEP_MS: "100000" });
    const m = (await start(h, orb, ["x:ok-lost_reply", "x:USDC"])).body;
    await h.call("POST", `/missions/${m.id}/close`, {});
    const again = (await h.call("POST", `/missions/${m.id}/close`, {})).body;
    expect(again.closable).toBe("0");
    expect(again.actions.filter((a: any) => a.effect === "close").length).toBe(1);
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-lost_reply", "x:USDC"])]).toBe("0");
  }, budget(0));

  test("a close can't be more than is held, and a partial stays live", async () => {
    const { h, orb, dir } = await setup();
    const m = (await start(h, orb, ["x:ok-ok", "x:USDC"])).body;
    expect((await h.call("POST", `/missions/${m.id}/close`, { qty: "11" })).status).toBe(409);
    const part = (await h.call("POST", `/missions/${m.id}/close`, { qty: "4" })).body;
    expect([part.state, part.position]).toEqual(["live", "6"]);
    checkInvariants(dir, orb.id);
  }, budget(0));

  test("a resting stop is cancelled before closing, so both can't fire", async () => {
    const { h, orb, dir } = await setup();
    const m = await started(h, orb, ["x:ok-ok", "x:USDC"]);
    const armed = (await h.call("POST", `/missions/${m.id}/stop`, { trigger_price: "0" })).body;
    expect(armed.actions.find((a: any) => a.effect === "stop").state).toBe("resting");
    await h.call("POST", `/missions/${m.id}/close`, {});
    await settled(h, m.id, "closed");
    const end = await mission(h, m.id);
    expect(end.actions.map((a: any) => a.effect)).toEqual(["open", "stop", "cancel", "close"]);
    expect(end.actions.find((a: any) => a.effect === "stop").state).toBe("done");
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-ok", "x:USDC"])]).toBe("0");
    checkInvariants(dir, orb.id);
  }, budget(2));

  test("closing around a stop finishes in one request, without waiting for a sweep", async () => {
    const { h, orb, dir } = await setup({ SWEEP_MS: "100000000", CALL_MS: "2000" });
    const m = await started(h, orb, ["x:ok-ok", "x:USDC"]);
    await h.call("POST", `/missions/${m.id}/stop`, { trigger_price: "0" });
    const closed = (await h.call("POST", `/missions/${m.id}/close`, {})).body;
    expect(closed.state).toBe("closed");
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-ok", "x:USDC"])]).toBe("0");
    checkInvariants(dir, orb.id);
  }, budget(1, { callMs: 2000 }));

  test("a stop that fires at the venue lands as a fill, and the mission closes", async () => {
    const { h, orb, dir } = await setup();
    const m = await started(h, orb, ["x:ok-ok", "x:USDC"]);
    await h.call("POST", `/missions/${m.id}/stop`, { trigger_price: "1" });
    await settled(h, m.id, "closed");
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-ok", "x:USDC"])]).toBe("0");
    checkInvariants(dir, orb.id);
  }, budget(2));

  test("no reduce or second stop around a resting stop", async () => {
    const { h, orb } = await setup();
    const m = await started(h, orb, ["x:ok-ok", "x:USDC"]);
    await h.call("POST", `/missions/${m.id}/stop`, { trigger_price: "0" });
    expect((await h.call("POST", `/missions/${m.id}/close`, { qty: "2" })).status).toBe(409);
    expect((await h.call("POST", `/missions/${m.id}/stop`, { trigger_price: "0" })).status).toBe(409);
  }, budget(1));
});

describe("policy and kills", () => {
  // A policy limit is in USD. fault-dex prices every asset at $1, so a unit is a dollar here, and an
  // entry is measured 1% high: 10 units is $10.10.
  const USD = (dollars: number) => ({ asset: "fiat:usd", amount: String(Math.round(dollars * 100) * 1_000_000) });
  test("two missions can't both spend the last of a limit, even with one unknown", async () => {
    const { h, orb, dir } = await setup({ SWEEP_MS: "100000" });
    await h.call("PUT", `/orbs/${orb.id}/policy`, { max_position: USD(11) });
    const a = (await start(h, orb, ["x:lost_reply-ok", "x:USDC"], "10")).body;
    expect(a.actions[0].state).toBe("unknown");
    const b = await start(h, orb, ["x:ok-ok", "x:USDC"], "1");
    expect(b.status).toBe(409);
    expect(b.body.error).toContain("limit");
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-ok", "x:USDC"])]).toBeUndefined();
  }, budget(0));

  test("twenty at once against a limit: exposure never passes it", async () => {
    const { h, orb, dir } = await setup();
    await h.call("PUT", `/orbs/${orb.id}/policy`, { max_position: USD(3.5) });
    await Promise.all(Array.from({ length: 20 }, (_, i) => start(h, orb, [`x:ok-ok${i}`, "x:USDC"], "1")));
    const held = Object.values(venue(dir, orb.id).positions as Record<string, string>).reduce((t, x) => t + BigInt(x), 0n);
    // Never past it. A USD limit prices every open position before the door's transaction, so one
    // that opened meanwhile can't be priced and refuses the rest: more say no, never more say yes.
    expect(held).toBeGreaterThan(0n);
    expect(held).toBeLessThanOrEqual(3n);
  }, budget(0));

  test("the policy says which pairs, and how much per trade", async () => {
    const { h, orb } = await setup();
    await h.call("PUT", `/orbs/${orb.id}/policy`, { assets: [["x:ok-ok", "x:USDC"]], max_per_trade: USD(5.5) });
    expect((await start(h, orb, ["x:other", "x:USDC"], "1")).status).toBe(409);
    expect((await start(h, orb, ["x:ok-ok", "x:USDC"], "6")).status).toBe(409);
    expect((await start(h, orb, ["x:ok-ok", "x:USDC"], "5")).status).toBe(201);
  }, budget(0));

  test("a sector's limit on open missions", async () => {
    const { h, orb, sector } = await setup();
    await h.call("PUT", `/sectors/${sector.id}/policy`, { max_open_missions: 1 });
    expect((await start(h, orb, ["x:ok-ok", "x:USDC"], "1")).status).toBe(201);
    expect((await start(h, orb, ["x:ok-other", "x:USDC"], "1")).status).toBe(409);
  }, budget(0));

  test("a reduce kill stops new missions, and closes still pass", async () => {
    const { h, orb, dir, sector } = await setup();
    const m = (await start(h, orb, ["x:ok-ok", "x:USDC"])).body;
    const k = (await press(h, sector, { kind: "orb", id: orb.id }, "reduce", "I want to look")).body;
    expect((await start(h, orb, ["x:ok-b", "x:USDC"])).status).toBe(409);
    expect((await h.call("POST", `/missions/${m.id}/close`, {})).body.state).toBe("closed");
    await h.call("POST", `/sectors/${sector.id}/lift`, { id: k.id });
    expect((await start(h, orb, ["x:ok-b", "x:USDC"])).status).toBe(201);
    checkInvariants(dir, orb.id);
  }, budget(0));

  test("two reasons: lifting one doesn't clear the other", async () => {
    const { h, orb, sector } = await setup();
    const first = (await press(h, sector, { kind: "orb", id: orb.id }, "reduce", "one")).body;
    await press(h, sector, { kind: "orb", id: orb.id }, "reduce", "two");
    await h.call("POST", `/sectors/${sector.id}/lift`, { id: first.id });
    expect((await h.call("GET", `/sectors/${sector.id}/kills`)).body.length).toBe(1);
    expect((await start(h, orb, ["x:ok-ok", "x:USDC"])).status).toBe(409);
  }, budget(0));

  test("flatten closes everything, and nothing opens behind it", async () => {
    const { h, orb, dir, sector } = await setup();
    const a = (await start(h, orb, ["x:ok-ok", "x:USDC"])).body;
    const b = (await start(h, orb, ["x:ok-two", "x:USDC"])).body;
    await press(h, sector, { kind: "sector", id: sector.id }, "flatten", "daily loss");
    await settled(h, a.id, "closed");
    await settled(h, b.id, "closed");
    expect((await start(h, orb, ["x:ok-three", "x:USDC"])).status).toBe(409);
    checkInvariants(dir, orb.id);
  }, budget(2));

  test("one mission per pair; the second is blocked, on the record", async () => {
    const { h, orb, sector } = await setup();
    await start(h, orb, ["x:ok-ok", "x:USDC"]);
    expect((await start(h, orb, ["x:ok-ok", "x:USDC"])).status).toBe(409);
    const types = (await h.call("GET", `/sectors/${sector.id}/journal`)).body.map((e: any) => e.type);
    expect(types).toContain("blocked");
  }, budget(0));

  test("twenty starts on one pair at once: one mission", async () => {
    const { dir, h, orb } = await setup();
    const results = await Promise.all(Array.from({ length: 20 }, () => start(h, orb, ["x:ok-ok", "x:USDC"])));
    expect(results.filter((r) => r.status === 201).length).toBe(1);
    // The one mission's entry is still on its way to the venue: the book shows it once it has filled.
    await settled(h, results.find((r) => r.status === 201)!.body.id, "live");
    expect(venue(dir, orb.id).positions[JSON.stringify(["x:ok-ok", "x:USDC"])]).toBe("10");
  }, budget(1));

  test("an orb that isn't connected can't act, and a thread with no trade kind can't", async () => {
    const { h, sector } = await setup();
    const none = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Bare", network: "paper-net", starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }] })).body;
    await until(async () => (await h.call("GET", `/orbs/${none.id}`)).body.state === "connected");
    const r = await start(h, none, ["x:ok-ok", "x:USDC"]);
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("declares trade");
  }, budget(1));

  test("the journal can't be edited, and final states stay final, even by raw SQL", async () => {
    const { dir, h, orb } = await setup();
    const m = (await start(h, orb, ["x:ok-ok", "x:USDC"])).body;
    await h.call("POST", `/missions/${m.id}/close`, {});
    await h.kill();
    const db = new Database(join(dir, "agentix.db"));
    expect(() => db.run("UPDATE journal SET content = '{}'")).toThrow("append-only");
    expect(() => db.run("DELETE FROM journal")).toThrow("append-only");
    expect(() => db.run("UPDATE actions SET state = 'failed'")).toThrow("final");
    expect(() => db.run("UPDATE missions SET state = 'live'")).toThrow("closed");
    db.close();
  }, budget(0));

  test("money still depends on it: no detach or archive with a mission open", async () => {
    const { h, orb } = await setup();
    const m = (await start(h, orb, ["x:ok-ok", "x:USDC"])).body;
    const dex = orb.threads.find((t: any) => t.name === "fault-dex");
    expect((await h.call("DELETE", `/orbs/${orb.id}/threads/${dex.id}`)).status).toBe(409);
    expect((await h.call("POST", `/orbs/${orb.id}/archive`)).status).toBe(409);
    await h.call("POST", `/missions/${m.id}/close`, {});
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
    expect(m.position).toBe("10");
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
    const m = await started(h, orb, ["x:ok-ok", "x:USDC"]);
    await h.call("POST", `/missions/${m.id}/stop`, { trigger_price: "1" });
    await h.kill();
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
    db.run(`INSERT INTO missions (sector_id, orb_id, thread_id, assets, display, started_by, state, command_id, command_hash, created_at)
            VALUES (1, ${orb.id}, ${orb.threads.find((t: any) => t.name === "fault-dex").id}, '["x:ok-ok","x:USDC"]', 'ok-ok/USDC', 'user', 'exploring', 'x', 'x', 1)`);
    db.run(`INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, effect, trade, state, started_by, created_at)
            VALUES ('act_never', 1, ${orb.id}, 1, ${orb.threads.find((t: any) => t.name === "fault-dex").id}, 'trade', 'open', '{"spot":{"assets":["x:ok-ok","x:USDC"],"side":"buy","qty":{"amount":"10","asset":"paper:eth","decimals":0},"type":"market"}}', 'requested', 'user', 1)`);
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
    db.run(`INSERT INTO missions (sector_id, orb_id, thread_id, assets, display, started_by, state, command_id, command_hash, created_at)
            VALUES (1, ${orb.id}, ${orb.threads.find((t: any) => t.name === "fault-dex").id}, '["x:ok-ok","x:USDC"]', 'ok-ok/USDC', 'user', 'exploring', 'y', 'y', 1)`);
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

    const b = await host(dir, threads, { SWEEP_MS: "60", CALL_MS: "100" });
    expect(b.events.some((e) => e.event === "orb-fenced")).toBe(true);
    const kills = (await b.call("GET", `/sectors/${sector.id}/kills`)).body;
    expect(kills.map((x: any) => x.reason)).toContain("unresolved_at_boot");
    expect((await b.call("POST", `/missions/${stuck.id}/close`, {})).status).toBe(409);
    expect((await start(b, orb, ["x:ok-x", "x:USDC"])).status).toBe(409);
    expect(stuck.id).toBeGreaterThan(0);
    await Bun.write(stored, real);
    await until(async () => !(await b.call("GET", `/sectors/${sector.id}/kills`)).body.some((x: any) => x.reason === "unresolved_at_boot"), 8000, "the freeze to lift");
    expect((await b.call("GET", `/missions/${stuck.id}`)).body.state).toBe("live");
    checkInvariants(dir, orb.id);
  }, budget(2, { boots: 1, callMs: 100 }));

  test("you can write off an unknown, on the record; only an unknown", async () => {
    const { h, orb, sector } = await setup({ SWEEP_MS: "100000" });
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
      const { dir, threads, orb, sector, h: first } = await setup();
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
            await h.call("POST", `/missions/${id}/close`, r(3) === 0 ? { qty: "1" } : {});
          } else if (roll < 80 && missions.length) {
            await h.call("POST", `/missions/${missions[r(missions.length)]!}/stop`, { trigger_price: r(2) ? "0" : "1" });
          } else if (roll < 88) {
            await Bun.sleep(r(150));
          } else if (roll < 94) {
            await h.kill();
            checkInvariants(dir, orb.id);
            h = await host(dir, threads);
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
      for (const id of missions) await h.call("POST", `/missions/${id}/close`, {});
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
    db.run("INSERT INTO missions (id, sector_id, orb_id, thread_id, assets, display, started_by, state, command_id, command_hash, created_at) VALUES (?, 1, 1, 1, ?, ?, 'user', 'live', ?, 'x', ?)", [id, JSON.stringify(assets), assets.join("/"), `c-m${id}`, now]);
  const entry = (id: string, missionId: number, amount: string, state: string, asset = "paper:eth") =>
    db.run(
      "INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, effect, trade, state, started_by, created_at) VALUES (?, 1, 1, ?, 1, 'trade', 'open', ?, ?, 'user', ?)",
      [id, missionId, JSON.stringify({ spot: { assets: ["x:A", "x:B"], side: "buy", qty: { amount, asset, decimals: 0 }, type: "market" } }), state, now]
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
});

