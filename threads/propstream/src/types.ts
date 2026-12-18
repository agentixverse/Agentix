// Propstream's shared shapes and exact CKB math. CKB is bigint shannons (1 CKB = 1e8 shannons),
// carried as decimal strings in JSON, never as floats (same rule as deploy/propstream/server/src/types.ts).

export const SHANNONS_PER_CKB = 100_000_000n;

/** Shannons as a CKB decimal string, shortest form: 150000000n → "1.5". */
export function ckb(shannons: bigint): string {
  const negative = shannons < 0n;
  const digits = (negative ? -shannons : shannons).toString().padStart(9, "0");
  const whole = digits.slice(0, -8);
  const fraction = digits.slice(-8).replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

/** A CKB decimal string to shannons. Refuses more than 8 decimals. */
export function shannonsOf(text: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,8}))?$/.exec(text.trim());
  if (!m) throw new Error(`${text} isn't a CKB amount`);
  return BigInt(m[1]! + (m[2] ?? "").padEnd(8, "0"));
}

/** fnn's JSON-RPC carries u64/u128 as 0x-hex. */
export const hexU = (n: bigint) => `0x${n.toString(16)}`;
export const fromHexU = (h: unknown): bigint => {
  if (typeof h === "string" && /^0x[0-9a-fA-F]+$/.test(h)) return BigInt(h);
  if (typeof h === "string" && /^\d+$/.test(h)) return BigInt(h);
  if (typeof h === "number" && Number.isSafeInteger(h)) return BigInt(h);
  throw new Error(`not an fnn amount: ${JSON.stringify(h)}`);
};

export type WalletState = "ready" | "paused_insufficient_funds" | "channel_opening" | "fiber_offline" | "fiber_not_built";
export type Phase = "cool_off" | "active" | "settling" | "settled" | "cancelled" | "voided";

/** What the Arena says at GET /api/arena/status?player=<pubkey>. */
export type ArenaStatus = {
  round: {
    id: string;
    phase: Phase;
    /** When the current phase ends, epoch ms. */
    phase_ends_at: number;
    buy_in_shannons: string;
    players: number;
  };
  player: {
    joined: boolean;
    rank: number | null;
    /** Virtual USD, decimal string. */
    equity: string;
    /** A fraction as a decimal string: "0.0123" is 1.23%. */
    return_pct: string;
    trades: number;
    qualified: boolean;
  } | null;
  last_result: {
    round_id: string;
    outcome: "won" | "lost" | "claimable" | "refunded" | "finished";
    delta_shannons: string;
    placement: number | null;
  } | null;
  claimable_shannons: string;
  /** Exact amount of the next individual claimable obligation (matches server single-obligation claim). */
  next_claim_shannons?: string;
  /** How old the Arena's last price tick is. */
  tape_age_ms: number;
  max_stale_ms: number;
};

/** The thread's own record, kept in env.store under STATE_KEY. Never holds the seed. */
export type State = {
  budget_cap_shannons: string;
  spent_shannons: string;
  auto_renew: boolean;
  paused: boolean;
  /** A join whose payment hasn't settled yet. */
  pending_join: { round_id: string; payment_hash: string; amount_shannons: string } | null;
  /** The last claim this thread made, so the banner says it once paid. */
  last_claim: { round_id: string | null; paid_shannons: string; at: number } | null;
  last_error: string | null;
};

export const STATE_KEY = "propstream/state";
export const SEED_SECRET = "fiber_seed";

export const emptyState = (budgetCap: bigint): State => ({
  budget_cap_shannons: budgetCap.toString(),
  spent_shannons: "0",
  auto_renew: false,
  paused: false,
  pending_join: null,
  last_claim: null,
  last_error: null,
});

/** The flat view-model every panel tool returns; the keys ui/orb.html and ui/card.html bind. */
export type View = {
  wallet_state: WalletState;
  wallet_label: string;
  is_ready: boolean;
  is_insufficient_funds: boolean;
  is_fiber_not_built: boolean;
  is_fiber_offline: boolean;
  node_pubkey: string;
  spendable_ckb: string;
  claimable_ckb: string;
  has_claimable: boolean;
  budget_cap_ckb: string;
  spent_ckb: string;
  remaining_ckb: string;
  buy_in_ckb: string;
  auto_renew: string;
  auto_renew_state: "on" | "off";
  has_round: boolean;
  round_id: string;
  phase: string;
  phase_state: string;
  countdown: string;
  players: number;
  in_round: boolean;
  rank: string;
  equity_usd: string;
  return_pct: string;
  trades: number;
  qualified: string;
  is_qualified: boolean;
  has_last_result: boolean;
  last_outcome: string;
  last_outcome_state: string;
  last_delta_ckb: string;
  last_placement: string;
  has_error: boolean;
  error_message: string;
};

/** The fixed key list, for the manifest's output schema and the panel-binding test. */
export const VIEW_KEYS = [
  "wallet_state", "wallet_label", "is_ready", "is_insufficient_funds", "is_fiber_not_built", "is_fiber_offline",
  "node_pubkey", "spendable_ckb", "claimable_ckb", "has_claimable", "budget_cap_ckb", "spent_ckb", "remaining_ckb",
  "buy_in_ckb", "auto_renew", "auto_renew_state", "has_round", "round_id", "phase", "phase_state", "countdown", "players",
  "in_round", "rank", "equity_usd", "return_pct", "trades", "qualified", "is_qualified", "has_last_result", "last_outcome",
  "last_outcome_state", "last_delta_ckb", "last_placement", "has_error", "error_message",
] as const satisfies readonly (keyof View)[];
