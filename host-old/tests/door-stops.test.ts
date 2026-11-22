// Part 2A (step 9.4a): moving a resting stop — door rules 27 & 28.
// Runs in-process against trading (tradingWorld), like door.test.ts.
import { afterEach, describe, expect, test } from "bun:test";
import { tradingWorld, type TradingWorld } from "./fixtures/trading-world";

const worlds: TradingWorld[] = [];
afterEach(async () => {
  for (const w of worlds.splice(0)) await w.close().catch(() => {});
});

async function until(check: () => Promise<boolean>, ms = 8000, what = "") {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await Bun.sleep(20);
  }
  throw new Error(`timed out waiting ${what}`);
}

const ASSETS = ["x:ok-ok", "x:USDC"] as const;
const stop = (h: TradingWorld, id: number, trigger: string) => h.call("POST", `/missions/${id}/stop`, { trigger_price: trigger });
const mission = (h: TradingWorld, id: number) => h.mission(id);
const settled = (h: TradingWorld, id: number, state: string) =>
  until(async () => { const m = await mission(h, id); return m.state === state && !m.pending; }, 8000, `mission ${id} ${state}`);

async function live() {
  const w = await tradingWorld();
  worlds.push(w);
  const m = (await w.start([...ASSETS], "10")).body;
  await settled(w, m.id, "live");
  return { w, m };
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
});
