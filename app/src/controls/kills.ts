// The kill screen's functions (9.3 C3): lift visibility, the condition line,
// one press → one id, the press buttons, and flatten's confirmation step.
// `flatten` closes positions through `exitScope` (money path) — it posts
// only after the confirm step names the scope (kill-switch.mdx:42).
export type KillRow = {
  id: string;
  reason: string;
  scope: { kind: string; id?: number; hash?: string };
  level: string;
  why: string;
  by: string;
  lifter: string;
};

/** Only the declared lifter can lift (kill-switch.mdx rule 4); only "you" is. */
export function canLift(kill: KillRow): boolean {
  return kill.lifter === "you";
}

/**
 * The `condition` row's words, in the code's own sentence (kills.ts:126-127):
 * the refusal says the kill ends on its own, and lifting it by hand would
 * bring it straight back or be unsafe. Its reason tells you what ends it.
 */
export function conditionLine(kill: KillRow): string {
  return `this one ends on its own: ${kill.why}. Lifting it by hand would bring it straight back, or be unsafe`;
}

/** One press sends one id: the POST body is `{ id }` (server.ts's Lift). */
export function liftBody(id: string): { id: string } {
  return { id };
}

/**
 * The kill levels in the app's words. The host's level names (`reduce`, `freeze`, `flatten`, kill-switch.mdx)
 * stay on the wire; every screen shows these instead: `label` on a button or a row, `detail` under it, `state`
 * for what a standing kill has done to what it covers.
 */
export const KILL_LEVELS: Record<string, { label: string; detail: string; state: string }> = {
  reduce: { label: "Drain", detail: "No new entries, exits run", state: "Draining" },
  freeze: { label: "Freeze", detail: "Hold everything as-is", state: "Frozen" },
  flatten: { label: "Liquidate", detail: "Sell all positions flat", state: "Liquidating" },
};

/** A level's name on screen (`reduce` → "Drain"); an unknown level shows as itself. */
export function killLevelLabel(level: string | undefined): string {
  return (level && KILL_LEVELS[level]?.label) ?? level ?? "";
}

/** What a standing kill of this level has done (`freeze` → "Frozen"). */
export function killLevelState(level: string | undefined): string {
  return (level && KILL_LEVELS[level]?.state) ?? "Stopped";
}

export type Press = { level: string; wired: boolean };

/**
 * The press buttons. `reduce` and `freeze` post now. `flatten` posts after
 * the confirm step (below), never straight from the press.
 */
export const PRESSES: Press[] = [
  { level: "reduce", wired: true },
  { level: "freeze", wired: true },
  { level: "flatten", wired: true },
];

/** The press form's POST body: `{ scope, level, why }` (server.ts:113). */
export function pressBody(
  scope: { kind: string; id?: number; hash?: string },
  level: string,
  why: string,
): { scope: unknown; level: string; why: string } {
  return { scope, level, why };
}

export type PendingPress = { scope: { kind: string; id?: number; hash?: string }; level: string; why: string };

export function scopeName(pending: PendingPress, orbName: string | undefined): string {
  return pending.scope.kind === "orb" ? `orb ${orbName ?? pending.scope.id ?? ""}`.trim() : "this sector";
}

/** The confirm gate: a press posts only after confirming. Unconfirmed, there is no body — nothing is sent. */
export function confirmedPress(pending: PendingPress | null, confirmed: boolean): { scope: unknown; level: string; why: string } | null {
  if (!pending || !confirmed) return null;
  return pressBody(pending.scope, pending.level, pending.why);
}
