import { Refused, type Money, type MoneyWire } from "@agentix/kernel";
import { AssetsRefused, assetsText, modeOf, readAssets, sameAssets, toHeld, type AssetList, type ReadTrade, type Ticket } from "@agentix/modes";
import type { Instrument, Quote } from "@agentix/spec";

const noMode = (i: Instrument) => `${i.display} is ${i.kind}, and Agentix has no mode that trades it yet`;

export function atRisk(i: Instrument, held: MoneyWire, venue: Quote | null): Money {
  const mode = modeOf(i.kind);
  if (!mode) throw new Refused("kind", noMode(i));
  return mode.atRisk(i, held, venue);
}

const BUFFER_BPS = 100n;
export const withBuffer = (usd: bigint): bigint => (usd * (10_000n + BUFFER_BPS) + 9_999n) / 10_000n;

export function checkVenue(i: Instrument, venue: Quote | null, now: number): void {
  if (i.expiry !== undefined && i.expiry <= now) throw new Refused("instrument", `${i.display} has expired`);
  if (venue?.closed) throw new Refused("instrument", `the market for ${i.display} is closed, so nothing new opens`);
}

export function assetRules(
  found: Instrument | null,
  c: { thread: string; assets: AssetList; kinds: readonly string[]; modes: readonly string[]; mode?: string; simulating: boolean },
): Instrument {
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

export async function doorQuestion<Usd>(c: {
  trade: ReadTrade;
  now: number;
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
