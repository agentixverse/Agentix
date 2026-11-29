// Build plan 6.7c: mission four states and the three caps (max_trades_per_run, max_trades_per_day, max_out_per_day).
import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { Database } from "bun:sqlite";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTrade } from "../fixtures/start-trade";
import { saveTemplate } from "../fixtures/template";
import { decideClose, decideEntry, decideStart, NO_KILLS, type MissionView, type OrbView } from "../../src/trading/engine";
import { installEverythingOver } from "../fixtures/install";

// A realistic default for a file that boots a host (testing rule 2); a test that needs longer says why.
setDefaultTimeout(30_000);
const SPOT = "spot";

const FIXTURE = join(import.meta.dir, "../fixtures/host.ts");
const THREADS = join(import.meta.dir, "../../../threads");
const FAULT_THREADS = join(import.meta.dir, "../fixtures/fault-threads");
const procs: ReturnType<typeof Bun.spawn>[] = [];

afterEach(async () => {
  const going = procs.splice(0);
  for (const p of going) p.kill("SIGTERM");
  await Promise.allSettled(going.map((p) => p.exited));
});

let n = 0;
const cmd = () => `lim-${Date.now()}-${n++}`;

async function boot(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "agentix-lim-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-lim-t-"));
  cpSync(THREADS, threads, { recursive: true });
  cpSync(FAULT_THREADS, threads, { recursive: true });
  const proc = Bun.spawn(["bun", "run", FIXTURE], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_DRAIN_MS: "1500", AGENTIX_THREADS_DIR: threads, CONNECT: "real", SWEEP_MS: "50", ...env },
    stdout: "pipe",
    stderr: "ignore",
  });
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
  void (async () => { while (!(await reader.read()).done); })();
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const db = new Database(join(dir, "agentix.db"));
  return { proc, dir, db, call };
}

describe("engine caps (pure)", () => {
  const orb = (over: Partial<OrbView> = {}): OrbView => ({
    id: 1,
    sectorId: 1,
    state: "connected",
    sectorActive: true,
    traders: 1,
    openMissions: 0,
    rules: { orb: {}, sector: {} },
    kills: NO_KILLS,
    usd: { trade: 100_00000000n, committed: () => 0n, free: () => 1_000_00000000n, tradespace: () => 0n },
    ...over,
  });
  const mission = (over: Partial<MissionView> = {}): MissionView => ({
    id: 1,
    assets: ["x:ok-ok", "x:USDC"],
    state: "exploring",
    position: 0n,
    closable: 0n,
    stop: null,
    kills: NO_KILLS,
    ...over,
  });

  test("max_trades_per_run refuses at step policy", () => {
    const o = orb({ rules: { orb: {}, sector: { max_trades_per_run: 1 } } });
    expect(decideEntry(o, mission({ state: "live", tradesInMission: 1 }), SPOT, "user")?.step).toBe("policy");
    expect(decideStart(orb({ rules: { orb: {}, sector: { max_trades_per_run: 0 } } }), { assets: ["x:ok-ok", "x:USDC"], mode: SPOT })?.step).toBe("policy");
  });

  test("max_trades_per_day refuses at step policy on both orb and sector", () => {
    const oOrb = orb({ rules: { orb: { max_trades_per_day: 2 }, sector: {} }, orbTradesToday: 2 });
    expect(decideStart(oOrb, { assets: ["x:ok-ok", "x:USDC"], mode: SPOT })?.step).toBe("policy");
    const oSec = orb({ rules: { orb: {}, sector: { max_trades_per_day: 2 } }, sectorTradesToday: 2 });
    expect(decideStart(oSec, { assets: ["x:ok-ok", "x:USDC"], mode: SPOT })?.step).toBe("policy");
  });

  test("max_out_per_day refuses when today's out + trade passes the limit", () => {
    const o = orb({ rules: { orb: { max_out_per_day: { asset: "fiat:usd", amount: "15000000000" } }, sector: {} }, orbOutTodayUsd: 100_00000000n });
    expect(decideStart(o, { assets: ["x:ok-ok", "x:USDC"], mode: SPOT })?.step).toBe("policy");
  });

  test("the reserve floor refuses when the trade's cost, counted 1% above, would leave the sector below it", () => {
    // Free after this trade: 15_00000000n free - 100_00000000n trade = -8_500000000n free, under a floor of 200_00000000n.
    const o = orb({ rules: { orb: {}, sector: { reserve_floor_usd: { asset: "fiat:usd", amount: "20000000000" } } }, usd: { trade: 100_00000000n, committed: () => 0n, free: () => 15_00000000n, tradespace: () => 0n } });
    expect(decideStart(o, { assets: ["x:ok-ok", "x:USDC"], mode: SPOT })?.reason).toBe("entering would leave -8500000000 fiat:usd free, below the reserve floor of 20000000000; this one costs 10000000000, priced 1% above");
  });

  test("the reserve floor doesn't refuse when the free money stays above it", () => {
    const o = orb({ rules: { orb: {}, sector: { reserve_floor_usd: { asset: "fiat:usd", amount: "5000000000" } } }, usd: { trade: 100_00000000n, committed: () => 0n, free: () => 1_000_00000000n, tradespace: () => 0n } });
    expect(decideStart(o, { assets: ["x:ok-ok", "x:USDC"], mode: SPOT })).toBeNull();
  });

  test("the reserve floor is priced from your history, not assumed: an unmeasured floor refuses", () => {
    const o = orb({ rules: { orb: {}, sector: { reserve_floor_usd: { asset: "fiat:usd", amount: "1" } } }, usd: undefined });
    expect(decideStart(o, { assets: ["x:ok-ok", "x:USDC"], mode: SPOT })?.reason).toBe("the reserve floor limit is in USD and nothing could price this trade");
  });

  test("a close under the reserve floor still goes through", () => {
    const o = orb({ rules: { orb: {}, sector: { reserve_floor_usd: { asset: "fiat:usd", amount: "99999999999999999999" } } }, usd: { trade: 100_00000000n, committed: () => 0n, free: () => 0n, tradespace: () => 0n } });
    const close = decideClose(o, { id: 1, assets: ["x:a", "x:USDC"], state: "live", position: 10n, closable: 10n, stop: null, kills: { level: null, why: [], closesByYouOnly: false } }, "host");
    expect("refusal" in close).toBe(false);
  });

  test("the tradespace limit refuses when the trade would pass it, and lets a trade that fits", () => {
    // At risk 95_00000000n + trade 100_00000000n = 195_00000000n, over a 150_00000000n limit.
    const o = orb({ rules: { orb: {}, sector: {}, tradespace: { max_at_risk_usd: { asset: "fiat:usd", amount: "15000000000" } } }, usd: { trade: 100_00000000n, committed: () => 0n, free: () => 1_000_00000000n, tradespace: () => 95_00000000n } });
    expect(decideStart(o, { assets: ["x:ok-ok", "x:USDC"], mode: SPOT })?.reason).toBe("the tradespace would have 19500000000 fiat:usd at risk, over its limit of 15000000000");
    const within = orb({ rules: { orb: {}, sector: {}, tradespace: { max_at_risk_usd: { asset: "fiat:usd", amount: "20000000000" } } }, usd: { trade: 100_00000000n, committed: () => 0n, free: () => 1_000_00000000n, tradespace: () => 95_00000000n } });
    expect(decideStart(within, { assets: ["x:ok-ok", "x:USDC"], mode: SPOT })).toBeNull();
  });
});

describe("host caps and state moves", () => {
  test("a trade past max_trades_per_day refuses at explore time (build plan 6.9 Q6)", async () => {
    const h = await boot();
    const s = (await h.call("POST", "/sectors", { command_id: cmd(), name: "S", mode: "paper" })).body;
    await installEverythingOver(h.call, s.id);
    await h.call("PUT", `/sectors/${s.id}/policy`, { max_trades_per_day: 1 });
    const o = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: s.id, name: "O", network: "fault-net", extensions: ["fault-dex"] })).body;
    for (let i = 0; i < 200 && (await h.call("GET", `/orbs/${o.id}`)).body.state !== "connected"; i++) await Bun.sleep(25);

    const m1 = await startTrade(h, o, { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "10", asset: "paper:eth", decimals: 0 } } });
    expect(m1.status).toBe(201);

    // A second deployment can't run on an orb whose deployment is live, so the second deploy
    // takes its own orb in the same sector.
    const o2 = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: s.id, name: "O2", network: "fault-net", extensions: ["fault-dex"] })).body;
    for (let i = 0; i < 200 && (await h.call("GET", `/orbs/${o2.id}`)).body.state !== "connected"; i++) await Bun.sleep(25);

    // Actually deploy on o2: the second deployment's exploration must be declined at decide time
    // because the sector is at max_trades_per_day (1). 6.9 Q6: an exploration trades nowhere, so it
    // only starts when the sector caps pass and at least one lane is open. A sector cap fails
    // equally for every lane within a tick.
    const file = JSON.parse(require("fs").readFileSync(join(import.meta.dir, "../../../templates/one-trade.json"), "utf8"));
    (file.connections.venue.assets as string[]) = ["x:ok-ok-2", "x:USDC"];
    file.connections.venue.trade = "fault-dex"; // the orb's attached trade thread meets the lane (concepts/strategies.mdx)
    delete file.connections.qty; delete file.connections.trigger;
    const [buy, stop] = file.tree.children;
    if (buy && stop) {
      buy.fields = { side: "buy", type: "market", qty: { cel: "10" } };
      if (stop.fields?.qty?.cel === "qty") stop.fields.qty.cel = "10";
      if (stop.fields?.trigger_price?.cel === "trigger") stop.fields.trigger_price.cel = "0.01";
    }
    // A template is its file (10.1e): saved first, then deployed.
    const tpl = (await saveTemplate(h, file)).body;
    const dresp = await h.call("POST", "/deployments", { command_id: cmd(), version_id: tpl.version_id, orb_id: o2.id, trade: { spot: { assets: ["x:ok-ok-2", "x:USDC"], side: "buy", qty: { amount: "10", asset: "paper:eth", decimals: 0 } } }, interval: "1s", file: JSON.stringify(file), explore: "once" });
    const dep = dresp.body;
    expect(dep.id).toBeDefined();
    expect((await h.call("POST", `/deployments/${dep.id}/approve`, { values_hash: dep.values_hash })).status).toBeLessThan(300);
    // Wait several schedule ticks: the second mission must never exist because the sector is
    // at max_trades_per_day (1) — decideExploration refuses for every lane.
    await Bun.sleep(4_000);
    const missions = (await h.call("GET", "/missions?limit=100")).body as any[];
    expect(missions.some((m) => m.orb_id === o2.id)).toBe(false);
    const j = (await h.call("GET", `/sectors/${s.id}/journal`)).body as any[];
    expect(j.filter((e) => e.type === "mission.started")).toHaveLength(1);
    expect(j.some((e) => e.type === "blocked")).toBe(false);
  }, 30_000);

  test("max_open_missions counts only live and closing, not exploring", async () => {
    const h = await boot();
    const s = (await h.call("POST", "/sectors", { command_id: cmd(), name: "S", mode: "paper" })).body;
    await installEverythingOver(h.call, s.id);
    await h.call("PUT", `/sectors/${s.id}/policy`, { max_open_missions: 1 });
    const o = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: s.id, name: "O", network: "fault-net", extensions: ["fault-dex"] })).body;
    for (let i = 0; i < 200 && (await h.call("GET", `/orbs/${o.id}`)).body.state !== "connected"; i++) await Bun.sleep(25);

    const m1 = await startTrade(h, o, { spot: { assets: ["x:lost_request-ok", "x:USDC"], side: "buy", qty: { amount: "10", asset: "paper:eth", decimals: 0 } } });
    expect(m1.status).toBe(201);
    expect(m1.body.state).toBe("exploring");

    const m2 = await startTrade(h, o, { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "10", asset: "paper:eth", decimals: 0 } } });
    expect(m2.status).toBe(201);
  }, 30_000);
  test("a paper sector's trades aren't measured against the tradespace limit, and GET returns what PUT set", async () => {
    const h = await boot();
    const s = (await h.call("POST", "/sectors", { command_id: cmd(), name: "S", mode: "paper" })).body;
    await installEverythingOver(h.call, s.id);
    const set = (await h.call("PUT", "/tradespace/policy", { max_at_risk_usd: { asset: "fiat:usd", amount: "1" } })).body;
    expect((await h.call("GET", "/tradespace/policy")).body).toMatchObject(set);
    const o = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: s.id, name: "O", network: "paper-net", extensions: ["paper-dex"], starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }] })).body;
    for (let i = 0; i < 200 && (await h.call("GET", `/orbs/${o.id}`)).body.state !== "connected"; i++) await Bun.sleep(25);
    const m = await startTrade(h, o, { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "10", asset: "paper:eth", decimals: 0 } } });
    expect(m.status).toBe(201);
  }, 30_000);
  test("an open spot position reduces free() once (never twice) and a floor just under the holdings refuses the second entry", async () => {
    const { tradingWorld } = await import("../fixtures/trading-world");
    const w = await tradingWorld({ extensions: ["paper-dex"] });
    const orb = w.orb as { id: number };
    const trade = { spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "10", asset: "paper:eth", decimals: 0 } } };
    const m1 = await w.startTrade(trade as any, undefined, orb.id);
    expect(m1.status).toBe(201);
    for (let i = 0; i < 200 && (await w.call("GET", `/missions/${m1.body.id}`)).body.state !== "live"; i++) await new Promise((r) => setTimeout(r, 25));
    expect((await w.call("GET", `/missions/${m1.body.id}`)).body.state).toBe("live");
    await w.call("PUT", `/sectors/${w.sector.id}/policy`, { reserve_floor_usd: { asset: "fiat:usd", amount: "8000000000000" } }); // $80,000: correctly counted free stays ≈ $100k; a double-counted position would say ≈ $141k and let the second entry through
    const m2 = await w.startTrade(trade as any, undefined, orb.id);
    expect(m2.status).toBe(409);
    expect(String((m2.body as any)?.error ?? "").includes("below the reserve floor")).toBe(true);
    await w.close();
  }, 30_000);






  test("a sell that fills in part moves closing back to live, and a full resting fill closes live with by: venue_order", async () => {
    const { settleMission } = await import("../../src/trading/positions");
    const { append, readMissionJournal } = await import("../../src/trading/journal");
    const { accounts, post } = await import("../../src/trading/books");
    const { Database } = await import("bun:sqlite");
    const { migrate } = await import("../../src/infrastructure/database");
    const db = new Database(":memory:");
    migrate(db);
    db.exec("PRAGMA foreign_keys = OFF");
    db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'S', 'paper', 'active', '{}', 's', 'h', 1)").run();
    db.query("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 'user', 'closing', 'm1', 'h', 1)").run();
    const seq1 = append(db, { sector_id: 1, mission_id: 1, type: "fill", by: { kind: "door" }, cause: "a1", content: { action_id: "a1", mission_id: 1, assets: ["x:ETH", "x:USDC"], trade: { spot: { assets: ["x:ETH", "x:USDC"], side: "buy", qty: { amount: "10", asset: "paper:eth", decimals: 0 }, type: "market" } }, qty: { amount: "10", asset: "paper:eth", decimals: 0 }, price: "100", simulated: true, moved: [{ amount: "10", asset: "paper:eth", decimals: 0 }] } });
    post(db, { sectorId: 1, orbId: 1, seq: seq1, entry: "fill:1", legs: [{ account: accounts.position(1), money: { amount: "10", asset: "paper:eth", decimals: 0 } }, { account: accounts.platform, money: { amount: "-10", asset: "paper:eth", decimals: 0 } }] });
    // Partial sell: 4 sold, 6 remain, nothing in flight -> closing moves back to live
    const seq2 = append(db, { sector_id: 1, mission_id: 1, type: "fill", by: { kind: "door" }, cause: "a2", content: { action_id: "a2", mission_id: 1, assets: ["x:ETH", "x:USDC"], trade: { spot: { assets: ["x:ETH", "x:USDC"], side: "sell", qty: { amount: "4", asset: "paper:eth", decimals: 0 }, type: "market" } }, qty: { amount: "4", asset: "paper:eth", decimals: 0 }, price: "100", simulated: true, moved: [{ amount: "-4", asset: "paper:eth", decimals: 0 }] } });
    post(db, { sectorId: 1, orbId: 1, seq: seq2, entry: "fill:2", legs: [{ account: accounts.position(1), money: { amount: "-4", asset: "paper:eth", decimals: 0 } }, { account: accounts.platform, money: { amount: "4", asset: "paper:eth", decimals: 0 } }] });
    expect(settleMission(db, 1, { kind: "host" })).toBe("live");
    // Resting stop fills remaining 6 -> live moves to closed with by: "venue_order"
    const seq3 = append(db, { sector_id: 1, mission_id: 1, type: "fill", by: { kind: "door" }, cause: "a3", content: { action_id: "a3", mission_id: 1, assets: ["x:ETH", "x:USDC"], trade: { spot: { assets: ["x:ETH", "x:USDC"], side: "sell", qty: { amount: "6", asset: "paper:eth", decimals: 0 }, type: "market" } }, qty: { amount: "6", asset: "paper:eth", decimals: 0 }, price: "100", simulated: true, moved: [{ amount: "-6", asset: "paper:eth", decimals: 0 }] } });
    post(db, { sectorId: 1, orbId: 1, seq: seq3, entry: "fill:3", legs: [{ account: accounts.position(1), money: { amount: "-6", asset: "paper:eth", decimals: 0 } }, { account: accounts.platform, money: { amount: "6", asset: "paper:eth", decimals: 0 } }] });
    // The resting fill is the thread's report, so it settles by the thread (trading.ts record), as in production.
    // D3 (d1-d6-as-built.md): only a thread's fill is `venue_order`; a host close is `host`.
    expect(settleMission(db, 1, { kind: "thread", id: "1" }, true)).toBe("closed");
    const closed = readMissionJournal(db, 1).find((e) => e.type === "mission.closed")!;
    expect((closed.content as any).by).toBe("venue_order");
  });

  test("a second entry into a live mission past max_trades_per_run is journaled refused, and the mission stays live; a start is still blocked", async () => {
    const h = await boot();
    const s = (await h.call("POST", "/sectors", { command_id: cmd(), name: "S", mode: "paper" })).body;
    await installEverythingOver(h.call, s.id);
    const o = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: s.id, name: "O", network: "fault-net", extensions: ["fault-dex"] })).body;
    for (let i = 0; i < 200 && (await h.call("GET", `/orbs/${o.id}`)).body.state !== "connected"; i++) await Bun.sleep(25);
    const m = await startTrade(h, o, { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "10", asset: "paper:eth", decimals: 0 } } });
    expect(m.status).toBe(201);
    expect(m.body.state).toBe("live");
    await h.call("PUT", `/sectors/${s.id}/policy`, { max_trades_per_run: 1 });
    const tradeJson = { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 }, type: "market" } };
    h.db.exec("PRAGMA busy_timeout = 5000");
    const { admitEntry, journalRefusal, Refused: DoorRefused } = await import("../../src/trading/door");
    const { readTrade } = await import("../../src/modes");
    let refused: InstanceType<typeof DoorRefused> | null = null;
    try { admitEntry(h.db, m.body.id, o.id, readTrade(tradeJson), { kind: "user" }); } catch (error) { if (!(error instanceof DoorRefused)) throw error; refused = error; journalRefusal(h.db, s.id, m.body.id, "buy", error); }
    expect(refused?.step).toBe("policy");
    expect((await h.call("GET", `/missions/${m.body.id}`)).body.state).toBe("live");
    const j = (await h.call("GET", `/sectors/${s.id}/journal`)).body as any[];
    const entry = j.find((e) => e.type === "refused");
    expect(entry.content.side).toBe("buy");
    expect(entry.content.effect).toBeUndefined();
    expect(entry.content.step).toBe("policy");
  }, 30_000);
  // 9.3 Q1: the control screen reads what it edits — GET /sectors/:id and /orbs/:id carry the policy the PUT wrote.
  test("GET /sectors/:id and /orbs/:id return the policy the PUT wrote", async () => {
    const h = await boot();
    const s = (await h.call("POST", "/sectors", { command_id: cmd(), name: "S", mode: "paper" })).body;
    await installEverythingOver(h.call, s.id);
    const sectorPolicy = { max_open_missions: 2, dust_usd: "50000000", modes: ["spot"] };
    await h.call("PUT", `/sectors/${s.id}/policy`, sectorPolicy);
    const o = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: s.id, name: "O", network: "fault-net", extensions: ["fault-dex"] })).body;
    const orbPolicy = { max_per_trade: { asset: "fiat:usd", amount: "500000000" }, assets: [["x:ok-ok", "x:USDC"]] };
    await h.call("PUT", `/orbs/${o.id}/policy`, orbPolicy);
    expect((await h.call("GET", `/sectors/${s.id}`)).body.policy).toEqual(sectorPolicy);
    expect((await h.call("GET", `/orbs/${o.id}`)).body.policy).toEqual(orbPolicy);
  }, 30_000);
  test("tradespace.max_at_risk_usd refuses a trade that would cross it across two live sectors, and a paper sector trades untouched", async () => {
    const { tradingWorld } = await import("../fixtures/trading-world");
    const { createSector } = await import("../../src/tradespace/sectors");
    const { createOrb, connected } = await import("../../src/tradespace/orbs");
    const { setPriceSource } = await import("../../src/trading/valuation");
    const { setTradespacePolicy } = await import("../../src/tradespace/policy");
    const w = await tradingWorld({ extensions: ["paper-dex"] });
    setPriceSource(w.db, "parity-net");
    const sA = createSector(w.db, { command_id: "live-a", name: "A", mode: "live" }).sector;
    const sB = createSector(w.db, { command_id: "live-b", name: "B", mode: "live" }).sector;
    const orbA = createOrb(w.db, { command_id: "orb-a", sector_id: sA.id, name: "OA", network: "parity-net", extensions: [] }).orb; connected(w.db, orbA.id, null);
    const orbB = createOrb(w.db, { command_id: "orb-b", sector_id: sB.id, name: "OB", network: "parity-net", extensions: [] }).orb; connected(w.db, orbB.id, null);
    setTradespacePolicy(w.db, { max_at_risk_usd: { asset: "fiat:usd", amount: "1" } });
    const trade = { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 } } };
    const tA = await w.startTrade(trade as any, undefined, orbA.id);
    expect([tA.status, String((tA.body as any)?.error ?? "").includes("the tradespace would have")]).toEqual([409, true]);
    const tB = await w.startTrade(trade as any, undefined, orbB.id);
    expect([tB.status, String((tB.body as any)?.error ?? "").includes("the tradespace would have")]).toEqual([409, true]);
    const paper = await w.startTrade({ spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "10", asset: "paper:eth", decimals: 0 } } } as any, undefined, w.orb.id);
    expect(paper.status).toBe(201);
    await w.close();
  }, 30_000);

  test("a tradespace threshold breach reduces both live sectors' entries and leaves paper alone", async () => {
    const { tradingWorld } = await import("../fixtures/trading-world");
    const { createSector } = await import("../../src/tradespace/sectors");
    const { createOrb, connected } = await import("../../src/tradespace/orbs");
    const { setPriceSource } = await import("../../src/trading/valuation");
    const { setTradespacePolicy } = await import("../../src/tradespace/policy");
    const { append } = await import("../../src/trading/journal");
    const { accounts, post } = await import("../../src/trading/books");
    const w = await tradingWorld({ extensions: ["paper-dex"] });
    setPriceSource(w.db, "parity-net");
    const sA = createSector(w.db, { command_id: "live-a", name: "A", mode: "live" }).sector;
    const sB = createSector(w.db, { command_id: "live-b", name: "B", mode: "live" }).sector;
    const orbA = createOrb(w.db, { command_id: "orb-a", sector_id: sA.id, name: "OA", network: "parity-net", extensions: [] }).orb; connected(w.db, orbA.id, null);
    const orbB = createOrb(w.db, { command_id: "orb-b", sector_id: sB.id, name: "OB", network: "parity-net", extensions: [] }).orb; connected(w.db, orbB.id, null);
    // One filled buy in each live sector, so fills = 2 across the tradespace.
    for (const [sid, oid, mid] of [[sA.id, orbA.id, 1], [sB.id, orbB.id, 2]] as const) {
      w.db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (?, ?, 'user', 'live', ?, 'h', ?)", [mid, sid, `m${mid}`, Date.now()]);
      const tid = (w.db.query("SELECT id FROM threads WHERE orb_id = ? AND role = 'network'").get(oid) as { id: number }).id;
      w.db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, ?, ?, ?, ?, 'trade', ?, ?, 'done', 'user', ?)", [`a${mid}`, sid, oid, mid, tid, JSON.stringify({ spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 }, type: "market" } }), `a${mid}`, Date.now()]);
      const qty = { amount: "1", asset: "paper:eth", decimals: 0 };
      const seq = append(w.db, { sector_id: sid, mission_id: mid, type: "fill", by: { kind: "door" }, cause: `a${mid}`, content: { action_id: `a${mid}`, mission_id: mid, assets: ["x:OPEN", "x:USDC"], trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty, type: "market" } }, qty, price: "100", simulated: true } });
      post(w.db, { sectorId: sid, orbId: oid, seq, entry: `fill:a${mid}`, legs: [{ account: accounts.position(mid), money: qty }, { account: accounts.platform, money: { amount: "-1", asset: "paper:eth", decimals: 0 } }] });
    }
    setTradespacePolicy(w.db, { thresholds: [{ id: "t1", code: "fills > 0", effect: "reduce" }] });
    const trade = { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 } } };
    for (const oid of [orbA.id, orbB.id]) {
      const t = await w.startTrade(trade as any, undefined, oid);
      expect([t.status, String((t.body as any)?.error ?? "").includes("threshold t1")]).toEqual([409, true]);
    }
    const paper = await w.startTrade({ spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "10", asset: "paper:eth", decimals: 0 } } } as any, undefined, w.orb.id);
    expect(paper.status).toBe(201);
    await w.close();
  }, 30_000);

test("a tradespace threshold_flatten breach via the reflex closes missions in both live sectors and never paper", async () => {
    const { tradingWorld } = await import("../fixtures/trading-world");
    const { createSector } = await import("../../src/tradespace/sectors");
    const { createOrb, connected } = await import("../../src/tradespace/orbs");
    const { setPriceSource } = await import("../../src/trading/valuation");
    const { setTradespacePolicy } = await import("../../src/tradespace/policy");
    const { createThresholds } = await import("../../src/reflex/reflex");
    const { evaluateThreshold } = await import("../../src/composer/wasm");
    const { standingKills } = await import("../../src/trading/kills");
    const { append } = await import("../../src/trading/journal");
    const { accounts, post } = await import("../../src/trading/books");
    const { actionsOf } = await import("../../src/trading/positions");
    const w = await tradingWorld({ extensions: ["paper-dex"] });
    setPriceSource(w.db, "parity-net");
    const sA = createSector(w.db, { command_id: "live-a", name: "A", mode: "live" }).sector;
    const sB = createSector(w.db, { command_id: "live-b", name: "B", mode: "live" }).sector;
    const orbA = createOrb(w.db, { command_id: "orb-a", sector_id: sA.id, name: "OA", network: "parity-net", extensions: [] }).orb; connected(w.db, orbA.id, null);
    const orbB = createOrb(w.db, { command_id: "orb-b", sector_id: sB.id, name: "OB", network: "parity-net", extensions: [] }).orb; connected(w.db, orbB.id, null);
    // An open mission with a filled buy in each live sector; a paper mission, too.
    for (const [sid, oid, mid, pair] of [[sA.id, orbA.id, 1, ["x:OPEN", "x:USDC"]], [sB.id, orbB.id, 2, ["x:OPEN", "x:USDC"]], [w.sector.id, w.orb.id, 3, ["paper:eth", "paper:usdc"]]] as const) {
      w.db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (?, ?, 'user', 'live', ?, 'h', ?)", [mid, sid, `m${mid}`, Date.now()]);
      const tid = (w.db.query("SELECT id FROM threads WHERE orb_id = ? AND role = 'network'").get(oid) as { id: number }).id;
      w.db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, ?, ?, ?, ?, 'trade', ?, ?, 'done', 'user', ?)", [`a${mid}`, sid, oid, mid, tid, JSON.stringify({ spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 }, type: "market" } }), `a${mid}`, Date.now()]);
      const qty = { amount: "1", asset: "paper:eth", decimals: 0 };
      const seq = append(w.db, { sector_id: sid, mission_id: mid, type: "fill", by: { kind: "door" }, cause: `a${mid}`, content: { action_id: `a${mid}`, mission_id: mid, assets: [...pair], trade: { spot: { assets: [...pair], side: "buy", qty, type: "market" } }, qty, price: "100", simulated: true } });
      post(w.db, { sectorId: sid, orbId: oid, seq, entry: `fill:a${mid}`, legs: [{ account: accounts.position(mid), money: qty }, { account: accounts.platform, money: { amount: "-1", asset: "paper:eth", decimals: 0 } }] });
    }
    setTradespacePolicy(w.db, { thresholds: [{ id: "t1", code: "open_missions > 1", effect: "flatten" }] });
    const r = createThresholds({ db: () => w.db, trading: w.trading, evaluate: evaluateThreshold, log: () => {} });
    await r.checkThresholds(sA.id); await r.drain();
    // The kill stands in both live sectors; neither sees it in paper.
    expect(standingKills(w.db, sA.id).map((k: any) => k.id)).toContain("threshold_flatten:tradespace:t1");
    expect(standingKills(w.db, sB.id).map((k: any) => k.id)).toContain("threshold_flatten:tradespace:t1");
    expect(standingKills(w.db, w.sector.id).map((k: any) => k.id)).not.toContain("threshold_flatten:tradespace:t1");
    // Both live missions collected a close (sell) action; the paper mission did not.
    const sell = (mid: number) => actionsOf(w.db, mid).some((a: any) => a.trade?.spot?.side === "sell");
    expect(sell(1)).toBe(true);
    expect(sell(2)).toBe(true);
    expect(sell(3)).toBe(false);
    const paperMission = w.db.query("SELECT state FROM missions WHERE id = 3").get() as { state: string };
    expect(paperMission.state).toBe("live");
    // Re-entry is blocked in both live sectors; paper trades on.
    const trade = { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 } } };
    for (const oid of [orbA.id, orbB.id]) {
      const t = await w.startTrade(trade as any, undefined, oid);
      expect([t.status, String((t.body as any)?.error ?? "").includes("threshold_flatten:tradespace:t1") || String((t.body as any)?.error ?? "").includes("threshold t1")]).toEqual([409, true]);
    }
    const paper = await w.startTrade({ spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "10", asset: "paper:eth", decimals: 0 } } } as any, undefined, w.orb.id);
    expect(paper.status).toBe(201);
    // Lifting the flatten kill clears both sectors at once.
    await w.trading.lift(sA.id, "threshold_flatten:tradespace:t1");
    expect(standingKills(w.db, sA.id)).toEqual([]);
    expect(standingKills(w.db, sB.id)).toEqual([]);
    await w.close();
  }, 30_000);

  test("a real live position in sector A, under the cap alone, makes a fitting trade in sector B over it", async () => {
    const { tradingWorld } = await import("../fixtures/trading-world");
    const { createSector } = await import("../../src/tradespace/sectors");
    const { createOrb, connected } = await import("../../src/tradespace/orbs");
    const { setPriceSource } = await import("../../src/trading/valuation");
    const { setTradespacePolicy } = await import("../../src/tradespace/policy");
    const { append } = await import("../../src/trading/journal");
    const { accounts, post } = await import("../../src/trading/books");
    const w = await tradingWorld({ extensions: ["paper-dex"] });
    setPriceSource(w.db, "parity-net");
    const sA = createSector(w.db, { command_id: "live-a", name: "A", mode: "live" }).sector;
    const sB = createSector(w.db, { command_id: "live-b", name: "B", mode: "live" }).sector;
    const orbA = createOrb(w.db, { command_id: "orb-a", sector_id: sA.id, name: "OA", network: "parity-net", extensions: [] }).orb; connected(w.db, orbA.id, null);
    const orbB = createOrb(w.db, { command_id: "orb-b", sector_id: sB.id, name: "OB", network: "parity-net", extensions: [] }).orb; connected(w.db, orbB.id, null);
    // A real live position in A: an open mission, a filled buy (journal + books), whose risk is a
    // little under 400 USD on parity-net's quote (250 USD per coin + the entry's buffer).
    w.db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, ?, 'user', 'live', 'm1', 'h', ?)", [sA.id, Date.now()]);
    const tidA = (w.db.query("SELECT id FROM threads WHERE orb_id = ? AND role = 'network'").get(orbA.id) as { id: number }).id;
    w.db.run("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('a1', ?, ?, 1, ?, 'trade', ?, 'a1', 'done', 'user', ?)", [sA.id, orbA.id, tidA, JSON.stringify({ spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 }, type: "market" } }), Date.now()]);
    const qty = { amount: "1", asset: "paper:eth", decimals: 0 };
    const seq = append(w.db, { sector_id: sA.id, mission_id: 1, type: "fill", by: { kind: "door" }, cause: "a1", content: { action_id: "a1", mission_id: 1, assets: ["x:OPEN", "x:USDC"], trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty, type: "market" } }, qty, price: "100", simulated: true } });
    post(w.db, { sectorId: sA.id, orbId: orbA.id, seq, entry: "fill:a1", legs: [{ account: accounts.position(1), money: qty }, { account: accounts.platform, money: { amount: "-1", asset: "paper:eth", decimals: 0 } }] });
    setTradespacePolicy(w.db, { max_at_risk_usd: { asset: "fiat:usd", amount: "40000000000" } });
    const trade = { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 } } };
    // risk(A) alone and risk(this trade in B) alone are each under 400 USD (parity values a coin
    // at 250 USD; the door adds a buffer), but risk(A) + risk(B) = ~505 > 400: only the tradespace
    // summation explains the refusal in B.
    const tB = await w.startTrade(trade as any, undefined, orbB.id);
    expect([tB.status, String((tB.body as any)?.error ?? "").includes("the tradespace would have")]).toEqual([409, true]);
    // The same entry is refused in A anyway (the seeded position + this trade would exceed it).
    const tA = await w.startTrade(trade as any, undefined, orbA.id);
    expect([tA.status, String((tA.body as any)?.error ?? "").includes("the tradespace would have")]).toEqual([409, true]);
    // A paper sector trades untouched.
    const paper = await w.startTrade({ spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "10", asset: "paper:eth", decimals: 0 } } } as any, undefined, w.orb.id);
    expect(paper.status).toBe(201);
    await w.close();
  }, 30_000);

  test("a live orb holding an unpriceable coin refuses the trade rather than guessing the limit", async () => {
    const { tradingWorld } = await import("../fixtures/trading-world");
    const { createSector } = await import("../../src/tradespace/sectors");
    const { createOrb, connected } = await import("../../src/tradespace/orbs");
    const { setPriceSource } = await import("../../src/trading/valuation");
    const { post, accounts } = await import("../../src/trading/books");
    const w = await tradingWorld({ extensions: ["paper-dex"] });
    setPriceSource(w.db, "quote-dex");
    const sA = createSector(w.db, { command_id: "live-a", name: "A", mode: "live" }).sector;
    const orbA = createOrb(w.db, { command_id: "orb-a", sector_id: sA.id, name: "OA", network: "parity-net", extensions: [] }).orb;
    connected(w.db, orbA.id, null);
    w.db.query("UPDATE sectors SET policy = ? WHERE id = ?").run(JSON.stringify({ reserve_floor_usd: { asset: "fiat:usd", amount: "1" } }), sA.id);
    // The sector holds a coin the price source quotes with no bids or asks.
    post(w.db, { sectorId: sA.id, orbId: orbA.id, seq: 0, entry: "seed", legs: [{ account: accounts.asset("x:SILENT"), money: { amount: "5", asset: "x:SILENT", decimals: 0 } }, { account: accounts.platform, money: { amount: "-5", asset: "x:SILENT", decimals: 0 } }] });
    const trade = { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 } } };
    const t = await w.startTrade(trade as any, undefined, orbA.id);
    expect([t.status, String((t.body as any)?.error ?? "").includes("can't be valued")]).toEqual([409, true]);
    await w.close();
  }, 30_000);

  test("a live sector's own threshold reads the sector's facts, not the tradespace's", async () => {
    const { tradingWorld } = await import("../fixtures/trading-world");
    const { createSector } = await import("../../src/tradespace/sectors");
    const { createOrb, connected } = await import("../../src/tradespace/orbs");
    const { setPriceSource } = await import("../../src/trading/valuation");
    const { setTradespacePolicy } = await import("../../src/tradespace/policy");
    const w = await tradingWorld({ extensions: ["paper-dex"] });
    setPriceSource(w.db, "parity-net");
    const sA = createSector(w.db, { command_id: "live-a", name: "A", mode: "live" }).sector;
    const sB = createSector(w.db, { command_id: "live-b", name: "B", mode: "live" }).sector;
    const orbA = createOrb(w.db, { command_id: "orb-a", sector_id: sA.id, name: "OA", network: "parity-net", extensions: [] }).orb; connected(w.db, orbA.id, null);
    const orbB = createOrb(w.db, { command_id: "orb-b", sector_id: sB.id, name: "OB", network: "parity-net", extensions: [] }).orb; connected(w.db, orbB.id, null);
    // A live mission sits only in B: the tradespace has one open mission, sector A has none.
    w.db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, ?, 'user', 'live', 'm1', 'h', ?)", [sB.id, Date.now()]);
    w.db.query("UPDATE sectors SET policy = ? WHERE id = ?").run(JSON.stringify({ thresholds: [{ id: "s1", code: "open_missions > 1", effect: "reduce" }] }), sA.id);
    const trade = { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 } } };
    const t = await w.startTrade(trade as any, undefined, orbA.id);
    expect([t.status, String((t.body as any)?.error ?? "").includes("threshold s1")]).toEqual([201, false]);
    // With the tradespace threshold added, the same entry reads the shared facts and is refused by t1.
    setTradespacePolicy(w.db, { thresholds: [{ id: "t1", code: "open_missions > 1", effect: "reduce" }] });
    const t2 = await w.startTrade(trade as any, undefined, orbA.id);
    expect([t2.status, String((t2.body as any)?.error ?? "").includes("threshold t1")]).toEqual([409, true]);
    await w.close();
  }, 30_000);

  test("a tradespace threshold_reduce breach via the reflex blocks both live sectors until either clears it", async () => {
    const { tradingWorld } = await import("../fixtures/trading-world");
    const { createSector } = await import("../../src/tradespace/sectors");
    const { createOrb, connected } = await import("../../src/tradespace/orbs");
    const { setPriceSource } = await import("../../src/trading/valuation");
    const { setTradespacePolicy } = await import("../../src/tradespace/policy");
    const { createThresholds } = await import("../../src/reflex/reflex");
    const { evaluateThreshold } = await import("../../src/composer/wasm");
    const { standingKills } = await import("../../src/trading/kills");
    const w = await tradingWorld({ extensions: ["paper-dex"] });
    setPriceSource(w.db, "parity-net");
    const sA = createSector(w.db, { command_id: "live-a", name: "A", mode: "live" }).sector;
    const sB = createSector(w.db, { command_id: "live-b", name: "B", mode: "live" }).sector;
    const orbA = createOrb(w.db, { command_id: "orb-a", sector_id: sA.id, name: "OA", network: "parity-net", extensions: [] }).orb; connected(w.db, orbA.id, null);
    const orbB = createOrb(w.db, { command_id: "orb-b", sector_id: sB.id, name: "OB", network: "parity-net", extensions: [] }).orb; connected(w.db, orbB.id, null);
    // Six open missions in A: the tradespace's open-missions count is 6 > 5.
    for (let i = 1; i <= 6; i++) w.db.run("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (?, ?, 'user', 'live', ?, 'h', ?)", [i, sA.id, `m${i}`, Date.now()]);
    setTradespacePolicy(w.db, { thresholds: [{ id: "t1", code: "open_missions > 5", effect: "reduce" }] });
    const r = createThresholds({ db: () => w.db, trading: w.trading, evaluate: evaluateThreshold, log: () => {} });
    const trade = { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 } } };
    expect(standingKills(w.db, sB.id)).toEqual([]);
    // Run the reflex for A: it raises the tradespace kill in A's own journal.
    await r.checkThresholds(sA.id); await r.drain();
    expect(standingKills(w.db, sA.id).map((k: any) => k.id)).toContain("threshold_reduce:tradespace:t1");
    // B reads the same kill through the fold: B's entries are blocked, A's too.
    expect(standingKills(w.db, sB.id).map((k: any) => k.id)).toContain("threshold_reduce:tradespace:t1");
    for (const oid of [orbA.id, orbB.id]) {
      const t = await w.startTrade(trade as any, undefined, oid);
      expect([t.status, String((t.body as any)?.error ?? "").includes("threshold_reduce:tradespace:t1") || String((t.body as any)?.error ?? "").includes("threshold t1")]).toEqual([409, true]);
    }
    const paper = await w.startTrade({ spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "10", asset: "paper:eth", decimals: 0 } } } as any, undefined, w.orb.id);
    expect(paper.status).toBe(201);
    // Closing two of A's missions brings the count to 4 <= 5; B's reflex run then lifts the kill for both.
    w.db.run("UPDATE missions SET state = 'closed' WHERE id IN (1, 2)");
    await r.checkThresholds(sB.id); await r.drain();
    expect(standingKills(w.db, sA.id)).toEqual([]);
    expect(standingKills(w.db, sB.id)).toEqual([]);
    const tA = await w.startTrade(trade as any, undefined, orbA.id);
    expect(tA.status).toBe(201);
    await w.close();
  }, 30_000);


});

  test("model_calls_per_day round-trips through the sector policy, and a negative is refused", async () => {
    const h = await boot();
    const s = (await h.call("POST", "/sectors", { command_id: cmd(), name: "S", mode: "paper" })).body;
    await installEverythingOver(h.call, s.id);
    const ok = await h.call("PUT", `/sectors/${s.id}/policy`, { model_calls_per_day: 1 });
    expect(ok.status).toBe(200);
    expect((await h.call("GET", `/sectors/${s.id}`)).body.policy.model_calls_per_day).toBe(1);
    const bad = await h.call("PUT", `/sectors/${s.id}/policy`, { model_calls_per_day: -1 });
    expect(bad.status).toBe(400);
  }, 30_000);

  // 9.2c Q7: every role carries its own budget of the same number; yesterday's turns and the user's chats are not model turns.
  test("the model's daily budget is counted per role on today's turns only", async () => {
    const { budgetLeft } = await import("../../src/reflex/adjustments");
    const { Database } = await import("bun:sqlite");
    const { migrate } = await import("../../src/infrastructure/database");
    const db = new Database(":memory:");
    migrate(db);
    db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'S', 'paper', 'active', '" + "{\"model_calls_per_day\":2}" + "', 's', 'h', 1)").run();
    const now = Date.now();
    const day = Math.floor(now / 86_400_000) * 86_400_000;
    const put = (type: string, by: string, at: number, seq: number) => db.query("INSERT INTO journal (sector_id, mission_id, seq, type, at, visible_at, by_kind, by_id, cause, content) VALUES (1, null, ?, ?, ?, ?, ?, null, null, '{}')").run(seq, type, at, at, by);
    put("issue.said", "compliance", now, 1);
    put("issue.said", "compliance", day - 1, 2);
    put("scout.said", "scout", now, 3);
    put("scout.failed", "scout", now, 4);
    put("issue.chat", "user", now, 5);
    expect(budgetLeft(db, "compliance", 1)).toBe(1);
    expect(budgetLeft(db, "scout", 1)).toBe(0);
    expect(budgetLeft(db, "manager", 1)).toBe(2);
  });

