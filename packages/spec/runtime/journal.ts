// The journal's types. Each type's content is read from the room.journal schema's own branch for that type, so the
// schema is the one place a content shape lives. The groups below are the journal page's tables: narrative types
// the host doesn't write, types the host writes, and types nothing writes yet. A test holds each list to the schema.
import type { z } from "zod";
import type { RoomJournal } from "../types/room.journal";
import { fromJson, readSchema, type Json } from "./load";
import type { ZodOf } from "./typed";

export const NARRATIVE_TYPES = [
  "mission.started", "mission.live", "mission.closing", "mission.closed", "block.cant_say",
  "connection.missed", "block.unknown", "block.notified", "block.asked", "block.failed", "block.moved", "order.modified", "scout.said",
  "scout.answered", "agent.read", "tool.answered", "user.feedback", "note",
] as const;

export const WRITTEN_TYPES = [
  "blocked", "refused", "fill", "fill.not_applied", "action.written_off", "entry.levels", "position.dust", "kill",
  "kill.lifted", "policy.changed", "drill", "chat", "issue.opened", "issue.resolved", "issue.chat", "issue.said",
  "issue.failed", "review.done", "adjustment.proposed", "adjustment.refused", "adjustment.posted",
  "adjustment.rejected", "reconcile.baseline", "reconcile.posted", "reconcile.position", "reconcile.dust",
  "reconcile.unexplained", "reconcile.disputed", "reconcile.accepted", "reconcile.day_closed", "secret.stored",
  "template.proposed", "template.approved", "template.rejected",
  "checkin.due", "user.answered",
  // Build plan 8.2a: every order measured against its expectations (composer/expectations.4,.5,.7,.11)
  "expectation.drifted", "expectation.missed", "expectation.report",
  // Build plan 7.2a: a fitting deployment's entries, written by the host as it enters, completes and stops.
  "deployment.fitting", "deployment.fitted", "deployment.refused",
] as const;

export const UNWRITTEN_TYPES = ["scout.failed"] as const;


export const BY_KINDS = ["thread", "composer", "scout", "compliance", "door", "policy", "user", "host"] as const;
export const KILL_LEVELS = ["reduce", "flatten", "freeze"] as const;

export type EntryType = (typeof NARRATIVE_TYPES | typeof WRITTEN_TYPES | typeof UNWRITTEN_TYPES)[number];

/** The `type` a room.journal branch fixes, or undefined for a branch that holds a thread's own type. */
const typeOfBranch = (branch: Json): string | undefined => {
  const type = (branch.properties as Json | undefined)?.type as Json | undefined;
  return typeof type?.const === "string" ? type.const : undefined;
};

/** The content schema of one entry type: its own `journal.<type>` schema's `content`, with its `$defs`. */
export function contentOf(type: string): z.ZodType {
  const branch = readSchema(`journal.${type.replace(/[._]/g, "-")}`);
  const content = (branch.properties as Json).content as Json;
  return fromJson({ $defs: branch.$defs, ...content });
}

export type NarrativeType = (typeof NARRATIVE_TYPES)[number];
export type WrittenType = (typeof WRITTEN_TYPES)[number];
export type UnwrittenType = (typeof UNWRITTEN_TYPES)[number];

/** The content of one entry type, as the generated room.journal type gives it: the branch whose `type` is `K`. */
type ContentOf<K extends string> = Extract<RoomJournal, { type: K }> extends { content: infer C } ? C : never;
type Contents<K extends string> = Readonly<{ [N in K]: ZodOf<ContentOf<N>> }>;

const contentsOf = (types: readonly string[]): Record<string, z.ZodType> =>
  Object.fromEntries(types.map((t) => [t, contentOf(t)]));

// The keys are literal and each value is typed by its content, so a host that spreads these, or indexes them by
// a type, keeps each type's name and its fields.
export const NARRATIVE = contentsOf(NARRATIVE_TYPES) as unknown as Contents<NarrativeType>;
export const WRITTEN = contentsOf(WRITTEN_TYPES) as unknown as Contents<WrittenType>;
export const UNWRITTEN = contentsOf(UNWRITTEN_TYPES) as unknown as Contents<UnwrittenType>;
export const CONTENT = { ...NARRATIVE, ...WRITTEN, ...UNWRITTEN } as unknown as Contents<EntryType>;
