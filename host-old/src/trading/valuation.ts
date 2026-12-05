import type { Database } from "bun:sqlite";
import { z } from "zod";
import { Money, row, rows } from "@agentix/kernel";
import type { Sandboxes } from "../sandbox/sandboxes";
import { isSimulated, servesQuotes } from "../threads/manifest";
import { DECIMAL, Quote } from "../threads/market";
import { byHash, installedRelease, type Release } from "../threads/releases";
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

/** A source you stopped trusting stops being your source, and USD reads refuse until you choose another. */
export const forgetPriceSource = (db: Database, thread: string) => void db.query("UPDATE users SET price_source = NULL WHERE price_source = ?").run(thread);

export const priceSource = (db: Database) => row(z.object({ price_source: z.string().nullable() }), db.query("SELECT price_source FROM users LIMIT 1").get())?.price_source ?? null;

function chosenSource(db: Database) {
  const source = priceSource(db);
  if (!source) throw new NoValue("no price source is chosen: PUT /price_source");
  const release = installedRelease(db, source);
  if (!release || !servesQuotes(release.manifest)) throw new NoValue(`${source} doesn't serve quotes`);
  return release;
}

/** The simulated thread that prices made-up money: its own orb's, or its sector's, or with neither to go by, the only one. Two are a guess, which isn't ours to make. */
function paperVenue(db: Database, on: { orbId?: number | undefined; sectorId?: number | undefined } = {}) {
  const quoting = (r: Release | null) => !!r && isSimulated(r.manifest) && servesQuotes(r.manifest);
  const on_ =
    on.orbId !== undefined
      ? rows(
          z.object({ release_hash: z.string() }),
          db.query("SELECT i.release_hash FROM orbs o JOIN instances i ON i.id = o.instance_id WHERE o.id = ? AND i.state = 'attached'").all(on.orbId),
        )
      : on.sectorId !== undefined
        ? rows(
            z.object({ release_hash: z.string() }),
            db.query("SELECT i.release_hash FROM instances i WHERE i.sector_id = ? AND i.state = 'attached'").all(on.sectorId),
          )
        : [];
  const near = [...new Set(on_.map((t) => t.release_hash))].map((hash) => byHash(db, hash)).filter(quoting);
  if (near.length === 1) return near[0]!;
  if (near.length > 1) throw new NoValue(`more than one paper venue serves quotes here: ${near.map((v) => v!.manifest.name).join(", ")}`);
  const names = rows(z.object({ name: z.string() }), db.query("SELECT name FROM thread_registry WHERE state = 'installed' ORDER BY name").all());
  // A thread with a statement is a venue of its own, and prices only its own orb, as above.
  const venues = names.map((n) => installedRelease(db, n.name)!).filter((r) => quoting(r) && !r.manifest.capabilities?.statement);
  if (venues.length !== 1) throw new NoValue(venues.length ? `more than one paper venue serves quotes: ${venues.map((v) => v.manifest.name).join(", ")}` : "no paper venue serves quotes");
  return venues[0]!;
}

/** Where a USD price comes from: your source for real money; the simulated thread that prices made-up money. */
export const priceRelease = (db: Database, madeUp: boolean, own?: Release) => (madeUp ? (own && servesQuotes(own.manifest) ? own : paperVenue(db)) : chosenSource(db));

const QuotesBatch = z.object({
  items: z.array(
    z.object({
      assets: z.array(z.string()),
      quote: Quote.optional(),
      error: z.string().optional(),
    }),
  ),
});

export const CLOSE_PRICE_FALLBACK_MAX_AGE_MS = 15 * 60_000;

export type CachedQuote = { quote: Quote; source: string; seenAt: number };

export function createValuation(deps: { db: () => Database | null; sandboxes: Pick<Sandboxes, "ask">; maxAgeMs?: number; timeoutMs?: number; now?: () => number }) {
  const maxAgeMs = deps.maxAgeMs ?? 60_000;
  const clock = deps.now ?? (() => Date.now());
  const lastPrices = new Map<string, CachedQuote>();

  function cacheKey(asset: string, orbId?: number) {
    return orbId === undefined ? `:${asset}` : `${orbId}:${asset}`;
  }

  function recordLastPrice(asset: string, quote: Quote, source: string, o?: { orbId?: number; seenAt?: number }) {
    if (quote.bid === null || quote.ask === null) return;
    const entry: CachedQuote = { quote, source, seenAt: o?.seenAt ?? clock() };
    lastPrices.set(cacheKey(asset, o?.orbId), entry);
    if (o?.orbId !== undefined) lastPrices.set(cacheKey(asset, undefined), entry);
  }

  function resolveRelease(o: { mode: "paper" | "live" | "sector"; orbId?: number; sectorId?: number }) {
    const d = deps.db();
    if (!d) throw new NoValue("the database is closed");
    const on = { orbId: o.orbId, sectorId: o.sectorId };
    return o.mode === "paper" ? paperVenue(d, on) : o.mode === "sector" ? (priceSource(d) ? chosenSource(d) : paperVenue(d, on)) : chosenSource(d);
  }

  return {
    recordLastPrice,

    /** Door-held last valid price for an asset within `maxAgeMs` (default 15 minutes, Decision 64). */
    lastKnownPriceOf(asset: string, o?: { orbId?: number; maxAgeMs?: number; now?: number }): CachedQuote | null {
      const limit = o?.maxAgeMs ?? CLOSE_PRICE_FALLBACK_MAX_AGE_MS;
      const at = o?.now ?? clock();
      const entry = (o?.orbId !== undefined ? lastPrices.get(cacheKey(asset, o.orbId)) : undefined) ?? lastPrices.get(cacheKey(asset, undefined));
      if (!entry) return null;
      if (at - entry.seenAt > limit) return null;
      if (at - entry.quote.as_of > limit) return null;
      return entry;
    },

    /** Made-up money uses the simulated thread that prices it; real money, the source you chose. A paper sector's own value prefers your source. */
    async value(m: Money, o: { mode: "paper" | "live" | "sector"; at?: number; orbId?: number; sectorId?: number }): Promise<Value> {
      const { quote, source } = await this.quoteOf(m.asset, o);
      return valueInUsd(m, quote, { at: o.at ?? clock(), maxAgeMs, source });
    },

    /** One asset's price, to value amounts with later, when reading it isn't possible: inside the door's transaction. */
    async priced(asset: string, o: { mode: "paper" | "live"; orbId?: number }) {
      const { quote, source } = await this.quoteOf(asset, o);
      return { closed: quote.closed === true, usd: (m: Money) => valueInUsd(m, quote, { at: clock(), maxAgeMs, source }).usd.amount };
    },

    async quoteOf(asset: string, o: { mode: "paper" | "live" | "sector"; at?: number; orbId?: number; sectorId?: number }) {
      const release = resolveRelease(o);
      const source = release.manifest.name;
      let reply: unknown;
      try {
        reply = await deps.sandboxes.ask({ kind: "public", release_hash: release.hash, thread: source }, "quote", { assets: [asset, USD.asset], ...(o.at === undefined ? {} : { at: o.at }) }, { ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }) });
      } catch (error) {
        throw new NoValue(`${source} can't be asked for a price: ${(error as Error).message}`);
      }
      const quote = Quote.safeParse(reply);
      if (!quote.success) throw new NoValue(`${source} answered in the wrong shape`);
      recordLastPrice(asset, quote.data, source, { orbId: o.orbId });
      return { quote: quote.data, source };
    },

    /** Batch-price many assets in USD via a single `quotes` IPC call (no host-side price cache). */
    async quotesOf(
      assets: readonly string[],
      o: { mode: "paper" | "live" | "sector"; at?: number; orbId?: number; sectorId?: number },
    ): Promise<Map<string, { quote: Quote; source: string } | { error: string; source: string }>> {
      const unique = [...new Set(assets)];
      const out = new Map<string, { quote: Quote; source: string } | { error: string; source: string }>();
      if (unique.length === 0) return out;
      const release = resolveRelease(o);
      const source = release.manifest.name;
      let reply: unknown;
      try {
        reply = await deps.sandboxes.ask(
          { kind: "public", release_hash: release.hash, thread: source },
          "quotes",
          { lists: unique.map((a) => [a, USD.asset]), ...(o.at === undefined ? {} : { at: o.at }) },
          { ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }) },
        );
      } catch (error) {
        throw new NoValue(`${source} can't be asked for prices: ${(error as Error).message}`);
      }
      const parsed = QuotesBatch.safeParse(reply);
      if (!parsed.success) throw new NoValue(`${source} answered in the wrong shape`);
      for (let i = 0; i < parsed.data.items.length; i++) {
        const item = parsed.data.items[i]!;
        const asset = item.assets[0] ?? unique[i];
        if (!asset) continue;
        if (item.quote) {
          recordLastPrice(asset, item.quote, source, { orbId: o.orbId });
          out.set(asset, { quote: item.quote, source });
        } else {
          out.set(asset, { error: item.error ?? `${source} has no price for ${asset}`, source });
        }
      }
      for (const asset of unique) {
        if (!out.has(asset)) {
          out.set(asset, { error: `${source} has no price for ${asset}`, source });
        }
      }
      return out;
    },
  };
}
export type Valuation = ReturnType<typeof createValuation>;
