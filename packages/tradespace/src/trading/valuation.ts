import type { Database } from "bun:sqlite";
import { z } from "zod";
import { DECIMAL_RE, Money, Refusal, row, rows } from "@agentix/kernel";
import { Quote } from "@agentix/spec";
import { byHash, installedRelease, isSimulated, servesQuotes, type Release, type SandboxPort } from "../ports";

export const USD = { asset: "fiat:usd", decimals: 8 };
export type Value = { usd: Money; as_of: number; source: string; closed: boolean };
export class NoValue extends Error {}

const SKEW_MS = 5_000;

export function valueInUsd(m: Money, quote: Quote | null, o: { at: number; maxAgeMs: number; source: string }): Value {
  const whose = `${o.source}'s price for ${m.asset}`;
  if (!quote) throw new NoValue(`${o.source} has no price for ${m.asset}`);
  if (quote.bid === null || quote.ask === null) throw new NoValue(`${whose} has only one side`);
  for (const side of [quote.bid, quote.ask]) if (!DECIMAL_RE.test(side)) throw new NoValue(`${whose} isn't a price: ${side}`);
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

export function setPriceSource(db: Database, thread: string): void {
  const release = installedRelease(db, thread);
  if (!release) throw new Refusal(409, `no installed thread called ${thread}`);
  if (!servesQuotes(release.manifest)) throw new Refusal(409, `${thread} doesn't serve quotes`);
  db.query("UPDATE users SET price_source = ?").run(thread);
}

export const forgetPriceSource = (db: Database, thread: string) => void db.query("UPDATE users SET price_source = NULL WHERE price_source = ?").run(thread);

export const priceSource = (db: Database): string | null =>
  row(z.object({ price_source: z.string().nullable() }), db.query("SELECT price_source FROM users LIMIT 1").get())?.price_source ?? null;

function chosenSource(db: Database): Release {
  const source = priceSource(db);
  if (!source) throw new NoValue("no price source is chosen");
  const release = installedRelease(db, source);
  if (!release || !servesQuotes(release.manifest)) throw new NoValue(`${source} doesn't serve quotes`);
  return release;
}

function paperVenue(db: Database, on: { orbId?: number | undefined; sectorId?: number | undefined } = {}): Release {
  const quoting = (r: Release | null): r is Release => !!r && isSimulated(r.manifest) && servesQuotes(r.manifest);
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
  if (near.length > 1) throw new NoValue(`more than one paper venue serves quotes here: ${near.map((v) => v.manifest.name).join(", ")}`);
  const names = rows(z.object({ name: z.string() }), db.query("SELECT name FROM thread_registry WHERE state = 'installed' ORDER BY name").all());
  const venues = names.map((n) => installedRelease(db, n.name)).filter((r): r is Release => quoting(r) && !r.manifest.capabilities?.statement);
  if (venues.length !== 1) {
    throw new NoValue(venues.length ? `more than one paper venue serves quotes: ${venues.map((v) => v.manifest.name).join(", ")}` : "no paper venue serves quotes");
  }
  return venues[0]!;
}

export const priceRelease = (db: Database, madeUp: boolean, own?: Release): Release =>
  madeUp ? (own && servesQuotes(own.manifest) ? own : paperVenue(db)) : chosenSource(db);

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

export function createValuation(deps: {
  db: () => Database | null;
  sandboxes: Pick<SandboxPort, "ask">;
  maxAgeMs?: number;
  timeoutMs?: number;
  now?: () => number;
}) {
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

    lastKnownPriceOf(asset: string, o?: { orbId?: number; maxAgeMs?: number; now?: number }): CachedQuote | null {
      const limit = o?.maxAgeMs ?? CLOSE_PRICE_FALLBACK_MAX_AGE_MS;
      const at = o?.now ?? clock();
      const entry = (o?.orbId !== undefined ? lastPrices.get(cacheKey(asset, o.orbId)) : undefined) ?? lastPrices.get(cacheKey(asset, undefined));
      if (!entry) return null;
      if (at - entry.seenAt > limit || at - entry.quote.as_of > limit) return null;
      return entry;
    },

    async value(m: Money, o: { mode: "paper" | "live" | "sector"; at?: number; orbId?: number; sectorId?: number }): Promise<Value> {
      const { quote, source } = await this.quoteOf(m.asset, o);
      return valueInUsd(m, quote, { at: o.at ?? clock(), maxAgeMs, source });
    },

    async priced(asset: string, o: { mode: "paper" | "live"; orbId?: number }) {
      const { quote, source } = await this.quoteOf(asset, o);
      return { closed: quote.closed === true, usd: (m: Money) => valueInUsd(m, quote, { at: clock(), maxAgeMs, source }).usd.amount };
    },

    async quoteOf(asset: string, o: { mode: "paper" | "live" | "sector"; at?: number; orbId?: number; sectorId?: number }) {
      const release = resolveRelease(o);
      const source = release.manifest.name;
      let reply: unknown;
      try {
        reply = await deps.sandboxes.ask(
          { kind: "public", release_hash: release.hash, thread: source },
          "quote",
          { assets: [asset, USD.asset], ...(o.at === undefined ? {} : { at: o.at }) },
          { ...(deps.timeoutMs === undefined ? {} : { timeoutMs: deps.timeoutMs }) },
        );
      } catch (error) {
        throw new NoValue(`${source} can't be asked for a price: ${(error as Error).message}`);
      }
      const quote = Quote.safeParse(reply);
      if (!quote.success) throw new NoValue(`${source} answered in the wrong shape`);
      recordLastPrice(asset, quote.data, source, { orbId: o.orbId });
      return { quote: quote.data, source };
    },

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
        if (!out.has(asset)) out.set(asset, { error: `${source} has no price for ${asset}`, source });
      }
      return out;
    },
  };
}
export type Valuation = ReturnType<typeof createValuation>;
