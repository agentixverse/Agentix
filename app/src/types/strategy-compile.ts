/**
 * The compile → approve → deploy contract.
 *
 * Transcribed from Agent A's R7 §4 (`agent-a.md`), which is live on the host as
 * of `8b16cdf`. Not from the permutation tables — those pre-ruled the BEHAVIOUR
 * and A's report is what the wire actually sends. Where the two differ in shape
 * the wire wins, and it differs in four places worth naming, because each one
 * is a place this file would otherwise have lied:
 *
 *  1. A fill-in is `{ code, scope, block_id?, message }` — ONE message. It is
 *     not a (label, chosen, because) triple; the host writes the sentence.
 *  2. Fidelity severity is `info | advisory`. There is no `inert` severity —
 *     inertness is a fact about the ARTIFACT (`entry.inert_block_ids`), not a
 *     grade on a note, which is the more honest place for it: a block is inert
 *     because of what it references, not because someone graded it.
 *  3. The phase-1 honesty sentence lives at `artifact.enforcement.note`.
 *  4. Dirtiness lives on the DEPLOYMENT (`dirty`, `current_folder_hash`), not
 *     on the compilation — computed, never stored, same as validity.
 *
 * I had all four wrong in the mock I wrote an hour earlier, from the tables
 * alone. That is the argument for reading the producer's report rather than
 * inferring a shape from a behaviour spec.
 */

import type { BlockType } from "@/types/strategy-studio";

/* ─────────────────────────────── artifact ────────────────────────────── */

/**
 * What the agent actually receives — and the cycler's input contract too.
 * One shape, two consumers, so anything rendered here is exactly what trades.
 */
export interface CompiledArtifact {
  schema_version: 1;
  folder: { id: number; name: string; sector_id: number };
  compiled_at: string;
  /** The prose the agent reads, in file-then-block order. */
  context_text: string;
  blocks: CompiledBlock[];
  entry: { condition_block_ids: number[]; inert_block_ids: number[] };
  exit: { auto_exit_block_ids: number[] };
  thresholds: number[];
  checklist: Array<{ id: string; text: string; requires_journal_receipt: boolean }>;
  /** `[]` means no pairs block was authored — not "all pairs". */
  pairs: string[];
  /** Ruling C2, from the host. `mechanical` is `false` for all of phase 1. */
  enforcement: { mechanical: boolean; note: string };
}

export interface CompiledBlock {
  block_id: number;
  file_id: number;
  file_name: string;
  type: BlockType;
  position: number;
  content: unknown;
  probe?: {
    probe_id: number;
    name: string;
    version: number;
    code: string;
    language: string;
    /**
     * Whether forward-test measurements EXIST for this probe version — never
     * the measurements themselves. They are evidence about a probe version and
     * belong on the probe; copying them into every strategy that pins it would
     * create numbers that silently disagree with their source. So this UI can
     * say "there is evidence, go look" and cannot say what the evidence claims.
     */
    forward_stats_available: boolean;
  };
}

/* ─────────────────────────── notes and fill-ins ──────────────────────── */

export type NoteScope = "folder" | "block";

/** "You didn't say, so I chose" — the host writes the sentence. */
export interface FillIn {
  code: string;
  scope: NoteScope;
  block_id?: number;
  message: string;
}

/**
 * `advisory` is ruling C2's marker: the block reaches the agent as text with
 * nothing enforcing it. It does NOT block deployment in phase 1 — blocking
 * would make phase 1 undeployable in total — so being visible is the only
 * thing between a user and the belief that their stop-loss is mechanical.
 */
export interface FidelityNote {
  code: string;
  scope: NoteScope;
  block_id?: number;
  severity: "info" | "advisory";
  message: string;
}

/* ────────────────────────────── records ──────────────────────────────── */

export interface CompilationRecord {
  id: number;
  folder_id: number;
  folder_hash: string;
  compiled_at: string;
  approved_at: string | null;
  artifact: CompiledArtifact;
  fill_ins: FillIn[];
  fidelity_notes: FidelityNote[];
}

/**
 * `winding_down` is a fifth STATUS VALUE, not a second field — checked against
 * the host enum (`schema.ts`: draft | compiled | deployed | winding_down |
 * archived) rather than assumed from the brief.
 *
 * It means: scouting has stopped, no new positions will be opened, and the
 * managers for the positions still open are still running against the approved
 * artifact. `deployed_compilation_id` stays NON-NULL through it, deliberately —
 * those managers are trading that artifact and clearing it would strand them.
 */
export type DeploymentStatus =
  | "draft"
  | "compiled"
  | "deployed"
  | "winding_down"
  | "archived";

export interface Deployment {
  status: DeploymentStatus;
  deployed_compilation_id: number | null;
  /** Computed at read time, never stored. An authoring fact, not a trading one. */
  dirty: boolean;
  current_folder_hash: string;
  /**
   * Observed on the wire, absent from A's R7 §4 contract block.
   *
   * Reads `"advisory"` on the running host, which lines up with ruling C2 —
   * phase 1 has no mechanical enforcement. Typed here because the wire is the
   * contract and an undeclared field is how the last three envelope bugs got
   * in; optional because it is undocumented and could move. Flagged in the R9
   * report so it either enters the contract or leaves the response.
   */
  enforcement?: "advisory" | "mechanical";
}

/* ───────────────────────────── refusals ──────────────────────────────── */

/**
 * Refusals are not errors — the system worked and declined. Kept as data so
 * each can be routed to the affordance that actually fixes it, which differs:
 * `invalid` is fixed by authoring, `all_entries_inert` by pinning a probe,
 * `folder_drift` by recompiling, `sector_occupied` by un-deploying elsewhere.
 */
export type CompileRefusal =
  | { kind: "invalid"; message: string; missing: string[] }
  | { kind: "all_entries_inert"; message: string };

export type GateRefusal =
  | { kind: "folder_drift"; message: string }
  | {
      kind: "sector_occupied";
      message: string;
      /**
       * The host's own next step, and the reason this is a field rather than a
       * constant: it differs by the occupier's STATE.
       *
       *   deployed      "Un-deploy it first; sectors do not switch silently."
       *   winding_down  "It is winding down; it undeploys when its last
       *                  mission closes."
       *
       * The app used to render neither — it showed the host's one-line `error`
       * and dropped `remedy` on the floor. For a winding-down collision that is
       * actively misleading: the user reads "already has a deployed strategy",
       * goes looking for the un-deploy button, and finds it DISABLED, because
       * undeploying is already what is happening.
       */
      remedy: string | null;
      occupierStatus: DeploymentStatus | null;
    }
  | { kind: "not_approved"; message: string };

/* ─────────────────────────── undeploy (R20a §4) ──────────────────────── */

export type UndeployChoice = "close_now" | "keep_managed";

/**
 * The 409 body when a deployed strategy still holds open positions.
 *
 * The host sends the positions and both choices IN THE REFUSAL, so the dialog
 * is rendered from the no rather than assembled from a second round trip. That
 * matters beyond saving a request: a second fetch could return a different set
 * of positions than the one that was refused, and the user would be answering
 * a question about a list they were never shown.
 *
 * ── BOTH SHAPES SPEAK SNAKE (R27) ─────────────────────────────────────────
 * They did not always. R25 transcribed a refusal in snake_case beside a result
 * in camelCase, because that is what the host sent — the refusal built inline
 * from a db row, the result from a service type. Tidying it here would have
 * been the R6 mistake (the wire is the contract; a mirror that improves on it
 * is a mirror that lies), so it was mirrored faithfully and reported instead.
 *
 * The master ruled by elimination — camelizing fights every wire since R1,
 * leaving it is a coin flip for the next reader — and A aligned the result to
 * snake. This mirror follows. Worth recording that the ugly-but-honest version
 * is what made the disagreement visible enough to fix.
 */
export interface UndeployOpenPosition {
  mission_id: number;
  orb_id: number | null;
  trading_pair: string | null;
}

export interface UndeployRefusal {
  /** The host's sentence, which already asks the question. */
  message: string;
  open_positions: UndeployOpenPosition[];
  choices: UndeployChoice[];
}

/**
 * What came back after the user chose.
 *
 * ── `closed` BECAME `closing`, AND THAT IS NOT A RENAME ───────────────────
 * `close_now` no longer liquidates inline. It ARMS an immediate close-intent
 * per live mission and the reflex crosses the door on the next beat — so there
 * is no realized number and no fill id to report here. They exist a beat later,
 * on the fill the reflex mints.
 *
 * The old field carried both, which made it a receipt for money that had not
 * moved. That is why the host renamed it rather than trimming it: the shape
 * was the claim.
 *
 * Everything this view renders must therefore be in the future tense. Nothing
 * has completed when this response arrives.
 */
export interface UndeployResult {
  /**
   * `undeployed` arrives ONLY when nothing was held. With any open position —
   * either choice — this is `winding_down`, and the deployment finishes later,
   * off-screen, when the reconciler sees its last mission close.
   */
  status: "undeployed" | "winding_down";
  /** Close-intents ARMED. Not closed. No grade exists yet. */
  closing: Array<{ mission_id: number; trading_pair: string }>;
  /**
   * Missions that keep their position — and, since R20b-5, missions whose
   * intent COULD NOT BE ARMED, with the host's reason. Those are two different
   * situations wearing one list, so the reason is rendered verbatim: it is the
   * only thing distinguishing "kept on purpose" from "could not be asked".
   */
  still_open: Array<{
    mission_id: number;
    trading_pair: string;
    reason: string;
  }>;
}
