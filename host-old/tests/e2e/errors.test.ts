// Build plan 2.2b: when a thread can't answer (docs/reference/threads/errors.mdx) and what
// may stop the host (docs/concepts/failures.mdx#what-may-stop-the-host), through a real host.
import { afterAll, afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { startTestHost, stopDedicated, uniqueCmd, type TestHost } from "../fixtures/test-host";
import { waitUntil } from "../fixtures/wait";
import { Database } from "bun:sqlite";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expectNoExploration, startTrade } from "../fixtures/start-trade";

// A realistic default for a file that boots a host (testing rule 2); a test that needs longer says why.
setDefaultTimeout(30_000);

const dedicated: TestHost[] = [];
afterEach(async () => {
  await stopDedicated(dedicated);
}, 30_000);

async function until(check: () => Promise<boolean> | boolean, what: string, ms = 8000) {
  await waitUntil(check, what, { timeoutMs: ms, intervalMs: 20 });
}

const cmd = () => uniqueCmd("err");
const ETH = { amount: "1000000", asset: "erc20:eth", decimals: 6 };
const USDC = { amount: "10000000000", asset: "erc20:usdc", decimals: 6 };

async function world(network: string, env: Record<string, string> = {}, body: object = {}) {
  // Rate-limit gates are host-wide per thread name, so each test needs its own host.
  const h = await startTestHost({ bundles: ["shipped", "paper-threads"], env: { SWEEP_MS: "50", REFLEX_MS: "20", STATEMENT_SILENT_MS: "3000", ...env } });
  dedicated.push(h);
  const dir = h.dir;
  const threads = h.threadsDir;
  const { sector, orb } = await h.freshSector({ name: "S", mode: "paper", network, ...(body as any) });
  const db = new Database(join(dir, "agentix.db"));
  db.exec("PRAGMA busy_timeout = 5000");
  // A test sets how its thread fails; what the thread itself keeps (what it was asked and when, the stops it rests and
  // the ones it cancelled) stays, so setting a failure never erases the evidence.
  const storage = (data: object, thread = network) => {
    const kind = thread === "paper" ? "paper" : "thread";
    const kept = JSON.parse((db.query("SELECT data FROM instance_storage WHERE instance_id = ? AND kind = ?").get(orb.instance_id, kind) as { data: string } | null)?.data ?? "{}");
    db.query(`INSERT INTO instance_storage (instance_id, kind, data, updated_at, version) VALUES (?, ?, ?, 1, 1)
      ON CONFLICT (instance_id, kind) DO UPDATE SET data = excluded.data, version = version + 1`).run(orb.instance_id, kind, JSON.stringify({ seen: kept.seen, seenAt: kept.seenAt, resting: kept.resting, cancelled: kept.cancelled, ...data }));
  };
  const seen = (): string[] => JSON.parse((db.query("SELECT data FROM instance_storage WHERE instance_id = ? AND kind = 'thread'").get(orb.instance_id) as { data: string } | null)?.data ?? "{}").seen ?? [];
  const kills = async () => ((await h.call("GET", `/sectors/${sector.id}/kills`)).body as any[]).map((k) => k.reason);
  const journal = async () => (await h.call("GET", `/sectors/${sector.id}/journal`)).body as any[];
  const start = (assets = ["x:ETH", "x:USDC"]) => startTrade(h, orb, { spot: { assets, side: "buy", qty: ETH } });
  const state = async (id: number) => (await h.call("GET", `/missions/${id}`)).body.state;
  // A trade opens through its one-trade deployment, so the door's refusal of its entry is in the mission's
  // journal, and the mission keeps exploring: no fill, still looking (composer/missions.1 and .9).
  const refusedOf = async (id: number) => (await journal()).filter((e) => e.type === "refused" && e.mission_id === id).map((e) => String(e.content?.reason ?? ""));
  // When the thread was asked what, by its own clock (kinds-net keeps it).
  const seenAt = (): [string, number][] => JSON.parse((db.query("SELECT data FROM instance_storage WHERE instance_id = ? AND kind = 'thread'").get(orb.instance_id) as { data: string } | null)?.data ?? "{}").seenAt ?? [];
  // The door's refusal of a mission's entry while the gate is shut, with the time left it names (threads/errors.mdx).
  const gateRefusal = async (id: number) => {
    const e = (await journal()).find((x) => x.type === "refused" && x.mission_id === id && /rate limited for another \d+ ms/.test(String(x.content?.reason ?? "")));
    return e ? { at: e.at as number, left: Number(/another (\d+) ms/.exec(String(e.content.reason))![1]) } : null;
  };
  // The strategy-scoped wind-down of the one-trade deployment a mission came from (composer/missions.12).
  const ownWindDown = async (missionId: number) => {
    const dep = (await journal()).find((e) => e.type === "mission.started" && e.mission_id === missionId)?.content?.deployment_id;
    return (k: any) => k.content?.reason === "wound_down" && k.content?.scope?.kind === "strategy" && k.content?.scope?.id === dep;
  };
  return { ...h, dir, threads, db, sector, orb, storage, seen, seenAt, kills, journal, start, state, refusedOf, gateRefusal, ownWindDown };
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
    const tradesBefore = w.seen().filter((x) => x === "trade").length;
    const refused = await w.start(["x:SOL", "x:USDC"]);
    expect(refused.status).toBe(201);
    expect(refused.body.state).toBe("exploring");
    // The gate (threads/errors.mdx): a new entry is refused by the door with the time left, and nothing is sent.
    const gate = await w.gateRefusal(refused.body.id);
    expect(gate).not.toBeNull();
    expect(gate!.left).toBeGreaterThan(0);
    expect(gate!.left).toBeLessThanOrEqual(2000);
    expect(w.seen().filter((x) => x === "trade").length).toBe(tradesBefore);
    expect(await w.kills()).toEqual([]);
    // A close, a cancel, a stop: never waiting (threads/errors.mdx, the gate table). Each failing statement shuts the
    // gate again (rule 7), so it can't open while the failure stands: the mission closes before it is lifted, and what
    // the close sends reaches the venue within the wait of its being asked, never held for it.
    const closeAt = Date.now();
    await w.call("POST", `/missions/${m.id}/close`, { part: 1 });
    await until(async () => (await w.state(m.id)) === "closed", "closed");
    const sent = w.seenAt().find(([what, at]) => (what === "trade" || what === "cancel") && at >= closeAt);
    expect(sent).toBeDefined();
    expect(sent![1] - closeAt).toBeLessThan(2000);
    w.storage({});
    await until(async () => (await w.start(["x:SOL", "x:USDC"])).body.state === "live", "it reopening", 6000);
    expect(await w.kills()).toEqual([]);
    // Not even for a moment: a wait isn't silence, before it ends or just after. The closed mission's own deployment
    // winds down (composer/missions.12): that one kill is its own, not the wait's, and the only one let through.
    const own = await w.ownWindDown(m.id);
    expect((await w.journal()).filter((e) => e.type === "kill" && !own(e))).toEqual([]);
  }, 30_000);

  test("while it is shut, routine reads don't reach the thread", async () => {
    const w = await world("kinds-net");
    await until(async () => (await w.journal()).some((e) => e.type === "reconcile.baseline"), "a statement");
    w.storage({ fail: { statement: wait("rate_limited", { retry_after_ms: 1500 }) } });
    await Bun.sleep(1300); // it hears clock.1s, reads, and says wait
    const shut = await w.start();
    expect(shut.body.state).toBe("exploring");
    const gate = await w.gateRefusal(shut.body.id);
    expect(gate!.left).toBeGreaterThan(0);
    expect(gate!.left).toBeLessThanOrEqual(1500);
    const read = () => (JSON.parse((w.db.query("SELECT data FROM instance_storage WHERE instance_id = ? AND kind = 'thread'").get(w.orb.instance_id) as { data: string }).data).seen ?? []).length;
    const before = read();
    await Bun.sleep(400);
    expect(read()).toBe(before);
  }, 30_000);

  test("with no wait given it starts small, and doubles", async () => {
    const w = await world("kinds-net");
    await until(async () => (await w.journal()).some((e) => e.type === "reconcile.baseline"), "a statement");
    const failAt = Date.now();
    w.storage({ fail: { statement: wait("rate_limited") } });
    await until(async () => { const m = (await w.start()).body; return m.state === "exploring" && (await w.refusedOf(m.id)).length > 0; }, "the gate");
    // The thread backs off itself before its next routine read: 1 s, doubling (threads/errors.mdx rule 11), so the
    // doubling runs from the first refused read, not from when the host's gate is seen shut. Four reads: 1 s, 2 s, 4 s.
    const statements = () => w.seenAt().filter(([what, at]) => what === "statement" && at >= failAt).map(([, at]) => at);
    await until(async () => statements().length >= 4, "four reads", 12_000);
    const reads = statements().slice(0, 4);
    const gaps = reads.slice(1).map((at, i) => at - reads[i]!);
    // The reads ride the 1 s clock, so each gap is whole seconds give or take the timer: 1, then 2, then 4.
    expect(gaps.map((g) => Math.round(g / 1000))).toEqual([1, 2, 4]);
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
    expect((await w.call("POST", `/orbs/${w.orb.id}/drills`, { kind: "rate_limit", retry_after_ms: 4000 })).status).toBe(200);
    await Bun.sleep(1300); // it hears clock.1s, reads, and says wait; 4 s outlasts the entry's deploy and ask
    const shut = (await w.start(["x:SOL", "x:USDC"])).body;
    expect(shut.state).toBe("exploring");
    // Refused by the door with the time left, within the drill's wait, and nothing sent (threads/errors.mdx, the gate).
    const gate = await w.gateRefusal(shut.id);
    expect(gate!.left).toBeGreaterThan(0);
    expect(gate!.left).toBeLessThanOrEqual(4000);
    expect(((await w.call("GET", `/missions/${shut.id}`)).body.actions as any[]).filter((a) => a.kind === "trade")).toEqual([]);
    expect(await w.kills()).toEqual([]);
    await w.call("POST", `/missions/${m.id}/close`, { part: 1 });
    await until(async () => (await w.state(m.id)) === "closed", "closed");
    // The drill's wait is one: once it is over the gate opens, and an entry goes through again.
    await Bun.sleep(Math.max(0, gate!.at + gate!.left - Date.now()) + 200);
    const after = (await w.start(["x:SOL", "x:USDC"])).body;
    await until(async () => (await w.state(after.id)) === "live", "it reopening");
    expect(await w.kills()).toEqual([]);
  }, 30_000);
});

describe("a close during a wait", () => {
  test("still reads what the venue holds, so it sends nothing for a position that's gone", async () => {
    const w = await world("real-net", {}, { starting: [USDC] });
    const m = (await w.start()).body;
    await until(async () => (await w.state(m.id)) === "live", "live");
    await until(async () => (await w.journal()).some((e) => e.type === "reconcile.baseline"), "a statement");
    // The entry's stop rests first (composer/overview.12): sent after the drill, the venue would refuse it too, and there'd
    // be no order in the way for the close to cancel.
    await until(async () => (w.db.query("SELECT trade FROM actions WHERE mission_id = ? AND kind = 'trade' AND state = 'resting'").all(m.id) as { trade: string }[]).some((a) => JSON.parse(a.trade).spot.type === "stop_loss"), "its stop resting");
    await w.call("POST", `/orbs/${w.orb.id}/drills`, { kind: "rate_limit", retry_after_ms: 3000 });
    await Bun.sleep(1300); // the next statement, on clock.1s (clock rule 7), shuts the gate, so reconciliation can't see this:
    await w.call("POST", `/orbs/${w.orb.id}/drills`, { kind: "close_position", assets: ["x:ETH", "x:USDC"], explained: true });
    await w.call("POST", `/missions/${m.id}/close`, { part: 1 });
    const actions = w.db.query("SELECT id, trade_id, kind, target_id, trade, state FROM actions WHERE mission_id = ?").all(m.id) as { id: string; trade_id: string; kind: string; target_id: string | null; trade: string | null; state: string }[];
    // No sell leaves for a position that's gone. The entry's stop (sized "held" since 9.4d, so it rests) is the one
    // order in the way, and a whole close cancels it first (door rule 16).
    const sells = actions.filter((a) => a.kind === "trade" && a.trade !== null && JSON.parse(a.trade).spot.side === "sell");
    expect(sells.map((a) => JSON.parse(a.trade!).spot.type)).toEqual(["stop_loss"]);
    expect(actions.filter((a) => a.kind === "cancel").map((a) => a.target_id)).toEqual(sells.map((a) => a.id));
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
      // A standing kill covers new risk: the host starts no exploration while it stands (composer/missions.5
      // and .9), so the trade never opens, and no mission is made for it.
      const started = async () => (await w.journal()).filter((e) => e.type === "mission.started").length;
      const before = await started();
      const shut = await w.start();
      await expectNoExploration(w, w.orb, shut);
      expect(await started()).toBe(before);
      w.storage({});
      await until(async () => !(await w.kills()).includes(reason), "it lifting");
    }, 30_000);
  }

  test("refused: that request fails, with no kill", async () => {
    const w = await world("kinds-net");
    w.storage({ fail: { instruments: wait("refused") } });
    const r = await w.start();
    expect(r.body.state).toBe("exploring");
    expect((await w.refusedOf(r.body.id)).some((reason) => reason.includes("told to fail"))).toBe(true);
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
    // A trade opens through its one-trade deployment now, and its asks reach the thread from the composer. Each entry
    // meets the rubbish and is contained (concepts/failures.mdx): refused at deploy (4xx), or started and then refused
    // or failed on its own record; never a 5xx from the host. Ten, not forty: each is a whole deployment, seconds each.
    for (let i = 0; i < 10; i++) {
      const r = await w.start();
      // The rubbish raises kills (keeps_lying, no_statement), and while a kill stands no exploration starts
      // (composer/missions.5 and .9): the deployment then makes no mission, which is contained too. The fixture says so
      // with its own no-mission answer; it is the host's only when a kill stands and no mission came of it.
      if (r.body?.deployment !== undefined && r.body?.id === undefined) {
        expect((await w.kills()).length).toBeGreaterThan(0);
        expect((await w.journal()).some((e) => e.type === "mission.started" && e.content?.deployment_id === r.body.deployment)).toBe(false);
        // Every later entry meets the same standing kill, and each costs the fixture's whole wait: one shows it.
        break;
      }
      expect(r.status === 201 || (r.status >= 400 && r.status < 500)).toBe(true);
      if (r.status === 201) {
        const said = (await w.journal()).filter((e) => e.mission_id === r.body.id && (e.type === "refused" || e.type === "block.failed"));
        expect(said.length).toBeGreaterThan(0);
      }
    }
    for (let i = 0; i < 40; i++) {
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
    const back = await startTestHost({ dir: w.dir, threadsDir: w.threads, env: { SWEEP_MS: "50", REFLEX_MS: "20", STATEMENT_SILENT_MS: "3000" } });
    dedicated.push(back);
    expect((await back.call("GET", `/orbs/${w.orb.id}`)).status).toBe(200);
  }, 30_000);

  test("an ordinary failure in one part doesn't", async () => {
    const w = await world("kinds-net", { AGENTIX_FAIL_POINTS: "reconcile.statement=error(just this part)" });
    await Bun.sleep(500);
    expect(w.proc.exitCode).toBeNull();
    expect((await w.call("GET", `/orbs/${w.orb.id}`)).status).toBe(200);
  }, 30_000);
});
