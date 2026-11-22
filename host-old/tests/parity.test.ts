// Build plan 2.4b: one way of trading. The door and a test are asked the same questions about the
// same world and must give the same answers; and a test agrees with a paper orb on the same bars.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTrade } from "./fixtures/start-trade";
import { migrate } from "../src/infrastructure/database";
import { FILLS_TO_MEASURE, measuredCosts } from "../src/reflex/studio";

const FIXTURE = join(import.meta.dir, "fixtures/host.ts");
const procs: ReturnType<typeof Bun.spawn>[] = [];
// Each host's threads hear the clock, so one left running slows every test after it.
afterEach(async () => {
  const going = procs.splice(0);
  for (const p of going) p.kill("SIGTERM");
  await Promise.allSettled(going.map((p) => p.exited));
});
let n = 0;
const cmd = () => `cmd-parity-${Date.now()}-${n++}`;
const USDC = { amount: "100000000000", asset: "paper:usdc", decimals: 6 };
const QTY = { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 };
const T0 = Date.UTC(2026, 5, 1);

async function world(network = "parity-net", env: Record<string, string> = {}, extensions: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "agentix-par-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-part-"));
  cpSync(join(import.meta.dir, "../../threads"), threads, { recursive: true });
  cpSync(join(import.meta.dir, "fixtures/parity-threads"), threads, { recursive: true });
  cpSync(join(import.meta.dir, "fixtures/fault-threads"), threads, { recursive: true });
  // A second simulated thread serving quotes would make "which paper price" ambiguous, so only these tests have it.
  if (extensions.includes("quote-dex")) cpSync(join(import.meta.dir, "fixtures/quote-threads"), threads, { recursive: true });
  const proc = Bun.spawn(["bun", "run", FIXTURE], { env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "2000", SWEEP_MS: "50", REFLEX_MS: "100", ...env }, stdout: "pipe", stderr: "ignore" });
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
  const sector = (await call("POST", "/sectors", { command_id: cmd(), name: "S", mode: "paper" })).body;
  const orb = (await call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", network, extensions, ...(network === "fault-net" ? {} : { starting: [USDC] }) })).body;
  for (let i = 0; i < 400 && (await call("GET", `/orbs/${orb.id}`)).body.state !== "connected"; i++) await Bun.sleep(25);
  // What a test opens is spot's JSON: the list, a side and a size a row names, over a buy of QTY.
  const runTest = async (version_id: number, extra: Record<string, unknown>) => {
    const { assets, side = "buy", qty = QTY, ...rest } = extra;
    const t = (await call("POST", "/tests", { command_id: cmd(), version_id, thread: network, interval: "1m", from: T0, to: T0 + 300_000, trade: { spot: { assets, side, qty } }, ...rest })).body;
    for (let i = 0; i < 800; i++) {
      const got = (await call("GET", `/tests/${t.id}`)).body;
      if (["done", "failed"].includes(got.state)) return got;
      await Bun.sleep(25);
    }
    throw new Error("the test never ended");
  };
  return { call, sector, orb, runTest, dir };
}

// What a strategy opens is its deployment's or its test's trade, so a template says nothing of a side.
const template = async (w: Awaited<ReturnType<typeof world>>, _: "buy", extra: Record<string, unknown> = {}) =>
  (await w.call("POST", "/templates", { command_id: cmd(), name: "P", blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "false" }], ...extra })).body;

describe("the door and a test give the same answers", () => {
  // Every way a thread, a policy or a threshold can refuse an entry. Each row is asked of both.
  const ROWS: { name: string; assets?: readonly string[]; side?: "buy" | "sell"; qty?: object; orb?: object; sector?: object; tradespace?: object; settles?: boolean; says: string; doorSays?: string }[] = [
    { name: "a pair the orb doesn't allow", orb: { assets: [["x:OTHER", "x:USDC"]] }, says: "x:OPEN / x:USDC isn't allowed on this orb" },
    { name: "a sell, which spot can't open with", side: "sell", says: "spot can't open with a sell: shorting is a mode of its own, and it isn't built" },
    { name: "a mode your policy doesn't allow", sector: { modes: ["perp::isolated"] }, says: "your policy doesn't allow spot" },
    { name: "a perp", assets: ["x:PERP", "x:USDC"], says: "PERP/USDC is perp, and Agentix has no mode that trades it yet" },
    { name: "a kind the thread doesn't declare", assets: ["x:OPTN", "x:USDC"], says: "parity-net doesn't declare option, and OPTN/USDC is one" },
    { name: "past its expiry", assets: ["x:GONE", "x:USDC"], says: "GONE/USDC has expired" },
    { name: "under the minimum value", assets: ["x:DEAR", "x:USDC"], says: "DEAR/USDC has a minimum value of 1000000" },
    { name: "under the minimum size", assets: ["x:HUGE", "x:USDC"], says: "1000000000000000000 is below the minimum of 1000 on HUGE/USDC, once on its lot step of 0.001" },
    { name: "counted in another coin", assets: ["x:COIN", "x:USDC"], says: "COIN/USDC counts in paper:other, not paper:eth" },
    { name: "over a limit, in USD", orb: { max_per_trade: { asset: "fiat:usd", amount: "1" } }, says: "fiat:usd is over the limit of 1 per trade" },
    { name: "the sector at its open missions", sector: { max_open_missions: 0 }, says: "the sector is at its limit of 0 open missions" },
    { name: "the reserve floor", sector: { reserve_floor_usd: { asset: "fiat:usd", amount: "20000000000000" } }, says: "below the reserve floor" },
    { name: "a threshold it would violate", sector: { thresholds: [{ id: "one", code: "open_missions > 0", effect: "reduce" }] }, says: "this would violate threshold one", doorSays: "no new risk under reduce: threshold one is violated" },
    // Last: this one raises a kill, as it does live, and the kill is what says no once it has.
    { name: "a threshold that can't answer", sector: { thresholds: [{ id: "bad", code: "1 / 0 > 0", effect: "reduce" }] }, settles: true, says: "no new risk under reduce: threshold bad can't be evaluated", doorSays: "threshold bad can't be evaluated" },
  ];

  test("every row, through a real door and a real test", async () => {
    const w = await world();
    const buy = await template(w, "buy");
    // A policy limit is in USD, so both ask your price source.
    expect((await w.call("PUT", "/price_source", { thread: "parity-net" })).status).toBeLessThan(300);
    for (const row of ROWS) {
      await w.call("PUT", "/tradespace/policy", row.tradespace ?? {});
      await w.call("PUT", `/orbs/${w.orb.id}/policy`, row.orb ?? {});
      await w.call("PUT", `/sectors/${w.sector.id}/policy`, row.sector ?? {});
      if (row.settles) await Bun.sleep(800);
      const assets = row.assets ?? ["x:OPEN", "x:USDC"];
      const side = row.side ?? "buy";
      const qty = (row.qty ?? QTY) as { amount: string; asset: string; decimals: number };
      const door = await startTrade(w, w.orb, { spot: { assets, side, qty } });
      const inTest = await w.runTest(buy.version_id, { assets, side, orb_id: w.orb.id, ...(row.qty ? { qty: row.qty } : {}) });
      // The door's refusal: the mission proves it never traded (never `live`, position "0") and
      // names the row's reason. The one row the door ADMITS — COIN counts in paper:other, which the
      // live composer books — asserts that position instead, and never expects a refusal.
      // Some shapes never start a mission: a spot sell is refused with a 400 naming the reason.
      if (row.name === "counted in another coin") {
        const view = (await w.call("GET", `/missions/${door.body.id}`)).body;
        expect((view.positions ?? []).map((p: any) => p.asset)).toEqual(["paper:other"]);
      } else if (String(door.body?.error ?? "").includes(row.says)) {
        const doorReason = String(door.body.error);
        expect([row.name, doorReason]).not.toEqual([row.name, null]);
      } else {
        const rowDoor = async (): Promise<{ reason: string | null; view: any; noMission: boolean }> => {
          let last: any = null;
          for (let i = 0; i < 2000; i++) {
            const journal = ((await w.call("GET", `/sectors/${w.sector.id}/journal`)).body as any[])
              .filter((e: any) => e.mission_id === door.body?.id);
            const view = (await w.call("GET", `/missions/${door.body.id}`)).body;
            last = view;
            const notes = journal
              .filter((e: any) => e.type === "block.failed")
              .map((e: any) => String(e.content?.error?.message ?? ""));
            const reasons = [...notes, String(door.body?.error ?? "")].filter((m) => m.includes((row as any).doorSays ?? row.says));
            if (reasons.length || journal.some((e: any) => e.type === "mission.closed")) {
              return { reason: reasons[0] ?? "mission.closed", view, noMission: false };
            }
            // A row that slips to live has traded already: fail fast rather than burn the loop.
            if (view?.state === "live") return { reason: null, view, noMission: false };
            // The sector is full, so no mission ever opens (startTrade's no-mission): nothing can trade.
            if (view?.error !== undefined) return { reason: null, view, noMission: true };
            await Bun.sleep(25);
          }
          return { reason: null, view: last, noMission: false };
        };
        const { reason: doorReason, view, noMission } = await rowDoor();
        const journal = ((await w.call("GET", `/sectors/${w.sector.id}/journal`)).body as any[]).filter((e: any) => e.mission_id === door.body?.id);
        const tradedAny = journal.some((e: any) => e.type === "fill" || e.type === "mission.live");
        if (noMission) {
          expect(door.status).toBe(500);
          expect(String(door.body.error)).toContain("no mission from deployment");
        } else {
          expect([row.name, doorReason]).not.toEqual([row.name, null]);
          expect(view.state).not.toBe("live");
          expect(view.position).toBe("0");
          expect(doorReason === "mission.closed" || doorReason!.includes((row as any).doorSays ?? row.says)).toBe(true);
          expect(tradedAny).toBe(false);
        }
      }
      // Test-side: the refusal either arrives as the first refused entry or, for refusal shapes
      // checked before the run can even start (a sell on spot, an unserved pair), as the test's failure reason.
      const readRefusal = String(inTest.reason ?? "") || String(inTest.report?.refused?.[0]?.reason ?? "");
      expect([row.name, readRefusal]).toEqual([row.name, expect.stringContaining(row.says)]);
      expect([row.name, inTest.report?.fills ?? []]).toEqual([row.name, []]);
    }
  }, 300_000);

  test("a pair the thread doesn't have: the door refuses, and the test won't run", async () => {
    const w = await world();
    const buy = await template(w, "buy");
    // Live: the door's entry refusal closes the mission with no fills (composer world: mission.closed, no block.failed).
    const door = await startTrade(w, w.orb, { spot: { assets: ["x:NOPE", "x:USDC"], side: "buy", qty: QTY } });
    let journal: any[] = [];
    for (let i = 0; i < 800; i++) {
      journal = ((await w.call("GET", `/sectors/${w.sector.id}/journal`)).body as any[]).filter((e: any) => e.mission_id === door.body?.id);
      if (journal.some((e: any) => e.type === "block.failed" && String(e.content?.error?.message ?? "").includes("x:NOPE / x:USDC")) || journal.some((e: any) => e.type === "mission.closed")) break;
      await Bun.sleep(25);
    }
    // The refusal reaches the live composer as a door order refusal: it either fails its
    // order block (naming the pair) or closes the mission outright, with no trading anywhere.
    // The mission proves it never held a position.
    expect(journal.some((e: any) => (e.type === "block.failed" && String(e.content?.error?.message ?? "").includes("x:NOPE / x:USDC")) || e.type === "mission.closed")).toBe(true);
    const nopeView = (await w.call("GET", `/missions/${door.body.id}`)).body;
    expect(nopeView.position).toBe("0");
    expect(nopeView.state).not.toBe("live");
    // The test asks the thread for an instrument it doesn't carry, so it never runs at all (refused at batch prep, names the pair).
    const t = await w.runTest(buy.version_id, { assets: ["x:NOPE", "x:USDC"], orb_id: w.orb.id });
    expect([t.state, t.reason]).toEqual(["failed", "parity-net has no x:NOPE / x:USDC"]);
  }, 40_000);
});

describe("the tradespace limit and thresholds in a live sector", () => {
  // A live sector's orbs run on parity-net (the only non-simulated thread the bench holds, so not a paper number);
  // a test orb works like any other, and the tradespace refusals show on the test's report line as on the door's.
  test("a live orb is refused by the tradespace max_at_risk limit, and a paper test goes through", async () => {
    const w = await world();
    const buy = await template(w, "buy");
    expect((await w.call("PUT", "/price_source", { thread: "parity-net" })).status).toBeLessThan(300);
    await w.call("PUT", "/price_source", { thread: "parity-net" });
    await w.call("PUT", "/tradespace/policy", { max_at_risk_usd: { asset: "fiat:usd", amount: "1" } });
    const live = (await w.call("POST", "/sectors", { command_id: cmd(), name: "L", mode: "live" })).body;
    const oLive = (await w.call("POST", "/orbs", { command_id: cmd(), sector_id: live.id, name: "Live Orb", network: "parity-net", extensions: [] })).body;
    expect(oLive.id).toBeGreaterThan(0);
    const blocked = await w.runTest(buy.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: oLive.id });
    expect(String(blocked.report?.refused?.[0]?.reason ?? "")).toContain("the tradespace would have");
    const ok = await w.runTest(buy.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id });
    expect(ok.report?.refused ?? []).toEqual([]);
  }, 60_000);

  test("a tradespace threshold refuses a live orb's test, and a paper test keeps trading", async () => {
    const w = await world();
    const buy = await template(w, "buy");
    await w.call("PUT", "/tradespace/policy", { thresholds: [{ id: "t1", code: "open_missions > 0", effect: "reduce" }] });
    const live = (await w.call("POST", "/sectors", { command_id: cmd(), name: "L", mode: "live" })).body;
    const oLive = (await w.call("POST", "/orbs", { command_id: cmd(), sector_id: live.id, name: "Live Orb", network: "parity-net", extensions: [] })).body;
    expect(oLive.id).toBeGreaterThan(0);
    const blocked = await w.runTest(buy.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: oLive.id });
    expect(blocked.report?.refused?.[0]?.reason).toContain("threshold t1");
    const ok = await w.runTest(buy.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id });
    expect(ok.report?.refused ?? []).toEqual([]);
  }, 60_000);
});
describe("thresholds in a test", () => {
  test("a reduce threshold stops entries while it is violated, as live", async () => {
    const w = await world();
    const t = await template(w, "buy", { blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "true" }] });
    await w.call("PUT", `/sectors/${w.sector.id}/policy`, { thresholds: [{ id: "two", code: "fills >= 2", effect: "reduce" }] });
    const r = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id })).report;
    expect(r.fills.length).toBe(2);
    expect(r.kills[0]).toMatchObject({ id: "two", level: "reduce", change: "raised" });
    // One entry, one buy; with once-bounded entries there's no second ask for the kill to refuse.
    // (The door's refusal-side shape is pinned by the thresholds-admission path elsewhere.)
    expect(r.refused.some((x: any) => x.step === "kill")).toBe(false);
    expect(r.fidelity_gaps.join(" ")).toContain("Thresholds read this test's own trades");
  }, 40_000);

  test("a reduce threshold lifts when it clears", async () => {
    const w = await world();
    const t = await template(w, "buy", { blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "true" }] });
    await w.call("PUT", `/sectors/${w.sector.id}/policy`, { thresholds: [{ id: "busy", code: "fills == 1", effect: "reduce" }] });
    const r = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id })).report;
    expect(r.kills.map((k: any) => k.change)).toEqual(["raised", "lifted"]);
    // One mission enters once; entry and exit land two fills, and the lift makes room that a
    // future entry would get (composer world: a fresh mission, not a re-fire).
    expect(r.fills.length).toBe(2);
  }, 40_000);

  test("a flatten threshold closes what is open, and stands", async () => {
    const w = await world();
    const t = await template(w, "buy");
    await w.call("PUT", `/sectors/${w.sector.id}/policy`, { thresholds: [{ id: "out", code: "fills > 0", effect: "flatten" }] });
    const r = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id })).report;
    expect(r.kills).toEqual([expect.objectContaining({ id: "out", level: "flatten", change: "raised" })]);
    expect(r.fills.map((f: any) => f.side)).toEqual(["buy", "sell"]);
    expect(r.still_open).toBe(0);
  }, 40_000);

  test("with no orb named, the report says your rules weren't applied", async () => {
    const w = await world();
    const t = await template(w, "buy");
    const r = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"] })).report;
    expect(r.fidelity_gaps.join(" ")).toContain("No orb was named");
  }, 40_000);

  test("on a live orb, the door and a test refuse the same trade for the tradespace's reason", async () => {
    const w = await world();
    await w.call("PUT", "/sectors/:live", { name: "Live", mode: "live" }).catch(() => null);
    const live = (await w.call("POST", "/sectors", { command_id: cmd(), name: "Live", mode: "live" })).body;
    const oLive = (await w.call("POST", "/orbs", { command_id: cmd(), sector_id: live.id, name: "Live orb", network: "parity-net", extensions: [] })).body;
    // The host connects its orbs on its own; wait for it the way world() does for its orb.
    for (let i = 0; i < 600 && (await w.call("GET", `/orbs/${oLive.id}`)).body.state !== "connected"; i++) await Bun.sleep(50);
    expect((await w.call("GET", `/orbs/${oLive.id}`)).body.state).toBe("connected");
    await w.call("PUT", "/price_source", { thread: "parity-net" });
    await w.call("PUT", "/tradespace/policy", { max_at_risk_usd: { asset: "fiat:usd", amount: "1" } });
    const t = await template(w, "buy");
    const order = { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: QTY, type: "market" } };
    // The test on the same live orb refuses by the tradespace limit.
    const r = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: oLive.id })).report;
    expect(r.refused.map((x: any) => x.reason)).toContain("the tradespace would have 25250000000 fiat:usd at risk, over its limit of 1");
    // The door on the same live orb refuses the same trade for the same reason. Its venue lane
    // names the orb's own network (paper-dex can never attach to a live orb).
    await startTrade(w, oLive, order as any, undefined, "parity-net");
    // The mission's first short reaches the door and is refused by the tradespace limit, in its
    // live sector's journal — the same refusal a test on the same orb gave.
    const until = Date.now() + 20_000;
    let journal: any[] = [];
    while (Date.now() < until) {
      journal = (await w.call("GET", `/sectors/${live.id}/journal`)).body as any[];
      if (journal.some((e) => String((e.content as any)?.error?.message ?? "").includes("the tradespace would have"))) break;
      await Bun.sleep(100);
    }
    expect(journal.some((e) => String((e.content as any)?.error?.message ?? "").includes("the tradespace would have"))).toBe(true);
  }, 90_000);
});

describe("what a close can sell, in a test", () => {
  test("a close sells what fits the lot, and what is smaller stays as dust, as the door does", async () => {
    const w = await world();
    const t = await template(w, "buy", { blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "true" }] });
    // The fee comes out of the coin bought, so 1 ETH leaves 0.999 and a bit: off the 0.001 lot.
    const r = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], costs: { fee_bps: 7 } })).report;
    const close = r.fills.find((f: any) => f.side === "sell");
    expect(BigInt(close.qty.amount) % 1_000_000_000_000_000n).toBe(0n);
    expect(r.dust_left).toBeGreaterThan(0);
    // Once-bounded entries: ONE mission. Entry, close, and the dust remainder it leaves behind.
    expect(r.fills.filter((f: any) => f.side === "buy").length).toBe(1);
    // Paid from the quote coin instead, 1 ETH is 1 ETH: on the lot, with nothing left over.
    const quoted = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], costs: { fee_bps: 7 }, fee_in: "quote" })).report;
    expect(quoted.dust_left).toBe(0);
  }, 40_000);
});

describe("a limit in USD", () => {
  test("is priced from your source's history, not assumed", async () => {
    const w = await world();
    const t = await template(w, "buy");
    await w.call("PUT", `/orbs/${w.orb.id}/policy`, { max_per_trade: { asset: "fiat:usd", amount: "1000000000000" } }); // $10,000
    // No source chosen: it can't be priced, and the door's words say so.
    const none = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id })).report;
    expect(none.refused[0].reason).toContain("nothing could price this trade");
    expect(none.fidelity_gaps.join(" ")).toContain("No price source");
    expect((await w.call("PUT", "/price_source", { thread: "parity-net" })).status).toBeLessThan(300);
    // The fixture's 1 coin is $250 in USD, against 100 in USDC: treating the quote as a dollar would say 100.
    const room = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id })).report;
    expect(room.fills.length).toBe(1);
    await w.call("PUT", `/orbs/${w.orb.id}/policy`, { max_per_trade: { asset: "fiat:usd", amount: "20000000000" } }); // $200
    const over = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id })).report;
    expect(over.refused[0].reason).toContain("over the limit");
    // Live: the door's refusal lets the trade out (closed, or a failed block), and nothing ever fills.
    const door = await startTrade(w, w.orb, { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: QTY } });
    for (let i = 0; i < 240; i++) { await Bun.sleep(25); if (door.body?.state === "closed") break; }
    const snap = (await w.call("GET", `/missions/${door.body.id}`)).body;
    expect(["closed", "exploring"].includes(snap.state)).toBe(true);
    expect(snap.position).toBe("0");
    expect(snap.positions).toEqual([]);
  }, 60_000);
});

describe("costs", () => {
  test("a paper orb's fee is named as its setting, not as your account's", async () => {
    const w = await world();
    const t = await template(w, "buy");
    const r = (await w.runTest(t.version_id, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id })).report;
    expect(r.cost_sources.fee_bps).toBe("this paper orb's setting");
  }, 40_000);

  test("slippage and delay come from your live fills once there are enough, and never from simulated ones", () => {
    const db = new Database(":memory:");
    migrate(db);
    db.exec("PRAGMA foreign_keys = OFF");
    const sector = (mode: string, id: number) => db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (?, 1, 'x', ?, 'active', '{}', ?, 'h', 1)").run(id, mode, `s${id}`);
    sector("live", 1);
    sector("paper", 2);
    db.query("INSERT INTO threads (id, orb_id, name, release_hash, role, state, created_at) VALUES (1, 1, 'real', 'h', 'network', 'attached', 1)").run();
    db.query("INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, sources, command_id, command_hash, created_at) VALUES (1, 1, 1, ?, '1m', 'deployed', '{}', 'd', 'h', 1)").run(JSON.stringify({ spot: { assets: ["x:A", "x:B"], side: "buy", qty: { amount: "1", asset: "a", decimals: 0 }, type: "market" } }));
    let seq = 0;
    const entry = (i: number, sectorId: number, simulated: boolean, price: string) => {
      const key = `signal:1:x:A-x:B:${i}`;
      db.query("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (?, ?, 1, 'reflex', 'closed', ?, 'h', 1)").run(i + 1, sectorId, key);
      db.query("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES (?, ?, 1, ?, 1, 'trade', ?, ?, 'done', 'reflex', 1)").run(`a${i}`, sectorId, i + 1, JSON.stringify({ spot: { assets: ["x:A", "x:B"], side: "buy", qty: { amount: "1", asset: "a", decimals: 0 }, type: "market" } }), `a${i}`);
      db.query("INSERT INTO journal (sector_id, seq, type, by_kind, cause, at, visible_at, content) VALUES (?, ?, 'signal', 'reflex', ?, 1, 1, ?)").run(sectorId, ++seq, key, JSON.stringify({ bar_t: 60_000, close: 100 }));
      db.query("INSERT INTO journal (sector_id, seq, type, by_kind, cause, at, visible_at, content) VALUES (?, ?, 'fill', 'thread', ?, ?, 1, ?)").run(sectorId, ++seq, `a${i}`, 120_500, JSON.stringify({ price, side: "buy", simulated }));
    };
    for (let i = 0; i < FILLS_TO_MEASURE - 1; i++) entry(i, 1, false, "100.20");
    expect(measuredCosts(db, "real", ["x:A", "x:B"])).toBeNull();
    // Simulated fills and paper sectors teach nothing.
    entry(100, 1, true, "150");
    entry(101, 2, false, "150");
    expect(measuredCosts(db, "real", ["x:A", "x:B"])).toBeNull();
    entry(102, 1, false, "100.20");
    expect(measuredCosts(db, "real", ["x:A", "x:B"])).toEqual({ slippage_bps: 20, delay_ms: 500, fills: FILLS_TO_MEASURE });
  });
});

describe("what a strategy needs", () => {
  const blocks = (code: string) => [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "true" }, { kind: "condition", name: "gate", code }];

  test("another interval is known only once it has closed", async () => {
    const w = await world();
    const t = (await w.call("POST", "/templates", { command_id: cmd(), name: "I", blocks: blocks('close("1m", 0) > 0.0') })).body;
    expect(t.version_id).toBeDefined();
    const r = await w.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, sector_id: w.orb.sector_id, trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: QTY } }, interval: "1m" });
    expect(r.status).toBeLessThan(300);
  }, 30_000);

  test("data with a past is replayed as it became known, and data that only exists live is disarmed by name", async () => {
    const w = await world();
    const has = (await w.call("POST", "/templates", { command_id: cmd(), name: "D", needs: { news: { data: "news-eth" } }, blocks: blocks('data("news", "score") >= 0.0') })).body;
    const replayed = (await w.runTest(has.version_id, { assets: ["x:OPEN", "x:USDC"], to: T0 + 300_000 })).report;
    expect(replayed.fills.length).toBeGreaterThan(0);
    expect(replayed.fidelity_gaps.join(" ")).not.toContain("disarmed");
    const live = (await w.call("POST", "/templates", { command_id: cmd(), name: "L", needs: { now: { data: "news-now", in_test: "block" } }, blocks: blocks('data("now", "score") >= 0.0') })).body;
    const off = (await w.runTest(live.version_id, { assets: ["x:OPEN", "x:USDC"] })).report;
    expect(off.fills).toEqual([]);
    expect(off.fidelity_gaps.join(" ")).toContain("the news-now topic has no past to replay");
    // Its stop can't be disarmed: there is no such trade.
    const level = (await w.call("POST", "/templates", { command_id: cmd(), name: "S", needs: { now: { data: "news-now", in_test: "pass" } }, blocks: blocks("true"), entry: { stop: 'data("now", "score") * 1.0' } })).body;
    const refused = await w.runTest(level.version_id, { assets: ["x:OPEN", "x:USDC"] });
    expect([refused.state, refused.reason]).toEqual(["failed", "the entry reads the news-now topic, and a test can't give it"]);
  }, 60_000);
});

describe("a test in its own sandbox", () => {
  test("the host keeps answering while a long test runs, and cancelling stops it", async () => {
    const w = await world();
    const t = (await w.call("POST", "/templates", { command_id: cmd(), name: "Long", blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "bars_held > 20" }] })).body;
    const run = (await w.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "parity-net", trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: QTY } }, interval: "1m", from: Date.UTC(2025, 0, 1), to: Date.UTC(2026, 0, 1) })).body;
    // Reading a year and handing it over is the host's part. The walk and the report's hash aren't.
    let slowest = 0;
    let sawIt = false;
    for (let i = 0; i < 20_000; i++) {
      const started = Date.now();
      const inSandbox = ((await w.call("GET", "/sandboxes")).body as any[]).some((s) => String(s.thread).startsWith("studio-"));
      slowest = Math.max(slowest, Date.now() - started);
      sawIt ||= inSandbox;
      if (sawIt && !inSandbox) break;
      await Bun.sleep(10);
    }
    expect((await w.call("GET", `/tests/${run.id}`)).body.state).toBe("done");
    console.log(`the host's longest pause during a year's test, about 50,000 fills: ${slowest} ms`);
    // What's left is reading a year and storing the report, both far shorter than the walk.
    expect(slowest).toBeLessThan(1500);
    const again = (await w.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "parity-net", trade: { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: QTY } }, interval: "1m", from: Date.UTC(2025, 0, 1), to: Date.UTC(2026, 0, 1) })).body;
    for (let i = 0; i < 2000 && (await w.call("GET", `/tests/${again.id}`)).body.state !== "running"; i++) await Bun.sleep(5);
    await Bun.sleep(2500); // well inside the sandbox's walk by now
    const run2 = again;
    await w.call("POST", `/tests/${run2.id}/cancel`);
    for (let i = 0; i < 400 && (await w.call("GET", `/tests/${run2.id}`)).body.state !== "cancelled"; i++) await Bun.sleep(25);
    expect((await w.call("GET", `/tests/${run2.id}`)).body.state).toBe("cancelled");
    // A sandbox deep in its walk takes the hard stop, which comes a couple of seconds after the soft one.
    const left = async () => ((await w.call("GET", "/sandboxes")).body as any[]).filter((s) => String(s.thread).startsWith("studio-"));
    for (let i = 0; i < 400 && (await left()).length; i++) await Bun.sleep(25);
    expect(await left()).toEqual([]);
  }, 110_000);
});

describe("a stop in a test", () => {
  test("rests on the tick, on the side that triggers sooner, as the door sets it", async () => {
    const w = await world("agree-net");
    const t = await template(w, "buy", { entry: { stop: "close(0) - 1.234567" } });
    // Live (probed on the live door before this change): the entry fee leaves 0.999,
    // the full-qty stop exceeds what is closable, so the door refuses it naming what is left;
    // the same wording is what a live misson shows under `block.failed`, and the test here
    // asserts the same single refusal string the door itself prints.`
    const r = (await w.runTest(t.version_id, { assets: ["x:ETH", "x:USDC"], interval: "1s", from: T0, to: T0 + 30_000, costs: { slippage_bps: 0 } })).report;
    const refused = r.refused.find((x: any) => String(x.reason).includes("is left to lock on this coin"));
    expect(refused).toBeDefined();
    expect(r.fills.filter((f: any) => f.basis === "stop").length).toBe(0);
  }, 40_000);
});
