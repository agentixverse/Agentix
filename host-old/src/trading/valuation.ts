import type { Database } from "bun:sqlite";
import { z } from "zod";
import { Money, row, rows } from "@agentix/kernel";
import type { Sandboxes } from "../sandbox/sandboxes";
import { isSimulated } from "../threads/manifest";
import { installedRelease } from "../threads/releases";
import { Refusal } from "../tradespace/errors";

// Any amount to USD as of a time, from your price source. Nothing is assumed: a USDC that slips
// changes the value, and a price that is missing, old or wrong refuses rather than guesses. The
// source is the one you chose, never the thread asking to trade, so a lying thread can't shrink
// its own trade.

export const USD = { asset: "fiat:usd", decimals: 8 };
export type Price = { usd: string; as_of: number };
export type Value = { usd: Money; as_of: number; source: string };
export class NoValue extends Error {}

const PRICE = /^\d+(\.\d{1,18})?$/;
// A clock may run a little ahead of ours; more than this and it isn't a price as of that time.
const SKEW_MS = 5_000;

/** The sum, in whole numbers. A fraction of the smallest unit rounds away from zero, so a value never understates a limit. */
export function valueInUsd(m: Money, price: Price | null, o: { at: number; maxAgeMs: number; source: string }): Value {
  if (!price) throw new NoValue(`${o.source} has no price for ${m.asset}`);
  if (!PRICE.test(price.usd)) throw new NoValue(`${o.source}'s price for ${m.asset} isn't a price: ${price.usd}`);
  const [whole, fraction = ""] = price.usd.split(".");
  const scaled = BigInt(whole + fraction);
  if (scaled === 0n) throw new NoValue(`${o.source}'s price for ${m.asset} is zero`);
  if (price.as_of > o.at + SKEW_MS) throw new NoValue(`${o.source}'s price for ${m.asset} is from after the time asked about`);
  if (o.at - price.as_of > o.maxAgeMs) throw new NoValue(`${o.source}'s price for ${m.asset} is ${o.at - price.as_of} ms old, and at most ${o.maxAgeMs} will do`);
  const top = (m.amount < 0n ? -m.amount : m.amount) * scaled * 10n ** BigInt(USD.decimals);
  const bottom = 10n ** BigInt(m.decimals + fraction.length);
  const size = (top + bottom - 1n) / bottom;
  return { usd: Money.of(m.amount < 0n ? -size : size, USD.asset, USD.decimals), as_of: price.as_of, source: o.source };
}

/** You choose where prices come from. A thread that doesn't serve them can't be it. */
export function setPriceSource(db: Database, thread: string) {
  const release = installedRelease(db, thread);
  if (!release) throw new Refusal(409, `no installed thread called ${thread}`);
  if (!release.manifest.implements.includes("prices")) throw new Refusal(409, `${thread} doesn't serve prices`);
  db.query("UPDATE users SET price_source = ?").run(thread);
}

export const priceSource = (db: Database) => row(z.object({ price_source: z.string().nullable() }), db.query("SELECT price_source FROM users LIMIT 1").get())?.price_source ?? null;

const PriceReply = z.object({ usd: z.string(), as_of: z.number() });

function chosenSource(db: Database) {
  const source = priceSource(db);
  if (!source) throw new NoValue("no price source is chosen: PUT /price_source");
  const release = installedRelease(db, source);
  if (!release?.manifest.implements.includes("prices")) throw new NoValue(`${source} doesn't serve prices`);
  return release;
}

/** The simulated thread that serves prices. With two of them, which one a paper dollar means isn't ours to guess. */
function paperVenue(db: Database) {
  const names = rows(z.object({ name: z.string() }), db.query("SELECT name FROM thread_registry WHERE state = 'installed' ORDER BY name").all());
  const venues = names.map((n) => installedRelease(db, n.name)!).filter((r) => isSimulated(r.manifest) && r.manifest.implements.includes("prices"));
  if (venues.length !== 1) throw new NoValue(venues.length ? `more than one paper venue serves prices: ${venues.map((v) => v.manifest.name).join(", ")}` : "no paper venue serves prices");
  return venues[0]!;
}

export function createValuation(deps: { db: () => Database | null; sandboxes: Pick<Sandboxes, "call">; maxAgeMs?: number; timeoutMs?: number }) {
  const maxAgeMs = deps.maxAgeMs ?? 60_000;

  return {
    /** A paper sector uses the paper venue's prices; a live one, the source you chose. */
    async value(m: Money, o: { mode: "paper" | "live"; at?: number }): Promise<Value> {
      const d = deps.db();
      if (!d) throw new NoValue("the database is closed");
      const release = o.mode === "paper" ? paperVenue(d) : chosenSource(d);
      const source = release.manifest.name;
      const uri = `price://${encodeURIComponent(m.asset)}${o.at === undefined ? "" : `?at=${o.at}`}`;
      let reply: unknown;
      try {
        reply = await deps.sandboxes.call({ release_hash: release.hash, thread: source, orb_id: 0, sector_id: 0 }, "resources/read", { uri }, deps.timeoutMs);
      } catch (error) {
        throw new NoValue(`${source} can't be asked for a price: ${(error as Error).message}`);
      }
      const price = PriceReply.safeParse(reply);
      if (!price.success) throw new NoValue(`${source} answered in the wrong shape`);
      return valueInUsd(m, price.data, { at: o.at ?? Date.now(), maxAgeMs, source });
    },
  };
}
export type Valuation = ReturnType<typeof createValuation>;
