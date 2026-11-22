// The sign of a mission in the sidebar (9.2a, plan Q1): a pure function of
// the row the host's list route returns. Screens rules 1 and 2: a realized
// result prices the sign; with no result yet, or only a chart glyph... the
// chart glyph is `working`, the old list's same glyph (labelled as working,
// never as a guess). An arrow is never taken from `state` alone: a closed
// mission whose close gives no number stays the chart glyph. Rows are frozen
// by the route's `frozen_why`, never by this function.

export type Sign = 'up' | 'down' | 'working';

export type MissionRow = {
  id: number;
  state: 'exploring' | 'live' | 'closing' | 'closed';
  /** The close's realized amounts, one per asset, or null when no close. */
  realized: { amount: string; asset: string; decimals: number }[] | null;
  /** Same at your price source, when the close has more than one quote asset and every price could be read. */
  realized_usd: { amount: string; asset: 'fiat:usd'; decimals: 8 } | null;
  /** The `by` of `mission.closed`: block, scout, user, kill, venue_order, host. */
  closed_by: string | null;
  /** When a standing freeze covers this mission, its kill's `why` for the mark. */
  frozen_why: string | null;
};

// The old list drew an arrow only for `> 0` and `< 0` (9.2a plan §8): a sum of
// exactly zero is never a result; it stays the chart glyph.
const classify = (formatted: bigint): Sign => (formatted > 0n ? 'up' : formatted < 0n ? 'down' : 'working');

export function sign(row: MissionRow): Sign {
  if (row.state !== 'closed') return 'working';
  if (!row.realized || row.realized.length === 0) return 'working';
  // One quote asset: the sign of its amount (a whole number in a string).
  if (row.realized.length === 1) return classify(BigInt(row.realized[0]?.amount ?? '0'));
  // More than one: the priced sum, or — with no price — the chart glyph.
  if (row.realized_usd) return classify(BigInt(row.realized_usd.amount));
  return 'working';
}
