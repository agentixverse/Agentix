import type { JournalEntry } from './stream'
import {
  formatPairDisplay,
  resolveAssetDisplay,
  type AssetDisplayOptions,
} from '@/utils/asset-display'

export type DrawnEntry = {
  title: string;
  who: string;
  body: string;
};

function cleanAsset(asset?: string | null, opts?: AssetDisplayOptions): string {
  if (!asset) return "";
  return resolveAssetDisplay(asset, opts).symbol;
}

function formatScaled(amount: string, decimals = 0): string {
  const neg = amount.startsWith("-");
  const digits = neg ? amount.slice(1) : amount;
  if (!/^\d+$/.test(digits)) return amount;
  if (decimals <= 0) return `${neg ? "-" : ""}${digits}`;
  const padded = digits.padStart(decimals + 1, "0");
  const whole = padded.slice(0, -decimals);
  const frac = padded.slice(-decimals).replace(/0+$/, "").slice(0, 6);
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

function formatMoneyWire(
  m: { amount: string; asset: string; decimals?: number },
  opts?: AssetDisplayOptions,
): string {
  const num = formatScaled(m.amount, m.decimals ?? 0);
  const sym = cleanAsset(m.asset, opts);
  return sym ? `${num} ${sym}` : num;
}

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
function missionClosed(e: JournalEntry, opts?: AssetDisplayOptions): DrawnEntry {
  const c = e.content as { by?: string; realized?: { amount: string; asset: string; decimals?: number }[] | null };
  const by = c.by ? `Closed by ${{ block: 'a block', scout: 'the scout', user: 'you', kill: 'a kill', venue_order: 'an order resting at the venue', host: 'the host (a restart or a dust close)' }[c.by] ?? c.by}` : 'Closed';
  const realized = (c.realized ?? [])
    .map((m) => {
      const formatted = formatMoneyWire(m, opts);
      return !formatted.startsWith("-") && Number(m.amount) > 0 ? `+${formatted}` : formatted;
    })
    .join(', ');
  return { title: by, who: who(e), body: realized ? `Realized: ${realized}` : '' };
}

/** A block's question to the scout, and its block. */
function blockAsked(e: JournalEntry): DrawnEntry {
  const c = e.content as { block?: string; block_id?: number; title?: string; name?: string; directions?: string; question?: string; text?: string };
  const label = c.title ?? c.name ?? (c.block ? `block ${c.block}` : c.block_id != null ? `block #${c.block_id}` : '');
  return {
    title: label ? `Block asked · ${label}` : 'Block asked',
    who: who(e),
    body: c.directions ?? c.question ?? c.text ?? '',
  };
}

/** A fill's summary: side, quantity and price. */
function fill(e: JournalEntry, opts?: AssetDisplayOptions): DrawnEntry {
  const c = e.content as {
    side?: string;
    assets?: string[];
    trade?: { spot?: { side?: string; type?: string }; perp?: { side?: string; type?: string } };
    qty?: { amount: string; asset: string; decimals?: number };
    size?: { amount: string; asset: string; decimals?: number };
    price?: string | number | { amount: string; asset: string; decimals?: number } | null;
    fee?: { amount: string; asset: string; decimals?: number };
  };
  const qty = c.qty ?? c.size;
  const sideRaw = c.side ?? c.trade?.spot?.side ?? c.trade?.perp?.side ?? '';
  const side = sideRaw ? sideRaw.charAt(0).toUpperCase() + sideRaw.slice(1) : '';
  const quoteAsset = Array.isArray(c.assets) && c.assets[1] ? cleanAsset(c.assets[1], opts) : '';
  let priceText = '';
  if (typeof c.price === 'string' || typeof c.price === 'number') {
    const n = Number(c.price);
    const formatted = Number.isFinite(n) ? n.toLocaleString(undefined, { maximumFractionDigits: 4 }) : String(c.price);
    priceText = quoteAsset ? `at ${formatted} ${quoteAsset}` : `at ${formatted}`;
  } else if (c.price && typeof c.price === 'object' && 'amount' in c.price) {
    priceText = `at ${formatMoneyWire(c.price, opts)}`;
  }
  const feeText = c.fee ? ` · fee ${formatMoneyWire(c.fee, opts)}` : '';
  const body = [side, qty ? formatMoneyWire(qty, opts) : '', priceText].filter(Boolean).join(' ') + feeText;
  const orderType = c.trade?.spot?.type ?? c.trade?.perp?.type ?? '';
  const isVenueStop = orderType === 'stop_loss' || orderType === 'stop_loss_limit' || orderType === 'oco';
  const isHarnessExit = !isVenueStop && (sideRaw.toLowerCase() === 'sell' || orderType === 'close');
  const title = isVenueStop ? 'Venue stop filled' : isHarnessExit ? 'Strategy exit filled' : 'Order filled';
  return { title, who: who(e), body };
}

function missionLive(e: JournalEntry): DrawnEntry {
  const c = e.content as { fill?: number };
  return { title: 'Position live', who: who(e), body: c.fill != null ? `Entry filled (event #${c.fill}). Managing position.` : 'Position is now live.' };
}

function orderModified(e: JournalEntry): DrawnEntry {
  const c = e.content as { block?: string; connection?: string; asked?: { trigger_price?: unknown; type?: string }; sent?: { trigger_price?: unknown; type?: string } };
  const from = c.asked?.trigger_price;
  const to = c.sent?.trigger_price;
  const detail = from !== undefined && to !== undefined ? `Trigger price rounded ${String(from)} → ${String(to)}` : `Order adjusted by ${c.connection ?? 'venue'} modifier`;
  return { title: 'Order adjusted', who: who(e), body: c.block ? `Block ${c.block}: ${detail}` : detail };
}

function expectationMissed(e: JournalEntry): DrawnEntry {
  const c = e.content as { block?: string; measure?: string; value?: unknown; limit?: unknown };
  const label = c.measure ? c.measure.replace(/_/g, ' ') : 'expectation';
  return {
    title: 'Expectation missed',
    who: who(e),
    body: `${label}: ${String(c.value ?? '—')} (limit ${String(c.limit ?? '—')})${c.block ? ` on block ${c.block}` : ''}`,
  };
}

function issueOpened(e: JournalEntry): DrawnEntry {
  const c = e.content as { issue_id?: number; summary?: string };
  return {
    title: c.issue_id != null ? `Issue #${c.issue_id} opened` : 'Issue opened',
    who: who(e),
    body: c.summary ?? '',
  };
}

function agentRead(e: JournalEntry): DrawnEntry {
  const c = e.content as { thread?: string; tool?: string; input?: Record<string, unknown>; failed?: string };
  const target = c.thread ? `${c.thread}.${c.tool ?? 'read'}` : (c.tool ?? 'read');
  const sel = typeof c.input?.selector === 'string' ? ` (${c.input.selector})` : '';
  return {
    title: `Tool read · ${target}`,
    who: who(e),
    body: c.failed ? `Failed: ${c.failed}` : `Read ${target}${sel}`,
  };
}

function scoutFailed(e: JournalEntry): DrawnEntry {
  const c = e.content as { reason?: string };
  return { title: 'Scout could not answer', who: who(e), body: c.reason ?? 'Model request failed.' };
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

function missionStarted(e: JournalEntry, opts?: AssetDisplayOptions): DrawnEntry {
  const c = e.content as { deployment_id?: number; version_id?: number; orb_id?: number; assets?: string[]; mode?: string };
  const parts: string[] = [];
  if (c.deployment_id != null) parts.push(`deployment #${c.deployment_id}`);
  if (c.version_id != null) parts.push(`v${c.version_id}`);
  if (c.orb_id != null) parts.push(`orb #${c.orb_id}`);
  if (Array.isArray(c.assets) && c.assets.length) {
    parts.push(formatPairDisplay(c.assets, { ...opts, separator: " / ", showNetwork: true }));
  }
  return { title: 'Mission started', who: who(e), body: parts.length ? `Started on ${parts.join(' · ')}.` : 'Mission started.' };
}

function blockFailed(e: JournalEntry): DrawnEntry {
  const c = e.content as { block?: string; block_id?: number; name?: string; reason?: string; error?: string; message?: string };
  const name = c.name ?? c.block ?? (c.block_id != null ? `block #${c.block_id}` : 'A block');
  const reason = c.reason ?? c.error ?? c.message ?? 'execution failed';
  return { title: 'Block failed', who: who(e), body: `${name}: ${reason}` };
}

function blockCantSay(e: JournalEntry): DrawnEntry {
  const c = e.content as { block?: string; block_id?: number; name?: string; reason?: string; message?: string; why?: string; code?: string };
  const blockNum = String(c.block ?? "");
  const isEntryWarmup =
    (blockNum === "1.1" || blockNum === "1.2" || blockNum === "") &&
    (c.why === "missing" || c.code === "cel.unknown_name");
  if (isEntryWarmup) {
    return {
      title: "Warming up",
      who: who(e),
      body: "Waiting for market data & indicators to warm up.",
    };
  }
  const name = c.name ?? c.block ?? (c.block_id != null ? `block #${c.block_id}` : 'A block');
  const reason = c.reason ?? c.message ?? (c.why === "missing" ? "missing market data for live block" : "could not evaluate");
  return { title: 'Block could not say', who: who(e), body: `${name}: ${reason}` };
}

function expectationDrifted(e: JournalEntry): DrawnEntry {
  const c = e.content as { block?: string; field?: string; expected?: unknown; actual?: unknown; reason?: string };
  if (c.reason) return { title: 'Expectation drifted', who: who(e), body: c.reason };
  const label = [c.block, c.field].filter(Boolean).join('.');
  const detail = c.expected !== undefined || c.actual !== undefined ? `expected ${String(c.expected ?? '—')}, got ${String(c.actual ?? '—')}` : 'venue state diverged from strategy expectation';
  return { title: 'Expectation drifted', who: who(e), body: label ? `${label}: ${detail}` : detail };
}

export const entries: Record<string, (e: JournalEntry, opts?: AssetDisplayOptions) => DrawnEntry> = {
  'chat': chat,
  'issue.chat': chat,
  'issue.said': issueSaid,
  'issue.failed': issueFailed,
  'issue.resolved': issueResolved,
  'issue.opened': issueOpened,
  'scout.said': scoutSaid,
  'scout.answered': scoutAnswered,
  'scout.failed': scoutFailed,
  'agent.read': agentRead,
  'user.feedback': userFeedback,
  'mission.started': missionStarted,
  'mission.live': missionLive,
  'mission.closed': missionClosed,
  'block.asked': blockAsked,
  'block.failed': blockFailed,
  'block.cant_say': blockCantSay,
  'order.modified': orderModified,
  'expectation.drifted': expectationDrifted,
  'expectation.missed': expectationMissed,
  'fill': fill,
};

export function drawEntry(e: JournalEntry, opts?: AssetDisplayOptions): DrawnEntry {
  return (entries[e.type] ?? defaultRow)(e, opts);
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
  "issue.chat": "USER_ACTION",
  "user.feedback": "USER_ACTION",
  refused: "SYSTEM_ALERT",
  kill: "SYSTEM_ALERT",
  "kill.lifted": "SYSTEM_ALERT",
  "fill.not_applied": "SYSTEM_ALERT",
  "block.failed": "SYSTEM_ALERT",
  "block.cant_say": "SYSTEM_ALERT",
  "expectation.drifted": "SYSTEM_ALERT",
  "expectation.missed": "SYSTEM_ALERT",
  "issue.opened": "SYSTEM_ALERT",
  "scout.failed": "SYSTEM_ALERT",
  "order.modified": "TRADE_EXECUTION",
  "mission.started": "POSITION_MONITOR",
  "mission.live": "POSITION_MONITOR",
  "mission.closed": "POSITION_MONITOR",
};

/** The old type an entry type draws as. */
export function entryOldType(entryType: string): string {
  return oldType[entryType] ?? entryType;
}
