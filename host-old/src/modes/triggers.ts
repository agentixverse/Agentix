// A resting trigger on the wrong side of the price now would fire at once, so it is refused, naming why
// (modes/spot/order-types: stop-loss, stop-loss-limit, take-profit, take-profit-limit and oco, "Refused when").
// The door's first arm and the test's replay ask the same question here, so they refuse alike.
import { places, scaled } from "../threads/market";
import type { Ticket } from "./index";

/** Compare two decimal strings exactly, never as floats. */
const cmpDec = (a: string, b: string): number => {
  const at = Math.max(places(a), places(b));
  const x = scaled(a, at), y = scaled(b, at);
  return x < y ? -1 : x > y ? 1 : 0;
};

const SELL = "sell";
const BUY = "buy";

/** The side that closes a trade opened on `side`: a long's stop sells, a short's buys. */
export const exitSideOf = (side: string | undefined): string => (side === SELL ? BUY : SELL);

/** The price now a resting exit on `side` meets: a sell meets the bid, a buy the ask. */
export const priceNowFor = (side: string, quote: { bid?: string | null; ask?: string | null }): string | null =>
  (side === SELL ? quote.bid ?? quote.ask : quote.ask ?? quote.bid) ?? null;

/**
 * Why a trigger would fire at once, or null when it is on the right side. A sell stop sits below the price and a
 * sell take profit above it; a buy's are the other way round.
 */
export function firesAtOnce(kind: "stop" | "target", side: string, trigger: string, price: string): string | null {
  const c = cmpDec(trigger, price);
  const below = (kind === "stop") === (side === SELL);
  if (below ? c < 0 : c > 0) return null;
  return `a ${side} ${kind === "stop" ? "stop" : "take profit"} at ${trigger} is at or ${below ? "above" : "below"} the price now, ${price}: it would fire at once`;
}

/** The first of a resting ticket's triggers that would fire at once: its own, or each leg of an oco. */
export function ticketFiresAtOnce(t: Ticket, sideIfNone: string, price: string): string | null {
  const side = t.side ?? sideIfNone;
  const own = "trigger_price" in t && typeof t.trigger_price === "string" ? t.trigger_price : undefined;
  const legs: ["stop" | "target", string | undefined][] = t.type === "oco"
    ? [["stop", t.stop_loss?.trigger_price], ["target", t.take_profit?.trigger_price]]
    : [[t.type === "take_profit" || t.type === "take_profit_limit" ? "target" : "stop", own]];
  for (const [kind, trigger] of legs) {
    const why = trigger ? firesAtOnce(kind, side, trigger, price) : null;
    if (why) return why;
  }
  return null;
}
