// Do the spec's shapes hold real venues? Real responses (fixtures/venues/captured.json), translated
// as a thread would, and read by the same schemas and sums the host uses. Not a conformance run:
// that is `agx test`, step 3.3.
import { describe, expect, test } from "bun:test";
import { Money } from "@agentix/kernel";
import { roomMatch } from "../../src/infrastructure/rooms";
import { DataItems, Depth, Funding, Instrument, Mark, Quote } from "../../src/threads/market";
import { valueInUsd } from "../../src/trading/valuation";
import * as venue from "../fixtures/venues/translate";

const NOW = 1_793_898_400_000;
const ONE_ETH = Money.of(10n ** 18n, "native:eth", 18);
const value = (quote: unknown, at = NOW) => valueInUsd(ONE_ETH, Quote.parse(quote), { at, maxAgeMs: 60_000, source: "s" });
const dollars = (m: Money) => Number(m.amount) / 1e8;

describe("spot", () => {
  test("a venue that gives no time: the thread stamps when it received the quote", () => {
    for (const q of [venue.binanceSpotQuote(NOW), venue.krakenQuote(NOW)]) {
      const usd = dollars(value(q).usd);
      expect(usd).toBeGreaterThan(2000);
      expect(usd).toBeLessThan(2500);
    }
  });
  test("a book with an ISO time and extra columns fits", () => {
    const d = Depth.parse(venue.coinbaseDepth());
    expect(Number(d.bids[0]![0])).toBeLessThan(Number(d.asks[0]![0]));
  });
});

describe("contracts", () => {
  test("a linear perp: counted in ETH, paid in USDC, with its mark and its next funding", () => {
    const i = Instrument.parse(venue.binancePerpInstrument());
    expect([i.kind, i.settle, i.contract_asset]).toEqual(["perp", "erc20:usdc", "native:eth"]);
    Quote.parse(venue.binancePerpQuote());
    expect(Number(Mark.parse(venue.binancePerpMark()).mark)).toBeGreaterThan(2000);
    expect(Funding.parse(venue.binancePerpFunding()).next.at).toBeGreaterThan(NOW);
  });
  test("an inverse perp: a contract is a dollar, not an amount of base, and funding has no next moment", () => {
    const i = Instrument.parse(venue.deribitPerpInstrument());
    expect([i.contract_size, i.contract_asset, i.settle]).toEqual(["1", "fiat:usd", "native:eth"]);
    expect(Funding.parse(venue.deribitPerpFunding()).next.at).toBeNull();
  });
  test("an option: dollars for the strike, ETH for the price", () => {
    const i = Instrument.parse(venue.deribitOptionInstrument());
    expect([i.kind, i.right, i.strike, i.quote, i.price_asset]).toEqual(["option", "call", "2200", "fiat:usd", "native:eth"]);
    expect(i.display).toBe("ETH/USD:ETH-261106-2200-C");
    const q = Quote.parse(venue.deribitOptionQuote());
    expect(Number(q.ask)).toBeLessThan(1);
  });
  test("an option can't leave out its strike, and a perp can't have an expiry", () => {
    const { strike: _, ...noStrike } = venue.deribitOptionInstrument();
    expect(Instrument.safeParse(noStrike).success).toBe(false);
    expect(Instrument.safeParse({ ...venue.binancePerpInstrument(), expiry: NOW }).success).toBe(false);
  });
});

describe("pools", () => {
  test("the price depends on the size, so a quote has to say which size it is for", () => {
    const per = (eth: 1 | 1000 | 20000) => Number(Quote.parse(venue.uniswapSell(500, eth, NOW)).bid);
    expect(per(1000)).toBeLessThan(per(1));
    expect(per(20000)).toBeLessThan(per(1000));
    expect(Quote.parse(venue.uniswapSell(500, 1000, NOW)).size).toBe("1000");
  });
  test("one pair of assets, two pools, two prices: each pool needs its own name", () => {
    const at = (fee: 500 | 3000) => Number(venue.uniswapSell(fee, 20000, NOW).bid);
    expect(at(500)).toBeGreaterThan(at(3000) * 2);
  });
  test("a one-sided sized quote is a real answer, and values nothing", () => {
    expect(() => value(venue.uniswapSell(500, 1, NOW))).toThrow("one side");
  });
});

describe("outcomes", () => {
  test("a prediction: one side as a base, between 0 and 1, resolving at its expiry", () => {
    const { quote, instrument } = venue.polymarketYes(NOW);
    const i = Instrument.parse(instrument);
    expect(i.expiry).toBeGreaterThan(NOW);
    expect(Number(Quote.parse(quote).ask)).toBeLessThan(1);
  });
});

describe("a stock's hours", () => {
  test("during its session a quote is plain; over a weekend it is closed, and still values what you hold", () => {
    const friday = venue.yahooStock(venue.YAHOO_OPEN);
    expect(friday).not.toHaveProperty("closed");
    const saturday = venue.YAHOO_OPEN + 86_400_000 * 2;
    const q = venue.yahooStock(saturday);
    expect(q.closed).toBe(true);
    const v = value(q, saturday);
    expect(v.closed).toBe(true);
    expect(() => value({ ...q, closed: undefined }, saturday)).toThrow("old");
  });
});

describe("data threads", () => {
  test("items carry when they became known", () => {
    const d = DataItems.parse(venue.hnItems());
    expect(d.items.length).toBeGreaterThan(0);
    expect(d.items[0]!.visible_at).toBeGreaterThan(0);
  });
});

describe("names", () => {
  test("every kind of pair is one word in a subject, and a dot in a strike can't split it", () => {
    const word = (pair: string) => pair.replaceAll("/", "-").replaceAll(".", "_");
    for (const pair of ["ETH/USDC", "ETH/USDC:USDC", "ETH/USD:ETH-261106-2200-C", "ETH/USDC:USDC-261225-2.5-P", "ETH/USDC@500", "MARKET-559651-YES/USDC"]) {
      const subject = `market.venue.${word(pair)}.quote`;
      expect(subject.split(".")).toHaveLength(4);
      expect(roomMatch("market.{venue}.{assets}.quote", subject)).not.toBeNull();
    }
  });
});
