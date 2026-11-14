/* Made by packages/spec/build.ts from schemas/expectation.range.schema.json. Don't edit: run `bun run build` there. */

export interface ExpectationRange {
  /**
   * The most the measure may be and still be met, in the measure's unit.
   */
  normal: number;
  /**
   * The most it may be at all. Past it, the expectation is missed. `normal` ≤ `limit`.
   */
  limit: number;
  /**
   * What a miss does: `note`, the default, writes it in the journal only; `issue` also opens an issue for you; `wake` also wakes the mission's scout.
   */
  on_miss?: "note" | "issue" | "wake";
  /**
   * When drifting too often counts as a miss: `{ "of": 20, "drifted": 5 }` means 5 drifts among the last 20 measurements of this measure, for this deployment.
   */
  runs?: {
    of: number;
    drifted: number;
  };
}
