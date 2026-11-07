import type { Money, MoneyWire } from "@agentix/kernel";
import { modeOf } from "../modes";
import { type AssetList, AssetsRefused, assetsText, readAssets, sameAssets } from "../modes/assets";
import { DECIMAL, places, scaled, times, type Instrument, type Quote } from "../threads/market";
import { Refused } from "./engine";
import type { Side } from "./positions";

// A venue's rules for one list of assets, applied before a refusal could reach the venue
// (docs/threads/spec.mdx#instruments). Whole numbers, at 18 places or the amount's own, whichever is more.


/** A size on the lot step, rounded down because a venue must never get more than was asked. Below the minimum is refused. */
export function fitQty(i: Instrument, qty: MoneyWire): MoneyWire {
  if (qty.asset !== i.qty_asset) throw new Refused("instrument", `${i.display} counts in ${i.qty_asset}, not ${qty.asset}`);
  const at = Math.max(18, qty.decimals, places(i.lot_step), places(i.min_qty));
  const unit = 10n ** BigInt(at - qty.decimals);
  const amount = BigInt(qty.amount) * unit;
  const step = scaled(i.lot_step, at);
  if (step === 0n) throw new Refused("instrument", `${i.display} has a lot step of zero`);
  // A step finer than the smallest unit has nothing to round.
  const onStep = amount - amount % step;
  if (onStep < scaled(i.min_qty, at)) throw new Refused("instrument", `${qty.amount} is below the minimum of ${i.min_qty} on ${i.display}, once on its lot step of ${i.lot_step}`);
  return { ...qty, amount: String(onStep / unit) };
}

/** A close's size on the lot step. Unlike an entry, it has no minimum: what can be sold, goes. */
export function floorToLot(i: Instrument, qty: MoneyWire): MoneyWire {
  const at = Math.max(18, qty.decimals, places(i.lot_step));
  const unit = 10n ** BigInt(at - qty.decimals);
  const amount = BigInt(qty.amount) * unit;
  const step = scaled(i.lot_step, at);
  if (step === 0n) throw new Refused("instrument", `${i.display} has a lot step of zero`);
  return { ...qty, amount: String((amount - amount % step) / unit) };
}

/** A stop's trigger on the tick, on the side that triggers sooner, since it is there to protect. */
export function fitTrigger(i: Instrument, trigger: string, side: Side): string {
  if (!DECIMAL.test(trigger)) throw new Refused("instrument", `${trigger} isn't a price`);
  const at = Math.max(places(trigger), places(i.tick_size));
  const price = scaled(trigger, at);
  const tick = scaled(i.tick_size, at);
  if (tick === 0n) throw new Refused("instrument", `${i.display} has a tick of zero`);
  const below = price - price % tick;
  const fitted = side === "buy" || below === price ? below : below + tick;
  const text = String(fitted).padStart(at + 1, "0");
  const whole = text.slice(0, text.length - at);
  const fraction = text.slice(text.length - at).replace(/0+$/, "");
  return fraction ? `${whole}.${fraction}` : whole;
}

const noMode = (i: Instrument) => `${i.display} is ${i.kind}, and Agentix has no mode that trades it yet`;

/** The most this trade can lose, as its mode measures it (docs/modes/overview.mdx). */
export function atRisk(i: Instrument, qty: MoneyWire, venue: Quote | null): Money {
  const mode = modeOf(i.kind);
  if (!mode) throw new Refused("kind", noMode(i));
  return mode.atRisk(i, qty, venue);
}

// The price can move between this check and the fill, so an entry is measured a little high.
const BUFFER_BPS = 100n;
export const withBuffer = (usd: bigint) => (usd * (10_000n + BUFFER_BPS) + 9_999n) / 10_000n;

/** What the venue says about it now. A venue that serves no quotes has no market state to check. */
export function checkVenue(i: Instrument, qty: MoneyWire, side: Side, venue: Quote | null, now: number) {
  if (i.expiry !== undefined && i.expiry <= now) throw new Refused("instrument", `${i.display} has expired`);
  if (venue?.closed) throw new Refused("instrument", `the market for ${i.display} is closed, so nothing new opens`);
  const price = side === "buy" ? venue?.ask : venue?.bid;
  if (i.min_notional && price) {
    const worth = times(BigInt(qty.amount), qty.decimals, price);
    const at = Math.max(worth.decimals, places(i.min_notional));
    if (worth.amount * 10n ** BigInt(at - worth.decimals) < scaled(i.min_notional, at)) throw new Refused("instrument", `${i.display} has a minimum value of ${i.min_notional}`);
  }
}

/**
 * What the door says of a list, from what the thread answered. Live and in a test alike; only a
 * simulation is held to what can be simulated.
 */
export function assetRules(found: Instrument | null, c: { thread: string; assets: AssetList; kinds: readonly string[]; modes: readonly string[]; side?: Side; simulating: boolean }): Instrument {
  if (!found) throw new Refused("instrument", `${c.thread} has no ${assetsText(c.assets)}`);
  if (!sameAssets(found.assets, c.assets)) throw new Refused("instrument", `${c.thread} answered about ${found.display} when asked about ${assetsText(c.assets)}`);
  if (!c.kinds.includes(found.kind)) throw new Refused("instrument", `${c.thread} doesn't declare ${found.kind}, and ${found.display} is one`);
  const mode = modeOf(found.kind);
  if (!mode) throw new Refused("kind", noMode(found));
  try {
    readAssets(mode.name, mode.assets, c.assets);
  } catch (error) {
    if (error instanceof AssetsRefused) throw new Refused("instrument", error.message);
    throw error;
  }
  if (!c.modes.includes(mode.name)) throw new Refused("kind", `${c.thread} doesn't declare ${mode.name}, which ${found.display} needs`);
  if (c.side && !mode.opens.includes(c.side)) throw new Refused("kind", `${mode.name} can't open with a ${c.side}: shorting is a mode of its own, and it isn't built`);
  if (c.simulating && !mode.simulates.length) throw new Refused("kind", `a simulation can't stand behind ${mode.name}`);
  return found;
}

/**
 * The door's whole question before an entry, in its one order. What differs is where the answers
 * come from: the door reads them from threads and the database, and a test from its history. A check
 * added here is added to both, and tests/parity.test.ts holds them to the same refusals.
 */
export async function doorQuestion<Usd>(c: {
  qty: MoneyWire;
  side: Side;
  now: number;
  /** Everything that needs no reading, so nobody is asked about a trade already refused. */
  before(): void;
  rules(): Promise<Instrument> | Instrument;
  venue(): Promise<Quote | null> | Quote | null;
  measure(i: Instrument, qty: MoneyWire, venue: Quote | null): Promise<Usd> | Usd;
  thresholds(): Promise<string> | string;
  after(qty: MoneyWire, usd: Usd): void;
}) {
  c.before();
  const instrument = await c.rules();
  const qty = fitQty(instrument, c.qty);
  const venue = await c.venue();
  checkVenue(instrument, qty, c.side, venue, c.now);
  const usd = await c.measure(instrument, qty, venue);
  const facts = await c.thresholds();
  c.after(qty, usd);
  return { qty, usd, facts, instrument };
}
