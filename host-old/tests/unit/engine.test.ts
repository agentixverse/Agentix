// Build plan 1.2: the one engine. Decide and apply as plain functions: no database, no clock.
import { describe, expect, test } from "bun:test";
import { apply, type Book, decideClose, decideEntry, decideExploration, decideStart, decideStop, type MissionView, missionOf, NO_KILLS, orbOf, type OrbView, settle } from "../../src/trading/engine";

const SPOT = "spot";
const orb = (o: Partial<OrbView> = {}): OrbView => ({
  id: 1, sectorId: 1, state: "connected", sectorActive: true, trades: true, openMissions: 0,
  rules: { orb: {}, sector: {} }, kills: NO_KILLS, ...o,
});
const mission = (m: Partial<MissionView> = {}): MissionView => ({ id: 9, assets: ["x:a", "x:USDC"], state: "live", position: 10n, closable: 10n, stop: null, kills: NO_KILLS, ...m });

describe("decide", () => {
  test("starting: scope, the thread, the pair, kills, then policy, each with its reason", () => {
    expect(decideStart(orb(), { assets: ["x:a", "x:USDC"], mode: SPOT })).toBeNull();
    expect(decideStart(orb({ state: "archived" }), { assets: ["x:a", "x:USDC"], mode: SPOT })?.step).toBe("scope");
    expect(decideStart(orb({ trades: false }), { assets: ["x:a", "x:USDC"], mode: SPOT })?.step).toBe("kind");
    // S5 withdrawn (state-machine.mdx:516): a coin may be held by several missions, so a second start isn't busy.
    expect(decideStart(orb(), { assets: ["x:a", "x:USDC"], mode: SPOT })).toBeNull();
    expect(decideStart(orb({ kills: { level: "reduce", why: ["you pressed it"] } }), { assets: ["x:a", "x:USDC"], mode: SPOT })).toEqual({ step: "kill", reason: "no new risk under reduce: you pressed it" });
    const rules = (orbRules: object, sector: object = {}) => ({ rules: { orb: orbRules, sector } });
    expect(decideStart(orb(rules({ assets: [["x:b", "x:USDC"]] })), { assets: ["x:a", "x:USDC"], mode: SPOT })?.reason).toBe("x:a / x:USDC isn't allowed on this orb");
    // A policy limit is in USD, measured before the door's transaction; nothing measured refuses.
    const usd = (trade: bigint, committed = 0n) => ({ usd: { trade, committed: () => committed, free: () => 2n ** 256n, tradespace: () => 0n } });
    expect(decideStart(orb(rules({ max_per_trade: { asset: "fiat:usd", amount: "4" } })), { assets: ["x:a", "x:USDC"], mode: SPOT })?.reason).toBe("the per-trade limit is in USD and nothing could price this trade");
    expect(decideStart(orb({ ...rules({ max_per_trade: { asset: "fiat:usd", amount: "4" } }), ...usd(5n) }), { assets: ["x:a", "x:USDC"], mode: SPOT })?.reason).toBe("5 fiat:usd is over the limit of 4 per trade");
    expect(decideStart(orb({ ...rules({ max_position: { asset: "fiat:usd", amount: "12" } }), ...usd(5n, 8n) }), { assets: ["x:a", "x:USDC"], mode: SPOT })?.reason).toBe("13 fiat:usd would pass the limit of 12");
    expect(decideStart(orb({ ...rules({ max_position: { asset: "fiat:usd", amount: "13" } }), ...usd(5n, 8n) }), { assets: ["x:a", "x:USDC"], mode: SPOT })).toBeNull();
    // Your mandate is the modes you allow.
    expect(decideStart(orb(rules({}, { modes: ["perp::isolated"] })), { assets: ["x:a", "x:USDC"], mode: SPOT })?.reason).toBe("your policy doesn't allow spot");
    expect(decideStart(orb(rules({}, { modes: ["spot"] })), { assets: ["x:a", "x:USDC"], mode: SPOT })).toBeNull();
    expect(decideStart(orb({ ...rules({}, { max_open_missions: 1 }), openMissions: 1 }), { assets: ["x:a", "x:USDC"], mode: SPOT })?.step).toBe("policy");
    expect(decideStart(orb({ rules: { unreadable: "bad json" } }), { assets: ["x:a", "x:USDC"], mode: SPOT })?.reason).toBe("the policy can't be read: bad json");
  });

  test("an entry may enter an exploring or live mission; an unknown open holds new entries on its coin", () => {
    expect(decideEntry(orb(), mission({ state: "exploring", position: 0n }), SPOT, "host")).toBeNull();
    expect(decideEntry(orb(), mission({ state: "live" }), SPOT, "host")).toBeNull();
    expect(decideEntry(orb(), mission({ state: "closing" }), SPOT, "host")?.reason).toBe("mission 9 is closing, so it can't enter");
    expect(decideEntry(orb(), mission({ state: "live", unknownOpen: true }), SPOT, "host")?.reason).toContain("an open on x:a / x:USDC is unknown");
  });

  test("a close goes as far as what is left; a resting stop is cancelled first; flatten closes the whole", () => {
    const o = { id: 1, state: "connected" };
    expect(decideClose(o, mission({ closable: 7n }), "user")).toEqual({ closing: true, send: { close: 7n } });
    expect(decideClose(o, mission({ stop: { id: "act_s", cancelAsked: false } }), "user")).toEqual({ closing: true, send: { cancel: "act_s" } });
    expect(decideClose(o, mission({ stop: { id: "act_s", cancelAsked: true } }), "user")).toEqual({ closing: true, send: null });
    expect(decideClose(o, mission(), "user", 3n)).toEqual({ closing: false, send: { close: 3n } });
    expect(decideClose(o, mission({ closable: 2n }), "user", 3n)).toEqual({ refusal: { step: "policy", reason: "only 2 is left to close" } });
    expect(decideClose(o, mission({ kills: { level: "flatten", why: ["out"] } }), "user", 3n)).toEqual({ closing: true, send: { close: 10n } });
    expect("refusal" in decideClose(o, mission({ kills: { level: "freeze", why: ["x"] } }), "user")).toBe(true);
    expect("refusal" in decideClose({ id: 1, state: "archived" }, mission(), "user")).toBe(true);
  });

  test("several stops may lock one coin, only in what is left to lock", () => {
    expect(decideStop(orb(), mission(), "user")).toEqual({ qty: 10n });
    expect(decideStop(orb(), mission({ closable: 4n }), "user", 5n)).toEqual({ refusal: { step: "policy", reason: "only 4 is left to lock on this coin" } });
    expect(decideStop(orb(), mission({ position: 1n, closable: 3n }), "user", 7n)).toEqual({ refusal: { step: "policy", reason: "only 3 is left to lock on this coin" } });
    expect(decideStop(orb(), mission({ position: 1n, closable: 6n }), "user", 4n)).toEqual({ qty: 4n });
  });

  // proves: laws/door.28

  test("a move up is accepted, down/equal/at-or-past the price are refused naming the prices", () => {
    const m = mission({ closable: 0n, position: 10n, stop: { id: "act_s", cancelAsked: false, triggerPrice: "0.5" } });
    const move = (triggerPrice: string, currentPrice: string | null = "1") => ({ triggerPrice, restingTrigger: "0.5", currentPrice, restingQty: 10n });
    // A move locks what the resting stop locked, so closable 0 is fine.
    expect(decideStop(orb(), m, "user", undefined, move("0.75"))).toEqual({ qty: 10n });
    expect(decideStop(orb(), m, "user", undefined, move("0.25"))).toEqual({ refusal: { step: "policy", reason: "the new trigger 0.25 is further from the price than the resting 0.5" } });
    expect(decideStop(orb(), m, "user", undefined, move("0.5"))).toEqual({ refusal: { step: "policy", reason: "the stop is already at 0.5" } });
    expect(decideStop(orb(), m, "user", undefined, move("1"))).toEqual({ refusal: { step: "policy", reason: "trigger 1 is at or above the current price 1" } });
    expect(decideStop(orb(), m, "user", undefined, move("1.5"))).toEqual({ refusal: { step: "policy", reason: "trigger 1.5 is at or above the current price 1" } });
    // No quote: the resting comparison still applies, the price one doesn't.
    expect(decideStop(orb(), m, "user", undefined, move("0.75", null))).toEqual({ qty: 10n });
  });
});

describe("apply", () => {
  test("a mission follows its facts: live on a fill, closed when flat and quiet", () => {
    expect(settle({ state: "exploring" }, 5n, false)).toBe("live");
    expect(settle({ state: "exploring" }, 0n, false)).toBe("exploring");
    expect(settle({ state: "live" }, 0n, false)).toBe("closed");
    expect(settle({ state: "live" }, 0n, true)).toBe("live");
    expect(settle({ state: "closing" }, 0n, false)).toBe("closed");
    expect(settle({ state: "closing" }, 5n, false)).toBe("live");
  });

  test("a book in memory runs a mission to closed, and the door's rules read it", () => {
    const book: Book = { orb: { id: 1, sectorId: 0, state: "connected", sectorActive: true, trades: true, rules: { orb: {}, sector: {} }, kills: NO_KILLS }, missions: new Map(), next: 0 };
    const m = apply(book, { kind: "started", assets: ["x:a", "x:USDC"] });
    expect(decideStart(orbOf(book), { assets: ["x:a", "x:USDC"], mode: SPOT })).toBeNull();
    apply(book, { kind: "sent", mission: m.id });
    expect(apply(book, { kind: "filled", mission: m.id, opens: true, qty: 5n }).state).toBe("live");
    const close = decideClose({ id: 1, state: "connected" }, missionOf(m), "host");
    expect(close).toEqual({ closing: true, send: { close: 5n } });
    expect(apply(book, { kind: "sent", mission: m.id, closing: true }).state).toBe("closing");
    expect(apply(book, { kind: "filled", mission: m.id, opens: false, qty: 5n }).state).toBe("closed");
    expect(decideStart(orbOf(book), { assets: ["x:a", "x:USDC"], mode: SPOT })).toBeNull();
  });
});

describe("a new exploration", () => {
  // proves: composer/missions.9
  // a standing kill over the lane starts no new exploration
  test("starts under no kill, and not under a standing reduce or freeze", () => {
    expect(decideExploration(orb())).toBeNull();
    expect(decideExploration(orb({ kills: { level: "reduce", why: ["you pressed it"] } }))).toEqual({ step: "kill", reason: "no new risk under reduce: you pressed it" });
    expect(decideExploration(orb({ kills: { level: "freeze", why: ["x"] } }))?.step).toBe("kill");
    expect(decideExploration(orb({ kills: { level: "flatten", why: ["x"] } }))?.step).toBe("kill");
  });
});
