// The Agentix contract the thread speaks (threads/propstream/src/worker.ts serves; packages/spec/types/tool.*.ts):
// how a CoinGecko pair is named as a spec instrument, and how the arena's orders, fills and accounts read as the
// spec's trade reports, statement and market data. Pure: no I/O.
//
// - A pair `solana` is the list [coingecko:solana, arena:vusd] — [tracks, settles] of perp::isolated, settled in the
//   arena's virtual USD (`arena:vusd`, never redeemable). qty counts `contract:coingecko:solana` at 8 decimals,
//   one contract per coin. Virtual USD amounts are exact at 18 decimals.
import type { OrderRow } from "./db";
import type { Account, Fill, Position } from "./perp-engine";
import { fromE18, type RoundConfig, type Tick } from "./types";

export const VUSD = "arena:vusd";
export const QTY_DECIMALS = 8;
const QTY_TO_E18 = 10n ** BigInt(18 - QTY_DECIMALS);

export const assetsOf = (pair: string) => [`coingecko:${pair}`, VUSD];
export const contractOf = (pair: string) => `contract:coingecko:${pair}`;

/** The configured pair this asset list names, or null. */
export function pairOf(cfg: RoundConfig, assets: unknown): string | null {
  if (!Array.isArray(assets) || assets.length !== 2 || assets[1] !== VUSD || typeof assets[0] !== "string") return null;
  const pair = assets[0].startsWith("coingecko:") ? assets[0].slice("coingecko:".length) : null;
  return pair !== null && cfg.pairs.includes(pair) ? pair : null;
}

export const vusd = (e18: bigint) => ({ amount: String(e18), asset: VUSD, decimals: 18 });
export const usd = (e18: bigint) => ({ amount: String(e18), asset: "fiat:usd" as const, decimals: 18 });
export const qtyWire = (pair: string, e18: bigint) => ({ amount: String(e18 / QTY_TO_E18), asset: contractOf(pair), decimals: QTY_DECIMALS });

export class BadInput extends Error {}

/** The spec instrument (tool.instruments.output `AnInstrument`) for a pair. */
export function instrumentOf(pair: string, cfg: RoundConfig) {
  const step = fromE18(QTY_TO_E18);
  return {
    assets: assetsOf(pair),
    display: `${pair.toUpperCase()}-PERP`,
    kind: "perp",
    base: `coingecko:${pair}`,
    quote: VUSD,
    quote_decimals: 18,
    settle: VUSD,
    price_asset: VUSD,
    qty_asset: contractOf(pair),
    qty_decimals: QTY_DECIMALS,
    contract_size: "1",
    contract_asset: `coingecko:${pair}`,
    lot_step: step,
    min_qty: step,
    tick_size: step,
    max_leverage: cfg.max_leverage,
  };
}

export type SpecOrder =
  | { kind: "market"; pair: string; side: "long" | "short"; qty: bigint; leverage?: number; reduce_only?: boolean }
  | { kind: "stop_loss" | "take_profit"; pair: string; side: "long" | "short"; qty: bigint; trigger: bigint }
  | { kind: "refused"; reason: string };

const DECIMAL = /^\d+(\.\d+)?$/;

/**
 * A trade input (tool.trade.input, `{ action_id, "perp::isolated": {...} }`) as the arena can place it. Malformed input
 * throws BadInput (HTTP 400); a well-formed order the arena can't place is `refused` (a rejected report).
 */
export function readSpecOrder(cfg: RoundConfig, body: Record<string, unknown>): { action_id: string; spec: Record<string, unknown>; order: SpecOrder } {
  const action_id = body.action_id;
  const spec = body["perp::isolated"];
  if (typeof action_id !== "string" || !action_id || action_id.length > 64) throw new BadInput("action_id: a string of 64 characters or fewer");
  if (typeof spec !== "object" || spec === null || Array.isArray(spec)) throw new BadInput('a trade names "perp::isolated": the only mode this venue trades');
  const o = spec as Record<string, unknown>;
  if (o.side !== "long" && o.side !== "short") throw new BadInput("side is long or short");
  const qty = o.qty as Record<string, unknown> | undefined;
  if (!qty || typeof qty.amount !== "string" || !/^\d+$/.test(qty.amount) || typeof qty.asset !== "string" || typeof qty.decimals !== "number") {
    throw new BadInput("qty is { amount, asset, decimals }");
  }
  const type = o.type ?? "market";
  if (typeof type !== "string") throw new BadInput("type");
  if (o.leverage !== undefined && typeof o.leverage !== "number") throw new BadInput("leverage is a number");
  if (o.reduce_only !== undefined && typeof o.reduce_only !== "boolean") throw new BadInput("reduce_only is a boolean");
  for (const k of ["price", "trigger_price"] as const) if (o[k] !== undefined && (typeof o[k] !== "string" || !DECIMAL.test(o[k] as string))) throw new BadInput(`${k} is a decimal string`);
  const refused = (reason: string) => ({ action_id, spec: o, order: { kind: "refused", reason } as SpecOrder });

  const pair = pairOf(cfg, o.assets);
  if (!pair) return refused("unknown_pair");
  if (qty.asset !== contractOf(pair) || qty.decimals !== QTY_DECIMALS) return refused("bad_qty_asset");
  const amount = BigInt(qty.amount) * QTY_TO_E18;
  const side = o.side;
  if (type === "market") {
    return {
      action_id,
      spec: o,
      order: { kind: "market", pair, side, qty: amount, ...(o.leverage !== undefined ? { leverage: o.leverage as number } : {}), ...(o.reduce_only !== undefined ? { reduce_only: o.reduce_only as boolean } : {}) },
    };
  }
  if (type === "stop_loss" || type === "take_profit") {
    if (typeof o.trigger_price !== "string") throw new BadInput(`${type} needs its trigger_price`);
    return { action_id, spec: o, order: { kind: type, pair, side, qty: amount, trigger: toE18(o.trigger_price) } };
  }
  return refused("unsupported_order_type");
}

const toE18 = (d: string) => {
  const [w, f = ""] = d.split(".");
  if (f.length > 18) throw new BadInput(`${d} has more than 18 decimals`);
  return BigInt(w! + f.padEnd(18, "0"));
};

type OrderView = OrderRow & { fill: Fill | null };

/** A spec trade report (tool.trade.output) for an order the arena knows. */
export function reportOf(row: OrderView, cfg: RoundConfig) {
  const spec = JSON.parse(row.ask) as { assets?: unknown; side?: string };
  const action_id = row.action_id ?? row.id;
  if (row.status === "rejected") return { action_id, state: "rejected" as const, reason: row.reason ?? "rejected" };
  if (row.status === "cancelled") return { action_id, state: "cancelled" as const };
  const pair = pairOf(cfg, spec.assets);
  const base = { side: spec.side, assets: spec.assets, simulated: true };
  if (row.status === "queued" || !row.fill || !pair) return { action_id, state: "resting" as const, ...base, at: row.placed_at };
  const f = row.fill;
  const closes = f.reason !== "order" || (spec as { reduce_only?: boolean }).reduce_only === true;
  return {
    action_id,
    state: "filled" as const,
    filled: qtyWire(pair, f.qty),
    price: fromE18(f.price),
    fee: vusd(f.fee),
    ...(closes ? { pnl: vusd(f.realized) } : {}),
    ...base,
    at: f.at,
  };
}

type StatementData = {
  as_of: number;
  account: Account | null;
  positions: { pair: string; p: Position; unrealized: bigint; liquidation: bigint }[];
  open: OrderRow[];
  fills: { seq: number; fill: Fill; action_id: string }[];
  next: number;
};

/** A spec statement (tool.statement.output). Money is virtual USD; `next` pages the fill lines. */
export function statementOf(d: StatementData) {
  const a = d.account;
  const marginUsed = d.positions.reduce((s, x) => s + x.p.margin, 0n);
  return {
    as_of: d.as_of,
    simulated: true,
    balances: a ? [vusd(a.cash)] : [],
    ...(a ? { account: { equity_usd: usd(a.equity()), cash_usd: usd(a.cash), margin_used_usd: usd(marginUsed), margin_free_usd: usd(a.cash), buying_power_usd: usd(a.cash) } } : {}),
    positions: d.positions.map(({ pair, p, unrealized, liquidation }) => ({
      assets: assetsOf(pair),
      side: p.side,
      qty: qtyWire(pair, p.qty),
      entry_price: fromE18(p.entry),
      margin: vusd(p.margin),
      leverage: p.leverage,
      liquidation_price: fromE18(liquidation),
      unrealized_pnl: vusd(unrealized),
    })),
    open_orders: d.open.map((o) => {
      const spec = JSON.parse(o.ask) as Record<string, unknown>;
      return { client_id: o.action_id ?? o.id, type: spec.type ?? "market", side: spec.side, ...(spec.trigger_price !== undefined ? { trigger_price: spec.trigger_price } : {}), qty: spec.qty };
    }),
    lines: d.fills.map(({ seq, fill, action_id }) => ({
      id: String(seq),
      at: fill.at,
      client_id: action_id,
      kind: fill.reason === "liquidation" ? "liquidation" : "fill",
      moved: [vusd(fill.realized - fill.fee)],
    })),
    next: String(d.next),
  };
}

const INTERVALS: Record<string, number> = { "1m": 60_000, "5m": 300_000, "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000 };

/** tool.bars.output from the tape's ticks: one bar per interval that had a tick, in [from, to). */
export function barsOf(ticks: Tick[], interval: string, from: number, to: number) {
  const ms = INTERVALS[interval] ?? (/^\d+$/.test(interval) ? Number(interval) : NaN);
  if (!(ms >= 1_000)) throw new BadInput(`interval is one of ${Object.keys(INTERVALS).join(", ")}`);
  const out: { time: number; body: { open: number; high: number; low: number; close: number; volume: null } }[] = [];
  for (const t of ticks) {
    if (t.at < from || t.at >= to) continue;
    const time = t.at - (t.at % ms);
    const p = Number(fromE18(t.price));
    const last = out[out.length - 1];
    if (last && last.time === time) {
      last.body.high = Math.max(last.body.high, p);
      last.body.low = Math.min(last.body.low, p);
      last.body.close = p;
    } else out.push({ time, body: { open: p, high: p, low: p, close: p, volume: null } });
  }
  return { items: out, simulated: true };
}
