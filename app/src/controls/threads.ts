// The threads (revoke) screen's functions (9.3 C5): which releases can be
// revoked, the revoke body, the price-source sentence (Q6), and the waiting
// list (Q5). Flattening a revoke closes positions through `exitScope`
// (revoking.ts:37) — **STOP**: not wired until the manager lifts it.
export type ReleaseRow = {
  hash: string;
  name: string;
  version: string;
  state: string;
  waiting?: { orb_id: number; message: string }[];
};

/** Only `installed` and `superseded` can be revoked (state-machine.mdx:386-387). */
export function canRevoke(r: ReleaseRow): boolean {
  return r.state === "installed" || r.state === "superseded";
}

/**
 * A `revoking` release can still be flattened later (kill-switch.mdx:89 —
 * "Send `{ \"flatten\": true }` to close everything on those orbs now, or send it later").
 */
export function canFlattenLater(r: ReleaseRow): boolean {
  return r.state === "revoking";
}

/**
 * Revoke without flatten posts `{}` (server.ts:112). Flatten posts
 * `{ flatten: true }` and closes positions through `exitScope` (revoking.ts:37) —
 * and only after the confirm step names the release (below).
 */
export function revokeBody(flatten: boolean): { flatten?: true } {
  return flatten ? { flatten: true } : {};
}

export const FLATTEN_WIRED = true;

/**
 * The price-source sentence (Q6, kill-switch.mdx:93): the screen reads
 * `GET /price_source` before and after. If the thread was the revoked
 * release's name and the GET is now null, it says the source stopped. A null
 * source also shows "no price source is chosen" (valuation.ts:61). A
 * non-null source says nothing.
 */
export function priceSentence(before: string | null, after: string | null, releaseName: string): string | null {
  if (after !== null) return null;
  if (before === releaseName)
    return "If it was the price source, it stops being the source at once. Nothing can be valued in USD, so new risk waits until the user chooses another source.";
  return "No price source is chosen.";
}

/** A revoking row lists the orbs it waits on, each with why (Q5). */
export function waitingLines(r: ReleaseRow): string[] {
  return (r.waiting ?? []).map((w) => `orb ${w.orb_id}: ${w.message}`);
}

export type PendingRevoke = { hash: string; name: string; version: string; later: boolean };

/** The confirm gate: a flatten revoke posts only after confirming. Unconfirmed, there is no body — nothing is sent. */
export function confirmedRevoke(pending: PendingRevoke | null, confirmed: boolean): { flatten?: true } | null {
  if (!pending || !confirmed) return null;
  return revokeBody(true);
}
