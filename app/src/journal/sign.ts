// The sign of a mission in the sidebar (9.2a, plan Q1): a pure function of
// the row the host's list route returns. Screens rules 1 and 2: a realized
// result prices the sign; with no result yet, or only a chart glyph... the
// chart glyph is `working`, the old list's same glyph (labelled as working,
// never as a guess). An arrow is never taken from `state` alone: a closed
// mission whose close gives no number stays the chart glyph. Rows are frozen
// by the route's `frozen_why`, never by this function.

export type Sign = 'up' | 'down' | 'closed' | 'working' | 'working_up' | 'working_down';

export type MissionRow = {
  id: number;
  state: 'exploring' | 'live' | 'closing' | 'closed';
  /** The close's realized amounts, one per asset, or null when no close. */
  realized: { amount: string; asset: string; decimals: number }[] | null;
  /** Same at your price source, when the close has more than one quote asset and every price could be read. */
  realized_usd: { amount: string; asset: 'fiat:usd'; decimals: 8 } | null;
  /** Optional live unrealized PnL in USD (8 decimals) when `state` is `live` or `closing`. */
  unrealized_usd?: { amount: string; asset: 'fiat:usd'; decimals: 8 } | null;
  /** The `by` of `mission.closed`: block, scout, user, kill, venue_order, host. */
  closed_by: string | null;
  /** When a standing freeze covers this mission, its kill's `why` for the mark. */
  frozen_why: string | null;
};

// A positive realized sum draws up, negative draws down, and a closed mission
// with no realized P&L (e.g. closed before entry or breakeven) draws `closed`
// instead of `working` so finished missions never look active.
const classify = (formatted: bigint): Sign => (formatted > 0n ? 'up' : formatted < 0n ? 'down' : 'closed');

// Tiny $0.05 deadband (5_000_000 in 1e-8 USD) so active positions near breakeven don't strobe red/green.
const LIVE_DEADBAND_USD = 5_000_000n;

export function sign(row: MissionRow): Sign {
  if (row.state !== 'closed') {
    if ((row.state === 'live' || row.state === 'closing') && row.unrealized_usd) {
      const amt = BigInt(row.unrealized_usd.amount ?? '0');
      if (amt > LIVE_DEADBAND_USD) return 'working_up';
      if (amt < -LIVE_DEADBAND_USD) return 'working_down';
    }
    return 'working';
  }
  if (!row.realized || row.realized.length === 0) return 'closed';
  // One quote asset: the sign of its amount (a whole number in a string).
  if (row.realized.length === 1) return classify(BigInt(row.realized[0]?.amount ?? '0'));
  // More than one: the priced sum, or — with no price — closed.
  if (row.realized_usd) return classify(BigInt(row.realized_usd.amount));
  return 'closed';
}
