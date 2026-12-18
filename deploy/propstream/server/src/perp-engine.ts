// The simulated perp::isolated engine (docs/reference/modes/perp-isolated/overview.mdx; contracts rules 1-4),
// in virtual USD only. Pure: state in memory, an injected clock and tape; the arena persists what it reports.
//
// - An order queues and fills on the next tick newer than the order (never on the price it was placed against).
// - One net isolated position per (player, pair). The same side adds in at an averaged entry; the other side only
//   as reduce_only. Margin = notional ÷ leverage, set apart from free cash.
// - Fees on every fill's notional; slippage moves the fill against the taker.
// - Funding moves between longs and shorts out of each position's own margin.
// - On each tick: stop_loss / take_profit first, then liquidation when margin + uPnL ≤ notional × maintenance_rate.
// Equity = starting + realized + unrealized − fees − funding (fees and funding already left cash or margin).
import { isStale, type PriceTape } from "./tape";
import { bps, div, E18, mul, Rejected, type RoundConfig, type Side, type Tick } from "./types";

export type OrderAsk = {
  pair: string;
  side: Side;
  /** Base units, e18. */
  qty: bigint;
  leverage?: number;
  reduce_only?: boolean;
  stop_loss?: bigint;
  take_profit?: bigint;
};

export type Position = {
  side: Side;
  qty: bigint;
  entry: bigint;
  margin: bigint;
  leverage: number;
  stop_loss?: bigint;
  take_profit?: bigint;
  /** The orders that armed the stop and the target, so their fills and cancels are found by id. */
  stop_id?: string;
  target_id?: string;
};

export type Fill = { order_id: string; player: string; pair: string; side: Side; qty: bigint; price: bigint; fee: bigint; realized: bigint; at: number; reason: "order" | "stop_loss" | "take_profit" | "liquidation" };
export type Refusal = { order_id: string; player: string; reason: string; at: number };

type Queued = { id: string; player: string; ask: OrderAsk; placed_at: number };

const dir = (side: Side) => (side === "long" ? 1n : -1n);
const opposite = (side: Side): Side => (side === "long" ? "short" : "long");

export class Account {
  cash: bigint;
  realized = 0n;
  fees = 0n;
  funding = 0n;
  trades = 0;
  liquidations = 0;
  readonly positions = new Map<string, Position>();
  constructor(readonly player: string, readonly starting: bigint, private readonly mark: (pair: string) => bigint | null) {
    this.cash = starting;
  }
  position(pair: string): Position | undefined {
    return this.positions.get(pair);
  }
  unrealized(pair: string, p: Position): bigint {
    const m = this.mark(pair);
    return m === null ? 0n : mul(m - p.entry, p.qty) * dir(p.side);
  }
  equity(): bigint {
    let total = this.cash;
    for (const [pair, p] of this.positions) total += p.margin + this.unrealized(pair, p);
    return total;
  }
  /** (equity − starting) ÷ starting, e18. */
  returnPct(): bigint {
    return div(this.equity() - this.starting, this.starting);
  }
}

export type BoardRow = { player: string; equity: bigint; return_pct: bigint; trades: number; qualified: boolean };

export class PerpEngine {
  private readonly accounts = new Map<string, Account>();
  private readonly queue: Queued[] = [];
  private seq = 0;
  readonly fills: Fill[] = [];
  readonly refusals: Refusal[] = [];

  constructor(readonly config: RoundConfig, private readonly tape: PriceTape, private readonly now: () => number) {}

  addAccount(player: string): Account {
    const existing = this.accounts.get(player);
    if (existing) return existing;
    const a = new Account(player, this.config.starting_balance, (pair) => this.tape.latest(pair)?.price ?? null);
    this.accounts.set(player, a);
    return a;
  }

  has(player: string): boolean {
    return this.accounts.has(player);
  }

  account(player: string): Account {
    const a = this.accounts.get(player);
    if (!a) throw new Rejected("not_in_active_round", `${player} has no account in this round`);
    return a;
  }

  /** Checks an order now and queues it for the next fresh tick. Returns its id. Throws Rejected. */
  place(player: string, ask: OrderAsk, id = `o${++this.seq}`): string {
    const a = this.account(player);
    if (!this.config.pairs.includes(ask.pair)) throw new Rejected("unknown_pair", `no pair ${ask.pair}`);
    const tick = this.tape.latest(ask.pair);
    if (isStale(tick, this.now(), this.config.max_stale_ms)) throw new Rejected("stale_tape", `the ${ask.pair} price is stale`);
    if (ask.qty <= 0n) throw new Rejected("bad_qty", "qty must be positive");
    const held = a.position(ask.pair);
    if (ask.reduce_only) {
      if (!held || held.side === ask.side) throw new Rejected("nothing_to_reduce", `reduce_only needs an open ${opposite(ask.side)} on ${ask.pair}`);
    } else {
      if (held && held.side !== ask.side) throw new Rejected("needs_reduce_only", `an open ${held.side} on ${ask.pair} closes only with reduce_only`);
      const leverage = ask.leverage ?? 1;
      if (!(leverage >= 1 && leverage <= this.config.max_leverage)) throw new Rejected("bad_leverage", `leverage must be 1–${this.config.max_leverage}x`);
      const notional = mul(ask.qty, tick!.price);
      const need = div(notional, BigInt(Math.round(leverage * 1e6)) * 10n ** 12n) + bps(notional, this.config.fee_bps);
      if (need > a.cash) throw new Rejected("insufficient_margin", `this needs ${need} of margin and fees; ${a.cash} is free`);
      const price = tick!.price;
      const sign = dir(ask.side);
      if (ask.stop_loss !== undefined && (ask.stop_loss - price) * sign >= 0n) throw new Rejected("bad_stop_loss", "a stop_loss sits on the losing side of the price");
      if (ask.take_profit !== undefined && (ask.take_profit - price) * sign <= 0n) throw new Rejected("bad_take_profit", "a take_profit sits on the winning side of the price");
    }
    this.queue.push({ id, player, ask, placed_at: this.now() });
    return id;
  }

  /** Cancels a queued order. False if it already filled or never was. */
  cancel(player: string, id: string): boolean {
    const i = this.queue.findIndex((q) => q.id === id && q.player === player);
    if (i >= 0) {
      this.queue.splice(i, 1);
      return true;
    }
    const a = this.accounts.get(player);
    for (const p of a?.positions.values() ?? []) {
      if (p.stop_id === id) {
        delete p.stop_loss;
        delete p.stop_id;
        return true;
      }
      if (p.target_id === id) {
        delete p.take_profit;
        delete p.target_id;
        return true;
      }
    }
    return false;
  }

  /** A new tick: fill what was queued before it, then triggers, then liquidations. Returns the fills it made. */
  onTick(tick: Tick): Fill[] {
    const made: Fill[] = [];
    for (const q of [...this.queue]) {
      if (q.ask.pair !== tick.pair || q.placed_at >= tick.at) continue;
      this.queue.splice(this.queue.indexOf(q), 1);
      try {
        made.push(this.fill(q, tick));
      } catch (error) {
        if (!(error instanceof Rejected)) throw error;
        this.refusals.push({ order_id: q.id, player: q.player, reason: error.reason, at: tick.at });
      }
    }
    for (const a of this.accounts.values()) {
      const p = a.position(tick.pair);
      if (!p) continue;
      const sign = dir(p.side);
      const stop = p.stop_loss !== undefined && (tick.price - p.stop_loss) * sign <= 0n;
      const target = p.take_profit !== undefined && (tick.price - p.take_profit) * sign >= 0n;
      if (stop || target) made.push(this.close(a, tick.pair, p.qty, tick, (stop ? p.stop_id : p.target_id) ?? `t${++this.seq}`, stop ? "stop_loss" : "take_profit"));
    }
    for (const a of this.accounts.values()) {
      const p = a.position(tick.pair);
      if (!p) continue;
      const equity = p.margin + mul(tick.price - p.entry, p.qty) * dir(p.side);
      if (equity <= mul(mul(p.qty, tick.price), this.config.maintenance_rate)) {
        a.positions.delete(tick.pair);
        a.realized -= p.margin;
        a.liquidations += 1;
        const fill: Fill = { order_id: `l${++this.seq}`, player: a.player, pair: tick.pair, side: opposite(p.side), qty: p.qty, price: tick.price, fee: 0n, realized: -p.margin, at: tick.at, reason: "liquidation" };
        this.fills.push(fill);
        made.push(fill);
      }
    }
    return made;
  }

  /** One funding interval on this pair at its mark: longs pay notional × rate, shorts receive it (or the reverse). */
  accrueFunding(pair: string): void {
    const tick = this.tape.latest(pair);
    if (!tick) return;
    for (const a of this.accounts.values()) {
      const p = a.position(pair);
      if (!p) continue;
      const paid = mul(mul(p.qty, tick.price), this.config.funding_rate) * dir(p.side);
      p.margin -= paid;
      a.funding += paid;
    }
  }

  /**
   * Arms a stop_loss or take_profit on the held position, as a resting order with its own id. It closes the whole
   * position when crossed, so its qty must be the position's. Throws Rejected.
   */
  arm(player: string, pair: string, kind: "stop_loss" | "take_profit", side: Side, qty: bigint, trigger: bigint, id: string): void {
    const a = this.account(player);
    const p = a.position(pair);
    if (!p || p.side === side) throw new Rejected("nothing_to_reduce", `a ${kind} needs an open ${opposite(side)} on ${pair}`);
    if (qty !== p.qty) throw new Rejected("trigger_qty_must_equal_position", `a ${kind} closes the whole position: qty must be ${p.qty}`);
    const tick = this.tape.latest(pair);
    if (isStale(tick, this.now(), this.config.max_stale_ms)) throw new Rejected("stale_tape", `the ${pair} price is stale`);
    const sign = dir(p.side);
    if (kind === "stop_loss") {
      if ((trigger - tick!.price) * sign >= 0n) throw new Rejected("bad_stop_loss", "a stop_loss sits on the losing side of the price");
      p.stop_loss = trigger;
      p.stop_id = id;
    } else {
      if ((trigger - tick!.price) * sign <= 0n) throw new Rejected("bad_take_profit", "a take_profit sits on the winning side of the price");
      p.take_profit = trigger;
      p.target_id = id;
    }
  }

  /** Whether this order still rests: queued for a tick, or armed on a position. */
  isLive(id: string): boolean {
    if (this.queue.some((q) => q.id === id)) return true;
    for (const a of this.accounts.values()) for (const p of a.positions.values()) if (p.stop_id === id || p.target_id === id) return true;
    return false;
  }

  /** The mark at which this position's margin reaches maintenance (contracts/overview.mdx, "Example", single tier). */
  liquidationPrice(p: Position): bigint {
    const mmr = this.config.maintenance_rate;
    const notional = mul(p.entry, p.qty);
    return p.side === "long" ? div(notional - p.margin, mul(p.qty, E18 - mmr)) : div(notional + p.margin, mul(p.qty, E18 + mmr));
  }

  leaderboard(players: readonly string[] = [...this.accounts.keys()]): BoardRow[] {
    return players
      .filter((p) => this.accounts.has(p))
      .map((p) => {
        const a = this.account(p);
        return { player: p, equity: a.equity(), return_pct: a.returnPct(), trades: a.trades, qualified: a.trades >= this.config.min_trades_to_qualify };
      })
      .sort((x, y) => (y.return_pct > x.return_pct ? 1 : y.return_pct < x.return_pct ? -1 : 0));
  }

  private priceFor(side: Side, tick: Tick): bigint {
    // A buy pays up, a sell gets less.
    return tick.price + bps(tick.price, this.config.slippage_bps) * dir(side);
  }

  private fill(q: Queued, tick: Tick): Fill {
    const a = this.account(q.player);
    const { ask } = q;
    const held = a.position(ask.pair);
    if (ask.reduce_only) {
      if (!held || held.side === ask.side) throw new Rejected("nothing_to_reduce");
      return this.close(a, ask.pair, ask.qty < held.qty ? ask.qty : held.qty, tick, q.id, "order");
    }
    if (held && held.side !== ask.side) throw new Rejected("needs_reduce_only");
    const price = this.priceFor(ask.side, tick);
    const notional = mul(ask.qty, price);
    const leverage = ask.leverage ?? 1;
    const margin = div(notional, BigInt(Math.round(leverage * 1e6)) * 10n ** 12n);
    const fee = bps(notional, this.config.fee_bps);
    if (margin + fee > a.cash) throw new Rejected("insufficient_margin");
    a.cash -= margin + fee;
    a.fees += fee;
    a.trades += 1;
    if (held) {
      const qty = held.qty + ask.qty;
      held.entry = div(mul(held.entry, held.qty) + mul(price, ask.qty), qty);
      held.qty = qty;
      held.margin += margin;
      if (ask.stop_loss !== undefined) held.stop_loss = ask.stop_loss;
      if (ask.take_profit !== undefined) held.take_profit = ask.take_profit;
    } else {
      a.positions.set(ask.pair, {
        side: ask.side,
        qty: ask.qty,
        entry: price,
        margin,
        leverage,
        ...(ask.stop_loss !== undefined ? { stop_loss: ask.stop_loss } : {}),
        ...(ask.take_profit !== undefined ? { take_profit: ask.take_profit } : {}),
      });
    }
    const fill: Fill = { order_id: q.id, player: q.player, pair: ask.pair, side: ask.side, qty: ask.qty, price, fee, realized: 0n, at: tick.at, reason: "order" };
    this.fills.push(fill);
    return fill;
  }

  private close(a: Account, pair: string, qty: bigint, tick: Tick, id: string, reason: Fill["reason"]): Fill {
    const p = a.position(pair)!;
    const side = opposite(p.side);
    const price = this.priceFor(side, tick);
    const pnl = mul(price - p.entry, qty) * dir(p.side);
    const fee = bps(mul(qty, price), this.config.fee_bps);
    const released = (p.margin * qty) / p.qty;
    a.cash += released + pnl - fee;
    a.realized += pnl;
    a.fees += fee;
    if (reason === "order") a.trades += 1;
    if (qty === p.qty) a.positions.delete(pair);
    else {
      p.qty -= qty;
      p.margin -= released;
    }
    const fill: Fill = { order_id: id, player: a.player, pair, side, qty, price, fee, realized: pnl, at: tick.at, reason };
    this.fills.push(fill);
    return fill;
  }
}

/**
 * The pool split among qualified players by Return %: winner-take-all with fewer than 5, 50/30/20 with 5 or more.
 * A tie shares the slots it spans evenly; the shannons that don't divide go to the tie's first player (board order).
 * Fewer qualified than `minPlayers` splits nothing (the arena refunds instead).
 */
export function splitPool(pool: bigint, board: readonly BoardRow[], minPlayers: number): Map<string, bigint> {
  const out = new Map<string, bigint>();
  // Ranked here, best Return % first (a stable sort keeps the given order inside a tie).
  const ranked = board.filter((r) => r.qualified).sort((x, y) => (y.return_pct > x.return_pct ? 1 : y.return_pct < x.return_pct ? -1 : 0));
  if (ranked.length < minPlayers || ranked.length === 0) return out;
  const shares = ranked.length >= 5 ? [50n, 30n, 20n] : [100n];
  const slotAmounts = shares.map((s) => (pool * s) / 100n);
  slotAmounts[0]! += pool - slotAmounts.reduce((x, y) => x + y, 0n);
  let slot = 0;
  for (let i = 0; i < ranked.length && slot < slotAmounts.length; ) {
    let j = i;
    while (j + 1 < ranked.length && ranked[j + 1]!.return_pct === ranked[i]!.return_pct) j++;
    const group = ranked.slice(i, j + 1);
    const spanned = slotAmounts.slice(slot, slot + group.length).reduce((x, y) => x + y, 0n);
    const each = spanned / BigInt(group.length);
    group.forEach((r, k) => out.set(r.player, each + (k === 0 ? spanned - each * BigInt(group.length) : 0n)));
    slot += group.length;
    i = j + 1;
  }
  return out;
}

export { E18 };
