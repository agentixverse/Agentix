/**
 * The strategy studio model — now the HOST's contract, mirrored.
 *
 *   Tree (folder) → File[] → Block[]
 *
 * R2 shipped a client-invented model against a mock. R3 replaces it with a
 * mirror of what the host actually serves (Agent A's R2 contract, relayed by
 * the master; source of truth `host/src/types/strategy-blocks.ts`, read-only).
 * Three shape changes are load-bearing and worth naming:
 *
 *  1. The discriminator is `type`, not `kind`.
 *  2. Per-kind fields live under `content`, validated server-side against the
 *     registry's zod schemas — so `content` is typed per type here, but the
 *     server is the authority.
 *  3. **Probe code is not in the block.** A probe block holds the description
 *     the agent writes the scanner from; the code lives in a `probe_version`
 *     the block pins by id (`probe_version_id`). §3 of the model: probes are
 *     indexable, reusable, and imports pin a version.
 *
 * Validity is likewise the server's: `deployable` is the two irreducibles and
 * only those, and `missing` arrives as ready-to-render sentences.
 */

/* ────────────────────────────── blocks ─────────────────────────────── */

/**
 * Core block types. Not a closed union in spirit — the registry is open by
 * construction and a thread-shipped type will arrive with `source: "thread"`.
 * `string & {}` keeps unknown types representable without erasing the
 * autocomplete for the seven we know.
 */
export type CoreBlockType =
  | "context"
  | "probe"
  | "condition"
  | "auto_exit"
  | "threshold"
  | "pairs"
  | "checklist";

export type BlockType = CoreBlockType | (string & {});

/** Prose. The default block. */
export interface ContextContent {
  text: string;
}

/** The description the agent writes the scanner from. Never the code. */
export interface ProbeContent {
  title: string;
  description: string;
  timeframe?: string | null;
}

export interface ConditionContent {
  description: string;
  /** Agent-written; null until compiled. */
  expression?: string | null;
  /**
   * Probe BLOCK ids this condition depends on (A's R7 §3 amendment).
   *
   * Structural rather than parsed out of the prose, because there is no
   * expression language in phase 1 and guessing which probe a sentence means
   * is a heuristic that fails silently. The rule it makes checkable:
   *
   *   a condition is inert ⟺ it names probe blocks AND every one is unpinned.
   *
   * A condition with no `probe_refs` is not probe-dependent, so it is never
   * inert — absence of the field means "no dependency", not "unknown".
   */
  probe_refs?: number[];
}

export interface AutoExitContent {
  description: string;
  code?: string | null;
}

export type ViolationAction = "veto" | "halt" | "force_exit";

export interface ThresholdContent {
  description: string;
  code?: string | null;
  /** Required, no default — the user must choose the consequence. */
  on_violation: ViolationAction;
}

export interface PairsContent {
  orb_id?: number | null;
  pairs: string[];
}

export interface ChecklistItem {
  id: string;
  text: string;
  requires_journal_receipt: boolean;
}

export interface ChecklistContent {
  items: ChecklistItem[];
}

export type BlockContent =
  | ContextContent
  | ProbeContent
  | ConditionContent
  | AutoExitContent
  | ThresholdContent
  | PairsContent
  | ChecklistContent
  | Record<string, unknown>;

/** The pin, resolved by the host for display. */
export interface ResolvedProbePin {
  probe_id: number;
  name: string;
  version: number;
}

export interface StrategyBlock {
  id: number;
  file_id: number;
  type: BlockType;
  position: number;
  content: BlockContent;
  probe_version_id: number | null;
  probe: ResolvedProbePin | null;
  created_at: string;
  updated_at: string | null;
}

/* ─────────────────────────── files and folder ───────────────────────── */

export interface StrategyFile {
  id: number;
  folder_id: number;
  name: string;
  position: number;
  created_at: string;
  updated_at: string | null;
  blocks: StrategyBlock[];
}

/**
 * Mirrors the host enum (`strategy_folders.status`), which gained
 * `winding_down` with R20a §4: scouting stopped, managers still running, the
 * folder un-deploys itself when its last mission closes.
 */
export type StrategyStatus =
  | "draft"
  | "compiled"
  | "deployed"
  | "winding_down"
  | "archived";

export interface StrategyValidity {
  deployable: boolean;
  has_entry_trigger: boolean;
  has_exit_trigger: boolean;
  /** Ready-to-render sentences for the Compile-gate footer. */
  missing: string[];
  /** Reported, but NOT deployment-blocking — ruled at the model's §2. */
  unpinned_probe_blocks: number[];
}

export type StrategyPlacement = "fire" | "wake";

/** The whole strategy. Every write returns one of these. */
export interface StrategyTree {
  id: number;
  sector_id: number;
  name: string;
  description: string | null;
  status: StrategyStatus;
  /** Whether armed entries think first (wake) or fire directly (fire). */
  placement: StrategyPlacement;
  /** Minutes between trading cycles once deployed. */
  cycle_minutes: number;
  /** Minimum allowed cycle minutes from host (floor for day/swing trading). */
  min_cycle_minutes: number;
  created_at: string;
  updated_at: string | null;
  files: StrategyFile[];
  validity: StrategyValidity;
}

/** List rows. */
export interface StrategyFolder {
  id: number;
  sector_id: number;
  name: string;
  description: string | null;
  status: StrategyStatus;
  /** Whether armed entries think first (wake) or fire directly (fire). */
  placement: StrategyPlacement;
  /**
   * How often the cycler considers this strategy, in minutes.
   *
   * On the wire since A's R8 cadence work and undeclared here until now — the
   * same gap that hid `realized_all_time` for three rounds.
   */
  cycle_minutes: number;
  /** Minimum allowed cycle minutes from host (floor for day/swing trading). */
  min_cycle_minutes: number;
  /** The pinned artifact currently trading, or `null` when nothing is live. */
  deployed_compilation_id: number | null;
  created_at: string;
  updated_at: string | null;
}

/* ───────────────────────── the published registry ───────────────────── */

export type FieldKind =
  | "string"
  | "number"
  | "boolean"
  | "enum"
  | "array"
  | "object"
  | "unknown";

export interface ContentFieldDescriptor {
  kind: FieldKind;
  required: boolean;
  nullable: boolean;
  options?: string[];
  items?: ContentFieldDescriptor;
  fields?: Record<string, ContentFieldDescriptor>;
}

/**
 * One palette entry, as served by `GET /api/strategy-blocks/registry`.
 * The client renders from this, so a thread-shipped type appears with no
 * client change — which is the entire point of the palette being open.
 */
export interface PublishedBlockType {
  type: BlockType;
  label: string;
  judgment_only: boolean;
  requires_probe_pin: boolean;
  source: "core" | "thread" | string;
  content_fields: Record<string, ContentFieldDescriptor>;
}

/* ───────────────────────────── probes ───────────────────────────────── */

export interface ProbeVersion {
  id: number;
  probe_id: number;
  version: number;
  code: string;
  language: "python" | string;
  /** `null` = never measured. Forward-move stats only — never P&L (§3). */
  forward_stats: Record<string, unknown> | null;
  stats_computed_at: string | null;
  created_at: string;
}

export interface Probe {
  id: number;
  user_id: number;
  name: string;
  description: string | null;
  created_at: string;
  updated_at: string | null;
  versions: ProbeVersion[];
  latest_version: number | null;
}
