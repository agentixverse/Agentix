// perp::isolated, an isolated perpetual (docs/reference/modes/perp-isolated/overview.mdx), held to the rules every
// contract mode shares (docs/reference/modes/contracts/overview.mdx). Ported with the mode from agentix-full
// (host-old/src/modes/perp-isolated.ts); the cases follow host-old/tests/unit/modes.test.ts.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Refused } from "@agentix/kernel";
import { Instrument, type Quote } from "@agentix/spec";
import {
  checkTestable,
  declaresOrder,
  type Mode,
  MODES,
  modeOf,
  modeProblem,
  type PerpIsolatedTrade,
  readAssets,
  readTrade,
  simulatesOrder,
  SPECCED,
  TradeRefused,
} from "../src/index";

const NAME = "perp::isolated";
const ASSETS = ["x:ETH", "x:USDC"] as const; // [tracks, settles]
// A contract's qty_asset is `contract:<assets>` (packages/spec/types/tool.instruments.output.ts, `qty_asset`).
const CONTRACT = "contract:x:ETH-USDC";
const lots = (amount: string) => ({ amount, asset: CONTRACT, decimals: 3 });
const usdc = (amount: string) => ({ amount, asset: "x:USDC", decimals: 6 });

// One contract is one ETH, settled in USDC; quantities step by 0.01 contract and prices by 0.1.
const ETH_PERP: Instrument = Instrument.parse({
  assets: [...ASSETS],
  display: "ETH-PERP",
  kind: "perp",
  base: "x:ETH",
  quote: "x:USDC",
  quote_decimals: 6,
  settle: "x:USDC",
  price_asset: "x:USDC",
  qty_asset: CONTRACT,
  qty_decimals: 3,
  contract_size: "1",
  contract_asset: "x:ETH",
  lot_step: "0.01",
  min_qty: "0.01",
  min_notional: "20",
  tick_size: "0.1",
  max_leverage: 50,
});
const VENUE: Quote = { bid: "2999.9", ask: "3000.1", as_of: 0 };

/** The registered mode, typed as its own trade. */
function perp(): Mode<PerpIsolatedTrade> {
  const mode = MODES[NAME];
  if (!mode) throw new Error(`${NAME} isn't in MODES`);
  return mode as unknown as Mode<PerpIsolatedTrade>;
}

/** A perp trade read the only way code reads one, through readTrade: a long of 1 contract at market unless told otherwise. */
const read = (fields: Record<string, unknown> = {}) =>
  readTrade({ [NAME]: { assets: ASSETS, side: "long", qty: lots("1000"), type: "market", ...fields } });
const ticket = (fields: Record<string, unknown> = {}) => read(fields).ticket as PerpIsolatedTrade;

/** A fit refusal: Refused at the instrument step, saying exactly why. */
function refuses(run: () => unknown, says: string) {
  let caught: unknown;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(Refused);
  expect((caught as Refused).step).toBe("instrument");
  expect((caught as Error).message).toBe(says);
}

describe("perp::isolated reads its own trade (card 1)", () => {
  test("opens long and short with each of its six order types", () => {
    const orders = [
      { type: "market" },
      { type: "limit", price: "3000.1", time_in_force: "gtc", post_only: true },
      { type: "stop_loss", trigger_price: "2900" },
      { type: "stop_loss_limit", trigger_price: "2900", price: "2899.5" },
      { type: "take_profit", trigger_price: "3300" },
      { type: "take_profit_limit", trigger_price: "3300", price: "3300.5" },
    ] as const;
    for (const side of ["long", "short"] as const) {
      for (const order of orders) {
        const r = read({ side, ...order });
        expect(r.mode.name).toBe(NAME);
        expect(r.ticket as PerpIsolatedTrade).toEqual({ assets: [...ASSETS], side, qty: lots("1000"), ...order });
        expect(r.json).toEqual({ [NAME]: r.ticket });
      }
    }
  });

  test("carries leverage, isolated margin, reduce_only and a subaccount; no type is a market order", () => {
    const t = ticket({ leverage: 5, margin: usdc("100000000"), subaccount: 2 });
    expect([t.leverage, t.margin, t.subaccount]).toEqual([5, usdc("100000000"), 2]);
    expect(ticket({ side: "short", reduce_only: true }).reduce_only).toBe(true);
    expect(readTrade({ [NAME]: { assets: ASSETS, side: "long", qty: lots("1000") } }).ticket.type).toBe("market");
  });

  test("refuses what its form doesn't allow, by the mode's name", () => {
    const bad: [Record<string, unknown>, string | RegExp][] = [
      [{ side: "buy" }, /side/], // spot's words: a perp opens long or short
      [{ side: undefined }, /side/],
      [{ leverage: 0 }, /leverage/],
      [{ leverage: -3 }, /leverage/],
      [{ type: "oco" }, /type/],
      [{ type: "stop_loss" }, "stop_loss needs its trigger_price"],
      [{ trigger_price: "2900" }, "only a stop or take-profit order has a trigger_price"],
      [{ type: "limit" }, "limit needs its price"],
      [{ price: "3000" }, "only a limit order has a price"],
      [{ quote_qty: usdc("1000000") }, /quote_qty/], // spot's spend: a perp is sized in contracts
      [{ qty: undefined }, /qty/],
      [{ subaccount: 0 }, /subaccount/],
      [{ subaccount: 101 }, /subaccount/],
      [{ margin: { amount: "1.5", asset: "x:USDC", decimals: 6 } }, /margin/],
    ];
    for (const [fields, says] of bad) {
      expect(() => read(fields)).toThrow(TradeRefused);
      expect(() => read(fields)).toThrow(says);
    }
    expect(() => read({ side: "buy" })).toThrow(`${NAME}: `);
  });

  test("its list is [tracks, settles], one asset each, on any pair", () => {
    const mode = perp();
    expect(mode.assets).toEqual(["tracks", "settles"]);
    const sol = ["native:solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "spl:solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"] as const;
    expect(readAssets(NAME, mode.assets, sol)).toEqual({ tracks: sol[0], settles: sol[1] });
    const bad: [unknown, string][] = [
      [["x:A", "x:B", "x:C"], "perp::isolated takes 2 assets: tracks, settles. Got 3"],
      [["x:A"], "Got 1"],
      [[], "Got 0"],
      [["ETH", "USDC"], "isn't an asset id in type:address form: ETH"],
    ];
    for (const [list, says] of bad) expect(() => readAssets(NAME, mode.assets, list)).toThrow(says);
    expect(() => read({ assets: ["x:ETH", "x:USDC", "x:SOL"] })).toThrow("perp::isolated takes 2 assets: tracks, settles. Got 3");
  });
});

describe("openProblem: a long or a short opens, a reduce_only order never does (card 2)", () => {
  // A side or a leverage it doesn't know never reaches openProblem: readTrade refuses it (card 1), and fit holds
  // leverage to the venue's max_leverage (card 3).
  test("a reduce_only order can't open a position, on either side", () => {
    const mode = perp();
    expect(mode.openProblem(ticket({ side: "long" }))).toBeNull();
    expect(mode.openProblem(ticket({ side: "short" }))).toBeNull();
    expect(mode.openProblem(ticket({ side: "long", reduce_only: false }))).toBeNull();
    expect(mode.openProblem(ticket({ side: "long", reduce_only: true }))).toBe("a reduce_only order can't open a position");
    expect(mode.openProblem(ticket({ side: "short", reduce_only: true }))).toBe("a reduce_only order can't open a position");
  });
});

describe("fit puts the trade on the venue's rules (card 3)", () => {
  test("a good open comes back as it was", () => {
    const t = ticket({ type: "limit", price: "3000.1", leverage: 50, margin: usdc("100000000") });
    expect(perp().fit(t, ETH_PERP, VENUE, "open")).toEqual(t);
  });

  test("lot_step and min_qty: an open is whole lots and reaches the minimum; a close floors onto the lot", () => {
    const mode = perp();
    refuses(() => mode.fit(ticket({ qty: lots("1005") }), ETH_PERP, VENUE, "open"), "1005 isn't a whole number of lot steps of 0.01 on ETH-PERP");
    refuses(() => mode.fit(ticket({ qty: lots("5") }), ETH_PERP, VENUE, "open"), "5 is below the minimum of 0.01 on ETH-PERP, once on its lot step of 0.01");
    refuses(() => mode.fit(ticket({ qty: { amount: "1", asset: "x:ETH", decimals: 0 } }), ETH_PERP, VENUE, "open"), "ETH-PERP counts in contract:x:ETH-USDC, not x:ETH");
    const close = ticket({ side: "short", reduce_only: true, qty: lots("1005") });
    expect(mode.fit(close, ETH_PERP, null, "close").qty).toEqual(lots("1000"));
    refuses(() => mode.fit({ ...close, qty: lots("5") }, ETH_PERP, null, "close", true), "5 is below the minimum of 0.01 on ETH-PERP, once on its lot step of 0.01");
    refuses(() => mode.fit({ ...close, qty: lots("5") }, { ...ETH_PERP, min_qty: "0" }, null, "close", "held"), "nothing of 5 held is a whole lot step of 0.01 on ETH-PERP");
  });

  test("tick_size: an open's prices sit on the tick; a close's floor onto it, by side", () => {
    const mode = perp();
    refuses(() => mode.fit(ticket({ type: "limit", price: "3000.15" }), ETH_PERP, VENUE, "open"), "3000.15 isn't on the tick of 0.1 on ETH-PERP");
    refuses(() => mode.fit(ticket({ type: "stop_loss", trigger_price: "2900.05" }), ETH_PERP, VENUE, "open"), "2900.05 isn't on the tick of 0.1 on ETH-PERP");
    // Closing a long sells (short), so its prices round up onto the tick; closing a short buys (long), so they round down.
    const stop = { type: "stop_loss", trigger_price: "2900.05", reduce_only: true };
    expect(mode.fit(ticket({ side: "short", ...stop }), ETH_PERP, null, "stop").trigger_price).toBe("2900.1");
    expect(mode.fit(ticket({ side: "long", ...stop }), ETH_PERP, null, "stop").trigger_price).toBe("2900");
    const limit = { type: "limit", price: "3100.04", reduce_only: true };
    expect(mode.fit(ticket({ side: "short", ...limit }), ETH_PERP, null, "close").price).toBe("3100.1");
    expect(mode.fit(ticket({ side: "long", ...limit }), ETH_PERP, null, "close").price).toBe("3100");
  });

  test("min_notional: an open's worth, at the side of the book it meets, reaches the venue's minimum", () => {
    const mode = perp();
    const small = { qty: lots("10") }; // 0.01 contract: 30.001 at the ask, 29.999 at the bid
    expect(mode.fit(ticket(small), ETH_PERP, VENUE, "open").qty).toEqual(lots("10"));
    refuses(() => mode.fit(ticket(small), { ...ETH_PERP, min_notional: "50" }, VENUE, "open"), "ETH-PERP has a minimum value of 50");
    const edge = { ...ETH_PERP, min_notional: "30.0005" };
    expect(mode.fit(ticket({ ...small, side: "long" }), edge, VENUE, "open").qty).toEqual(lots("10"));
    refuses(() => mode.fit(ticket({ ...small, side: "short" }), edge, VENUE, "open"), "ETH-PERP has a minimum value of 30.0005");
    // With no quote there is no worth to measure, and a close is never held to the minimum.
    expect(mode.fit(ticket(small), { ...ETH_PERP, min_notional: "50" }, null, "open").qty).toEqual(lots("10"));
    expect(mode.fit(ticket({ ...small, side: "short", reduce_only: true }), { ...ETH_PERP, min_notional: "50" }, VENUE, "close").qty).toEqual(lots("10"));
  });

  test("min_notional counts contract_size: linear is qty × contract_size × price, inverse qty × contract_size (contracts rule 1)", () => {
    const mode = perp();
    // 1 contract of 0.01 ETH at ~3000 is worth ~30: refused against 50, accepted against 25.
    const linear = { ...ETH_PERP, qty_decimals: 0, lot_step: "1", min_qty: "1", contract_size: "0.01", min_notional: "50" };
    const one = { amount: "1", asset: CONTRACT, decimals: 0 };
    refuses(() => mode.fit(ticket({ qty: one }), linear, VENUE, "open"), "ETH-PERP has a minimum value of 50");
    expect(mode.fit(ticket({ qty: one }), { ...linear, min_notional: "25" }, VENUE, "open").qty).toEqual(one);
    // An inverse contract counts in the price's own asset: 1 contract of 10 USD is worth 10, whatever the price.
    const inverse = { ...linear, contract_size: "10", contract_asset: "x:USDC", min_notional: "20" };
    refuses(() => mode.fit(ticket({ qty: one }), inverse, VENUE, "open"), "ETH-PERP has a minimum value of 20");
    expect(mode.fit(ticket({ qty: { ...one, amount: "2" } }), inverse, VENUE, "open").qty.amount).toBe("2");
  });

  test("max_leverage: no more than the venue allows; isolated margin only in the settle coin", () => {
    const mode = perp();
    expect(mode.fit(ticket({ leverage: 50 }), ETH_PERP, VENUE, "open").leverage).toBe(50);
    refuses(() => mode.fit(ticket({ leverage: 51 }), ETH_PERP, VENUE, "open"), "leverage 51x exceeds ETH-PERP's max_leverage of 50x");
    expect(mode.fit(ticket({ leverage: 125 }), { ...ETH_PERP, max_leverage: undefined }, VENUE, "open").leverage).toBe(125);
    expect(mode.fit(ticket({ margin: usdc("100000000") }), ETH_PERP, VENUE, "open").margin).toEqual(usdc("100000000"));
    refuses(() => mode.fit(ticket({ margin: { amount: "1", asset: "x:ETH", decimals: 18 } }), ETH_PERP, VENUE, "open"), "ETH-PERP settles margin in x:USDC, not x:ETH");
  });
});

describe("close: the opposite side, reduce_only (card 4; contracts rule 4)", () => {
  test("a long closes with a short and a short with a long, for what is held, at market by default", () => {
    const mode = perp();
    const held = lots("750");
    expect(mode.close(ticket({ side: "long", leverage: 5, margin: usdc("100000000") }), held)).toEqual({ assets: [...ASSETS], side: "short", qty: held, type: "market", reduce_only: true });
    expect(mode.close(ticket({ side: "short" }), held)).toEqual({ assets: [...ASSETS], side: "long", qty: held, type: "market", reduce_only: true });
  });

  test("placed as the exit asks, keeping the open's subaccount", () => {
    const mode = perp();
    const long = ticket({ side: "long", subaccount: 3 });
    const held = lots("1000");
    const base = { assets: [...ASSETS], side: "short", qty: held, reduce_only: true, subaccount: 3 };
    expect(mode.close(long, held, { type: "stop_loss", trigger_price: "2900" })).toEqual({ ...base, type: "stop_loss", trigger_price: "2900" } as PerpIsolatedTrade);
    expect(mode.close(long, held, { type: "take_profit_limit", trigger_price: "3300", price: "3299.5", time_in_force: "gtc" })).toEqual({
      ...base,
      type: "take_profit_limit",
      trigger_price: "3300",
      price: "3299.5",
      time_in_force: "gtc",
    } as PerpIsolatedTrade);
    // perp has no oco, so the mode places one as a market close (as the reference does). A perp thread can't declare
    // oco (its settings refuse it), so the door's requireDeclared(type) refuses an oco exit before any close is made.
    expect(mode.close(long, held, { type: "oco", stop_loss: { trigger_price: "2900" }, take_profit: { trigger_price: "3300" } }).type).toBe("market");
  });

  test("every close reads back as the mode's own trade, is an exit, and can't open", () => {
    const mode = perp();
    const exits = [undefined, { type: "stop_loss" as const, trigger_price: "2900" }, { type: "limit" as const, price: "3100" }];
    for (const exit of exits) {
      for (const side of ["long", "short"] as const) {
        const close = mode.close(ticket({ side }), lots("1000"), exit);
        expect(readTrade({ [NAME]: close }).ticket).toEqual(close);
        expect(mode.openProblem(close)).toBe("a reduce_only order can't open a position");
        expect(mode.orderRole!(close)).toBe("exit");
      }
    }
  });
});

describe("what the books and the door ask of it (card 5)", () => {
  test("heldAs and meets: a long is held long and buys at the ask; a short is held short and sells at the bid", () => {
    const mode = perp();
    expect([mode.heldAs(ticket({ side: "long" })), mode.meets(ticket({ side: "long" }))]).toEqual(["long", "ask"]);
    expect([mode.heldAs(ticket({ side: "short" })), mode.meets(ticket({ side: "short" }))]).toEqual(["short", "bid"]);
  });

  test("atRisk measures the whole position, qty × contract_size, in the contract's asset (contracts rule 1)", () => {
    const mode = perp();
    const whole = mode.atRisk(ETH_PERP, lots("2500"), VENUE); // 2.5 contracts of 1 ETH
    expect([whole.amount, whole.asset, whole.decimals]).toEqual([2500n, "x:ETH", 3]);
    const tenth = mode.atRisk({ ...ETH_PERP, contract_size: "0.1" }, lots("2500"), null); // 2.5 contracts of 0.1 ETH
    expect([tenth.amount, tenth.asset, tenth.decimals]).toEqual([2500n, "x:ETH", 4]);
  });

  test("matches: a report on the other side doesn't describe this trade", () => {
    const mode = perp();
    const long = ticket({ side: "long" });
    expect(mode.matches(long, { side: "long" })).toBeNull();
    expect(mode.matches(long, {})).toBeNull();
    expect(mode.matches(long, { side: "short" })).toBe("the report says short");
  });

  test("orderRole: a plain long or short is an entry; reduce_only, a stop or a take-profit is an exit", () => {
    const role = perp().orderRole!;
    expect(role({ side: "long" })).toBe("entry");
    expect(role({ side: "short", type: "limit" })).toBe("entry");
    expect(role({ side: "long", reduce_only: true })).toBe("exit");
    for (const type of ["stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit"]) expect(role({ side: "short", type })).toBe("exit");
    expect(role({ side: "buy" })).toBeNull();
    expect(role({})).toBeNull();
  });

  test("moves sizes it in contracts, and its sample open is a long at market that can open", () => {
    const mode = perp();
    expect(mode.moves(ticket())).toEqual({ kind: "size", qty: lots("1000") });
    const sample = mode.sampleOpen!([...ASSETS], lots("1000"));
    expect(sample).toEqual({ assets: [...ASSETS], side: "long", qty: lots("1000"), type: "market" });
    expect(mode.openProblem(readTrade({ [NAME]: sample }).ticket as PerpIsolatedTrade)).toBeNull();
  });

  test("its test part reads bars, opens both sides and accrues funding; a perp thread serves margin", () => {
    const mode = perp();
    expect(() => checkTestable(MODES[NAME]!)).not.toThrow();
    expect(mode.test).toEqual({ reads: "bars", fills: { stopType: "stop_loss", openSide: "long", closeSide: "short", bidirectional: true }, accrues: "funding" });
    expect(mode.impliedTools).toEqual(["margin"]);
    expect(mode.sides).toEqual(["long", "short"]);
    expect([...mode.simulates].sort()).toEqual(["limit", "market", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit"]);
  });

  test("modeProblem: a thread declares it with perp in instruments.kinds, as its page shows", () => {
    expect(modeProblem(NAME, { order_types: ["market", "stop_loss"], sides: ["long", "short"], max_leverage: 50 }, ["perp"])).toBeNull();
    expect(modeProblem(NAME, { order_types: ["market", "limit"], brackets: true }, ["spot", "perp"])).toBeNull();
    expect(modeProblem(NAME, { order_types: ["market"] }, ["spot"])).toBe("perp::isolated trades perp, so instruments.kinds needs it");
    const bad: unknown[] = [
      {},
      { order_types: [] },
      { order_types: ["oco"] },
      { order_types: ["market"], sides: ["buy"] },
      { order_types: ["market"], sides: [] },
      { order_types: ["market"], max_leverage: 0 },
      { order_types: ["market"], leverage: 5 },
    ];
    for (const settings of bad) expect(modeProblem(NAME, settings, ["perp"])).toStartWith(`${NAME}: `);
  });

  test("modeOf finds it by its kind, and spot's kind still finds spot", () => {
    expect(modeOf("perp")?.name).toBe(NAME);
    expect(modeOf("spot")?.name).toBe("spot");
  });

  test("declaresOrder and simulatesOrder read its settings", () => {
    const trade = { [NAME]: { order_types: ["market", "take_profit"] as const } };
    expect([declaresOrder(trade, "take_profit"), declaresOrder(trade, "limit")]).toEqual([true, false]);
    expect([simulatesOrder(trade, "take_profit_limit"), simulatesOrder(trade, "oco")]).toEqual([true, false]);
  });
});

describe("the registry: perp::isolated is built, the other contracts are still specced (card 6)", () => {
  test("it is in MODES and out of SPECCED; perp::cross is still refused as specced, not built", () => {
    expect(Object.keys(MODES)).toContain(NAME);
    expect(SPECCED as readonly string[]).not.toContain(NAME);
    expect(SPECCED as readonly string[]).toContain("perp::cross");
    const body = { assets: ASSETS, side: "long", qty: lots("1000"), type: "market" };
    expect(() => readTrade({ "perp::cross": body })).toThrow("perp::cross has a spec, but isn't built");
    expect(modeProblem("perp::cross", { order_types: ["market"] }, ["perp"])).toBe("perp::cross has a spec, but isn't built");
    expect(() => readTrade({ "perp::isolate": body })).toThrow("no such mode: perp::isolate");
  });

  test("the modes page and the registry are one list (docs/modes/overview.mdx)", () => {
    const page = readFileSync(join(import.meta.dir, "../../../docs/modes/overview.mdx"), "utf8");
    const rows = page
      .split("\n")
      .filter((l) => /^\| `[a-z:]+` \|/.test(l))
      .map((l) => l.split("|").map((c) => c.trim()))
      .filter((r) => r.length === 7)
      .map((r) => ({ name: r[1]!.replaceAll("`", ""), status: r[5]! }));
    expect(rows.filter((r) => r.status === "**built**").map((r) => r.name).sort()).toEqual(Object.keys(MODES).sort());
    expect(rows.filter((r) => r.status === "spec").map((r) => r.name).sort()).toEqual([...SPECCED].sort());
  });
});
