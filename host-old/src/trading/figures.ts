// Build plan 8.1a (valuation rules 1-7): every money view is a sum in US
// dollars from the books, with the time it was true and the holdings it covers.
// Nothing unpriced is counted as zero or guessed; a figure that can't be worked
// out says why and is never shown as zero.
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { Money, MoneyWire, row, rows } from "@agentix/kernel";
import { MoneyView } from "@agentix/spec";
import { getSector } from "../tradespace/sectors";
import { getOrb } from "../tradespace/orbs";
import { NoValue, priceSource, valueInUsd, USD } from "./valuation";

export const CAN_SHOW = [
  "The thread's order code never ran.",
  "Orders move nothing.",
  "The fee is a default.",
  "The venue's other rejections don't happen.",
  "Stops are known late.",
] as const;

// Decision 36 / old account-analytics-service: the inflation reference is a
// configured constant, shown with its source, pro-rated simply (annual * days / 365).
export const INFLATION = {
  annual_pct: 3.0,
  source: "default constant (3.0% annual) — no live index wired",
  proration: "simple" as const,
};

/** The price source's quote in USD, both sides as it gave them: valueInUsd takes the midpoint, and refuses a
 * quote with one side or crossed (valuation rule 4, quote rules 10 and 12). */
export type Price = {
  bid: string | null;
  ask: string | null;
  as_of?: number;
  closed?: boolean;
  source?: string;
} | null;


const DAY_MS = 86_400_000;

type Holding = { asset: string; amount: bigint; decimals: number };

  // Only `asset:` counts: a fill posts both `position:` (an intent) and `asset:` (the coin the statement says), and counting both counts every open spot position twice.
export function holdings(db: Database, o: { sectorId: number; orbId?: number }): Holding[] {
  const base = "SELECT asset, decimals, amount FROM postings WHERE (account LIKE 'asset:%')";
  const where = o.orbId === undefined ? `${base} AND sector_id = ? ORDER BY id` : `${base} AND sector_id = ? AND orb_id = ? ORDER BY id`;
  const list = rows(
    z.object({ asset: z.string(), decimals: z.number(), amount: z.string() }),
    o.orbId === undefined ? db.query(where).all(o.sectorId) : db.query(where).all(o.sectorId, o.orbId),
  );
  const byAsset = new Map<string, Holding>();
  for (const p of list) {
    const prior = byAsset.get(p.asset);
    byAsset.set(p.asset, { asset: p.asset, amount: (prior?.amount ?? 0n) + BigInt(p.amount), decimals: p.decimals });
  }
  return [...byAsset.values()].filter((h) => h.amount !== 0n);
}

export function createMoneyViews(deps: {
  db: Database;
  price: (asset: string, o: { at: number; sectorId: number; orbId?: number }) => Promise<Price>;
  prices?: (assets: readonly string[], o: { at: number; sectorId: number; orbId?: number }) => Promise<Map<string, Price | { error: string }>>;
  now?: () => number;
}) {
  const now = deps.now ?? (() => Date.now());

  async function resolvePrices(
    assets: readonly string[],
    o: { at: number; sectorId: number; orbId?: number },
  ): Promise<Map<string, Price | { error: string }>> {
    const unique = [...new Set(assets)];
    if (unique.length === 0) return new Map();
    if (deps.prices) return deps.prices(unique, o);
    const out = new Map<string, Price | { error: string }>();
    for (const asset of unique) {
      try {
        out.set(asset, await deps.price(asset, o));
      } catch (error) {
        if (!(error instanceof NoValue)) throw error;
        out.set(asset, { error: error.message });
      }
    }
    return out;
  }

  async function viewFromHoldings(list: Holding[], o: { at: number; sectorId: number; orbId?: number; mode: "paper" | "live" }) {
    let total = 0n;
    let asOf = o.at;
    let closed = false;
    const source = o.mode === "paper" ? "paper-dex" : (priceSource(deps.db) ?? "paper-dex");
    const priced: string[] = [];
    const unpriced: { asset: string; why: string }[] = [];
    const quotes = await resolvePrices(list.map((h) => h.asset), { at: o.at, sectorId: o.sectorId, orbId: o.orbId });
    for (const h of list) {
      const entry = quotes.get(h.asset) ?? null;
      try {
        if (entry && "error" in entry) throw new NoValue(entry.error);
        const quote = entry;
        if (!quote) throw new NoValue(`${source} has no price for ${h.asset}`);
        const value = valueInUsd(
          Money.of(h.amount, h.asset, h.decimals),
          { bid: quote.bid, ask: quote.ask, as_of: quote.as_of ?? o.at, closed: quote.closed === true },
          { at: o.at, maxAgeMs: 60_000, source: quote.source ?? source },
        );
        total += value.usd.amount;
        asOf = Math.min(asOf, value.as_of);
        closed = closed || value.closed;
        priced.push(h.asset);
      } catch (error) {
        if (!(error instanceof NoValue)) throw error;
        unpriced.push({ asset: h.asset, why: error.message });
      }
    }
    const view = {
      usd: Money.of(total, USD.asset, USD.decimals).toWire(),
      as_of: asOf,
      source,
      coverage: { priced, unpriced },
      ...(closed ? { closed: true as const } : {}),
    };
    MoneyView.parse(view);
    return view;
  }

  const sectorMode = (sectorId: number) => getSector(deps.db, sectorId).mode;

  function closedMissions(sectorId: number, windowDays: number, at: number) {
    const from = at - windowDays * DAY_MS;
    const rows_ = rows(
      z.object({ id: z.number(), closed_at: z.number(), content: z.string() }),
      deps.db
        .query(
          `SELECT m.id, j.at AS closed_at, j.content AS content
           FROM missions m JOIN journal j ON j.sector_id = m.sector_id AND j.mission_id = m.id AND j.type = 'mission.closed'
           WHERE m.sector_id = ? AND m.state = 'closed' AND j.at >= ? AND j.at <= ? ORDER BY m.id`
        )
        .all(sectorId, from, at),
    );
    return rows_.map((r) => {
      let realized: MoneyWire[] | null = null;
      try {
        const c = JSON.parse(r.content) as { realized?: MoneyWire[] | null };
        if (Array.isArray(c.realized)) realized = c.realized;
      } catch {
        realized = null;
      }
      return { id: r.id, closed_at: r.closed_at!, realized };
    });
  }

  async function valueRealizedUsd(wires: MoneyWire[] | null, o: { at: number; sectorId: number; mode: string }) {
    let total = 0n;
    const unpriced: { asset: string; why: string }[] = [];
    if (!wires) return { usd: total, unpriced };
    const source = o.mode === "paper" ? "paper-dex" : (priceSource(deps.db) ?? "paper-dex");
    for (const w of wires) {
      const raw = BigInt(w.amount);
      if (raw === 0n) continue;
      const sign = raw < 0n ? -1n : 1n;
      const abs = raw < 0n ? -raw : raw;
      if (w.asset === USD.asset) {
        const scaled = w.decimals <= USD.decimals
          ? abs * 10n ** BigInt(USD.decimals - w.decimals)
          : abs / 10n ** BigInt(w.decimals - USD.decimals);
        total += sign * scaled;
        continue;
      }
      const quote = await deps.price(w.asset, { at: o.at, sectorId: o.sectorId });
      try {
        if (!quote) throw new NoValue(`${source} has no price for ${w.asset}`);
        const value = valueInUsd(
          Money.of(abs, w.asset, w.decimals),
          { bid: quote.bid, ask: quote.ask, as_of: quote.as_of ?? o.at, closed: quote.closed === true },
          { at: o.at, maxAgeMs: 60_000, source: quote.source ?? source },
        );
        total += sign * value.usd.amount;
      } catch (error) {
        if (!(error instanceof NoValue)) throw error;
        unpriced.push({ asset: w.asset, why: error.message });
      }
    }
    return { usd: total, unpriced };
  }

  async function figureCommon(sectorId: number, windowDays: number, at: number) {
    const view = await viewFromHoldings(holdings(deps.db, { sectorId }), { at, sectorId, mode: sectorMode(sectorId) });
    return { view, as_of: view.as_of, window_days: windowDays };
  }

  return {
    async sectorValue(sectorId: number, at = now()) {
      return viewFromHoldings(holdings(deps.db, { sectorId }), { at, sectorId, mode: sectorMode(sectorId) });
    },

    async orbValue(orbId: number, at = now()) {
      const orb = getOrb(deps.db, orbId);
      const view = await viewFromHoldings(holdings(deps.db, { sectorId: orb.sector_id, orbId }), {
        at,
        sectorId: orb.sector_id,
        orbId,
        mode: sectorMode(orb.sector_id),
      });
      return sectorMode(orb.sector_id) === "paper" ? { ...view, cant_show: [...CAN_SHOW] } : view;
    },

    async orbBalances(orbId: number, at = now()) {
      const orb = getOrb(deps.db, orbId);
      const list = holdings(deps.db, { sectorId: orb.sector_id, orbId });
      const fallbackSource = sectorMode(orb.sector_id) === "paper" ? "paper-dex" : (priceSource(deps.db) ?? "paper-dex");
      const quotes = await resolvePrices(list.map((h) => h.asset), { at, sectorId: orb.sector_id, orbId });
      const out: {
        asset: string;
        amount: MoneyWire;
        usd?: MoneyWire;
        as_of?: number;
        unpriced?: string;
      }[] = list.map((h) => {
        const money: MoneyWire = { amount: String(h.amount), asset: h.asset, decimals: h.decimals };
        const entry = quotes.get(h.asset) ?? null;
        try {
          if (entry && "error" in entry) throw new NoValue(entry.error);
          const quote = entry;
          if (!quote) throw new NoValue(`${fallbackSource} has no price for ${h.asset}`);
          const value = valueInUsd(
            Money.of(h.amount, h.asset, h.decimals),
            { bid: quote.bid, ask: quote.ask, as_of: quote.as_of ?? at, closed: quote.closed === true },
            { at, maxAgeMs: 60_000, source: quote.source ?? fallbackSource },
          );
          return { asset: h.asset, amount: money, usd: value.usd.toWire(), as_of: value.as_of };
        } catch (error) {
          if (!(error instanceof NoValue)) throw error;
          return { asset: h.asset, amount: money, unpriced: error.message };
        }
      });
      out.sort((a, b) => {
        if (a.usd && b.usd) {
          const diff = BigInt(b.usd.amount) - BigInt(a.usd.amount);
          if (diff !== 0n) return diff > 0n ? 1 : -1;
          return a.asset.localeCompare(b.asset);
        }
        if (a.usd) return -1;
        if (b.usd) return 1;
        return a.asset.localeCompare(b.asset);
      });
      return out;
    },

    async fillValue(fill: { qty: MoneyWire; price: string; at: number }, o: { sectorId: number; orbId?: number }) {
      try {
        const p = String(fill.price);
        const value = valueInUsd(Money.of(fill.qty.amount, fill.qty.asset, fill.qty.decimals), { bid: p, ask: p, as_of: fill.at, closed: false }, { at: fill.at, maxAgeMs: 60_000, source: sectorMode(o.sectorId) === "paper" ? "paper-dex" : (priceSource(deps.db) ?? "paper-dex") });
        return { view: { usd: value.usd.toWire(), as_of: value.as_of, source: value.source, coverage: { priced: [fill.qty.asset], unpriced: [] } }, price: fill.price, at: fill.at };
      } catch (error) {
        if (!(error instanceof NoValue)) throw error;
        return { view: null, unpriced: error.message, price: fill.price, at: fill.at };
      }
    },

    async figures(sectorId: number, at = now()) {
      const mode = sectorMode(sectorId);
      const closedAll = await Promise.all(
        closedMissions(sectorId, 90, at).map(async (m) => {
          const valued = await valueRealizedUsd(m.realized, { at, sectorId, mode });
          return { ...m, realizedUsd: valued.usd, unpriced: valued.unpriced };
        }),
      );
      const wins = closedAll.filter((m) => m.realizedUsd > 0n).length;
      const losses = closedAll.filter((m) => m.realizedUsd < 0n).length;
      const breakeven = closedAll.filter((m) => m.realizedUsd === 0n).length;
      const decided = wins + losses;
      const common = async (windowDays: number) => figureCommon(sectorId, windowDays, at);

      const inflation = async (windowDays: number) => {
        const c = await common(windowDays);
        const inflation_pct = (INFLATION.annual_pct * windowDays) / 365;
        const inWindow = closedAll.filter((m) => m.closed_at >= at - windowDays * DAY_MS);
        const realized = inWindow.reduce((n, m) => n + m.realizedUsd, 0n);
        const unpriced = inWindow.flatMap((m) => m.unpriced);
        // The ports' result is the USD realized sum (valued into fiat:usd 8 decimals); the ratio to a starting equity
        // isn't in the books, so say why rather than guess (valuation rule 7).
        return {
          ...c,
          annual_pct: INFLATION.annual_pct,
          source: INFLATION.source,
          proration: INFLATION.proration,
          inflation_pct,
          realized_usd: Money.of(realized, USD.asset, USD.decimals).toWire(),
          ...(unpriced.length > 0 ? { unpriced } : {}),
          why: "no starting equity is recorded, so a return in percent can't be worked out",
        };
      };

      return {
        against_inflation: { windows: [await inflation(30), await inflation(90)], annual_pct: INFLATION.annual_pct, source: INFLATION.source, proration: INFLATION.proration, as_of: at, window_days: 30 },
        win_rate: {
          ...(await common(90)),
          wins,
          losses,
          breakeven,
          decided,
          rate: decided === 0 ? null : wins / decided,
          ...(decided === 0 ? { why: "no decided missions in the window" } : {}),
          window_days: 90,
          as_of: at,
        },
        deepest_loss: { windows: [await common(7), await common(30)], why: "no value history is recorded, so a fall from a peak can't be worked out", as_of: at, window_days: 30 },
        results_per_coin: {
          coins: {},
          as_of: at,
          window_days: 90,
          why: "no per-asset result is recorded in the books",
        },
        at_risk: { ...(await common(0)), why: "no resting-stop prices are in the books, so at-risk can't be worked out" },
        deployed: await common(0),
      };
    },
  };
}

