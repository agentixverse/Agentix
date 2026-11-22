import type { Money, MoneyWire } from "@agentix/kernel";
import { modeOf, toHeld, type ReadTrade, type Ticket } from "../modes";
import { type AssetList, AssetsRefused, assetsText, readAssets, sameAssets } from "../modes/assets";
import type { Instrument, Quote } from "../threads/market";
import { Refused } from "./engine";

// A venue's rules for one list of assets, applied before a refusal could reach the venue
// (docs/reference/threads/tools/instruments.mdx). What fits a trade to lots and ticks is its mode's; what is
// true of any instrument, such as an expiry or a closed market, is here.


const noMode = (i: Instrument) => `${i.display} is ${i.kind}, and Agentix has no mode that trades it yet`;

/** The most a position this size can lose, as its mode measures it (docs/modes/overview.mdx). */
export function atRisk(i: Instrument, held: MoneyWire, venue: Quote | null): Money {
  const mode = modeOf(i.kind);
  if (!mode) throw new Refused("kind", noMode(i));
  return mode.atRisk(i, held, venue);
}

// The price can move between this check and the fill, so an entry is measured a little high.
const BUFFER_BPS = 100n;
export const withBuffer = (usd: bigint) => (usd * (10_000n + BUFFER_BPS) + 9_999n) / 10_000n;

/** What the venue says about it now. A venue that serves no quotes has no market state to check. */
export function checkVenue(i: Instrument, venue: Quote | null, now: number) {
  if (i.expiry !== undefined && i.expiry <= now) throw new Refused("instrument", `${i.display} has expired`);
  if (venue?.closed) throw new Refused("instrument", `the market for ${i.display} is closed, so nothing new opens`);
}

/**
 * What the door says of a list, from what the thread answered. Live and in a test alike; only a
 * simulation is held to what can be simulated.
 */
export function assetRules(found: Instrument | null, c: { thread: string; assets: AssetList; kinds: readonly string[]; modes: readonly string[]; mode?: string; simulating: boolean }): Instrument {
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
  if (c.mode !== undefined && c.mode !== mode.name) throw new Refused("kind", `${found.display} trades as ${mode.name}, and this trade is ${c.mode}`);
  if (c.simulating && !mode.simulates.length) throw new Refused("kind", `a simulation can't stand behind ${mode.name}`);
  return found;
}

/**
 * The door's whole question before an entry, in its one order. What differs is where the answers
 * come from: the door reads them from threads and the database, and a test from its history. A check
 * added here is added to both, and tests/parity.test.ts holds them to the same refusals.
 */
export async function doorQuestion<Usd>(c: {
  trade: ReadTrade;
  now: number;
  /** Everything that needs no reading, so nobody is asked about a trade already refused. */
  before(): void;
  rules(): Promise<Instrument> | Instrument;
  venue(): Promise<Quote | null> | Quote | null;
  measure(i: Instrument, held: MoneyWire, venue: Quote | null): Promise<Usd> | Usd;
  thresholds(): Promise<string> | string;
  after(fitted: Ticket, usd: Usd): void;
}) {
  const { mode } = c.trade;
  const why = mode.openProblem(c.trade.ticket);
  if (why) throw new Refused("kind", why);
  c.before();
  const instrument = await c.rules();
  const venue = await c.venue();
  const ticket = mode.fit(c.trade.ticket, instrument, venue, "open");
  checkVenue(instrument, venue, c.now);
  const usd = await c.measure(instrument, toHeld(mode.moves(ticket)), venue);
  const facts = await c.thresholds();
  c.after(ticket, usd);
  return { ticket, usd, facts, instrument, venue };
}
