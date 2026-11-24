// Part 2A (step 9.4a): moving a resting stop — door rules 27 & 28.
// Runs in-process against trading (tradingWorld), like door.test.ts.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { tradingWorld, type TradingWorld } from "../fixtures/trading-world";
import { waitUntil } from "../fixtures/wait";

let shared: TradingWorld;
let pairIdx = 0;
beforeAll(async () => {
  shared = await tradingWorld();
}, 30_000);
afterAll(async () => {
  await shared?.close().catch(() => {});
}, 30_000);

async function until(check: () => Promise<boolean>, ms = 8000, what = "") {
  await waitUntil(check, what || "condition", { timeoutMs: ms, intervalMs: 15 });
}

const ASSETS = ["x:ok-ok", "x:USDC"] as const;
const stop = (h: TradingWorld, id: number, trigger: string) => h.call("POST", `/missions/${id}/stop`, { trigger_price: trigger });
const mission = (h: TradingWorld, id: number) => h.mission(id);
const settled = (h: TradingWorld, id: number, state: string) =>
  until(async () => { const m = await mission(h, id); return m.state === state && !m.pending; }, 8000, `mission ${id} ${state}`);

async function live() {
  const pair = [`x:ok-ok${++pairIdx}`, "x:USDC"] as const;
  const m = (await shared.start([...pair], "10")).body;
  await settled(shared, m.id, "live");
  return { w: shared, m };
}

const kinds = (m: any) => m.actions.map((a: any) => a.kind === "cancel" ? "cancel" : a.trade?.spot?.type === "stop_loss" ? "stop" : a.trade?.spot?.side === "buy" ? "open" : "close");
const restingStops = (m: any) => m.actions.filter((a: any) => a.kind === "trade" && a.trade?.spot?.type === "stop_loss" && a.state === "resting");
const triggerOf = (a: any) => a.trade?.spot?.trigger_price;

describe("moving a resting stop", () => {
  test("// proves: laws/door.27 — moving a sell stop up under a long cancels first, then places the new stop once the cancel is done, never two resting at once", async () => {
    const { w, m } = await live();
    const armed = (await stop(w, m.id, "0")).body;
    expect(triggerOf(armed.actions.at(-1))).toBe("0");
    expect(restingStops(armed)).toHaveLength(1);

    const moved = (await stop(w, m.id, "0.5")).body;
    // Two actions of one mission, in sequence: cancel of the old stop, then the new stop.
    expect(kinds(moved)).toEqual(["open", "stop", "cancel", "stop"]);
    const [open, oldStop, cancel, newStop] = moved.actions;
    expect(cancel.kind).toBe("cancel");
    expect((w.db.query("SELECT target_id FROM actions WHERE id = ?").get(cancel.id) as any).target_id).toBe(oldStop.id);
    expect(oldStop.state).toBe("done");
    expect(cancel.state).toBe("done");
    expect(newStop.state).toBe("resting");
    expect(triggerOf(newStop)).toBe("0.5");
    // Never two stops resting at once.
    expect(restingStops(moved)).toHaveLength(1);
    expect(restingStops(moved)[0].id).toBe(newStop.id);
    // The new stop was sent only once the cancel was done: the cancel precedes it and is done.
    expect(moved.actions.indexOf(cancel)).toBeLessThan(moved.actions.indexOf(newStop));
    // The mission still holds its position.
    expect(moved.state).toBe("live");
    expect(moved.position).toBe("10");
  }, 60_000);

  test("// proves: threads/errors gate table (a close, a cancel, a stop: never waits, with every read on the way) — moving a stop reads the instrument urgently, for the cancel's owed stop too", async () => {
    const { w, m } = await live();
    await stop(w, m.id, "0");
    const asked: (boolean | undefined)[] = [];
    const reads: [string, boolean | undefined][] = [];
    const instrument = w.sb.instrument;
    const ask = w.sb.ask;
    w.sb.instrument = (scope, assets, o) => { asked.push(o?.urgent); return instrument(scope, assets, o); };
    w.sb.ask = (scope, name, input, o) => { reads.push([name, o?.urgent]); return ask(scope, name, input, o); };
    try {
      const moved = (await stop(w, m.id, "0.5")).body;
      expect(restingStops(moved)).toHaveLength(1);
    } finally {
      w.sb.instrument = instrument;
      w.sb.ask = ask;
    }
    // armStop's read and the owed stop's read after the cancel (door rule 29): each one urgent, so a shut gate holds none.
    expect(asked.length).toBeGreaterThanOrEqual(2);
    expect(asked.every((u) => u === true)).toBe(true);
    // And the move's quote: it doesn't wait on a shut gate either. (The sweep's status asks are asked on their own, so they
    // wait, as the gate table says; they aren't the move's.)
    const quotes = reads.filter(([name]) => name === "quote");
    expect(quotes.length).toBeGreaterThan(0);
    expect(quotes.filter(([, urgent]) => urgent !== true)).toEqual([]);
  }, 60_000);

  test("// proves: laws/door.27 — if the cancel fails, the owed stop is cleared and never placed", async () => {
    const { w, m } = await live();
    await stop(w, m.id, "0");
    const before = await mission(w, m.id);
    const resting = restingStops(before)[0];
    // Fabricate the move's first half (the venue's cancel is fault-dex's and cannot fail):
    // a cancel in flight carrying the owed stop, as armStop would have minted it.
    const cancelId = "act_cancel_failed";
    w.db.query(`INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, usd, trade_id, state, started_by, created_at)
      VALUES (?, ?, ?, ?, ?, 'cancel', ?, NULL, 0, ?, 'sent', 'user', ?)`)
      .run(cancelId, before.sector_id, w.orb.id, m.id, (w.db.query("SELECT thread_id FROM actions WHERE id = ?").get(resting.id) as any).thread_id, resting.id, resting.trade_id, Date.now());
    w.db.query("UPDATE actions SET ask_stop = ? WHERE id = ?").run(JSON.stringify({ trigger_price: "0.5" }), cancelId);

    w.trading.reported(w.orb.id, { action_id: cancelId, state: "rejected", reason: "the venue said no", at: Date.now() });
    await until(async () => (await mission(w, m.id)).actions.some((a: any) => a.id === cancelId && a.state === "failed"), 8000, "cancel to fail");

    const end = await mission(w, m.id);
    // The owed stop was cleared and never placed: the resting stop is untouched, no second stop exists.
    expect(restingStops(end)).toHaveLength(1);
    expect(restingStops(end)[0].id).toBe(resting.id);
    expect(end.actions.filter((a: any) => a.kind === "trade" && a.trade?.spot?.type === "stop_loss")).toHaveLength(1);
    const row = w.db.query("SELECT ask_stop FROM actions WHERE id = ?").get(cancelId) as any;
    expect(row.ask_stop).toBeNull();
  }, 60_000);

  test("// proves: laws/door.27 — if the old stop fills while being cancelled, the owed stop is cleared and never placed", async () => {
    const { w, m } = await live();
    await stop(w, m.id, "0");
    const before = await mission(w, m.id);
    const resting = restingStops(before)[0];
    const cancelId = "act_cancel_filled";
    // The resting stop's quantity, as asked.
    const qty = resting.trade.spot.qty;
    w.db.query(`INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, usd, trade_id, state, started_by, created_at)
      VALUES (?, ?, ?, ?, ?, 'cancel', ?, NULL, 0, ?, 'sent', 'user', ?)`)
      .run(cancelId, before.sector_id, w.orb.id, m.id, (w.db.query("SELECT thread_id FROM actions WHERE id = ?").get(resting.id) as any).thread_id, resting.id, resting.trade_id, Date.now());
    w.db.query("UPDATE actions SET ask_stop = ? WHERE id = ?").run(JSON.stringify({ trigger_price: "0.5" }), cancelId);

    // The old stop fills (its venue report) before the cancel is answered.
    w.trading.reported(w.orb.id, { action_id: resting.id, state: "filled", filled: qty, price: "100.000000", at: Date.now(), simulated: true, moved: [{ amount: String(-BigInt(qty.amount)), asset: qty.asset, decimals: qty.decimals }] });
    // Then the cancel itself is answered as filled (the venue was told).
    w.trading.reported(w.orb.id, { action_id: cancelId, state: "filled", at: Date.now() });

    await until(async () => (w.db.query("SELECT ask_stop FROM actions WHERE id = ?").get(cancelId) as any).ask_stop === null, 8000, "owed stop to be cleared");
    const end = await mission(w, m.id);
    expect(end.actions.filter((a: any) => a.kind === "trade" && a.trade?.spot?.type === "stop_loss")).toHaveLength(1);
    expect(restingStops(end)).toHaveLength(0);
    const row = w.db.query("SELECT ask_stop FROM actions WHERE id = ?").get(cancelId) as any;
    expect(row.ask_stop).toBeNull();
  }, 60_000);

  test("// proves: modes/spot/order-types/stop-loss \"Refused when\" — a sell stop at or above the price now is refused when armed, naming why: it would fire at once", async () => {
    const { w, m } = await live();
    const res = await stop(w, m.id, "1000000");
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("it would fire at once");
    const end = await mission(w, m.id);
    expect(restingStops(end)).toHaveLength(0);
    expect(end.position).toBe("10");
  }, 60_000);

  test("// proves: laws/door.28 — moving a sell stop down is refused naming both prices, and the resting stop is untouched", async () => {
    const { w, m } = await live();
    await stop(w, m.id, "0.5");
    const res = await stop(w, m.id, "0.25");
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("0.25");
    expect(res.body.error).toContain("0.5");
    const end = await mission(w, m.id);
    expect(kinds(end)).toEqual(["open", "stop"]);
    expect(restingStops(end)).toHaveLength(1);
    expect(triggerOf(restingStops(end)[0])).toBe("0.5");
  }, 60_000);

  test("// proves: laws/door.28 — moving to the equal trigger is refused as no change, naming the trigger", async () => {
    const { w, m } = await live();
    await stop(w, m.id, "0.5");
    const res = await stop(w, m.id, "0.5");
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("0.5");
    const end = await mission(w, m.id);
    expect(kinds(end)).toEqual(["open", "stop"]);
    expect(triggerOf(restingStops(end)[0])).toBe("0.5");
  }, 60_000);

  test("// proves: laws/door.28 — moving to a trigger at or above the current price is refused naming trigger and current price", async () => {
    const { w, m } = await live();
    await stop(w, m.id, "0.5");
    // fault-dex quotes every list at 1 (bid and ask), so the current price is 1.
    const res = await stop(w, m.id, "1.5");
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("1.5");
    expect(res.body.error).toContain("1");
    const end = await mission(w, m.id);
    expect(kinds(end)).toEqual(["open", "stop"]);
    expect(triggerOf(restingStops(end)[0])).toBe("0.5");
  }, 60_000);

  test("// proves: laws/door.27 — moving to an undeclared/invalid stop_loss_limit refuses 409 without cancelling the resting stop", async () => {
    const { w, m } = await live();
    await stop(w, m.id, "0.5");
    // fault-dex declares only market and stop_loss (not stop_loss_limit); moving with a limit price must refuse BEFORE cancelling.
    await expect(w.trading.armStop(m.id, "0.7", { kind: "user" }, { price: "0.69" })).rejects.toThrow(/doesn't declare|doesn't simulate/);
    const end = await mission(w, m.id);
    expect(kinds(end)).toEqual(["open", "stop"]);
    expect(restingStops(end)).toHaveLength(1);
    expect(triggerOf(restingStops(end)[0])).toBe("0.5");
  }, 60_000);

  test("// proves: laws/door.27 — a composer ask whose move cancel fails reports status failed instead of sent", async () => {
    const { w, m } = await live();
    await stop(w, m.id, "0.5");
    const first = restingStops(await mission(w, m.id))[0]!;
    const firstRow = w.db.query("SELECT thread_id, trade_id FROM actions WHERE id = ?").get(first.id) as { thread_id: number; trade_id: string };
    const askId = "ask_move_cancel_failed";
    const cancelId = "act_move_cancel_failed";
    const db = w.db;
    db.query(
      `INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, usd, trade_id, state, started_by, ask_id, ask_to, ask_stop, created_at)
       VALUES (?, ?, ?, ?, ?, 'cancel', ?, NULL, 0, ?, 'sent', 'composer', ?, 'venue', ?, ?)`
    ).run(cancelId, w.sector.id, w.orb.id, m.id, firstRow.thread_id, first.id, firstRow.trade_id, askId, JSON.stringify({ trigger_price: "0.7" }), Date.now());
    // Cancel fails at the venue -> stopAfterCancel clears ask_stop; reportOf must report "failed" (not "sent").
    w.trading.reported(w.orb.id, { action_id: cancelId, state: "rejected", at: Date.now(), reason: "cancel rejected by venue", simulated: true });
    await until(async () => (db.query("SELECT ask_stop FROM actions WHERE id = ?").get(cancelId) as { ask_stop: string | null })?.ask_stop === null, 5000, "ask_stop cleared");
    const { createDoorBridge } = await import("../../src/composer/door-bridge");
    const bridge = createDoorBridge({ db, deploymentId: 1, trading: w.trading });
    const report = await bridge({ id: askId, mission: m.id, block: "1", to: "venue", body: { order: { side: "sell", type: "stop_loss", trigger_price: 0.7 } } });
    expect(report.status).toBe("failed");
    expect(report.reason).toContain("cancel rejected by venue");
  }, 60_000);

  test("F1: moving a resting stop or arming a second stop on the wrong side of the price now is refused with 'it would fire at once'", async () => {
    const { w, m } = await live();
    // Arm first stop on half the position (5 of 10) at 0.5; fault-dex quotes 1.
    await w.trading.armStop(m.id, "0.5", { kind: "user" }, { qty: 5n });
    expect(restingStops(await mission(w, m.id))).toHaveLength(1);

    // Moving the resting stop to 1.5 (above price 1) must be refused by firesAtOnce before cancelling.
    const moveRes = await stop(w, m.id, "1.5");
    expect(moveRes.status).toBe(409);
    expect(moveRes.body.error).toContain("it would fire at once");

    // Arming a second additive stop on the remaining 5 at 1.5 while preResting exists must also be refused by firesAtOnce.
    await expect(w.trading.armStop(m.id, "1.5", { kind: "user" }, { qty: 5n })).rejects.toThrow(/it would fire at once/);
    const end = await mission(w, m.id);
    expect(restingStops(end)).toHaveLength(1);
    expect(triggerOf(restingStops(end)[0])).toBe("0.5");
  }, 60_000);

  test("F2: a numeric-qty move over a partly filled stop re-places protection at what is left instead of dropping the stop", async () => {
    const { w, m } = await live();
    // Arm initial stop for full 10 at 0.4.
    await w.trading.armStop(m.id, "0.4", { kind: "user" }, { qty: 10n });
    const oldStop = restingStops(await mission(w, m.id))[0]!;
    const qty = oldStop.trade.spot.qty;
    const row = w.db.query("SELECT thread_id, trade_id FROM actions WHERE id = ?").get(oldStop.id) as { thread_id: number; trade_id: string };
    const cancelId = "act_f2_cancel_partial";
    // Numeric-qty move asking for 10 at 0.6 while a partial fill of 4 lands on the old stop before cancel settles (6 left).
    w.db.query(
      `INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, usd, trade_id, state, started_by, ask_stop, created_at)
       VALUES (?, ?, ?, ?, ?, 'cancel', ?, NULL, 0, ?, 'sent', 'user', ?, ?)`
    ).run(cancelId, w.sector.id, w.orb.id, m.id, row.thread_id, oldStop.id, row.trade_id, JSON.stringify({ trigger_price: "0.6", qty: "10" }), Date.now());

    // Old stop partly fills 4 and cancels (leaving 6 held), then the cancel action finishes.
    w.trading.reported(w.orb.id, {
      action_id: oldStop.id,
      state: "cancelled",
      filled: { ...qty, amount: "4" },
      price: "1.00",
      at: Date.now(),
      simulated: true,
      moved: [{ amount: "-4", asset: qty.asset, decimals: qty.decimals }],
    });
    w.trading.reported(w.orb.id, { action_id: cancelId, state: "filled", at: Date.now() });

    await until(async () => restingStops(await mission(w, m.id)).some((a: any) => triggerOf(a) === "0.6"), 5000, "replacement stop at 0.6");
    const end = await mission(w, m.id);
    expect(end.position).toBe("6");
    // Must re-place protection at 6 (what is left), never drop the stop.
    const stops = restingStops(end);
    expect(stops).toHaveLength(1);
    expect(triggerOf(stops[0])).toBe("0.6");
    expect(stops[0].trade.spot.qty.amount).toBe("6");
  }, 60_000);
});
