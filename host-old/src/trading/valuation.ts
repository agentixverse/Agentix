import type { Database } from "bun:sqlite";
import { z } from "zod";
import { Money, row, rows } from "@agentix/kernel";
import type { Sandboxes } from "../sandbox/sandboxes";
import { isSimulated, servesQuotes } from "../threads/manifest";
import { DECIMAL, Quote } from "../threads/market";
import { installedRelease } from "../threads/releases";
import { Refusal } from "../tradespace/errors";

// Any amount to USD as of a time, from your price source. A price is a quote against USD, the
// same read as any other pair. Nothing is assumed: a USDC that slips
// changes the value, and a price that is missing, old or wrong refuses rather than guesses. The
// source is the one you chose, never the thread asking to trade, so a lying thread can't shrink
// its own trade.

export const USD = { asset: "fiat:usd", decimals: 8 };
/** `closed`: the market isn't trading, so this is its last price. The door takes no new entry on it. */
export type Value = { usd: Money; as_of: number; source: string; closed: boolean };
export class NoValue extends Error {}

// A clock may run a little ahead of ours; more than this and it isn't a price as of that time.
const SKEW_MS = 5_000;

/** The sum, in whole numbers, at the middle of the quote. A fraction of the smallest unit rounds away from zero, so a value never understates a limit. */
export function valueInUsd(m: Money, quote: Quote | null, o: { at: number; maxAgeMs: number; source: string }): Value {
  const whose = `${o.source}'s price for ${m.asset}`;
  if (!quote) throw new NoValue(`${o.source} has no price for ${m.asset}`);
  if (quote.bid === null || quote.ask === null) throw new NoValue(`${whose} has only one side`);
  for (const side of [quote.bid, quote.ask]) if (!DECIMAL.test(side)) throw new NoValue(`${whose} isn't a price: ${side}`);
  const places = 18;
  const whole = (d: string) => {
    const [w, f = ""] = d.split(".");
    return BigInt(w + f.padEnd(places, "0"));
  };
  const [bid, ask] = [whole(quote.bid), whole(quote.ask)];
  if (bid === 0n || ask === 0n) throw new NoValue(`${whose} is zero`);
  if (bid > ask) throw new NoValue(`${whose} is crossed: ${quote.bid} over ${quote.ask}`);
  if (quote.as_of > o.at + SKEW_MS) throw new NoValue(`${whose} is from after the time asked about`);
  if (!quote.closed && o.at - quote.as_of > o.maxAgeMs) throw new NoValue(`${whose} is ${o.at - quote.as_of} ms old, and at most ${o.maxAgeMs} will do`);
  const top = (m.amount < 0n ? -m.amount : m.amount) * (bid + ask) * 10n ** BigInt(USD.decimals);
  const bottom = 2n * 10n ** BigInt(m.decimals + places);
  const size = (top + bottom - 1n) / bottom;
  return { usd: Money.of(m.amount < 0n ? -size : size, USD.asset, USD.decimals), as_of: quote.as_of, source: o.source, closed: quote.closed === true };
}

/** You choose where prices come from. A thread that doesn't serve them can't be it. */
export function setPriceSource(db: Database, thread: string) {
  const release = installedRelease(db, thread);
  if (!release) throw new Refusal(409, `no installed thread called ${thread}`);
  if (!servesQuotes(release.manifest)) throw new Refusal(409, `${thread} doesn't serve quotes`);
  db.query("UPDATE users SET price_source = ?").run(thread);
}

export const priceSource = (db: Database) => row(z.object({ price_source: z.string().nullable() }), db.query("SELECT price_source FROM users LIMIT 1").get())?.price_source ?? null;

function chosenSource(db: Database) {
  const source = priceSource(db);
  if (!source) throw new NoValue("no price source is chosen: PUT /price_source");
  const release = installedRelease(db, source);
  if (!release || !servesQuotes(release.manifest)) throw new NoValue(`${source} doesn't serve quotes`);
  return release;
}

/** The simulated thread that serves quotes. With two of them, which one a paper dollar means isn't ours to guess. */
function paperVenue(db: Database) {
  const names = rows(z.object({ name: z.string() }), db.query("SELECT name FROM thread_registry WHERE state = 'installed' ORDER BY name").all());
  const venues = names.map((n) => installedRelease(db, n.name)!).filter((r) => isSimulated(r.manifest) && servesQuotes(r.manifest));
  if (venues.length !== 1) throw new NoValue(venues.length ? `more than one paper venue serves quotes: ${venues.map((v) => v.manifest.name).join(", ")}` : "no paper venue serves quotes");
  return venues[0]!;
}

/** Where a USD price comes from: your source for real money; the simulated thread that prices made-up money. */
export const priceRelease = (db: Database, madeUp: boolean) => (madeUp ? paperVenue(db) : chosenSource(db));

export function createValuation(deps: { db: () => Database | null; sandboxes: Pick<Sandboxes, "read">; maxAgeMs?: number; timeoutMs?: number }) {
  const maxAgeMs = deps.maxAgeMs ?? 60_000;

  return {
    /** Made-up money uses the simulated thread that prices it; real money, the source you chose. A paper sector's own value prefers your source. */
    async value(m: Money, o: { mode: "paper" | "live" | "sector"; at?: number }): Promise<Value> {
      const { quote, source } = await this.quoteOf(m.asset, o);
      return valueInUsd(m, quote, { at: o.at ?? Date.now(), maxAgeMs, source });
    },

    /** One asset's price, to value amounts with later, when reading it isn't possible: inside the door's transaction. */
    async priced(asset: string, o: { mode: "paper" | "live" }) {
      const { quote, source } = await this.quoteOf(asset, o);
      return { closed: quote.closed === true, usd: (m: Money) => valueInUsd(m, quote, { at: Date.now(), maxAgeMs, source }).usd.amount };
    },

    async quoteOf(asset: string, o: { mode: "paper" | "live" | "sector"; at?: number }) {
      const d = deps.db();
      if (!d) throw new NoValue("the database is closed");
      const release = o.mode === "paper" ? paperVenue(d) : o.mode === "sector" ? (priceSource(d) ? chosenSource(d) : paperVenue(d)) : chosenSource(d);
      const source = release.manifest.name;
      const uri = `market://${encodeURIComponent(asset)}/${encodeURIComponent(USD.asset)}/quote${o.at === undefined ? "" : `?at=${o.at}`}`;
      let reply: unknown;
      try {
        reply = await deps.sandboxes.read({ release_hash: release.hash, thread: source, orb_id: 0, sector_id: 0 }, uri, { ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }) });
      } catch (error) {
        throw new NoValue(`${source} can't be asked for a price: ${(error as Error).message}`);
      }
      const quote = Quote.safeParse(reply);
      if (!quote.success) throw new NoValue(`${source} answered in the wrong shape`);
      return { quote: quote.data, source };
    },
  };
}
export type Valuation = ReturnType<typeof createValuation>;
