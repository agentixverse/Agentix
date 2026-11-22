import type { JournalEntry } from './stream'

export type DrawnEntry = {
  title: string;
  who: string;
  body: string;
};

function who(e: JournalEntry): string {
  if (e.by.kind === 'scout') return 'The scout';
  if (e.by.kind === 'user') return 'You';
  if (e.by.kind === 'block') return 'The block';
  if (e.by.kind === 'host') return 'The host';
  if (e.by.kind === 'compliance') return 'The compliance officer';
  return e.by.kind;
}

function text(c: Record<string, unknown>): string | null {
  return typeof c.text === 'string' ? c.text : null;
}

/** The default row for any type without a named drawing (plan Q7). */
function defaultRow(e: JournalEntry): DrawnEntry {
  const t = text(e.content);
  return { title: e.type, who: who(e), body: t ?? '' };
}

function chat(e: JournalEntry): DrawnEntry {
  return { title: 'chat', who: who(e), body: text(e.content) ?? '' };
}

/** The scout's answer: kind and text, with the confidence when the number is present. */
function scoutSaid(e: JournalEntry): DrawnEntry {
  const c = e.content;
  const body = c.answer !== undefined ? String(c.answer) : (text(c) ?? '');
  const confidence = typeof c.confidence === 'number' ? ` (confidence ${c.confidence})` : '';
  return { title: `Scout · ${String(c.kind ?? '')}`, who: who(e), body: `${body}${confidence}` };
}

/** What the scout's answer changed, and what it refused and why. */
function scoutAnswered(e: JournalEntry): DrawnEntry {
  const c = e.content as { changed?: (string | { id?: number; name?: string; kind: string; [k: string]: unknown })[]; refused?: { block?: string; block_id?: number; reason?: string }[] };
  const changed = (c.changed ?? []).map((x) => (typeof x === 'string' ? x : x.name ?? x.kind)).join(', ');
  const refused = (c.refused ?? []).map((r) => `${r.block ?? r.block_id ?? ''}: ${r.reason ?? ''}`).join('; ');
  return { title: 'Scout', who: who(e), body: [changed ? `Changed: ${changed}` : '', refused ? `Refused: ${refused}` : ''].filter(Boolean).join('\n') };
}

/** The rating already stored, not a second control. */
function userFeedback(e: JournalEntry): DrawnEntry {
  const c = e.content as { rating?: string; comment?: string; about?: number };
  return { title: 'Your rating', who: who(e), body: [c.rating ? `Rated ${c.rating === 'up' ? 'up' : 'down'}` : '', c.comment ?? ''].filter(Boolean).join('\n') };
}

/** What closed the mission, with the realized figures. */
function missionClosed(e: JournalEntry): DrawnEntry {
  const c = e.content as { by?: string; realized?: { amount: string; asset: string; decimals: number }[] | null };
  const by = c.by ? `Closed by ${{ block: 'a block', scout: 'the scout', user: 'you', kill: 'a kill', venue_order: 'an order resting at the venue', host: 'the host (a restart or a dust close)' }[c.by] ?? c.by}` : 'Closed';
  const realized = (c.realized ?? []).map((m) => `${m.amount} ${m.asset}`).join(', ');
  return { title: by, who: who(e), body: realized };
}

/** A block's question to the scout, and its block. */
function blockAsked(e: JournalEntry): DrawnEntry {
  const c = e.content as { block_id?: number; name?: string; question?: string; text?: string };
  return { title: `The block ${c.name ?? c.block_id ?? ''} asked`, who: who(e), body: c.question ?? c.text ?? '' };
}

/** A fill's summary: side, quantity and price. */
function fill(e: JournalEntry): DrawnEntry {
  const c = e.content as { side?: string; qty?: { amount: string; asset: string }; price?: { amount: string; asset: string } | null; size?: { amount: string; asset: string } };
  const qty = c.qty ?? c.size;
  const body = [c.side ?? '', qty ? `${qty.amount} ${qty.asset}` : '', c.price ? `at ${c.price.amount} ${c.price.asset}` : ''].filter(Boolean).join(' ');
  return { title: 'Fill', who: who(e), body };
}

/**
 * One drawing per entry type (plan Q7): the table in one file, so a new
 * entry type is one new row and a missing key never drops the entry.
 */
function issueSaid(e: JournalEntry): DrawnEntry {
  const t = text(e.content);
  return { title: 'The compliance officer', who: who(e), body: t ?? '' };
}

function issueResolved(e: JournalEntry): DrawnEntry {
  const c = e.content as { why?: string };
  return { title: 'Resolved', who: who(e), body: c.why ?? '' };
}

function issueFailed(e: JournalEntry): DrawnEntry {
  const c = e.content as { reason?: string };
  return { title: 'The officer could not answer', who: who(e), body: c.reason ?? '' };
}

export const entries: Record<string, (e: JournalEntry) => DrawnEntry> = {
  'chat': chat,
  'issue.said': issueSaid,
  'issue.failed': issueFailed,
  'issue.resolved': issueResolved,
  'scout.said': scoutSaid,
  'scout.answered': scoutAnswered,
  'user.feedback': userFeedback,
  'mission.closed': missionClosed,
  'block.asked': blockAsked,
  'fill': fill,
};

export function drawEntry(e: JournalEntry): DrawnEntry {
  return (entries[e.type] ?? defaultRow)(e);
}

// 9.1b P4 (manager): the OLD journal card still switches on old entry types.
// One map teaches its switches the new type names (anything unmapped keeps its
// own name and hits the old default, Clock). entries.test.ts keeps proving
// drawEntry's words; this map only teaches the old card where the new types
// belong.
export const oldType: Record<string, string> = {
  "scout.said": "AI_ANALYSIS",
  "scout.answered": "AI_DECISION",
  "block.asked": "AI_RECOMMENDATION",
  fill: "TRADE_EXECUTION",
  chat: "USER_ACTION",
  "user.feedback": "USER_ACTION",
  refused: "SYSTEM_ALERT",
  kill: "SYSTEM_ALERT",
  "kill.lifted": "SYSTEM_ALERT",
  "fill.not_applied": "SYSTEM_ALERT",
  "mission.closed": "POSITION_MONITOR",
};

/** The old type an entry type draws as. */
export function entryOldType(entryType: string): string {
  return oldType[entryType] ?? entryType;
}
