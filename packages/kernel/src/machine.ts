/**
 * A state machine as a table of moves, and move(): the one way a stored state changes, refusing a move the table doesn't list or a row that changed under it.
 *
 * Owns:    —
 * Offers:  machine, move, IllegalMove, StaleMove, isOneOf, sqlList, stateSchema
 * Asks:    —
 * Spec:    docs/reference/laws/state-machine.mdx
 * Status:  built
 * Note:    each owner defines its own machines beside it; host collects them for the boot check
 */
import type { Database } from "bun:sqlite";
import { BrokenRule } from "./broken";
import { z } from "zod";

// One table of allowed moves per machine, and one way to apply a stored move. Generic
// updates can't touch state, so every new endpoint can't quietly bypass the rules (RC5).
// See docs/reference/laws/state-machine.mdx.

export class IllegalMove extends BrokenRule {}
export class StaleMove extends Error {}

export type Machine<S extends string> = {
  name: string;
  states: readonly S[];
  can(from: S, to: S): boolean;
  assert(from: S, to: S): void;
  /** The CHECK a stored column must carry. boot refuses a database whose CHECK differs. */
  check(column: string): string;
  /** The states nothing moves out of. */
  final: readonly S[];
  /** Every state with a move into `to`: what may be cancelled, closed, wound down. */
  into(to: S): readonly S[];
};

/** Narrows a state to a named set of them. */
export const isOneOf = <S extends string>(set: readonly S[], state: string): state is S => set.some((s) => s === state);

/** A named set as SQL, for `state IN …`. States are this code's own words, never input. */
export const sqlList = (set: readonly string[]) => `(${set.map((s) => `'${s}'`).join(", ")})`;

/** A stored state, read back: refused if it isn't one of the machine's. */
export const stateSchema = <S extends string>(m: Machine<S>) =>
  z.custom<S>((v) => typeof v === "string" && isOneOf(m.states, v), { message: `not a ${m.name} state` });

export function machine<const M extends Record<string, readonly (keyof M & string)[]>>(
  name: string,
  moves: M
): Machine<keyof M & string> {
  type S = keyof M & string;
  const states = Object.keys(moves) as S[];
  return {
    name,
    states,
    can: (from, to) => (moves[from] as readonly string[]).includes(to),
    assert(from, to) {
      if (!(moves[from] as readonly string[]).includes(to)) throw new IllegalMove(`${name}: ${from} → ${to} is not a move`);
    },
    check: (column) => `CHECK (${column} IN ${sqlList(states)})`,
    final: states.filter((s) => (moves[s] ?? []).length === 0),
    into: (to) => states.filter((s) => (moves[s] ?? []).some((next) => next === to)),
  };
}

/**
 * Moves one stored row, guarded by the state the caller believes it is in. Zero rows changed
 * means someone else moved it first, and that is refused rather than overwritten. `table` and
 * the keys of `also` are written by us, never taken from a caller.
 */
export function move<S extends string>(
  db: Database,
  m: Machine<S>,
  table: string,
  id: number | string,
  from: S,
  to: S,
  also: Record<string, string | number | null> = {}
): void {
  m.assert(from, to);
  const keys = Object.keys(also);
  const set = ["state = ?", ...keys.map((k) => `${k} = ?`)].join(", ");
  const { changes } = db
    .query(`UPDATE ${table} SET ${set} WHERE id = ? AND state = ?`)
    .run(to, ...keys.map((k) => also[k] ?? null), id, from);
  if (changes !== 1) throw new StaleMove(`${m.name}: ${table} ${id} is no longer ${from}`);
}
