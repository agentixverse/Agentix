// The arena: rolling rounds (cool_off → active → settled, or cancelled / voided) and their CKB.
//
// Money rules (owner-locked):
// - Every buy-in, payout, refund and credit is an obligation row. Buy-ins are invoices the arena makes, with the
//   preimage and hash stored before new_invoice.
// - The arena pays only invoices (fnn's send_payment takes no caller preimage, so a keysend hash can't be known before
//   the send). Settlement and every refund write `claimable` obligations in the same transaction as the phase change;
//   the player's node claims each with its own invoice (POST /api/claim).
// - A claim checks the exact amount owed and the payee, then stores the hash + invoice and moves the obligation
//   claimable → pending_reconcile with a conditional UPDATE, BEFORE send_payment. Each later move is conditional too,
//   so a retry, a restart or a second claim can't move it twice.
// - A send that times out stays pending_reconcile; reconcile asks get_payment(hash) and re-sends the same stored invoice
//   only if the node never saw it (an invoice is paid once). A Failed payment goes back to claimable.
// - A buy-in that lands after cool-off is a claimable credit, never swallowed. No refund mid-round.
// - 100% of the pool is owed to winners; an underfilled round, no qualified winner, a tape outage or a restart
//   mid-round cancels / voids and owes back every paid buy-in.
import type { Database } from "bun:sqlite";
import type { EntryRow, ObligationRow, OrderRow, RoundRow } from "./db";
import { hashOf, newPreimage, PaymentNotFound, type FiberRpcClient, type Hex, type Payment } from "./fiber-rpc";
import { PerpEngine, splitPool, type Fill, type OrderAsk } from "./perp-engine";
import type { PriceTape } from "./tape";
import { fromE18, Rejected, type RoundConfig, type Tick } from "./types";

export type ArenaDeps = { db: Database; fiber: FiberRpcClient; tape: PriceTape; config: RoundConfig; now: () => number };
export type TradeResult = { status: "accepted"; order_id: string } | { status: "rejected"; reason: string };

const bigintJson = (v: unknown) => JSON.stringify(v, (_k, x) => (typeof x === "bigint" ? x.toString() : x));
/** A fill read back from the journal: its money fields are bigints again. */
const reviveFill = (text: string): Fill => {
  const f = JSON.parse(text) as Record<string, unknown>;
  return { ...f, qty: BigInt(f.qty as string), price: BigInt(f.price as string), fee: BigInt(f.fee as string), realized: BigInt(f.realized as string) } as Fill;
};

export class Arena {
  private engine: PerpEngine | null = null;
  private engineRound = 0;
  private lastFunding = 0;
  private lastTickAt = new Map<string, number>();
  private outage = false;
  private orderSeq = 0;

  constructor(private readonly d: ArenaDeps) {}

  private get db() {
    return this.d.db;
  }
  private get cfg() {
    return this.d.config;
  }
  /** What the API serves as instruments, funding and margin. */
  get config(): RoundConfig {
    return this.d.config;
  }
  get tape(): PriceTape {
    return this.d.tape;
  }

  // ── rounds ─────────────────────────────────────────────────────────────

  /** Opens the arena: settles what a restart left behind, then reconciles every unsettled payment. */
  async start(): Promise<void> {
    const r = this.latestRound();
    if (!r) this.openRound();
    else if (r.phase === "active") await this.voidRound(r, "the server restarted mid-round; positions weren't kept");
    else if (r.phase === "settling") await this.finishSettling(r);
    else if (r.phase !== "cool_off") this.openRound();
    await this.reconcilePending();
  }

  round(): RoundRow {
    return this.latestRound()!;
  }
  roundById(id: number): RoundRow {
    return this.db.query("SELECT * FROM rounds WHERE id = ?").get(id) as RoundRow;
  }
  private latestRound(): RoundRow | null {
    return (this.db.query("SELECT * FROM rounds ORDER BY id DESC LIMIT 1").get() as RoundRow | null) ?? null;
  }
  private openRound(): RoundRow {
    const at = this.d.now();
    const active = at + this.cfg.cool_off_ms;
    this.db.query("INSERT INTO rounds (phase, cool_off_start, active_start, active_end) VALUES ('cool_off', ?, ?, ?)").run(at, active, active + this.cfg.active_ms);
    return this.latestRound()!;
  }
  private setPhase(r: RoundRow, phase: string, reason: string | null = null) {
    this.db.query("UPDATE rounds SET phase = ?, reason = ? WHERE id = ?").run(phase, reason, r.id);
  }

  /** Moves the rounds along the clock. Safe to call as often as you like. */
  async advance(): Promise<void> {
    for (let guard = 0; guard < 16; guard++) {
      const r = this.round();
      const now = this.d.now();
      if (r.phase === "cool_off" && now >= r.active_start) {
        await this.pollInvoices();
        const paid = this.paidEntries(r.id);
        if (paid.length < this.cfg.min_players) {
          this.refundAll(r, "cancelled", `${paid.length} paid; the round needs ${this.cfg.min_players}`);
          continue;
        }
        this.setPhase(r, "active");
        this.engine = new PerpEngine(this.cfg, this.d.tape, this.d.now);
        this.engineRound = r.id;
        this.lastFunding = r.active_start;
        this.outage = false;
        this.lastTickAt = new Map(this.cfg.pairs.map((p) => [p, this.d.tape.latest(p)?.at ?? r.active_start]));
        for (const e of paid) this.engine.addAccount(e.player);
        continue;
      }
      if (r.phase === "active") {
        const silent = this.cfg.pairs.some((p) => now - (this.lastTickAt.get(p) ?? r.active_start) > this.cfg.void_outage_ms);
        if (this.outage || silent) {
          await this.voidRound(r, "the price tape was out longer than void_outage_ms");
          continue;
        }
        if (now >= r.active_end) {
          await this.settle(r);
          continue;
        }
      }
      if (r.phase === "settling") {
        await this.finishSettling(r);
        continue;
      }
      if (r.phase === "cool_off") await this.pollInvoices();
      return;
    }
  }

  // ── buy-ins ────────────────────────────────────────────────────────────

  /** Enters the open cool-off: an invoice for the buy-in that expires before cool-off ends. Idempotent per round. */
  async join(player: string, node_pubkey: string): Promise<{ round_id: number; invoice: string; payment_hash: Hex; amount_shannons: string; expires_at: number }> {
    const r = this.round();
    const now = this.d.now();
    const expires_at = r.active_start - this.cfg.invoice_safety_margin_ms;
    if (r.phase !== "cool_off" || now >= expires_at) throw new Rejected("cool_off_closed", "entries open only during cool-off");
    const id = `r${r.id}:${player}:buy_in`;
    const existing = this.db.query("SELECT * FROM obligations WHERE id = ?").get(id) as ObligationRow | null;
    if (existing?.invoice) return { round_id: r.id, invoice: existing.invoice, payment_hash: existing.payment_hash as Hex, amount_shannons: existing.amount_shannons, expires_at };
    const preimage = newPreimage();
    const payment_hash = await hashOf(preimage);
    this.db.transaction(() => {
      this.db.query("INSERT OR IGNORE INTO entries (round_id, player, node_pubkey, status, joined_at) VALUES (?, ?, ?, 'awaiting_payment', ?)").run(r.id, player, node_pubkey, now);
      this.db
        .query("INSERT OR IGNORE INTO obligations (id, round_id, player, kind, amount_shannons, status, payment_hash, preimage, updated_at) VALUES (?, ?, ?, 'buy_in', ?, 'awaiting_payment', ?, ?, ?)")
        .run(id, r.id, player, String(this.cfg.buy_in_shannons), payment_hash, preimage, now);
      this.db.query("INSERT OR IGNORE INTO fiber_payments (payment_hash, obligation_id, direction, status, at) VALUES (?, ?, 'in', 'Open', ?)").run(payment_hash, id, now);
    })();
    const invoice = await this.d.fiber.newInvoice({
      amount: this.cfg.buy_in_shannons,
      description: `propstream round ${r.id} buy-in`,
      expiry_s: Math.floor((expires_at - now) / 1000),
      payment_preimage: preimage,
    });
    this.db.query("UPDATE obligations SET invoice = ?, updated_at = ? WHERE id = ?").run(invoice.invoice_address, now, id);
    return { round_id: r.id, invoice: invoice.invoice_address, payment_hash, amount_shannons: String(this.cfg.buy_in_shannons), expires_at };
  }

  /** Checks this player's newest unpaid buy-in. Paid in cool-off: entered. Paid after: a claimable credit. */
  async confirm(player: string, payment_hash?: string): Promise<{ status: "paid" | "awaiting_payment" | "expired" | "late_credit"; round_id?: number }> {
    const ob = (payment_hash
      ? this.db.query("SELECT * FROM obligations WHERE player = ? AND kind = 'buy_in' AND payment_hash = ?").get(player, payment_hash)
      : this.db.query("SELECT * FROM obligations WHERE player = ? AND kind = 'buy_in' ORDER BY round_id DESC LIMIT 1").get(player)) as ObligationRow | null;
    if (!ob) throw new Rejected("not_joined", "join a round first");
    if (ob.status === "received") {
      const entry = this.entry(ob.round_id, player);
      return { status: entry?.status === "paid" ? "paid" : "late_credit", round_id: ob.round_id };
    }
    return { status: await this.checkBuyIn(ob), round_id: ob.round_id };
  }

  private async pollInvoices(): Promise<void> {
    const waiting = this.db.query("SELECT * FROM obligations WHERE kind = 'buy_in' AND status IN ('awaiting_payment', 'expired')").all() as ObligationRow[];
    for (const ob of waiting) await this.checkBuyIn(ob);
  }

  private async checkBuyIn(ob: ObligationRow): Promise<"paid" | "awaiting_payment" | "expired" | "late_credit"> {
    const { status } = await this.d.fiber.getInvoice(ob.payment_hash as Hex);
    const now = this.d.now();
    if (status !== "Paid" && status !== "Received") {
      if ((status === "Expired" || status === "Cancelled") && ob.status === "awaiting_payment") {
        this.db.query("UPDATE obligations SET status = 'expired', updated_at = ? WHERE id = ? AND status = 'awaiting_payment'").run(now, ob.id);
        this.db.query("UPDATE entries SET status = 'expired' WHERE round_id = ? AND player = ? AND status = 'awaiting_payment'").run(ob.round_id, ob.player);
        return "expired";
      }
      return ob.status === "expired" ? "expired" : "awaiting_payment";
    }
    const r = this.roundById(ob.round_id);
    const inTime = r.phase === "cool_off" && now < r.active_start;
    let outcome: "paid" | "late_credit" = inTime ? "paid" : "late_credit";
    this.db.transaction(() => {
      const moved = this.db.query("UPDATE obligations SET status = 'received', updated_at = ? WHERE id = ? AND status IN ('awaiting_payment', 'expired')").run(now, ob.id);
      if (moved.changes !== 1) {
        outcome = this.entry(ob.round_id, ob.player)?.status === "paid" ? "paid" : "late_credit";
        return;
      }
      this.db.query("UPDATE fiber_payments SET status = 'Paid', at = ? WHERE payment_hash = ?").run(now, ob.payment_hash);
      if (inTime) {
        this.db.query("UPDATE entries SET status = 'paid' WHERE round_id = ? AND player = ?").run(ob.round_id, ob.player);
      } else {
        this.db.query("UPDATE entries SET status = 'late' WHERE round_id = ? AND player = ?").run(ob.round_id, ob.player);
        this.db
          .query("INSERT OR IGNORE INTO obligations (id, round_id, player, kind, amount_shannons, status, updated_at) VALUES (?, ?, ?, 'late_credit', ?, 'claimable', ?)")
          .run(`r${ob.round_id}:${ob.player}:late_credit`, ob.round_id, ob.player, ob.amount_shannons, now);
      }
    })();
    return outcome;
  }

  private entry(round: number, player: string): EntryRow | null {
    return (this.db.query("SELECT * FROM entries WHERE round_id = ? AND player = ?").get(round, player) as EntryRow | null) ?? null;
  }
  private paidEntries(round: number): EntryRow[] {
    return this.db.query("SELECT * FROM entries WHERE round_id = ? AND status = 'paid' ORDER BY joined_at, player").all(round) as EntryRow[];
  }

  // ── trading ────────────────────────────────────────────────────────────

  /**
   * Places a market order (or a reduce_only close). With an `action_id` it is the spec's idempotency key: the same id
   * again answers the order already made, and every outcome (rejected included) is kept so status can find it.
   * `spec` is the order as the player wrote it, kept for open_orders.
   */
  trade(player: string, ask: OrderAsk, action_id?: string, spec?: unknown): TradeResult {
    return this.placeOrder(player, action_id, spec ?? ask, (engine, id) => engine.place(player, ask, id));
  }

  /** Arms a stop_loss / take_profit on the held position, as a resting order the player can cancel by action_id. */
  arm(player: string, a: { pair: string; kind: "stop_loss" | "take_profit"; side: "long" | "short"; qty: bigint; trigger: bigint }, action_id: string, spec?: unknown): TradeResult {
    return this.placeOrder(player, action_id, spec ?? a, (engine, id) => engine.arm(player, a.pair, a.kind, a.side, a.qty, a.trigger, id));
  }

  private placeOrder(player: string, action_id: string | undefined, spec: unknown, place: (engine: PerpEngine, id: string) => void): TradeResult {
    if (action_id !== undefined) {
      const known = this.orderOf(player, action_id);
      if (known) return known.status === "rejected" ? { status: "rejected", reason: known.reason ?? "rejected" } : { status: "accepted", order_id: known.id };
    }
    const r = this.round();
    const id = action_id !== undefined ? `r${r.id}:${player}:${action_id}` : `r${r.id}-o${++this.orderSeq}`;
    const keep = (status: "queued" | "rejected", reason: string | null) =>
      this.db.query("INSERT INTO orders (id, round_id, player, ask, status, reason, placed_at, action_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(id, r.id, player, bigintJson(spec), status, reason, this.d.now(), action_id ?? null);
    const engine = r.phase === "active" && this.engine && this.engineRound === r.id && this.engine.has(player) ? this.engine : null;
    const reason = (() => {
      if (!engine) return "not_in_active_round";
      try {
        place(engine, id);
        return null;
      } catch (error) {
        if (error instanceof Rejected) return error.reason;
        throw error;
      }
    })();
    // A player outside the round leaves no row: there is no account to keep it under.
    if (reason === "not_in_active_round") return { status: "rejected", reason };
    keep(reason ? "rejected" : "queued", reason);
    return reason ? { status: "rejected", reason } : { status: "accepted", order_id: id };
  }

  /** The order this player placed under this action_id, with its fill if it filled. */
  orderOf(player: string, action_id: string): (OrderRow & { fill: Fill | null }) | null {
    const row = this.db.query("SELECT * FROM orders WHERE player = ? AND action_id = ?").get(player, action_id) as OrderRow | null;
    if (!row) return null;
    const f = this.db.query("SELECT fill FROM fills WHERE order_id = ? ORDER BY rowid DESC LIMIT 1").get(row.id) as { fill: string } | null;
    return { ...row, fill: f ? reviveFill(f.fill) : null };
  }

  cancel(player: string, order_id: string): TradeResult {
    if (!this.engine?.cancel(player, order_id)) return { status: "rejected", reason: "not_open" };
    this.db.query("UPDATE orders SET status = 'cancelled' WHERE id = ? AND status = 'queued'").run(order_id);
    return { status: "accepted", order_id };
  }

  /** Cancels a resting order by its action_id. Whatever state it is in afterwards is the answer. */
  cancelAction(player: string, target: string): (OrderRow & { fill: Fill | null }) | null {
    const row = this.orderOf(player, target);
    if (row?.status === "queued") this.cancel(player, row.id);
    return this.orderOf(player, target);
  }

  /** A tick from the tape: fills, triggers, liquidations and funding for the active round, all journaled. */
  onTick(tick: Tick): Fill[] {
    const r = this.latestRound();
    if (!r || r.phase !== "active" || !this.engine || this.engineRound !== r.id) return [];
    const prev = this.lastTickAt.get(tick.pair);
    if (prev !== undefined && tick.at - prev > this.cfg.void_outage_ms) this.outage = true;
    this.lastTickAt.set(tick.pair, tick.at);
    const before = this.engine.refusals.length;
    const fills = this.engine.onTick(tick);
    while (tick.at - this.lastFunding >= this.cfg.funding_interval_ms) {
      for (const pair of this.cfg.pairs) this.engine.accrueFunding(pair);
      this.lastFunding += this.cfg.funding_interval_ms;
    }
    const engine = this.engine;
    this.db.transaction(() => {
      for (const f of fills) {
        this.db.query("INSERT INTO fills (round_id, order_id, player, fill, at) VALUES (?, ?, ?, ?, ?)").run(r.id, f.order_id, f.player, bigintJson(f), f.at);
        this.db.query("UPDATE orders SET status = 'filled' WHERE id = ?").run(f.order_id);
      }
      for (const x of engine.refusals.slice(before)) this.db.query("UPDATE orders SET status = 'rejected', reason = ? WHERE id = ?").run(x.reason, x.order_id);
      for (const player of new Set(fills.map((f) => f.player))) {
        // A trigger whose position closed some other way rests no more.
        const resting = this.db.query("SELECT id FROM orders WHERE round_id = ? AND player = ? AND status = 'queued'").all(r.id, player) as { id: string }[];
        for (const o of resting) if (!engine.isLive(o.id)) this.db.query("UPDATE orders SET status = 'cancelled', reason = 'position_closed' WHERE id = ? AND status = 'queued'").run(o.id);
        this.db.query("DELETE FROM positions WHERE round_id = ? AND player = ?").run(r.id, player);
        for (const [pair, p] of engine.account(player).positions) {
          this.db.query("INSERT INTO positions (round_id, player, pair, position) VALUES (?, ?, ?, ?)").run(r.id, player, pair, bigintJson(p));
        }
      }
    })();
    return fills;
  }

  // ── settlement ─────────────────────────────────────────────────────────

  private async settle(r: RoundRow): Promise<void> {
    const paid = this.paidEntries(r.id);
    const board = this.engine!.leaderboard(paid.map((e) => e.player));
    const pool = this.cfg.buy_in_shannons * BigInt(paid.length);
    const split = splitPool(pool, board, this.cfg.min_players);
    this.engine = null;
    if (split.size === 0) {
      this.refundAll(r, "cancelled", "fewer qualified players than min_players");
      return;
    }
    // One transaction: the round is settled and every payout is owed, or neither. The winner claims it.
    const now = this.d.now();
    this.db.transaction(() => {
      this.setPhase(r, "settled");
      // Placement: 1 + how many did strictly better (a tie shares its place).
      for (const row of board) {
        const placement = 1 + board.filter((o) => o.return_pct > row.return_pct).length;
        this.db.query("INSERT OR REPLACE INTO results (round_id, player, placement) VALUES (?, ?, ?)").run(r.id, row.player, placement);
      }
      for (const [player, amount] of split) {
        if (amount <= 0n) continue;
        this.db
          .query("INSERT OR IGNORE INTO obligations (id, round_id, player, kind, amount_shannons, status, updated_at) VALUES (?, ?, ?, 'payout', ?, 'claimable', ?)")
          .run(`r${r.id}:${player}:payout`, r.id, player, String(amount), now);
      }
    })();
    this.openRound();
  }

  /** A round left mid-settlement by an older build: its payouts are already written, so it is settled. */
  private async finishSettling(r: RoundRow): Promise<void> {
    this.setPhase(r, "settled");
    this.openRound();
  }

  private async voidRound(r: RoundRow, reason: string) {
    this.engine = null;
    this.refundAll(r, "voided", reason);
  }

  /** Ends a round without a winner: every paid buy-in becomes a claimable refund, in the same transaction. */
  private refundAll(r: RoundRow, phase: "cancelled" | "voided", reason: string) {
    const now = this.d.now();
    this.db.transaction(() => {
      this.setPhase(r, phase, reason);
      for (const e of this.paidEntries(r.id)) {
        this.db
          .query("INSERT OR IGNORE INTO obligations (id, round_id, player, kind, amount_shannons, status, updated_at) VALUES (?, ?, ?, 'refund', ?, 'claimable', ?)")
          .run(`r${r.id}:${e.player}:refund`, r.id, e.player, String(this.cfg.buy_in_shannons), now);
      }
    })();
    this.openRound();
  }

  /** One send of a stored invoice. A throw (timeout, dropped connection) leaves it pending_reconcile: never resent blind. */
  private async sendInvoice(id: string, payment_hash: Hex, invoice: string): Promise<void> {
    let result: Payment;
    try {
      result = await this.d.fiber.sendPayment({ invoice, max_fee_amount: this.cfg.max_fee_shannons });
    } catch (error) {
      this.record(id, payment_hash, "pending_reconcile", error instanceof Error ? error.message : String(error));
      return;
    }
    this.apply(id, payment_hash, result);
  }

  private apply(id: string, payment_hash: Hex, p: Payment) {
    // Failed is final for that invoice: the obligation goes back to claimable, for a fresh invoice.
    const status = p.status === "Success" ? "sent" : p.status === "Failed" ? "claimable" : "pending_reconcile";
    this.record(id, payment_hash, status, p.failed_error ?? null, p.status);
  }

  private record(id: string, payment_hash: Hex, status: ObligationRow["status"], error: string | null, nodeStatus = "unknown") {
    const now = this.d.now();
    this.db.transaction(() => {
      this.db.query("UPDATE obligations SET status = ?, error = ?, updated_at = ? WHERE id = ? AND status = 'pending_reconcile' AND payment_hash = ?").run(status, error, now, id, payment_hash);
      this.db.query("UPDATE fiber_payments SET status = ?, at = ? WHERE payment_hash = ?").run(nodeStatus, now, payment_hash);
    })();
  }

  /** Every claim without a final answer: ask the node by hash. Only a payment it never saw is sent again, same invoice. */
  async reconcilePending(): Promise<void> {
    const open = this.db.query("SELECT * FROM obligations WHERE status = 'pending_reconcile' AND payment_hash IS NOT NULL AND invoice IS NOT NULL").all() as ObligationRow[];
    for (const ob of open) {
      const hash = ob.payment_hash as Hex;
      try {
        this.apply(ob.id, hash, await this.d.fiber.getPayment(hash));
      } catch (error) {
        if (!(error instanceof PaymentNotFound)) throw error;
        await this.sendInvoice(ob.id, hash, ob.invoice!);
      }
    }
  }

  // ── claims ─────────────────────────────────────────────────────────────

  /**
   * Pays a claimable obligation (payout, refund or late credit) to the player's own fresh invoice: exactly the amount
   * owed, to the node they entered with when the invoice names a payee. The hash and invoice are stored and the
   * obligation moved claimable → pending_reconcile, conditionally, before the send. So it is paid once.
   */
  async claim(player: string, invoice: string): Promise<{ status: "paid" | "pending"; amount_shannons: string; payment_hash: Hex; round_id: number } | { status: "rejected"; reason: string }> {
    const claimable = this.db.query("SELECT * FROM obligations WHERE player = ? AND status = 'claimable' ORDER BY round_id, id").all(player) as ObligationRow[];
    if (!claimable.length) return { status: "rejected", reason: "nothing_claimable" };
    const parsed = await this.d.fiber.parseInvoice(invoice);
    const ob = claimable.find((o) => parsed.amount !== null && BigInt(o.amount_shannons) === parsed.amount);
    if (!ob) return { status: "rejected", reason: `amount_mismatch: owed ${claimable.map((o) => o.amount_shannons).join(", ")} shannons` };
    const node = this.entry(ob.round_id, player)?.node_pubkey;
    if (parsed.payee !== null && node !== undefined && parsed.payee.replace(/^0x/, "") !== node.replace(/^0x/, "")) return { status: "rejected", reason: "payee_mismatch" };
    const now = this.d.now();
    const took = this.db.transaction(() => {
      const moved = this.db
        .query("UPDATE obligations SET status = 'pending_reconcile', invoice = ?, payment_hash = ?, preimage = NULL, error = NULL, updated_at = ? WHERE id = ? AND status = 'claimable'")
        .run(invoice, parsed.payment_hash, now, ob.id);
      if (moved.changes !== 1) return false;
      this.db.query("INSERT OR REPLACE INTO fiber_payments (payment_hash, obligation_id, direction, status, at) VALUES (?, ?, 'out', 'claimed', ?)").run(parsed.payment_hash, ob.id, now);
      return true;
    })();
    if (!took) return { status: "rejected", reason: "nothing_claimable" };
    await this.sendInvoice(ob.id, parsed.payment_hash, invoice);
    const after = this.db.query("SELECT status FROM obligations WHERE id = ?").get(ob.id) as { status: string };
    const done = { amount_shannons: ob.amount_shannons, payment_hash: parsed.payment_hash, round_id: ob.round_id };
    if (after.status === "sent") return { status: "paid", ...done };
    if (after.status === "pending_reconcile") return { status: "pending", ...done };
    return { status: "rejected", reason: "payment_failed" };
  }

  /** When the next funding is charged, while a round is active; null otherwise. */
  nextFundingAt(): number | null {
    const r = this.round();
    return r.phase === "active" && this.engine ? this.lastFunding + this.cfg.funding_interval_ms : null;
  }

  // ── the thread's view (threads/propstream/src/types.ts ArenaStatus) ────

  /** The round, this player's place in it, their last finished round, what they can claim, and the tape's age. */
  arenaStatus(player: string | null) {
    const r = this.round();
    const now = this.d.now();
    const paid = this.paidEntries(r.id);
    const engine = r.phase === "active" && this.engine && this.engineRound === r.id ? this.engine : null;
    const newest = Math.max(-Infinity, ...this.cfg.pairs.map((p) => this.d.tape.latest(p)?.at ?? -Infinity));
    return {
      round: {
        id: String(r.id),
        phase: r.phase,
        phase_ends_at: r.phase === "cool_off" ? r.active_start : r.active_end,
        buy_in_shannons: String(this.cfg.buy_in_shannons),
        players: paid.length,
      },
      player: player === null ? null : this.playerView(r, player, engine, paid),
      last_result: player === null ? null : this.lastResult(r.id, player),
      claimable_shannons: player === null ? "0" : String(this.claimableOf(player)),
      next_claim_shannons: player === null ? "0" : String(this.nextClaimableOf(player)),
      tape_age_ms: Number.isFinite(newest) ? now - newest : this.cfg.max_stale_ms + 1,
      max_stale_ms: this.cfg.max_stale_ms,
    };
  }

  private playerView(r: RoundRow, player: string, engine: PerpEngine | null, paid: EntryRow[]) {
    const joined = this.entry(r.id, player)?.status === "paid";
    if (!joined || !engine || !engine.has(player)) {
      return { joined, rank: null, equity: fromE18(this.cfg.starting_balance), return_pct: "0", trades: 0, qualified: false };
    }
    const board = engine.leaderboard(paid.map((e) => e.player));
    const me = board.find((x) => x.player === player)!;
    return {
      joined,
      rank: 1 + board.filter((x) => x.return_pct > me.return_pct).length,
      equity: fromE18(me.equity),
      return_pct: fromE18(me.return_pct),
      trades: me.trades,
      qualified: me.qualified,
    };
  }

  /** The newest finished round this player paid into: won (paid out), claimable, refunded, or lost. */
  private lastResult(current: number, player: string) {
    const r = this.db
      .query("SELECT r.* FROM rounds r JOIN entries e ON e.round_id = r.id WHERE e.player = ? AND e.status = 'paid' AND r.id <> ? AND r.phase IN ('settled','cancelled','voided') ORDER BY r.id DESC LIMIT 1")
      .get(player, current) as RoundRow | null;
    if (!r) return null;
    const of = (kind: string) => this.db.query("SELECT * FROM obligations WHERE round_id = ? AND player = ? AND kind = ?").get(r.id, player, kind) as ObligationRow | null;
    const placement = (this.db.query("SELECT placement FROM results WHERE round_id = ? AND player = ?").get(r.id, player) as { placement: number } | null)?.placement ?? null;
    const payout = of("payout");
    const buyIn = this.cfg.buy_in_shannons;
    if (payout) return { round_id: String(r.id), outcome: payout.status === "sent" ? "won" : "claimable", delta_shannons: String(BigInt(payout.amount_shannons) - buyIn), placement };
    if (of("refund")) return { round_id: String(r.id), outcome: "refunded", delta_shannons: "0", placement };
    return { round_id: String(r.id), outcome: "lost", delta_shannons: String(-buyIn), placement };
  }

  private claimableOf(player: string): bigint {
    const rows = this.db.query("SELECT amount_shannons FROM obligations WHERE player = ? AND status = 'claimable'").all(player) as { amount_shannons: string }[];
    return rows.reduce((sum, x) => sum + BigInt(x.amount_shannons), 0n);
  }

  private nextClaimableOf(player: string): bigint {
    const row = this.db
      .query("SELECT amount_shannons FROM obligations WHERE player = ? AND status = 'claimable' ORDER BY round_id, id LIMIT 1")
      .get(player) as { amount_shannons: string } | null;
    return row ? BigInt(row.amount_shannons) : 0n;
  }

  /** What a statement is made of: the account, its positions, its resting orders, and the fills after a cursor. */
  statementData(player: string, after?: number) {
    const r = this.round();
    const engine = r.phase === "active" && this.engine && this.engineRound === r.id && this.engine.has(player) ? this.engine : null;
    const account = engine?.account(player) ?? null;
    const fills = (this.db.query("SELECT rowid AS seq, fill, order_id FROM fills WHERE round_id = ? AND player = ? AND rowid > ? ORDER BY rowid").all(r.id, player, after ?? 0) as { seq: number; fill: string; order_id: string }[]).map(
      (x) => ({ seq: x.seq, fill: reviveFill(x.fill), action_id: (this.db.query("SELECT action_id FROM orders WHERE id = ?").get(x.order_id) as { action_id: string | null } | null)?.action_id ?? x.order_id }),
    );
    const open = engine ? (this.db.query("SELECT * FROM orders WHERE round_id = ? AND player = ? AND status = 'queued' ORDER BY placed_at").all(r.id, player) as OrderRow[]).filter((o) => engine.isLive(o.id)) : [];
    return {
      as_of: this.d.now(),
      account,
      positions: account ? [...account.positions].map(([pair, p]) => ({ pair, p, unrealized: account.unrealized(pair, p), liquidation: engine!.liquidationPrice(p) })) : [],
      open,
      fills,
      next: fills.length ? fills[fills.length - 1]!.seq : (after ?? 0),
    };
  }

  // ── reads ──────────────────────────────────────────────────────────────

  obligations(player: string): ObligationRow[] {
    return this.db.query("SELECT * FROM obligations WHERE player = ? ORDER BY round_id, id").all(player) as ObligationRow[];
  }

  status() {
    const r = this.round();
    const paid = this.paidEntries(r.id);
    return {
      round: r,
      players: paid.length,
      pool_shannons: String(this.cfg.buy_in_shannons * BigInt(paid.length)),
      leaderboard: (this.engine && this.engineRound === r.id ? this.engine.leaderboard(paid.map((e) => e.player)) : []).map((row) => ({
        ...row,
        equity: fromE18(row.equity),
        return_pct: fromE18(row.return_pct),
      })),
    };
  }

  statement(player: string) {
    const r = this.round();
    const account = this.engine && this.engineRound === r.id && this.engine.has(player) ? this.engine.account(player) : null;
    return {
      player,
      round_id: r.id,
      entry: this.entry(r.id, player),
      starting: fromE18(this.cfg.starting_balance),
      account: account && {
        cash: fromE18(account.cash),
        equity: fromE18(account.equity()),
        return_pct: fromE18(account.returnPct()),
        realized: fromE18(account.realized),
        fees: fromE18(account.fees),
        funding: fromE18(account.funding),
        trades: account.trades,
        liquidations: account.liquidations,
        positions: Object.fromEntries(
          [...account.positions].map(([pair, p]) => [
            pair,
            {
              side: p.side,
              qty: fromE18(p.qty),
              entry: fromE18(p.entry),
              margin: fromE18(p.margin),
              leverage: p.leverage,
              ...(p.stop_loss !== undefined ? { stop_loss: fromE18(p.stop_loss) } : {}),
              ...(p.take_profit !== undefined ? { take_profit: fromE18(p.take_profit) } : {}),
            },
          ]),
        ),
      },
      fills: this.db.query("SELECT fill FROM fills WHERE round_id = ? AND player = ? ORDER BY at").all(r.id, player).map((x) => JSON.parse((x as { fill: string }).fill)),
      obligations: this.obligations(player),
    };
  }
}
