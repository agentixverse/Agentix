import { places, scaled } from "@agentix/kernel";
import type { Ticket } from "./index";

const cmpDec = (a: string, b: string): number => {
  const at = Math.max(places(a), places(b));
  const x = scaled(a, at);
  const y = scaled(b, at);
  return x < y ? -1 : x > y ? 1 : 0;
};

// Each mode's side words, paired with their opposite: spot buys and sells, a perp goes long and short.
// A selling side (sell, short) meets the bid; a buying side (buy, long) meets the ask.
const OPPOSITE: Readonly<Record<string, string>> = { buy: "sell", sell: "buy", long: "short", short: "long" };
const SELLING: ReadonlySet<string> = new Set(["sell", "short"]);
const sells = (side: string) => SELLING.has(side);

/** The side that closes a position opened on `side`. With no side known, a spot sell. */
export const exitSideOf = (side: string | undefined): string => (side !== undefined && OPPOSITE[side]) || "sell";

export const priceNowFor = (side: string, quote: { bid?: string | null; ask?: string | null }): string | null =>
  (sells(side) ? quote.bid ?? quote.ask : quote.ask ?? quote.bid) ?? null;

export function firesAtOnce(kind: "stop" | "target", side: string, trigger: string, price: string): string | null {
  const c = cmpDec(trigger, price);
  const below = (kind === "stop") === sells(side);
  if (below ? c < 0 : c > 0) return null;
  return `a ${side} ${kind === "stop" ? "stop" : "take profit"} at ${trigger} is at or ${below ? "above" : "below"} the price now, ${price}: it would fire at once`;
}

export function ticketFiresAtOnce(t: Ticket, sideIfNone: string, price: string): string | null {
  const side = t.side ?? sideIfNone;
  const own = "trigger_price" in t && typeof t.trigger_price === "string" ? t.trigger_price : undefined;
  const legs: ["stop" | "target", string | undefined][] =
    t.type === "oco"
      ? [["stop", t.stop_loss?.trigger_price], ["target", t.take_profit?.trigger_price]]
      : [[t.type === "take_profit" || t.type === "take_profit_limit" ? "target" : "stop", own]];
  for (const [kind, trigger] of legs) {
    const why = trigger ? firesAtOnce(kind, side, trigger, price) : null;
    if (why) return why;
  }
  return null;
}
