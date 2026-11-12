/**
 * A journal entry, and each type's content.
 *
 * The narrative types take their content from the journal page's table. Every other type on the page
 * takes it from today's writer, moved here from host-old/src/trading/journal.ts, which now imports it.
 * Where the page and a writer differ, the page wins, and the difference is listed in
 * context/reports/6.1b.md.
 *
 * Spec: docs/reference/threads/rooms/journal.mdx, "Schema", "Fields", "The narrative types"
 */
import { z } from "zod";
import { CheckResult } from "./composer.check";
import { AssetList, Money, Time } from "./values";

const int = z.int();
const id = z.number();
const block = z.string().min(1).describe("The block's number, such as `1.3a`.");
const Trade = z.record(z.string(), z.unknown()).describe("A trade, as its mode's own JSON.");
const Measure = z.enum(["slippage_bps", "fill_seconds", "unfilled_pct", "stop_resting_seconds", "bar_late_seconds"]);
const open = z.record(z.string(), z.unknown());

// ── A kill's shape, so the journal can check it on write. Its rules live in the kill switch. ──

export const KILL_LEVELS = ["reduce", "flatten", "freeze"] as const;
export const KillScope = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("tradespace") }),
  z.strictObject({ kind: z.enum(["sector", "orb", "strategy", "mission"]), id: z.number().int() }),
  z.strictObject({ kind: z.literal("release"), hash: z.string().min(1) }),
]);
export const KillEntry = z.strictObject({ id: z.string(), reason: z.string(), scope: KillScope, level: z.enum(KILL_LEVELS), why: z.string() });

const Scope = z.strictObject({ kind: z.enum(["sector", "orb"]), id: z.number().int() });

// ── The narrative types, from the page ──

export const NARRATIVE = {
  "mission.started": z.strictObject({ deployment_id: int, version: z.string().describe("The strategy's version."), lane: z.record(z.string(), int).describe("Each trade connection's orb.") }),
  "mission.live": z.strictObject({ fill: int.describe("The seq of the first `fill` entry.") }),
  "mission.closing": z.strictObject({ by: z.enum(["block", "scout", "user", "kill"]), block: block.optional(), kill: z.string().optional() }),
  "mission.closed": z.strictObject({ realized: z.array(Money).nullable().describe("One amount per quote asset, or null when the venue hasn't said."), by: z.enum(["block", "scout", "user", "kill", "venue_order"]) }),
  "checkin.due": z.strictObject({ every_ms: int.min(60_000) }),
  "block.cant_say": z.strictObject({ block, formula: z.string(), why: z.enum(["missing", "deadline", "gap", "error"]) }),
  "connection.missed": z.strictObject({ connection: z.string(), coins: z.array(AssetList) }),
  "block.unknown": z.strictObject({ block, type: z.string() }),
  "block.notified": z.strictObject({ block, title: z.string().optional(), directions: z.string().optional(), values: open.describe("What it read, marked as evidence.") }),
  "block.asked": z.strictObject({ block, title: z.string().optional(), directions: z.string().optional(), values: open, deadline: Time, to: z.enum(["scout", "user"]) }),
  "block.failed": z.strictObject({ block, error: z.strictObject({ kind: z.string(), message: z.string() }) }),
  "scout.said": z.strictObject({ kind: z.enum(["analysis", "confidence", "reflection", "reply"]), text: z.string(), confidence: z.number().min(0).max(1).optional() }),
  "scout.answered": z.strictObject({ tool: z.string(), input: z.unknown(), changed: z.array(block), refused: z.array(z.strictObject({ block, reason: z.string() })) }),
  "agent.read": z.strictObject({ tool: z.string(), input: z.unknown(), answer: z.unknown().describe("Cut at 64 KB.") }),
  "tool.answered": z.strictObject({ connection: z.string(), tool: z.string(), input: z.unknown(), answer: z.unknown().describe("Cut at 64 KB.") }),
  "template.proposed": z.strictObject({ base_version: z.string(), patch: z.array(open).describe("A JSON Patch."), hash: z.string(), check: CheckResult, evidence: z.array(int).optional().describe("The seqs of the entries it rests on.") }),
  "expectation.drifted": z.strictObject({ block, measure: Measure, value: z.number(), normal: z.number(), limit: z.number() }),
  "expectation.missed": z.strictObject({ block, measure: Measure, value: z.number().nullable().describe("Null when a measure in seconds had no value by its limit (expectations rule 6)."), normal: z.number(), limit: z.number(), by: z.enum(["limit", "runs"]), drifts: int.optional(), on_miss: z.enum(["note", "issue", "wake"]) }),
  "expectation.report": z.strictObject({
    deployment_id: int,
    day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    measures: z.partialRecord(Measure, z.strictObject({ met: int, drifted: int, missed: int, middle: z.number().nullable(), worst: z.number().nullable() })),
  }),
  "user.answered": z.strictObject({ block, answer: z.enum(["yes", "no"]) }),
  "user.feedback": z
    .strictObject({ about: int, rating: z.enum(["up", "down"]).nullable(), comment: z.string().max(2000).nullable() })
    .refine((f) => f.rating !== null || f.comment !== null, "give a rating, a comment, or both")
    // The same, in the schema: at least one of the two is not null.
    .meta({ anyOf: [{ properties: { rating: { type: "string" } } }, { properties: { comment: { type: "string" } } }] }),
} as const;

// ── Every other type on the page, from today's writer ──

export const WRITTEN = {
  blocked: z.strictObject({ orb_id: id, assets: AssetList.optional(), reason: z.string() }),
  refused: z.strictObject({ mission_id: id.nullable(), effect: z.string(), step: z.string(), reason: z.string() }),
  fill: z.strictObject({
    action_id: z.string(),
    mission_id: id,
    assets: AssetList,
    trade: Trade,
    qty: Money.describe("What filled, in the units the books keep the position in."),
    price: z.string(),
    fee: Money.optional(),
    pnl: Money.optional(),
    moved: z.array(Money).optional(),
    simulated: z.boolean(),
    basis: open.optional().describe("What a simulated fill was priced from."),
    gap: z.boolean().optional().describe("A resting order decided across a gap in the bars."),
  }),
  "fill.not_applied": z.strictObject({ action_id: z.string(), reason: z.string(), said: z.unknown() }),
  "action.written_off": z.strictObject({ action_id: z.string(), note: z.string() }),
  "entry.levels": z.strictObject({ mission_id: id, stop: z.string().optional(), target: z.string().optional() }),
  "position.dust": z.strictObject({ mission_id: id, moved: Money, why: z.string() }),
  kill: KillEntry,
  "kill.lifted": z.strictObject({ id: z.string(), why: z.string() }),
  "policy.changed": z.strictObject({ scope: Scope, policy: z.unknown() }),
  drill: z.strictObject({ orb_id: id, drill: z.unknown() }),
  chat: z.strictObject({ text: z.string() }).describe("Its mission is the entry's own column (journal rule 2), never its content."),
  "issue.opened": z.strictObject({ issue_id: id, kind: z.string(), summary: z.string() }),
  "issue.resolved": z.strictObject({ issue_id: id, why: z.string() }),
  "issue.chat": z.strictObject({ issue_id: id, text: z.string() }),
  "issue.said": z.strictObject({ issue_id: id, text: z.string(), through_seq: int }),
  "issue.failed": z.strictObject({ issue_id: id, reason: z.string(), through_seq: int }),
  "review.done": z.strictObject({ text: z.string(), through_seq: int }),
  "adjustment.proposed": z.strictObject({ adjustment_id: id, issue_id: id, kind: z.string(), asset: z.string().optional(), amount: z.string().optional(), account: z.string().optional(), explanation: z.string(), cites: z.array(z.string()) }),
  "adjustment.refused": z.strictObject({ issue_id: id, reason: z.string() }),
  "adjustment.posted": z.strictObject({ adjustment_id: id, issue_id: id, moved: Money.optional(), approved_by: z.string() }),
  "adjustment.rejected": z.strictObject({ adjustment_id: id, issue_id: id, note: z.string().optional() }),
  "reconcile.baseline": z.strictObject({ orb_id: id, balances: z.array(Money), lines: z.array(z.string()).optional(), as_of: id }),
  "reconcile.posted": z.strictObject({ orb_id: id, line: z.unknown() }),
  "reconcile.position": z.strictObject({ mission_id: id, moved: Money, why: z.string() }),
  "reconcile.dust": z.strictObject({ orb_id: id, moved: Money, usd: z.string() }),
  "reconcile.unexplained": z.strictObject({ orb_id: id, asset: z.string(), expected: z.string(), reported: z.string(), as_of: id }),
  "reconcile.disputed": z.strictObject({ mission_id: id, ours: z.string(), venue: z.string(), as_of: id }),
  "reconcile.accepted": z.strictObject({ orb_id: id, moved: z.array(Money) }),
  "reconcile.day_closed": z.strictObject({ date: z.string(), agrees: z.boolean(), adjustments: id, open: z.array(z.strictObject({ issue_id: id, summary: z.string(), open_days: id })) }),
  "secret.stored": z.strictObject({ orb_id: id, thread: z.string(), name: z.string() }),
} as const;

// ── Types on the page with neither a narrative content nor a writer yet; the step that writes each gives its shape ──

export const UNWRITTEN = {
  "scout.failed": open.describe("Build plan 6.7b."),
  "deployment.fitting": open.describe("Build plan 7.2a."),
  "deployment.fitted": open.describe("Build plan 7.2a."),
  "deployment.refused": open.describe("Build plan 7.2a."),
  "template.approved": open.describe("Build plan 7.2b."),
  "template.rejected": open.describe("Build plan 7.2b."),
} as const;

export const CONTENT = { ...NARRATIVE, ...WRITTEN, ...UNWRITTEN } as const;
export type EntryType = keyof typeof CONTENT;

export const BY_KINDS = ["thread", "composer", "scout", "compliance", "door", "policy", "user", "host"] as const;

const head = {
  id: int,
  sector_id: int,
  mission_id: int.nullable().describe("The mission it belongs to, or null."),
  deployment_id: int.nullable().describe("The deployment it is about while fitting, or null."),
  seq: int.describe("Its order in its sector."),
  at: Time,
  visible_at: Time,
  by: z.strictObject({ kind: z.enum(BY_KINDS), id: z.string().optional() }).describe("Who wrote it, as `{ kind }`, with `id` for a thread."),
  cause: z.string().nullable().describe("The id of what led to it, or null."),
};

/** What every entry carries, whatever its type: its own shape, so the journal page shows it once. */
export const EntryHead = z
  .strictObject({ ...head, type: z.string().describe("The entry's type: one of the tables below, or a thread's own."), content: z.record(z.string(), z.unknown()).describe("The type's own fields. Money is always `{ amount, asset, decimals }`.") })
  .meta({ title: "Every entry" });

const types = Object.keys(CONTENT) as EntryType[];

/** A thread's own type, from `contributes.journal_types`: named `<thread>.<name>`, and none of the built-in
 * types. Its content is an object here; the host checks it against the shape the manifest declares
 * (build plan 6.7a). */
const ThreadType = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]*\.[a-z][a-z0-9_.]*$/)
  .refine((t) => !(t in CONTENT), "a built-in type")
  .meta({ not: { enum: Object.keys(CONTENT) } })
  .describe("`<thread>.<name>`, a type the thread declares in `contributes.journal_types`.");

const branches = [
  ...types.map((t) => z.strictObject({ ...head, type: z.literal(t), content: CONTENT[t] as z.ZodType }).meta({ title: t })),
  // Only a thread writes its own type, and it says which thread: the entry's own `by`, narrowed.
  z.strictObject({ ...head, by: head.by.extend({ kind: z.literal("thread"), id: z.string().min(1) }), type: ThreadType, content: open }).meta({ title: "a thread's own type" }),
];

export const Entry = z
  .union(branches as unknown as [z.ZodObject, z.ZodObject, ...z.ZodObject[]])
  .meta({ title: "A journal entry", description: "One entry of a sector's journal, as written." });
