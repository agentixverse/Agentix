// Build plan 2.2b: when a thread can't answer (docs/reference/threads/errors.mdx) and what
// may stop the host (docs/concepts/failures.mdx#what-may-stop-the-host), through a real host.
import { afterAll, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTrade } from "./fixtures/start-trade";

const FIXTURE = join(import.meta.dir, "fixtures/host.ts");
const procs: ReturnType<typeof Bun.spawn>[] = [];
afterAll(async () => {
  for (const p of procs) p.kill("SIGTERM");
  await Promise.allSettled(procs.map((p) => p.exited));
});

async function boot(dir: string, threads: string, env: Record<string, string> = {}) {
  const proc = Bun.spawn(["bun", "run", FIXTURE], { env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", SWEEP_MS: "50", REFLEX_MS: "20", STATEMENT_SILENT_MS: "3000", ...env }, stdout: "pipe", stderr: "ignore" });
  procs.push(proc);
  let port = 0;
  let tail = "";
  const reader = proc.stdout.getReader();
  while (!port) {
    const { value, done } = await reader.read();
    if (done) throw new Error("the host died");
    tail += new TextDecoder().decode(value);
    const m = /"port":(\d+)/.exec(tail);
    if (m && tail.includes('"state":"open"')) port = Number(m[1]);
  }
  // Keep reading: a full pipe would stop the host at its next log line.
  void (async () => {
    while (!(await reader.read()).done);
  })();
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { proc, call };
}

async function until(check: () => Promise<boolean> | boolean, what: string, ms = 8000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await Bun.sleep(20);
  }
  throw new Error(`never: ${what}`);
}

let n = 0;
const cmd = () => `cmd-${n++}-aaaaaa`;
const ETH = { amount: "1000000", asset: "erc20:eth", decimals: 6 };
const USDC = { amount: "10000000000", asset: "erc20:usdc", decimals: 6 };

async function world(network: string, env: Record<string, string> = {}, body: object = {}) {
  const dir = mkdtempSync(join(tmpdir(), "agentix-er-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-ert-"));
  cpSync(join(import.meta.dir, "../../threads"), threads, { recursive: true });
  cpSync(join(import.meta.dir, "fixtures/paper-threads"), threads, { recursive: true });
  const h = await boot(dir, threads, env);
  const sector = (await h.call("POST", "/sectors", { command_id: cmd(), name: "S", mode: "paper" })).body;
  const orb = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "O", network, ...body })).body;
  await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", "connected");
  const db = new Database(join(dir, "agentix.db"));
  db.exec("PRAGMA busy_timeout = 5000");
  const storage = (data: object, thread = network) =>
    db.query(`INSERT INTO thread_storage (thread, orb_id, data, updated_at, version) VALUES (?, ?, ?, 1, 1)
      ON CONFLICT (thread, orb_id) DO UPDATE SET data = excluded.data, version = version + 1`).run(thread, orb.id, JSON.stringify(data));
  const seen = (): string[] => JSON.parse((db.query("SELECT data FROM thread_storage WHERE thread = ? AND orb_id = ?").get(network, orb.id) as { data: string } | null)?.data ?? "{}").seen ?? [];
  const kills = async () => ((await h.call("GET", `/sectors/${sector.id}/kills`)).body as any[]).map((k) => k.reason);
  const journal = async () => (await h.call("GET", `/sectors/${sector.id}/journal`)).body as any[];
  const start = (assets = ["x:ETH", "x:USDC"]) => startTrade(h, orb, { spot: { assets, side: "buy", qty: ETH } });
  const state = async (id: number) => (await h.call("GET", `/missions/${id}`)).body.state;
  return { ...h, dir, threads, db, sector, orb, storage, seen, kills, journal, start, state };
}

const wait = (kind: string, more: object = {}) => ({ kind, ...more });

describe("a rate limit is a wait", () => {
  test("no kill, no missed statement, entries refused with the time left, closes still go, and it reopens", async () => {
    const w = await world("kinds-net");
    const m = (await w.start()).body;
    await until(async () => (await w.state(m.id)) === "live", "live");
    await until(async () => (await w.journal()).some((e) => e.type === "reconcile.baseline"), "a statement");
    w.storage({ fail: { statement: wait("rate_limited", { retry_after_ms: 2000 }) } });
    await Bun.sleep(1300); // the next statement, on clock.1s (clock rule 7), shuts the gate
    const refused = await w.start(["x:SOL", "x:USDC"]);
    expect(refused.status).toBe(409);
    expect(refused.body.error).toContain("nothing new opens");
    expect(await w.kills()).toEqual([]);
    // A close goes while it is shut, and reaches the venue.
    await w.call("POST", `/missions/${m.id}/close`, { part: 1 });
    await until(async () => (await w.state(m.id)) === "closed", "closed");
    w.storage({});
    await until(async () => (await w.start(["x:SOL", "x:USDC"])).status === 201, "it reopening", 6000);
    expect(await w.kills()).toEqual([]);
    // Not even for a moment: a wait isn't silence, before it ends or just after.
    expect((await w.journal()).filter((e) => e.type === "kill")).toEqual([]);
  }, 30_000);

  test("while it is shut, routine reads don't reach the thread", async () => {
    const w = await world("kinds-net");
    await until(async () => (await w.journal()).some((e) => e.type === "reconcile.baseline"), "a statement");
    w.storage({ fail: { statement: wait("rate_limited", { retry_after_ms: 1500 }) } });
    await Bun.sleep(1300); // it hears clock.1s, reads, and says wait
    const shut = await w.start();
    expect(shut.body.state).toBe("closed");
    expect((await w.journal()).some((e) => e.type === "refused" && String(e.content?.reason ?? "").includes("nothing new opens"))).toBe(true);
    const read = () => (JSON.parse((w.db.query("SELECT data FROM thread_storage WHERE thread = 'kinds-net' AND orb_id = ?").get(w.orb.id) as { data: string }).data).seen ?? []).length;
    const before = read();
    await Bun.sleep(400);
    expect(read()).toBe(before);
  }, 30_000);

  test("with no wait given it starts small, and doubles", async () => {
    const w = await world("kinds-net");
    await until(async () => (await w.journal()).some((e) => e.type === "reconcile.baseline"), "a statement");
    w.storage({ fail: { statement: wait("rate_limited") } });
    await until(async () => (await w.start()).body.state === "closed", "the gate");
    await Bun.sleep(3500); // 1s, 2s: at most three more reads got through
    const count = JSON.parse((w.db.query("SELECT data FROM thread_storage WHERE thread = 'kinds-net' AND orb_id = ?").get(w.orb.id) as { data: string }).data).seen.filter((s: string) => s === "statement").length;
    expect(count).toBeLessThan(5);
  }, 30_000);

  test("a gate shut too long goes unverified, and a statement lifts it", async () => {
    const w = await world("kinds-net", { GATE_MAX_MS: "300" });
    await until(async () => (await w.journal()).some((e) => e.type === "reconcile.baseline"), "a statement");
    w.storage({ fail: { statement: wait("rate_limited", { retry_after_ms: 200 }) } });
    await until(async () => (await w.kills()).includes("no_statement"), "unverified");
    w.storage({});
    await until(async () => !(await w.kills()).includes("no_statement"), "it lifting");
  }, 30_000);

  test("the paper venue's drill rehearses it", async () => {
    const w = await world("real-net", {}, { starting: [USDC] });
    const m = (await w.start()).body;
    await until(async () => (await w.state(m.id)) === "live", "live");
    await until(async () => (await w.journal()).some((e) => e.type === "reconcile.baseline"), "a statement");
    expect((await w.call("POST", `/orbs/${w.orb.id}/drills`, { kind: "rate_limit", retry_after_ms: 1500 })).status).toBe(200);
    await Bun.sleep(1300); // it hears clock.1s, reads, and says wait
    expect(String((await w.start(["x:SOL", "x:USDC"])).body.error)).toContain("rate limited");
    expect(await w.kills()).toEqual([]);
    await w.call("POST", `/missions/${m.id}/close`, { part: 1 });
    await until(async () => (await w.state(m.id)) === "closed", "closed");
  }, 30_000);
});

describe("a close during a wait", () => {
  test("still reads what the venue holds, so it sends nothing for a position that's gone", async () => {
    const w = await world("real-net", {}, { starting: [USDC] });
    const m = (await w.start()).body;
    await until(async () => (await w.state(m.id)) === "live", "live");
    await until(async () => (await w.journal()).some((e) => e.type === "reconcile.baseline"), "a statement");
    await w.call("POST", `/orbs/${w.orb.id}/drills`, { kind: "rate_limit", retry_after_ms: 3000 });
    await Bun.sleep(1300); // the next statement, on clock.1s (clock rule 7), shuts the gate, so reconciliation can't see this:
    await w.call("POST", `/orbs/${w.orb.id}/drills`, { kind: "close_position", assets: ["x:ETH", "x:USDC"], explained: true });
    await w.call("POST", `/missions/${m.id}/close`, { part: 1 });
    const actions = w.db.query("SELECT id, trade_id, kind FROM actions WHERE mission_id = ?").all(m.id) as { id: string; trade_id: string; kind: string }[];
    expect(actions.map((a) => a.trade_id)).toEqual(actions.map((a) => a.id));
  }, 30_000);
});

describe("a send a thread says never left", () => {
  test("ends failed with the reason, not unknown, and the mission keeps exploring", async () => {
    const w = await world("kinds-net");
    w.storage({ fail: { trade: wait("refused") } });
    const m = (await w.start()).body;
    // missions.mdx:45 (rule 9) and context/reports/6.7c.md:26 (D4): a failed first entry keeps the mission in exploring.
    await until(async () => (w.db.query("SELECT state FROM actions WHERE mission_id = ?").get(m.id) as { state: string } | null)?.state === "failed", "action failed");
    expect(await w.state(m.id)).toBe("exploring");
    const a = w.db.query("SELECT state, reason FROM actions WHERE mission_id = ?").get(m.id) as { state: string; reason: string };
    expect(a.state).toBe("failed");
    expect(a.reason).toContain("told to fail");
  }, 30_000);

  test("with no kind it may have left: unknown", async () => {
    const w = await world("kinds-net", { SWEEP_MS: "60000" });
    w.storage({ fail: { trade: { nothing: "said" } } });
    const m = (await w.start()).body;
    await until(() => (w.db.query("SELECT state FROM actions WHERE mission_id = ?").get(m.id) as { state: string }).state === "unknown", "unknown");
  }, 30_000);
});

describe("a login or a venue that's the trouble", () => {
  for (const [kind, reason] of [["unauthorized", "login_refused"], ["venue_down", "unanswering"]] as const) {
    test(`${kind}: no new risk, saying so, until a call succeeds`, async () => {
      const w = await world("kinds-net");
      await until(async () => (await w.journal()).some((e) => e.type === "reconcile.baseline"), "a statement");
      w.storage({ fail: { statement: wait(kind) } });
      await until(async () => (await w.kills()).includes(reason), "the kill");
      const shut = await w.start();
      expect(shut.body.state).toBe("closed");
      expect((await w.journal()).some((e) => e.type === "refused")).toBe(true);
      w.storage({});
      await until(async () => !(await w.kills()).includes(reason), "it lifting");
    }, 30_000);
  }

  test("refused: that request fails, with no kill", async () => {
    const w = await world("kinds-net");
    w.storage({ fail: { instruments: wait("refused") } });
    const r = await w.start();
    expect(r.body.state).toBe("closed");
    expect((await w.journal()).some((e) => e.type === "refused" && String(e.content?.reason ?? "").includes("told to fail"))).toBe(true);
    expect(await w.kills()).toEqual([]);
  }, 30_000);
});

describe("what may stop the host", () => {
  test("rubbish from a thread, at every read and tool, leaves the host up and the journal readable", async () => {
    const w = await world("garbage-net");
    const m = (await w.start()).body;
    await until(async () => (await w.state(m.id)) === "live", "live");
    await until(async () => (await w.journal()).some((e) => e.type === "reconcile.baseline"), "a statement");
    w.storage({ rubbish: true });
    const statuses = new Set<number>();
    for (let i = 0; i < 40; i++) {
      statuses.add((await w.start()).status);
      statuses.add((await w.call("GET", `/orbs/${w.orb.id}/balances`)).status);
      statuses.add((await w.call("POST", `/missions/${m.id}/close`, { part: 1 })).status);
      statuses.add((await w.call("POST", `/missions/${m.id}/stop`, { trigger_price: "90" })).status);
      await Bun.sleep(15);
    }
    expect(w.proc.exitCode).toBeNull();
    expect(statuses).not.toContain(500); // refused, every time, and never "internal error"
    const stuck = w.db.query("SELECT COUNT(*) AS n FROM actions WHERE state = 'sent'").get() as { n: number };
    expect(stuck.n).toBe(0); // no reply is `unknown`: nothing is left pretending to wait
    expect((await w.call("GET", `/sectors/${w.sector.id}/journal`)).status).toBe(200);
  }, 40_000);

  test("a thread that keeps sending the same rubbish statement is silent, however often it speaks", async () => {
    const w = await world("garbage-net");
    await until(async () => (await w.journal()).some((e) => e.type === "reconcile.baseline"), "a statement");
    w.storage({ rubbish: 2 }); // always answers, and never with a statement
    await until(async () => (await w.kills()).includes("no_statement"), "unverified");
  }, 30_000);

  test("rubbish statements are no statement: unverified, and it lifts when the thread comes back", async () => {
    const w = await world("garbage-net");
    await until(async () => (await w.journal()).some((e) => e.type === "reconcile.baseline"), "a statement");
    w.storage({ rubbish: true });
    await until(async () => (await w.kills()).includes("no_statement"), "unverified");
    expect(w.proc.exitCode).toBeNull();
    w.storage({});
    await until(async () => !(await w.kills()).includes("no_statement"), "it lifting");
  }, 30_000);

  test("a statement the record can't hold is no statement, and doesn't stop the check for good", async () => {
    const w = await world("garbage-net");
    await until(async () => (await w.journal()).some((e) => e.type === "reconcile.baseline"), "a statement");
    w.storage({ rubbish: 8 }); // one coin in two different decimals, which parses
    await until(async () => (await w.kills()).includes("no_statement"), "unverified");
    w.storage({});
    await until(async () => !(await w.kills()).includes("no_statement"), "it lifting");
  }, 30_000);

  test("a broken rule of our own stops the host, and the next boot opens", async () => {
    const w = await world("kinds-net", { AGENTIX_FAIL_POINTS: "reconcile.statement=broken" });
    expect(await Promise.race([w.proc.exited, Bun.sleep(8000).then(() => "still up")])).toBe(1);
    const back = await boot(w.dir, w.threads);
    expect((await back.call("GET", `/orbs/${w.orb.id}`)).status).toBe(200);
  }, 30_000);

  test("an ordinary failure in one part doesn't", async () => {
    const w = await world("kinds-net", { AGENTIX_FAIL_POINTS: "reconcile.statement=error(just this part)" });
    await Bun.sleep(500);
    expect(w.proc.exitCode).toBeNull();
    expect((await w.call("GET", `/orbs/${w.orb.id}`)).status).toBe(200);
  }, 30_000);
});
