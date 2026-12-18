// Stops and take-profits that would fire at once, for both modes' words: spot's buy/sell and perp's long/short.
// A side that sells (sell, short) meets the bid: its stop sits below the price, its take-profit above.
// A side that buys (buy, long) meets the ask: its stop sits above the price, its take-profit below.
import { describe, expect, test } from "bun:test";
import { exitSideOf, firesAtOnce, priceNowFor, ticketFiresAtOnce, type Ticket } from "../src/index";

const NOW = "3000";
const exit = (type: string, trigger_price: string) => ({ assets: ["x:ETH", "x:USDC"], type, trigger_price }) as unknown as Ticket;

describe("a perp long closes with a short (meets the bid)", () => {
  test("stop below the price and take-profit above are valid; inverted ones fire at once", () => {
    expect(firesAtOnce("stop", "short", "2900", NOW)).toBeNull();
    expect(firesAtOnce("stop", "short", "3050", NOW)).toContain("would fire at once");
    expect(firesAtOnce("target", "short", "3200", NOW)).toBeNull();
    expect(firesAtOnce("target", "short", "2950", NOW)).toContain("would fire at once");
    expect(ticketFiresAtOnce(exit("stop_loss", "2900"), exitSideOf("long"), NOW)).toBeNull();
    expect(ticketFiresAtOnce(exit("take_profit", "2950"), exitSideOf("long"), NOW)).toContain("would fire at once");
  });
});

describe("a perp short closes with a long (meets the ask)", () => {
  test("stop above the price and take-profit below are valid; inverted ones fire at once", () => {
    expect(firesAtOnce("stop", "long", "3100", NOW)).toBeNull();
    expect(firesAtOnce("stop", "long", "2900", NOW)).toContain("would fire at once");
    expect(firesAtOnce("target", "long", "2800", NOW)).toBeNull();
    expect(firesAtOnce("target", "long", "3050", NOW)).toContain("would fire at once");
    expect(ticketFiresAtOnce(exit("stop_loss", "3100"), exitSideOf("short"), NOW)).toBeNull();
    expect(ticketFiresAtOnce(exit("take_profit", "2800"), exitSideOf("short"), NOW)).toBeNull();
    expect(ticketFiresAtOnce(exit("stop_loss", "2900"), exitSideOf("short"), NOW)).toContain("would fire at once");
  });
});

describe("the side words", () => {
  test("exitSideOf turns each side to its opposite, in its own mode's words", () => {
    expect([exitSideOf("short"), exitSideOf("long"), exitSideOf("buy"), exitSideOf("sell")]).toEqual(["long", "short", "sell", "buy"]);
  });
  test("priceNowFor reads the ask for a buying side and the bid for a selling side", () => {
    const q = { bid: "2999.9", ask: "3000.1" };
    expect([priceNowFor("buy", q), priceNowFor("long", q), priceNowFor("sell", q), priceNowFor("short", q)]).toEqual(["3000.1", "3000.1", "2999.9", "2999.9"]);
  });
  test("spot is unchanged: a sell stop below and a buy stop above are valid", () => {
    expect(firesAtOnce("stop", "sell", "2900", NOW)).toBeNull();
    expect(firesAtOnce("stop", "buy", "3100", NOW)).toBeNull();
    expect(firesAtOnce("stop", "sell", "3100", NOW)).toContain("would fire at once");
  });
});
