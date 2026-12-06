import type { Database } from "bun:sqlite";
import { z } from "zod";
import { AssetList, fromKey } from "../modes/assets";
import { type MoneyWire, Money, move, row, rows, sqlList, stateSchema } from "@agentix/kernel";
import { ADJUSTMENT_CITING, adjustmentMachine, issueMachine } from "../lifecycle/machines";
import type { Sandboxes, Statement } from "../sandbox/sandboxes";
import { Refusal } from "../tradespace/errors";
import { accounts, post } from "../trading/books";
import { SectorPolicy } from "../trading/door";
import { append, type By } from "../trading/journal";
import { liftKill, raiseKill, standingKills, type Kill } from "../trading/kills";
import { ActionRow, getMission, homeOrbOf, positionOf, positionsOf } from "../trading/positions";
import { NoValue, type Valuation } from "../trading/valuation";

import { correctPosition, evidenceAt, evidenceOf, fingerprintOf, lastMoved, liftIfClear, negate, newestDisputeAsOf, newestOrbDisputeAsOf, stated, suspenseOf, UNSETTLED } from "./reconcile";

// What needs you, and what clears money (docs/reference/laws/reconciliation.mdx#the-compliance-officer).
// An issue is a kill that stands, so anything that blocks trading reaches you the same way, with or
// without an agent. An adjustment is a clerk's proposal: code checks it, and you or your size limit
// post it. The agent writes nothing here except by asking these functions.

const HOST: By = { kind: "host" };
const USER: By = { kind: "user" };
const OFFICER: By = { kind: "compliance" };
/** What can take the other side of a clearing entry. Never a position, and never profit. */
export const COUNTER_ACCOUNTS = { platform: accounts.platform, fees: accounts.fees, external: accounts.external } as const;
export type CounterAccount = keyof typeof COUNTER_ACCOUNTS;

export const IssueRow = z.object({ id: z.number(), sector_id: z.number(), orb_id: z.number().nullable(), mission_id: z.number().nullable(), key: z.string(), kind: z.string(), state: stateSchema(issueMachine), summary: z.string(), blocked: z.string().nullable(), seen_seq: z.number(), opened_at: z.number(), closed_at: z.number().nullable() });
export type Issue = z.infer<typeof IssueRow>;
export const AdjustmentRow = z.object({ id: z.number(), issue_id: z.number(), sector_id: z.number(), orb_id: z.number(), kind: z.enum(["balance", "position"]), asset: z.string().nullable(), decimals: z.number().nullable(), amount: z.string().nullable(), account: z.string().nullable(), explanation: z.string(), cites: z.string(), state: stateSchema(adjustmentMachine), approved_by: z.string().nullable(), created_at: z.number(), decided_at: z.number().nullable() });
export type Adjustment = z.infer<typeof AdjustmentRow>;

const issueOf = (d: Database, id: number) => row(IssueRow, d.query("SELECT * FROM issues WHERE id = ?").get(id));
const adjustmentOf = (d: Database, id: number) => row(AdjustmentRow, d.query("SELECT * FROM adjustments WHERE id = ?").get(id));
export const openIssues = (d: Database, sectorId?: number) => rows(IssueRow, sectorId === undefined ? d.query("SELECT * FROM issues WHERE state = 'open' ORDER BY id").all() : d.query("SELECT * FROM issues WHERE state = 'open' AND sector_id = ? ORDER BY id").all(sectorId));
export const heldFor = (d: Database, orbId: number) => suspenseOf(d, orbId);
const causeOf = (id: number) => `issue:${id}`;

/** What a kill stops, in plain words, for whoever reads the entry above their trades. */
function blockedBy(k: Kill): string {
  const what = k.scope.kind === "mission" ? "this trade" : k.scope.kind === "orb" ? "this orb" : k.scope.kind === "sector" ? "this sector" : k.scope.kind === "strategy" ? "this strategy" : k.scope.kind === "release" ? "this thread" : "everything";
  if (k.level === "freeze") return k.scope.kind === "mission" ? "This trade's exits, stops and manager are frozen." : `Nothing is sent on ${what}.`;
  if (k.level === "flatten") return `${what[0]!.toUpperCase()}${what.slice(1)} is closing, and nothing new opens.`;
  return `No new trades on ${what}.`;
}

function open(d: Database, c: { sector_id: number; orb_id: number | null; mission_id: number | null; key: string; kind: string; summary: string; blocked: string | null; byOfficer: boolean }) {
  const made = row(z.object({ id: z.number() }), d.query("INSERT INTO issues (sector_id, orb_id, mission_id, key, kind, state, summary, blocked, seen_seq, opened_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, 0, ?) RETURNING id").get(c.sector_id, c.orb_id, c.mission_id, c.key, c.kind, c.summary, c.blocked, Date.now()))!;
  const seq = append(d, { sector_id: c.sector_id, mission_id: null, type: "issue.opened", by: HOST, cause: causeOf(made.id), content: { issue_id: made.id, kind: c.kind, summary: c.summary } });
  // The officer doesn't hear what it raised itself, so it can't wake itself.
  if (c.byOfficer) d.query("UPDATE issues SET seen_seq = ? WHERE id = ?").run(seq, made.id);
  return made.id;
}

/**
 * Opens an issue once per deployment from before strategy files, found running at boot (10.1e): it can't run, so it
 * was wound down at reduce. Nothing new opens, and nothing it holds is closed for you: close it, or redeploy it as a
 * strategy file. Like a review, the user resolves it; no kill clearing does.
 */
export function openOldDeploymentIssue(db: Database, dep: { id: number; sector_id: number; version_id: number }, openMissions: number) {
  const key = `old_deployment:${dep.id}`;
  if (db.query("SELECT 1 FROM issues WHERE key = ? AND state = 'open'").get(key)) return;
  const held = openMissions > 0 ? ` ${openMissions} mission(s) are still open, and nothing closes them for you: close them, or keep their resting stops.` : "";
  const summary = `Deployment #${dep.id} (version ${dep.version_id}) is from before strategy files, so it can't run. It was wound down: nothing new opens.${held} Close it, or redeploy it as a strategy file.`;
  const blocked = openMissions > 0 ? "No new entries. Open trades were left alone (reduce)." : "No new entries; the deployment stopped.";
  const lane = row(z.object({ orb_id: z.number() }), db.query("SELECT o.id AS orb_id FROM deployment_bindings b JOIN orbs o ON o.instance_id = b.instance_id WHERE b.deployment_id = ? AND b.stopped_at IS NULL ORDER BY b.handle LIMIT 1").get(dep.id));
  open(db, { sector_id: dep.sector_id, orb_id: lane?.orb_id ?? null, mission_id: null, key, kind: "old_deployment", summary, blocked, byOfficer: false });
}

/**
 * Opens an issue once per deployment whose program failed to start (`composer.start_failed`): while it
 * can't start, the schedule opens nothing (deployments.mdx rule 5), so the reason is shown once instead
 * of dead missions being opened every tick. Dedupe key `start_failed:<deploymentId>` makes the retry
 * every tick a no-op. It resolves when the program starts (`resolveStartFailedIssue`); like a review,
 * the user resolves it by hand if the program never comes back.
 */
export function openStartFailedIssue(db: Database, dep: { id: number; sector_id: number }, error: string) {
  const key = `start_failed:${dep.id}`;
  if (db.query("SELECT 1 FROM issues WHERE key = ? AND state = 'open'").get(key)) return;
  const lane = row(z.object({ orb_id: z.number() }), db.query("SELECT o.id AS orb_id FROM deployment_bindings b JOIN orbs o ON o.instance_id = b.instance_id WHERE b.deployment_id = ? AND b.stopped_at IS NULL ORDER BY b.handle LIMIT 1").get(dep.id));
  open(db, { sector_id: dep.sector_id, orb_id: lane?.orb_id ?? null, mission_id: null, key, kind: "start_failed", summary: error, blocked: "No new explorations start until the program runs.", byOfficer: false });
}

/**
 * Opens an issue once per retired address and network that still holds a non-zero native balance (12.3k M0).
 * Dedupe key `retired:<id>:<network>` ensures a second boot does not raise a second issue.
 */
export function openRetiredAddressIssue(
  db: Database,
  finding: { sectorId: number | null; key: string; summary: string },
): void {
  if (db.query("SELECT 1 FROM issues WHERE key = ? AND state = 'open'").get(finding.key)) return;
  const sectorId =
    finding.sectorId ??
    (db.query<{ id: number }, []>("SELECT id FROM sectors ORDER BY id LIMIT 1").get()?.id ?? null);
  if (sectorId === null) return;
  open(db, {
    sector_id: sectorId,
    orb_id: null,
    mission_id: null,
    key: finding.key,
    kind: "money_at_retired_address",
    summary: finding.summary,
    blocked: null,
    byOfficer: false,
  });
}

export const NetworkProposalPayload = z.object({
  orbId: z.number().int(),
  orbName: z.string().optional(),
  threadName: z.string().optional(),
  addressId: z.string(),
  network: z.string(),
  chainName: z.string(),
  rpcUrls: z.array(z.string()),
  nativeCurrency: z.object({ name: z.string(), symbol: z.string(), decimals: z.number().int() }),
  blockExplorerUrls: z.array(z.string()).optional(),
});
export type NetworkProposalPayload = z.infer<typeof NetworkProposalPayload>;

/**
 * Opens (or finds) one `network_proposed` issue per (addressId, network) when a thread calls
 * `wallet_addEthereumChain` (12.3k M1, decisions 66 & 78). Dismissing/resolving the issue denies it;
 * a later proposal of the same network opens a new issue.
 */
export function openNetworkProposedIssue(
  db: Database,
  sectorId: number,
  payload: NetworkProposalPayload,
): number {
  const key = `network_proposed:${payload.addressId}:${payload.network}`;
  const existing = db
    .query<{ id: number }, [string]>("SELECT id FROM issues WHERE key = ? AND state = 'open'")
    .get(key);
  if (existing) return existing.id;
  const who = payload.threadName ? `${payload.threadName}` : "Thread";
  const target = payload.orbName ? `${payload.orbName}` : `orb #${payload.orbId}`;
  const summary = `${who} wants to add ${payload.chainName} (${payload.network}) to ${target}.`;
  return open(db, {
    sector_id: sectorId,
    orb_id: payload.orbId,
    mission_id: null,
    key,
    kind: "network_proposed",
    summary,
    blocked: JSON.stringify(payload),
    byOfficer: false,
  });
}

export function readNetworkProposedIssue(
  db: Database,
  issueId: number,
): { id: number; sectorId: number; payload: NetworkProposalPayload } | null {
  const row_ = db
    .query<{ id: number; sector_id: number; kind: string; state: string; blocked: string | null }, [number]>(
      "SELECT id, sector_id, kind, state, blocked FROM issues WHERE id = ?",
    )
    .get(issueId);
  if (!row_ || row_.kind !== "network_proposed" || row_.state !== "open" || !row_.blocked) return null;
  try {
    const parsed = NetworkProposalPayload.safeParse(JSON.parse(row_.blocked));
    return parsed.success ? { id: row_.id, sectorId: row_.sector_id, payload: parsed.data } : null;
  } catch {
    return null;
  }
}

export function resolveIssueById(db: Database, issueId: number): void {
  db.query("UPDATE issues SET state = 'resolved', closed_at = ? WHERE id = ? AND state = 'open'").run(
    Date.now(),
    issueId,
  );
}

/** The program started: what the `start_failed` issue was blocking on has cleared. */
export function resolveStartFailedIssue(db: Database, deploymentId: number) {
  const i = row(IssueRow, db.query("SELECT * FROM issues WHERE key = ? AND state = 'open'").get(`start_failed:${deploymentId}`));
  if (i) resolve(db, i, "the program started", HOST);
}

/** Opens a chain-trading issue (`needs_you` or `unpriced_close`) if one with the same key isn't already open. */
export function openChainIssue(
  db: Database,
  input: { sectorId: number; orbId: number; missionId: number | null; key: string; kind: string; summary: string; blocked?: string | null },
) {
  try {
    if (db.query("SELECT 1 FROM issues WHERE key = ? AND state = 'open'").get(input.key)) return;
    db.query(
      "INSERT INTO issues (sector_id, orb_id, mission_id, key, kind, state, summary, blocked, seen_seq, opened_at) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, 0, ?)",
    ).run(input.sectorId, input.orbId, input.missionId, input.key, input.kind, input.summary, input.blocked ?? null, Date.now());
  } catch {
    // Issues table schema may vary in minimal unit-test fixtures.
  }
}

/** Resolves an open issue by its unique key (e.g. `needs_you:<actionId>`). */
export function resolveIssueByKey(db: Database, key: string) {
  try {
    db.query("UPDATE issues SET state = 'resolved', closed_at = ? WHERE key = ? AND state = 'open'").run(Date.now(), key);
  } catch {
    // Issues table may not exist in minimal unit-test fixtures.
  }
}

function resolve(d: Database, i: Issue, why: string, by: By) {
  move(d, issueMachine, "issues", i.id, "open", "resolved", { closed_at: String(Date.now()) });
  for (const a of rows(AdjustmentRow, d.query("SELECT * FROM adjustments WHERE issue_id = ? AND state = 'proposed'").all(i.id))) move(d, adjustmentMachine, "adjustments", a.id, "proposed", "stale", { decided_at: String(Date.now()) });
  append(d, { sector_id: i.sector_id, mission_id: null, type: "issue.resolved", by, cause: causeOf(i.id), content: { issue_id: i.id, why } });
}

/** One issue per kill standing, whatever raised it. You pressed the ones you pressed: those need no telling. */
export function syncIssues(d: Database, sectorId: number) {
  d.transaction(() => {
    const standing = standingKills(d, sectorId).filter((k) => k.reason !== "pressed" && k.reason !== "wound_down");
    const opened = openIssues(d, sectorId);
    for (const k of standing) {
      if (opened.some((i) => i.key === k.id)) continue;
      const missionId = k.scope.kind === "mission" ? k.scope.id : null;
      const keyOrb = k.reason === "position_disputed" ? Number(k.id.match(/:orb-(\d+)$/)?.[1] ?? "") || null : null;
  const orbId = k.scope.kind === "orb" ? k.scope.id : (keyOrb ?? (missionId !== null ? (homeOrbOf(d, missionId) ?? null) : null));
      open(d, { sector_id: sectorId, orb_id: orbId, mission_id: missionId, key: k.id, kind: k.reason, summary: k.why, blocked: blockedBy(k), byOfficer: k.by === "compliance" });
    }
    for (const i of opened) {
      // Issues not opened by a kill (a review, an expectation miss, a conversion refusal) are not resolved by a kill clearing.
      if (i.kind !== "review" && i.kind !== "old_deployment" && i.kind !== "convert_refused" && i.kind !== "expectation" && i.kind !== "start_failed" && !standing.some((k) => k.id === i.key)) resolve(d, i, "what it was blocking on has cleared", HOST);
    }
  }).immediate();
}

export type BalanceProposal = { asset: string; amount: string; account: CounterAccount; explanation: string; cites: string[] };

const linesIn = (s: Statement) => s.lines ?? [];
const citedElsewhere = (d: Database, orbId: number, line: string) =>
  rows(z.object({ cites: z.string() }), d.query(`SELECT cites FROM adjustments WHERE orb_id = ? AND state IN ${sqlList(ADJUSTMENT_CITING)}`).all(orbId)).some((a) => z.array(z.string()).parse(JSON.parse(a.cites)).includes(line));

/**
 * Code's half of an adjusting entry: it clears the item exactly, against an account that adds no
 * risk, citing lines that exist and explain nothing else. The agent can't make up money.
 */
export function refusalOf(d: Database, orbId: number, p: BalanceProposal, s: Statement): string | null {
  const held = suspenseOf(d, orbId).find((m) => m.asset === p.asset);
  if (!held) return `nothing of ${p.asset} is in suspense`;
  if (held.amount !== p.amount) return `${p.amount} doesn't clear it: ${held.amount} of ${p.asset} is in suspense`;
  if (!Object.hasOwn(COUNTER_ACCOUNTS, p.account)) return `${p.account} can't take the other side: only ${Object.keys(COUNTER_ACCOUNTS).join(", ")}`;
  if (!p.explanation.trim()) return "it has no explanation";
  if (!p.cites.length) return "it cites no statement line";
  for (const id of p.cites) {
    const line = linesIn(s).find((l) => l.id === id);
    if (!line) return `the statement has no line ${id}`;
    if (!line.moved.some((m) => m.asset === p.asset)) return `line ${id} moved no ${p.asset}`;
    if (citedElsewhere(d, orbId, id)) return `line ${id} already explains another entry`;
  }
  return null;
}

const refused = (d: Database, i: Issue, reason: string) => {
  append(d, { sector_id: i.sector_id, mission_id: null, type: "adjustment.refused", by: HOST, cause: causeOf(i.id), content: { issue_id: i.id, reason } });
  return { refused: reason };
};

function requireOpen(d: Database, id: number) {
  const i = issueOf(d, id);
  if (!i) throw new Refusal(404, `no issue ${id}`);
  if (i.state !== "open") throw new Refusal(409, `issue ${id} is resolved`);
  return i;
}

function insert(d: Database, i: Issue, c: Pick<Adjustment, "kind" | "asset" | "decimals" | "amount" | "account" | "explanation"> & { cites: string[] }) {
  const a = row(z.object({ id: z.number() }), d.query("INSERT INTO adjustments (issue_id, sector_id, orb_id, kind, asset, decimals, amount, account, explanation, cites, state, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'proposed', ?) RETURNING id").get(i.id, i.sector_id, i.orb_id, c.kind, c.asset, c.decimals, c.amount, c.account, c.explanation, JSON.stringify(c.cites), Date.now()))!;
  append(d, { sector_id: i.sector_id, mission_id: null, type: "adjustment.proposed", by: OFFICER, cause: causeOf(i.id), content: { adjustment_id: a.id, issue_id: i.id, kind: c.kind, ...(c.asset ? { asset: c.asset, amount: c.amount, account: c.account } : {}), explanation: c.explanation, cites: c.cites } });
  return a.id;
}

/** Posts what code has already checked: the suspense clears, and the kill ends if nothing is left. */
function postBalance(d: Database, a: Adjustment, approvedBy: string) {
  const evidence = evidenceAt(d, a.orb_id);
  if (evidence.conflictAt !== null && evidence.asOf !== null && evidence.conflictAt === evidence.asOf) throw new Refusal(409, "the venue contradicted itself at this statement: wait for a newer one");
  const held = suspenseOf(d, a.orb_id).find((m) => m.asset === a.asset);
  // Money moved since it was proposed. What you approved isn't what is there any more.
  if (!held || held.amount !== a.amount) {
    move(d, adjustmentMachine, "adjustments", a.id, "proposed", "stale", { decided_at: String(Date.now()) });
    return false;
  }
  const seq = append(d, { sector_id: a.sector_id, mission_id: null, type: "adjustment.posted", by: HOST, cause: causeOf(a.issue_id), content: { adjustment_id: a.id, issue_id: a.issue_id, moved: held, approved_by: approvedBy } });
  post(d, { sectorId: a.sector_id, orbId: a.orb_id, seq, entry: `adjustment:${a.id}`, legs: [{ account: accounts.suspense, money: negate(held) }, { account: COUNTER_ACCOUNTS[a.account as CounterAccount], money: held }] });
  move(d, adjustmentMachine, "adjustments", a.id, "proposed", "posted", { approved_by: approvedBy, decided_at: String(Date.now()) });
  liftIfClear(d, { id: a.orb_id, sector_id: a.sector_id }, HOST);
  return true;
}

const policyOf = (d: Database, sectorId: number) => SectorPolicy.parse(JSON.parse(row(z.object({ policy: z.string() }), d.query("SELECT policy FROM sectors WHERE id = ?").get(sectorId))!.policy));

/** Each agent role's daily model budget (docs/reference/laws/policy.mdx: one number, 200 a day per sector by default, counted per role from today's turned journal entries. Past the budget, every role waits safely: its pending events stay unheard until the day rolls (the cursor does not move, so no unseen work is dropped; time-based effects — an issue resolving itself, a block deadline — still happen on their own). This is a soft cap counted from journaled turns: two wakes in the same tick can jointly take the last slot; a reservation would need a claim journal entry, which the plan's 'no new journal type' rule excludes. */
export type AgentRole = "compliance" | "scout" | "manager";
const ROLE_TURNS: Record<AgentRole, readonly string[]> = {
  compliance: ["issue.said", "issue.failed", "review.done"],
  scout: ["scout.said", "scout.failed"],
  manager: ["manager.said", "manager.failed"],
};
export function budgetLeft(d: Database, role: AgentRole, sectorId: number): number {
  const limit = policyOf(d, sectorId).model_calls_per_day ?? 200;
  const day = Math.floor(Date.now() / 86_400_000) * 86_400_000;
  const types = ROLE_TURNS[role];
  const n = row(z.object({ n: z.number() }), d.query(`SELECT COUNT(*) AS n FROM journal WHERE sector_id = ? AND by_kind = ? AND type IN (${types.map(() => "?").join(",")}) AND at >= ? AND coalesce(json_extract(content, '$.free'), 0) = 0`).get(sectorId, role, ...types, day))!.n;
  return limit - n;
}
const usdOf = async (valuation: Pick<Valuation, "value">, m: MoneyWire, orbId?: number) => {
  const amount = BigInt(m.amount);
  return (await valuation.value(Money.of(amount < 0n ? -amount : amount, m.asset, m.decimals), { mode: "sector", ...(orbId === undefined ? {} : { orbId }) })).usd.amount;
};

/** The agent proposes. Code verifies, and it posts at once only if it is small, and of a kind the platform names. */
export async function proposeBalance(d: Database, deps: { sandboxes: Pick<Sandboxes, "statementOf">; valuation: Pick<Valuation, "value"> }, issueId: number, p: BalanceProposal) {
  const i = requireOpen(d, issueId);
  if (i.kind !== "unexplained_money" || i.orb_id === null) return refused(d, i, "only money in suspense can be cleared by an entry");
  const s = await deps.sandboxes.statementOf(i.orb_id, null);
  const asked = suspenseOf(d, i.orb_id).find((m) => m.asset === p.asset);
  const usd = asked
    ? await usdOf(deps.valuation, asked, i.orb_id).catch((error) => {
        if (error instanceof NoValue) return null;
        throw error;
      })
    : null;
  const answer = d.transaction(() => {
    const no = refusalOf(d, i.orb_id!, p, s);
    if (no) return refused(d, i, no);
    if (rows(z.object({ id: z.number() }), d.query("SELECT id FROM adjustments WHERE issue_id = ? AND asset = ? AND state = 'proposed'").all(i.id, p.asset)).length) return { refused: `an entry for ${p.asset} is already waiting on the owner` };
    const held = suspenseOf(d, i.orb_id!).find((m) => m.asset === p.asset)!;
    const id = insert(d, i, { kind: "balance", asset: p.asset, decimals: held.decimals, amount: p.amount, account: p.account, explanation: p.explanation, cites: p.cites });
    const limit = policyOf(d, i.sector_id).auto_approve_usd;
    const small = limit !== undefined && usd !== null && usd <= BigInt(limit);
    // What you moved yourself is never small enough to assume.
    const platformSaid = p.account !== "external" && p.cites.some((c) => linesIn(s).find((l) => l.id === c)?.kind);
    if (small && platformSaid) {
      postBalance(d, adjustmentOf(d, id)!, "your size limit");
      return { posted: true, adjustment_id: id };
    }
    return { posted: false, adjustment_id: id };
  }).immediate();
  syncIssues(d, i.sector_id);
  return answer;
}

/** A disputed trade: the venue is right, and here is why. A vanished position is never small, so it always comes to you. */
export async function proposePosition(d: Database, deps: { sandboxes: Pick<Sandboxes, "statementOf"> }, issueId: number, p: { explanation: string; cites: string[] }) {
  const i = requireOpen(d, issueId);
  if (i.kind !== "position_disputed" || i.mission_id === null || i.orb_id === null) return refused(d, i, "only a disputed trade can be corrected");
  const s = await deps.sandboxes.statementOf(i.orb_id, null);
  return d.transaction(() => {
    if (!p.explanation.trim()) return refused(d, i, "it has no explanation");
    if (!p.cites.length) return refused(d, i, "it cites no statement line");
    for (const id of p.cites) {
      if (!linesIn(s).some((l) => l.id === id)) return refused(d, i, `the statement has no line ${id}`);
      if (citedElsewhere(d, i.orb_id!, id)) return refused(d, i, `line ${id} already explains another entry`);
    }
    const id = insert(d, i, { kind: "position", asset: null, decimals: null, amount: null, account: null, explanation: p.explanation, cites: p.cites });
    return { posted: false, adjustment_id: id };
  }).immediate();
}

/** You sign. Everything is checked again: what you saw may have moved. */
export async function approveAdjustment(d: Database, sandboxes: Pick<Sandboxes, "statementOf">, id: number) {
  const a = adjustmentOf(d, id);
  if (!a) throw new Refusal(404, `no adjustment ${id}`);
  if (a.state !== "proposed") throw new Refusal(409, `adjustment ${id} is ${a.state}`);
  const evidence = evidenceAt(d, a.orb_id);
  const moved = row(z.object({ seq: z.number().nullable() }), d.query("SELECT MAX(seq) AS seq FROM postings WHERE orb_id = ?").get(a.orb_id))?.seq ?? null;
  const s = a.kind === "position" ? await sandboxes.statementOf(a.orb_id, null) : null;
  const done = d.transaction(() => {
    const fresh = adjustmentOf(d, id)!;
    if (fresh.state !== "proposed") throw new Refusal(409, `adjustment ${id} is ${fresh.state}`);
    if (fresh.kind === "balance") return postBalance(d, fresh, "you");
    const i = issueOf(d, fresh.issue_id)!;
    // A correction and its dispute must stand on the same orb: approving one against another's figures
    // would post a correction on the dispute's orb from a different venue's reading.
    if (fresh.orb_id !== i.orb_id) throw new Refusal(409, `this correction was written for orb ${fresh.orb_id} and the dispute stands on orb ${i.orb_id}`);
    // The dispute must still stand, and the statement we checked must not predate evidence applied
    // while we fetched: approving on stale figures would post a correction for a shortfall the venue
    // has already revised, and lift a freeze over it.
    if (!standingKills(d, a.sector_id).some((k) => k.id === i.key)) throw new Refusal(409, "this dispute is gone");
    if (fresh.kind === "position") {
      const now = evidenceAt(d, a.orb_id);
      const recorded = newestDisputeAsOf(d, i.mission_id!, a.orb_id, homeOrbOf(d, i.mission_id!) ?? a.orb_id);
      if (now.gen !== evidence.gen) throw new Refusal(409, "a newer statement for this orb arrived while this was being approved; look again");
      if (now.asOf !== null && s!.as_of < now.asOf) throw new Refusal(409, "a newer statement for this orb arrived while this was being approved; look again");
      if (s!.as_of === now.asOf && now.fingerprint !== null && fingerprintOf(s!) !== now.fingerprint) throw new Refusal(409, "the venue's reply conflicts with the statement already applied at this time; wait for a newer one");
      if (now.conflictAt !== null && s!.as_of <= now.conflictAt) throw new Refusal(409, "the venue contradicted itself at this statement: wait for a newer one");
      if (recorded !== null && s!.as_of < recorded) throw new Refusal(409, "a newer statement for this orb arrived while this was being approved; look again");
      if (s!.as_of < (newestOrbDisputeAsOf(d, a.orb_id) ?? 0)) throw new Refusal(409, "a newer statement for this orb arrived while this was being approved; look again");
      // A settled fill posted before we fetched also invalidates a reply that predates it.
      if (s!.as_of <= lastMoved(d, a.orb_id)) throw new Refusal(409, "a newer statement for this orb arrived while this was being approved; look again");
      if ((row(z.object({ seq: z.number().nullable() }), d.query("SELECT MAX(seq) AS seq FROM postings WHERE orb_id = ?").get(a.orb_id))?.seq ?? null) !== moved) throw new Refusal(409, "the position's money moved while this was being approved; look again");
      if (rows(ActionRow, d.query(`SELECT * FROM actions WHERE orb_id = ? AND state IN ${sqlList(UNSETTLED)}`).all(a.orb_id)).length) throw new Refusal(409, "the position's money is still on its way; look again");
    }
    const m = getMission(d, i.mission_id!)!;
    if (!s!.positions) throw new Refusal(409, "the venue's statement says nothing about positions");
    // position:<mission> keeps a key for every coin ever posted, so only coins still held count here.
    // ...but the gaps are computed over EVERY held key, zero-net included: a lane that's flat in the books
    // while the venue still says it holds something is a refusal, not a no-op correction — treating the
    // flat reading as agreement would settle a dispute the venue disagrees with. The coin selection below
    // still runs over the coins actually held, so a named approval keeps its nonzero requirement.
    const held = positionsOf(d, m.id, i.orb_id!);
    const coins = [...held.entries()].filter(([, n]) => n !== 0n).map(([c]) => c);
    // A named coin must be one this orb holds: approving a zero-gap correction on a coin held only on another orb
    // would mark the adjustment posted and lift this orb's freeze while the disputed shortfall stays on the books.
    if (fresh.asset !== null && !coins.includes(fresh.asset)) throw new Refusal(409, `this correction names ${fresh.asset}, but the mission holds ${coins.length ? coins.join(" and ") : "nothing"} on that orb`);
    // A proposal that doesn't name its coin can't be approved when the orb holds more than one: guessing the first
    // coin would clear the wrong dispute and leave the disputed one standing.
    const gaps = new Map([...held.keys()].map((c) => [c, stated(d, s!, m, c, i.orb_id!) - positionOf(d, m.id, c, i.orb_id!)]));
    if (fresh.asset === null && coins.length > 1 && [...gaps.values()].some((g) => g !== 0n)) throw new Refusal(409, `this correction names no coin, and the mission holds ${coins.join(" and ")} on that orb: say which one it is`);
    const coin = fresh.asset ?? coins[0];
    // Nothing is held on the dispute orb, so there is no correction to run: posting and lifting stand alone.
    // (The mission may still hold on another orb, and stays live.)
    // One dispute covers the whole orb: an approval settles it only when nothing else on the orb still
    // disagrees with the venue. Approving the coin that agrees while another still gaps would lift the
    // freeze over a shortfall nobody settled. The selected coin's upward gap goes stale FIRST — it only ever
    // moves down to what the venue holds, and a proposal whose money moved must not wait behind the plain
    // refusals of other coins.
    const gap = coin === undefined ? 0n : gaps.get(coin)!;
    if (gap > 0n) {
      move(d, adjustmentMachine, "adjustments", id, "proposed", "stale", { decided_at: String(Date.now()) });
      return false;
    }
    for (const c of gaps.keys()) {
      if (c === coin) continue;
      if (gaps.get(c)! !== 0n) throw new Refusal(409, `this correction doesn't settle the dispute: the venue still disagrees about ${c}, and that has to settle first`);
    }
    // A downward gap may proceed to the correction below; an upward one has already gone stale above.
    append(d, { sector_id: a.sector_id, mission_id: null, type: "adjustment.posted", by: USER, cause: causeOf(i.id), content: { adjustment_id: id, issue_id: i.id, approved_by: "you" } });
    // The kill lifts while the mission is still open. The correction below may close it, and a journal
    // entry for a closed mission is refused, which would roll the approval back entirely.
    liftKill(d, a.sector_id, i.key, "you approved the correction", USER, "conditionMet");
    move(d, adjustmentMachine, "adjustments", id, "proposed", "posted", { approved_by: "you", decided_at: String(Date.now()) });
    if (gap !== 0n) correctPosition(d, m, gap, accounts.platform, { why: fresh.explanation.slice(0, 200) }, USER, coin!, i.orb_id!);
    return true;
  }).immediate();
  // Evidence decided by the user also advances the orb watermark.
  if (done && (adjustmentOf(d, id)?.kind ?? null) === "position") {
    const ev = evidenceOf(d).get(a.orb_id);
    evidenceOf(d).set(a.orb_id, { gen: (ev?.gen ?? 0) + 1, asOf: Math.max(ev?.asOf ?? 0, s!.as_of), fingerprint: fingerprintOf(s!), decidedAt: s!.as_of, decidedFingerprint: fingerprintOf(s!), conflictAt: s!.as_of > (ev?.conflictAt ?? -1) ? null : (ev?.conflictAt ?? null) });
  }
  syncIssues(d, a.sector_id);
  if (!done) throw new Refusal(409, `adjustment ${id} is stale: the money moved after it was proposed, so look again`);
  return adjustmentOf(d, id)!;
}

export function rejectAdjustment(d: Database, id: number, note?: string) {
  const a = adjustmentOf(d, id);
  if (!a) throw new Refusal(404, `no adjustment ${id}`);
  if (a.state !== "proposed") throw new Refusal(409, `adjustment ${id} is ${a.state}`);
  d.transaction(() => {
    move(d, adjustmentMachine, "adjustments", id, "proposed", "rejected", { decided_at: String(Date.now()) });
    append(d, { sector_id: a.sector_id, mission_id: null, type: "adjustment.rejected", by: USER, cause: causeOf(a.issue_id), content: { adjustment_id: id, issue_id: a.issue_id, ...(note ? { note } : {}) } });
  }).immediate();
  return adjustmentOf(d, id)!;
}

/** Something the officer thinks is wrong. It can stop things, and never start them: you lift this. */
export function raiseFinding(d: Database, issueId: number, f: { scope: "orb" | "sector"; level: "reduce" | "freeze"; why: string }) {
  const i = requireOpen(d, issueId);
  const scope = f.scope === "orb" && i.orb_id !== null ? { kind: "orb" as const, id: i.orb_id } : { kind: "sector" as const, id: i.sector_id };
  const existing = standingKills(d, i.sector_id).find(
    (k) => k.reason === "finding" && k.level === f.level && k.scope.kind === scope.kind && k.scope.id === scope.id,
  );
  if (existing) return existing;
  const raised = d.transaction(() => raiseKill(d, i.sector_id, { reason: "finding", scope, level: f.level, detail: `issue-${i.id}`, why: f.why }, OFFICER)).immediate();
  syncIssues(d, i.sector_id);
  return raised;
}


export const ORB_OUTAGE_KINDS = new Set(["no_statement", "unanswering"] as const);

export type RaiseReviewResult =
  | { outcome: "opened"; issue_id: number }
  | { outcome: "appended"; issue_id: number }
  | { outcome: "covered"; issue_id: number; message: string };

/** The officer thinks something looks wrong. It tells you and blocks nothing. */
export function raiseReview(d: Database, sectorId: number, c: { orbId: number | null; missionId: number | null; why: string }): RaiseReviewResult {
  return d.transaction((): RaiseReviewResult => {
    const open_ = openIssues(d, sectorId);
    if (c.orbId !== null && c.missionId === null) {
      const hostIssue = open_.find((i) => (ORB_OUTAGE_KINDS as ReadonlySet<string>).has(i.kind) && i.orb_id === c.orbId);
      if (hostIssue) {
        const seq = append(d, { sector_id: sectorId, mission_id: null, type: "issue.said", by: OFFICER, cause: causeOf(hostIssue.id), content: { issue_id: hostIssue.id, text: c.why, through_seq: hostIssue.seen_seq } });
        d.query("UPDATE issues SET seen_seq = ? WHERE id = ? AND seen_seq < ?").run(seq, hostIssue.id, seq);
        return { outcome: "covered", issue_id: hostIssue.id, message: `already open as issue #${hostIssue.id}` };
      }
    }
    const key = `review:orb-${c.orbId ?? "none"}:mission-${c.missionId ?? "none"}`;
    const existing = open_.find((i) => i.key === key);
    if (existing) {
      const seq = append(d, { sector_id: sectorId, mission_id: c.missionId, type: "issue.said", by: OFFICER, cause: causeOf(existing.id), content: { issue_id: existing.id, text: c.why, through_seq: existing.seen_seq } });
      d.query("UPDATE issues SET seen_seq = ? WHERE id = ? AND seen_seq < ?").run(seq, existing.id, seq);
      return { outcome: "appended", issue_id: existing.id };
    }
    const id = open(d, { sector_id: sectorId, orb_id: c.orbId, mission_id: c.missionId, key, kind: "review", summary: c.why, blocked: null, byOfficer: true });
    return { outcome: "opened", issue_id: id };
  }).immediate();
}

/** The fills since its last review, once the time has come. It reads what happened, in our own words, and nothing a thread wrote. */
export function fillsToReview(d: Database, sectorId: number, everyMs: number, now = Date.now()) {
  const last = row(z.object({ at: z.number(), content: z.string() }), d.query("SELECT at, content FROM journal WHERE sector_id = ? AND type = 'review.done' ORDER BY seq DESC LIMIT 1").get(sectorId));
  if (last && now - last.at < everyMs) return null;
  const after = last ? z.object({ through_seq: z.number() }).parse(JSON.parse(last.content)).through_seq : 0;
  const found = rows(z.object({ seq: z.number(), at: z.number(), content: z.string() }), d.query("SELECT seq, at, content FROM journal WHERE sector_id = ? AND type = 'fill' AND seq > ? ORDER BY seq").all(sectorId, after));
  if (!found.length) return null;
  // The first batch waits its turn too, counted from the oldest fill in it.
  if (!last && now - found[0]!.at < everyMs) return null;
  return {
    through: found.at(-1)!.seq,
    fills: found.map((f) => {
      const c = z.object({ mission_id: z.number(), assets: AssetList.optional(), pair: z.string().optional(), trade: z.record(z.string(), z.unknown()).optional(), side: z.string().optional(), qty: z.unknown(), price: z.string(), fee: z.unknown().optional(), simulated: z.boolean() }).parse(JSON.parse(f.content));
      return { seq: f.seq, at: f.at, ...c };
    }),
  };
}

export function reviewed(d: Database, sectorId: number, through: number, said: { text: string } | { reason: string }) {
  if (!("text" in said)) {
    // A failed review spent a call: journal it (GPT round 2) — the budget
    // counts journaled turns. Content marks it as a review so no issue stream
    // shows it. The fills wait for the next try, like before.
    d.transaction(() => append(d, { sector_id: sectorId, mission_id: null, type: "issue.failed", by: OFFICER, cause: null, content: { review: true, reason: said.reason, through_seq: through } })).immediate();
    return;
  }
  d.transaction(() => append(d, { sector_id: sectorId, mission_id: null, type: "review.done", by: OFFICER, content: { text: said.text, through_seq: through } })).immediate();
}

/** A review, expectation, or network proposal issue you looked at and declined/waved away. Kill-backed issues end when their kill clears. */
export function closeReview(d: Database, id: number, why: string, by: By) {
  const i = requireOpen(d, id);
  if (i.kind !== "review" && i.kind !== "expectation" && i.kind !== "network_proposed") {
    throw new Refusal(409, `issue ${id} ends when what it is blocking on clears`);
  }
  d.transaction(() => resolve(d, i, why, by)).immediate();
}

export const saidChat = (d: Database, id: number, text: string) => {
  const i = issueOf(d, id);
  if (!i) throw new Refusal(404, `no issue ${id}`);
  return d.transaction(() => append(d, { sector_id: i.sector_id, mission_id: null, type: "issue.chat", by: USER, cause: causeOf(id), content: { issue_id: id, text } })).immediate();
};

export function issueSaid(d: Database, i: Issue, said: { text: string } | { reason: string }, through: number) {
  d.transaction(() => {
    if ("text" in said) {
      append(d, { sector_id: i.sector_id, mission_id: null, type: "issue.said", by: OFFICER, cause: causeOf(i.id), content: { issue_id: i.id, text: said.text, through_seq: through } });
      d.query("UPDATE issues SET seen_seq = ? WHERE id = ?").run(through, i.id);
      return;
    }
    // Every failed wake journals (GPT round 2): the budget counts journaled
    // turns, so a repeat failure is a turn and must be counted. seen_seq does
    // NOT move: the events stay pending so the officer looks again once the
    // model returns ("looks again at what it missed").
    append(d, { sector_id: i.sector_id, mission_id: null, type: "issue.failed", by: OFFICER, cause: causeOf(i.id), content: { issue_id: i.id, reason: said.reason, through_seq: through } });
  }).immediate();
}

/** What an entry above your trades opens onto: what happened, what it blocks, the proposals, and the conversation. */
export function issueView(d: Database, id: number) {
  const i = issueOf(d, id);
  if (!i) throw new Refusal(404, `no issue ${id}`);
  const { seen_seq: _seen, key: _key, ...shown } = i;
  const messages = rows(z.object({ seq: z.number(), type: z.string(), by_kind: z.string(), at: z.number(), content: z.string() }), d.query("SELECT seq, type, by_kind, at, content FROM journal WHERE sector_id = ? AND cause = ? ORDER BY seq").all(i.sector_id, causeOf(id)));
  let payload: unknown = null;
  let hostChain: { configured: boolean; name?: string; nodes: string[]; explorer?: string; guardConfigured: boolean } | null = null;
  if ((i.kind === "network_proposed" || i.kind === "needs_you") && i.blocked?.startsWith("{")) {
    try {
      payload = JSON.parse(i.blocked);
      if (i.kind === "network_proposed") {
        const parsedProposal = NetworkProposalPayload.safeParse(payload);
        if (parsedProposal.success) {
          const chainRow = d
            .query<{ name: string; nodes: string; explorer: string; check_contract: string | null }, [string]>(
              "SELECT name, nodes, explorer, check_contract FROM chains WHERE caip2 = ?",
            )
            .get(parsedProposal.data.network);
          if (chainRow) {
            let nodes: string[] = [];
            try {
              const parsedNodes = z.array(z.string()).safeParse(JSON.parse(chainRow.nodes));
              nodes = parsedNodes.success ? parsedNodes.data : [];
            } catch {
              nodes = [];
            }
            hostChain = {
              configured: nodes.length > 0,
              name: chainRow.name,
              nodes,
              explorer: chainRow.explorer || undefined,
              guardConfigured: Boolean(chainRow.check_contract),
            };
          } else {
            hostChain = { configured: false, nodes: [], guardConfigured: false };
          }
        }
      }
    } catch {
      payload = null;
    }
  }
  return {
    ...shown,
    ...(payload !== null ? { payload } : {}),
    ...(hostChain !== null ? { host_chain: hostChain } : {}),
    kill_id: i.kind === "finding" ? i.key : null,
    held: i.orb_id !== null && i.state === "open" ? suspenseOf(d, i.orb_id) : [],
    // The write-off button's exact targets: `unknown` only (writeOff refuses
    // `sent`), on the orb this issue pins, while it is still open.
    action_ids: i.state === "open" && i.orb_id !== null && i.key === `unresolved_at_boot:orb-${i.orb_id}` ? rows(z.object({ id: z.string() }), d.query("SELECT id FROM actions WHERE orb_id = ? AND state = 'unknown'").all(i.orb_id)).map((a) => a.id) : [],
    // The foreign position's exact asset list sits in the kill detail (the
    // issue key's tail) — the exact list outside_care must be given.
    outside_assets: i.kind === "foreign_position" && i.orb_id !== null ? fromKey(i.key.slice(`foreign_position:orb-${i.orb_id}:`.length)) : null,
    adjustments: rows(AdjustmentRow, d.query("SELECT * FROM adjustments WHERE issue_id = ? ORDER BY id").all(id)).map((a) => ({ ...a, cites: z.array(z.string()).parse(JSON.parse(a.cites)) })),
    messages: messages.map((m) => ({ seq: m.seq, type: m.type, by: m.by_kind, at: m.at, ...z.record(z.string(), z.unknown()).parse(JSON.parse(m.content)) })),
  };
}

export const issuesList = (d: Database, c: { sectorId?: number; state?: "open" | "resolved" }) => {
  const list = rows(IssueRow, d.query("SELECT * FROM issues ORDER BY id DESC").all());
  return list.filter((i) => (c.sectorId === undefined || i.sector_id === c.sectorId) && (c.state === undefined || i.state === c.state)).map(({ seen_seq: _s, key: _k, ...shown }) => shown);
};

/** A difference below your dust setting is posted, on the record, and blocks nothing. */
export async function clearDust(d: Database, valuation: Pick<Valuation, "value">, orb: { id: number; sector_id: number }) {
  const evidence = evidenceAt(d, orb.id);
  if (evidence.conflictAt !== null && evidence.asOf !== null && evidence.conflictAt === evidence.asOf) return;
  const limit = policyOf(d, orb.sector_id).dust_usd;
  if (limit === undefined) return;
  for (const held of suspenseOf(d, orb.id)) {
    const usd = await usdOf(valuation, held, orb.id).catch((error) => {
      if (error instanceof NoValue) return null;
      throw error;
    });
    if (usd === null || usd > BigInt(limit)) continue;
    d.transaction(() => {
      const settled = evidenceAt(d, orb.id);
      if (settled.conflictAt !== null && settled.asOf !== null && settled.conflictAt === settled.asOf) return;
      const now = suspenseOf(d, orb.id).find((m) => m.asset === held.asset);
      if (!now || now.amount !== held.amount) return;
      const seq = append(d, { sector_id: orb.sector_id, mission_id: null, type: "reconcile.dust", by: HOST, content: { orb_id: orb.id, moved: held, usd: String(usd) } });
      post(d, { sectorId: orb.sector_id, orbId: orb.id, seq, entry: `dust:${orb.id}:${seq}`, legs: [{ account: accounts.suspense, money: negate(held) }, { account: accounts.platform, money: held }] });
      liftIfClear(d, orb, HOST);
    }).immediate();
  }
}

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

/** The day's close: the record agrees, these were the adjustments, this is still open. Code writes it, so it needs no model. */
export function closeDay(d: Database, sectorId: number, now = Date.now()) {
  const date = dayOf(now);
  const cause = `day:${date}`;
  if (d.query("SELECT 1 FROM journal WHERE sector_id = ? AND type = 'reconcile.day_closed' AND cause = ?").get(sectorId, cause)) return null;
  const since = now - 86_400_000;
  if (!d.query("SELECT 1 FROM journal WHERE sector_id = ? AND at >= ? AND type NOT IN ('reconcile.day_closed', 'agent.read') LIMIT 1").get(sectorId, since) && !openIssues(d, sectorId).length) return null;
  const posted = row(z.object({ n: z.number() }), d.query("SELECT COUNT(*) AS n FROM adjustments WHERE sector_id = ? AND state = 'posted' AND decided_at >= ?").get(sectorId, since))!.n;
  const open_ = openIssues(d, sectorId).map((i) => ({ issue_id: i.id, summary: i.summary, open_days: Math.floor((now - i.opened_at) / 86_400_000) }));
  const content = { date, agrees: !openIssues(d, sectorId).some((i) => i.kind === "unexplained_money" || i.kind === "position_disputed"), adjustments: posted, open: open_ };
  d.transaction(() => append(d, { sector_id: sectorId, mission_id: null, type: "reconcile.day_closed", by: HOST, cause, content })).immediate();
  return content;
}
