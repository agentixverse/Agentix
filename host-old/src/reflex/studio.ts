import type { Database } from "bun:sqlite";
import { z } from "zod";
import { canonicalHash, MoneyWire, move, row, rows } from "@agentix/kernel";
import { testMachine, type TestState } from "../lifecycle/machines";
import type { Sandboxes } from "../sandbox/sandboxes";
import { isSimulated, supportsFork } from "../threads/manifest";
import { Instrument } from "../threads/market";
import { byHash, installedRelease } from "../threads/releases";
import { Refusal } from "../tradespace/errors";
import { bindOrbs, orbIdsOfFile } from "../composer/orb-ref";
import { testSystem } from "../composer/system";
import { OrbPolicy, SectorPolicy, tradespacePolicy } from "../trading/door";
import type { Rules } from "../trading/engine";
import { baseAmountOf, baseOf, checkTestable, declaresOrder, MODES, readTrade, type ReadTrade, TradeJson, TradeRefused } from "../modes";
import { atRisk } from "../trading/instruments";
import { priceRelease } from "../trading/valuation";
import { COSTS, type Batch, type BatchEvent, type CostName, type Costs } from "./replay";
import { closedBy, intervalMs, readBars } from "./bars";
import type { Values } from "./reflex";
import { fileOfVersion, installedThreads, openDefaultsOfFile, openValuesOfFile } from "./commands";
import { deploymentProgram, materializeOpen } from "../composer/store";
import { CheckAnswer, composerCheck, type Threshold } from "../composer/wasm";
import { surfaceOf } from "../composer/surface";
import type { Bar } from "./bars";
import { DATA_WINDOW_MS, readData, type World } from "./needs";
import { AssetList, assetsKey, assetsPath, assetsSubject, assetsText, sameAssets } from "../modes/assets";
import { marketThread, resolveRoomPattern, tradeConnectionsOf } from "./lanes";

import { TOOL_ASK_CAUSE } from "../composer/recorded-tool";

export { COSTS };
export type CostSettings = Partial<Record<CostName, number | number[]>>;
const FIXED_DEFAULTS: Costs = { fee_bps: 10, slippage_bps: 5, delay_ms: 0, volume_share_bps: 10_000 };
const MOST_RUNS = 256;
// How many of your own fills make a measure, rather than an anecdote.
export const FILLS_TO_MEASURE = 30;
const GAPS = [
  "Fills happen at a bar's open, plus slippage. A live fill may be later or partial.",
  "The venue never rejects, loses a reply or goes down.",
  "No manager runs, and the scout only as far as its recorded answers go.",
  "Reads and evaluations take no time.",
  "Its rules are today's, and whether its market was closed back then isn't known.",
];

/** Which data roles a cel fragment reads: `data("role", "field")` (reflex strategies' only way in). */
const dataReadOf = (code: string) => [...code.matchAll(/data\(\s*"([^"]+)"/g)].map((m) => m[1]!);
const HOST_TIMEOUT_MS = 3_600_000;

export type TestSetup = {
  thread: string;
  release_hash: string;
  /** What each entry opens: its mode's JSON, as a deployment's trade. */
  trade: TradeJson;
  interval: string;
  from: number;
  to: number;
  costs?: CostSettings;
  fee_in?: "received" | "quote";
  /** Numbers you give. An orb you name gives them too, read and never touched. */
  starting?: MoneyWire[];
  orb_id?: number;
  /** Replays the scout's recorded answers over the bars where it ran. */
  deployment_id?: number;
  /** Disarms every block that asks the scout as `pass` instead (build plan 8.2b). */
  scout_pass?: boolean;
  /** One value of each name, over the template's own. */
  values?: Values;
  /** Each name's range: the test runs once per combination, and ranks them. */
  sweep?: Record<string, number[]>;
};

const asList = (v: number | number[] | undefined) => (v === undefined ? [undefined] : Array.isArray(v) ? v : [v]);
function costCombinations(set: CostSettings): Partial<Costs>[] {
  return COSTS.reduce<Partial<Costs>[]>((all, name) => all.flatMap((c) => asList(set[name]).map((v) => (v === undefined ? c : { ...c, [name]: v }))), [{}]);
}
/** Every combination of a sweep's values, over the values it starts from. */
export function sweepCombinations(base: Values, sweep: Record<string, number[]> = {}): Values[] {
  const names = Object.keys(sweep);
  if (!names.length) return [];
  return names.reduce<Values[]>((all, name) => all.flatMap((v) => sweep[name]!.map((x) => ({ ...v, [name]: x }))), [base]);
}

/** Parses a stored test setup; a record with no trade is refused by name. */
export function readSetup(raw: string): TestSetup {
  const s = JSON.parse(raw) as TestSetup;
  if (!s.trade) throw new Error("this test record has no trade: it is from before modes");
  return s;
}


/**
 * What a test opens: a trade read through its mode, or a 400 saying why it isn't one. One its mode
 * can't open with is refused by the test's own door, in its report, as live refuses it.
 */
function testTrade(raw: unknown): ReadTrade {
  try {
    const t = readTrade(raw);
    // proves: a test of a mode with test: null is refused here, by name, before it is stored
    checkTestable(t.mode);
    return t;
  } catch (error) {
    if (error instanceof TradeRefused) throw new Refusal(400, error.message);
    throw error;
  }
}

export function createTest(
  db: Database,
  c: { command_id: string; version_id: number; thread: string; trade: TradeJson; interval: string; from: number; to: number; costs?: CostSettings; fee_in?: "received" | "quote"; starting?: MoneyWire[]; orb_id?: number; deployment_id?: number; scout_pass?: boolean; values?: Values; sweep?: Record<string, number[]> }
) {
  const { command_id, version_id, ...rest } = c;
  const hash = canonicalHash(c);
  const seen = db.query("SELECT id, command_hash FROM tests WHERE command_id = ?").get(command_id) as { id: number; command_hash: string } | null;
  if (seen) {
    if (seen.command_hash !== hash) throw new Refusal(409, `command ${command_id} already made a different test`);
    return { created: false, id: seen.id };
  }
  if (!db.query("SELECT 1 FROM template_versions WHERE id = ?").get(version_id)) throw new Refusal(404, `no template version ${version_id}`);
  const release = marketThread(db, c.thread);
  if (!release) throw new Refusal(400, `no installed thread called ${c.thread}`);
  if (!isSimulated(release.manifest) && !supportsFork(release.manifest)) {
    throw new Refusal(400, `${c.thread} does not support fork mode, so it cannot run in a backtest`);
  }
  // Bars at an interval the thread doesn't serve have no past, and a test with no past is refused, by name
  // (concepts/strategies.mdx, a test's table): quietly running on nothing is how a test flatters you.
  const intervals = release.manifest.capabilities.market_data?.intervals ?? [];
  if (!intervals.includes(c.interval)) throw new Refusal(400, `${c.thread} serves no ${c.interval} bars${intervals.length ? `; it serves ${intervals.join(", ")}` : ""}, so a test has no past to replay`);
  if (c.to <= c.from) throw new Refusal(400, "to must be after from");
  testTrade(c.trade);
  // A test replays bars that closed. Past now, there are none a real venue could have sent.
  if (c.to > Date.now()) throw new Refusal(400, "to is in the future, and a test only runs over bars that have closed");
  const runs = costCombinations(c.costs ?? {}).length + sweepCombinations({}, c.sweep).length;
  if (runs > MOST_RUNS) throw new Refusal(400, `these ranges make more than ${MOST_RUNS} runs`);
  const setup: TestSetup = { ...rest, release_hash: release.hash };
  const made = db
    .query("INSERT INTO tests (version_id, setup, state, command_id, command_hash, created_at) VALUES (?, ?, 'queued', ?, ?, ?) RETURNING id")
    .get(version_id, JSON.stringify(setup), command_id, hash, Date.now()) as { id: number };
  return { created: true, id: made.id };
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
};

/**
 * Slippage and delay from your own live entries on this thread and list, each against the bar it was
 * placed at. Simulated fills never count: they would measure the simulator
 * (docs/reference/threads/paper-venue.mdx#what-it-cant-show). Null until there are enough to mean something.
 */
export function measuredCosts(db: Database, thread: string, assets: AssetList): { slippage_bps: number; delay_ms: number; fills: number } | null {
  const want = assetsKey(assets);
  const found = rows(
    z.object({ price: z.string(), fill: z.string(), trade: z.string().nullable(), at: z.number(), signal: z.string(), interval: z.string() }),
    db
      .query(
        `SELECT json_extract(f.content, '$.price') AS price, f.content AS fill, a.trade AS trade, f.at, s.content AS signal, d.interval
         FROM journal f
         JOIN actions a ON a.id = f.cause AND a.trade_id = a.id
         JOIN missions m ON m.id = a.mission_id
         JOIN threads t ON t.name = ? AND EXISTS (SELECT 1 FROM actions x WHERE x.mission_id = m.id AND x.thread_id = t.id AND x.trade IS NOT NULL AND x.state != 'failed')
         JOIN sectors x ON x.id = m.sector_id AND x.mode = 'live'
         JOIN deployments d ON d.id = m.deployment_id
         JOIN journal s ON s.type = 'signal' AND s.cause = m.command_id
         WHERE f.type = 'fill' AND json_extract(f.content, '$.simulated') = 0`
      )
      .all(thread)
  );
  const measured = found.flatMap((f) => {
    const fill = JSON.parse(f.fill) as { assets?: AssetList; trade?: unknown; side?: string };
    const fillAssets = fill.assets ?? (f.trade ? Object.values(JSON.parse(f.trade) as Record<string, { assets?: AssetList }>)[0]?.assets ?? null : null);
    if (!fillAssets || assetsKey(fillAssets) !== want) return [];
    const signal = z.object({ bar_t: z.number(), close: z.number().optional() }).parse(JSON.parse(f.signal));
    if (!signal.close) return [];
    const moved = ((Number(f.price) - signal.close) / signal.close) * 10_000;
    // A worse price is a higher one for a trade that meets the ask. Fills before M2b say `side`.
    // A worse price is a higher one for a trade that meets the ask. Fills before M2b name no trade: they were entries, and an entry meets the ask.
    const paysUp = fill.trade ? readTrade(fill.trade).mode.meets(readTrade(fill.trade).ticket) === "ask" : true;
    return [{ slippage: paysUp ? moved : -moved, delay: f.at - (signal.bar_t + intervalMs(f.interval)) }];
  });
  if (measured.length < FILLS_TO_MEASURE) return null;
  return { slippage_bps: Math.max(0, Math.round(median(measured.map((m) => m.slippage)))), delay_ms: Math.max(0, median(measured.map((m) => m.delay))), fills: measured.length };
}

 /** The journal rows a deployment's replay needs (plan 6.10a Q1): its own missions' starts, tool answers and scout answers in range. A sector holds many deployments, so these are scoped by the deployment's missions, never the sector. */
export function journalForDeployment(db: Database, deploymentId: number, from: number, to: number) {
  const scoped = "mission_id IN (SELECT id FROM missions WHERE deployment_id = ?)";
  const missions = rows(z.object({ mission_id: z.number(), at: z.number() }), db.query(`SELECT mission_id, at FROM journal WHERE type = 'mission.started' AND mission_id IS NOT NULL AND ${scoped} AND at >= ? AND at < ?`).all(deploymentId, from, to)).map((r) => ({ at: r.at, mission: r.mission_id }));
  const toolAnswered: Batch["toolAnswered"] = {};
  for (const r of rows(z.object({ cause: z.string(), at: z.number(), content: z.string() }), db.query(`SELECT cause, at, content FROM journal WHERE type = 'tool.answered' AND mission_id IS NOT NULL AND ${scoped} AND at >= ? AND at < ? AND cause IS NOT NULL AND substr(cause, 1, ?) != ?`).all(deploymentId, from, to, TOOL_ASK_CAUSE.length, TOOL_ASK_CAUSE))) {
    const body = JSON.parse(r.content) as { connection?: string; tool?: string; answer?: unknown };
    toolAnswered[r.cause] = { cause: r.cause, at: r.at, connection: body.connection ?? "", tool: body.tool ?? "", answer: body.answer };
  }
  const recordedTools = rows(z.object({
    cause: z.string(), mission_id: z.number(), at: z.number(), visible_at: z.number(), seq: z.number(), content: z.string(),
  }), db.query(`
    SELECT j.cause, j.mission_id, j.at, j.visible_at, j.seq, j.content
    FROM journal j
    JOIN missions m ON m.id = j.mission_id AND m.sector_id = j.sector_id AND m.deployment_id = j.deployment_id
    JOIN deployments d ON d.id = j.deployment_id AND d.sector_id = j.sector_id
    WHERE j.type = 'tool.answered' AND j.by_kind = 'composer' AND d.id = ?
      AND j.visible_at >= ? AND j.visible_at < ? AND substr(j.cause, 1, ?) = ?
    ORDER BY j.visible_at, j.seq
  `).all(deploymentId, from, to, TOOL_ASK_CAUSE.length, TOOL_ASK_CAUSE));
  const scoutAnswered: Batch["scoutAnswered"] = {};
  for (const r of rows(z.object({ cause: z.string(), at: z.number(), visible_at: z.number(), seq: z.number(), content: z.string(), mission_id: z.number() }), db.query(`SELECT cause, at, visible_at, seq, content, mission_id FROM journal WHERE type = 'scout.answered' AND mission_id IS NOT NULL AND ${scoped} AND visible_at >= ? AND visible_at < ? ORDER BY seq`).all(deploymentId, from, to))) {
    const body = JSON.parse(r.content) as { tool?: string | null; input?: unknown };
    (scoutAnswered[r.cause] ??= []).push({ cause: r.cause, at: r.at, visible_at: r.visible_at, seq: r.seq, tool: body.tool ?? null, input: body.input, mission: r.mission_id });
  }
  return { missions, toolAnswered, scoutAnswered, recordedTools };
}
const StudioV2File = z.looseObject({
  uses: z
    .record(
      z.string(),
      z.looseObject({
        orb: z.string().optional(),
        thread: z.string().optional(),
        in_test: z.enum(["pass", "block", "skip"]).optional(),
      }),
    )
    .optional(),
  rooms: z
    .record(
      z.string(),
      z.looseObject({
        from: z.string(),
        room: z.string(),
        last: z.number().optional(),
        in_test: z.enum(["pass", "block"]).optional(),
      }),
    )
    .optional(),
  tree: z.unknown().optional(),
});

/** Rooms from history, in visible_at order, plus the clock and the mission connection.
 * A room with no events and no `in_test` refuses by name. */
export function batchEvents(input: {
  file: string; interval: string; from: number; to: number; ms: number;
  bars: readonly Bar[]; others: Record<string, { ms: number; bars: readonly Bar[] }>;
  extraBars?: Record<string, { ms: number; bars: readonly Bar[] }>;
  data: Record<string, readonly { visible_at: number; fields: Record<string, number> }[]>;
  thread: string; assets: AssetList;
  missions: readonly { at: number; mission: number }[];
}): BatchEvent[] {
  const parsed = StudioV2File.parse(JSON.parse(input.file));
  const uses = parsed.uses ?? {};
  const rooms = parsed.rooms ?? {};
  const barItem = (b: Bar) => ({ time: b[0], open: b[1], high: b[2], low: b[3], close: b[4], volume: b[5] });
  const lastOf = new Map<string, number>();
  const barHistory = new Map<string, { ms: number; bars: readonly Bar[] }>();
  const dataHistory = new Map<string, readonly { visible_at: number; fields: Record<string, number> }[]>();

  for (const r of Object.values(rooms)) {
    const full = resolveRoomPattern(r.room, r.from, uses).replaceAll("{assets}", assetsSubject(input.assets));
    lastOf.set(full, r.last ?? 1);
  }
  const barEntries: [string, { ms: number; bars: readonly Bar[] }][] = [[input.interval, { ms: input.ms, bars: input.bars }], ...Object.entries(input.others)];
  for (const [iv, history] of barEntries) {
    const roomName = `market.${input.thread}.${assetsSubject(input.assets)}.bar.${iv}`;
    barHistory.set(roomName, history);
    if (!lastOf.has(roomName)) lastOf.set(roomName, 1);
  }
  for (const [roomName, history] of Object.entries(input.extraBars ?? {})) {
    if (!barHistory.has(roomName)) {
      barHistory.set(roomName, history);
      if (!lastOf.has(roomName)) lastOf.set(roomName, 1);
    }
  }
  for (const [role, items] of Object.entries(input.data)) {
    const r = rooms[role] ?? rooms[`data_${role}`];
    if (r) dataHistory.set(resolveRoomPattern(r.room, r.from, uses), items);
  }
  const events: BatchEvent[] = [];
  for (const [room, history] of barHistory) {
    const last = lastOf.get(room) ?? 1;
    const window: { time: number; open: number; high: number; low: number; close: number; volume: number | null }[] = [];
    for (const b of history.bars) {
      window.unshift(barItem(b));
      if (window.length > last) window.pop();
      events.push({ kind: "data", id: "", room, time: b[0] + history.ms, visible_at: b[0] + history.ms, body: window.slice() });
    }
  }
  for (const [room, items] of dataHistory) {
    const last = lastOf.get(room) ?? 1;
    const window: Record<string, number>[] = [];
    for (const item of items) {
      window.unshift({ ...item.fields });
      if (window.length > last) window.pop();
      events.push({ kind: "data", id: "", room, time: item.visible_at, visible_at: item.visible_at, body: window.slice() });
    }
  }
  for (let t = input.from; t < input.to; t += input.ms) events.push({ kind: "clock", id: "", room: `clock.${input.interval}`, time: t, visible_at: t });
  for (const m of input.missions) events.push({ kind: "connection", id: "", connection: "mission", time: m.at, visible_at: m.at, body: { mission: m.mission } });
  const hasEvent = (room: string) => events.some((e) => "room" in e && e.room === room.replaceAll("{assets}", assetsSubject(input.assets)));
  for (const [role, r] of Object.entries(rooms)) {
    const full = resolveRoomPattern(r.room, r.from, uses);
    if (!(full.startsWith("market.") || full.startsWith("data."))) continue;
    if (r.in_test) continue;
    if (!hasEvent(full)) throw new Refusal(400, `the ${role} room has no past to replay`);
  }
  events.sort((a, b) => a.visible_at - b.visible_at || ("room" in a && "room" in b ? a.room.localeCompare(b.room) : a.kind.localeCompare(b.kind)));
  for (let i = 0; i < events.length; i++) events[i]!.id = `e${i}`;
  return events;
}

function collectCels(value: unknown, out: string[]): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) collectCels(item, out);
    return;
  }
  for (const [k, v] of Object.entries(value)) {
    if (k === "cel" && typeof v === "string") out.push(v);
    else collectCels(v, out);
  }
}

function walkCallNodes(node: unknown, visit: (block: Record<string, unknown>) => void): void {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkCallNodes(item, visit);
    return;
  }
  const obj = z.record(z.string(), z.unknown()).safeParse(node);
  if (!obj.success) return;
  if (obj.data.kind === "call") visit(obj.data);
  if (obj.data.children) walkCallNodes(obj.data.children, visit);
  if (obj.data.then) walkCallNodes(obj.data.then, visit);
  if (obj.data.else) walkCallNodes(obj.data.else, visit);
}

/** Exact unsupplied rooms/uses for an `agentix: 2` test:
 * refuses any unsupplied room with no `in_test`, and any `<orb>.trade` call reading an unsupplied room. */
export function unsuppliedConnectionsFromRooms(file: string, suppliedRooms: ReadonlySet<string>, assets: AssetList): string[] {
  const parsed = StudioV2File.parse(JSON.parse(file));
  const uses = parsed.uses ?? {};
  const rooms = parsed.rooms ?? {};
  const unsupplied: string[] = [];
  for (const [role, r] of Object.entries(rooms)) {
    const full = resolveRoomPattern(r.room, r.from, uses);
    if (!(full.startsWith("market.") || full.startsWith("data."))) continue;
    const resolved = full.replaceAll("{assets}", assetsSubject(assets));
    if (suppliedRooms.has(resolved)) continue;
    if (r.in_test !== "pass" && r.in_test !== "block") {
      throw new Refusal(400, `the ${role} room has no past to replay and does not declare in_test`);
    }
    unsupplied.push(role);
  }
  if (unsupplied.length > 0 && parsed.tree) {
    const unsuppliedPatterns = unsupplied.map((name) => ({
      name,
      re: new RegExp(`(?<![A-Za-z0-9_$.])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_$])`),
    }));
    walkCallNodes(parsed.tree, (block) => {
      const tool = typeof block.tool === "string" ? block.tool : "";
      if (!tool.endsWith(".trade") && !tool.endsWith(".close")) return;
      const cels: string[] = [];
      collectCels(block.input, cels);
      for (const { name, re } of unsuppliedPatterns) {
        if (cels.some((cel) => re.test(cel))) {
          const title = typeof block.title === "string" ? block.title : typeof block.id === "string" ? block.id : "call";
          throw new Refusal(400, `order call "${title}" reads unsupplied room ${name}, which cannot be disarmed in a test`);
        }
      }
    });
  }
  return unsupplied.sort();
}

export function unsuppliedConnections(file: string, events: readonly BatchEvent[], assets: AssetList): string[] {
  const suppliedRooms = new Set<string>();
  for (const e of events) {
    if ("room" in e) suppliedRooms.add(e.room);
  }
  return unsuppliedConnectionsFromRooms(file, suppliedRooms, assets);
}
/** Everything a test can read, read here, so its replay runs without a database or a sandbox.
 * Touching nothing it reads from. */
export async function prepareBatch(db: Database, sandboxes: Pick<Sandboxes, "ask" | "instrument" | "statementOf">, setup: TestSetup, cancelled?: () => boolean, versionId?: number): Promise<Batch> {
  const manifest = byHash(db, setup.release_hash)?.manifest;
  if (!manifest) throw new Error(`no release ${setup.release_hash}`);
  const opens = readTrade(setup.trade);
  const openErr = opens.mode.openProblem(opens.ticket);
  if (openErr) throw new Error(openErr);
  // proves: a test of a mode with test: null is refused here, by name, before the replay runs
  checkTestable(opens.mode);
  const assets = opens.ticket.assets;
  const scope = { release_hash: setup.release_hash, thread: manifest.name, orb_id: 0, sector_id: 0 };
  const askThread = (tool: string, input: unknown) => {
    if (cancelled?.()) throw new Refusal(409, "the test was cancelled during preparation");
    return sandboxes.ask(scope, tool, input);
  };

  // The rules a venue would hold it to. A thread with none can't be tested as a venue.
  if (!manifest.capabilities.instruments) throw new Error(`${setup.thread} declares no instruments, so there are no rules to test against`);
  const answered = Instrument.nullable().parse(await sandboxes.instrument(scope, assets));
  if (cancelled?.()) throw new Refusal(409, "the test was cancelled during preparation");
  if (!answered) throw new Error(`${setup.thread} has no ${assetsText(assets)}`);
  const trade = manifest.capabilities.trade ?? null;
  const orderTypes: Record<string, readonly string[]> = {};
  for (const [m, spec] of Object.entries(trade ?? {})) {
    if (spec?.order_types) orderTypes[m] = spec.order_types;
  }
  const allowed = { modes: Object.keys(trade ?? {}), stop: !!trade && declaresOrder(trade, "stop_loss"), oco: !!trade && declaresOrder(trade, "oco"), orderTypes, kinds: manifest.capabilities.instruments.kinds };

  // What your orb says, read and never touched.
  const rules: Rules = { orb: {}, sector: {} };
  let thresholds: Threshold[] = [];
  let starting = setup.starting ?? null;
  let accountFee: { value: number; from: string } | null = null;
  let feeIn = setup.fee_in ?? null;
  const gaps: string[] = [];
  let orbMode: string | undefined;
  if (setup.orb_id !== undefined) {
    const orb = row(z.object({ policy: z.string(), sector_policy: z.string(), mode: z.string() }), db.query("SELECT o.policy, s.policy AS sector_policy, s.mode FROM orbs o JOIN sectors s ON s.id = o.sector_id WHERE o.id = ?").get(setup.orb_id));
    if (!orb) throw new Refusal(404, `no orb ${setup.orb_id}`);
    rules.orb = OrbPolicy.parse(JSON.parse(orb.policy));
    orbMode = orb.mode;
    const sector = SectorPolicy.parse(JSON.parse(orb.sector_policy));
    rules.sector = { ...(sector.modes !== undefined ? { modes: sector.modes } : {}), ...(sector.max_open_missions !== undefined ? { max_open_missions: sector.max_open_missions } : {}), ...(sector.reserve_floor_usd !== undefined ? { reserve_floor_usd: sector.reserve_floor_usd } : {}) };
    thresholds = sector.thresholds ?? [];
    const statement = await sandboxes.statementOf(setup.orb_id, null);
    starting ??= statement.balances;
    if (statement.fees?.taker_bps !== undefined) accountFee = { value: statement.fees.taker_bps, from: orb.mode === "paper" ? "this paper orb's setting" : "your account" };
    feeIn ??= statement.fees?.fee_in ?? null;
  } else {
    // With no orb, any mode may open and nothing is limited.
    rules.sector = {};
    gaps.push("No orb was named, so your policy and your sector's thresholds weren't applied.");
  }
  const tradespace = tradespacePolicy(db);
  // A paper sector's trades don't run against the tradespace limit (live only). The tradespace's own thresholds read the test's own trades the same way, first, then the sector's (docs/reference/laws/policy.mdx, rule 1).
  if (tradespace.max_at_risk_usd && orbMode === "live") rules.tradespace = { max_at_risk_usd: tradespace.max_at_risk_usd };
  if (orbMode === "live") thresholds = [...tradespace.thresholds, ...thresholds];
  if (thresholds.length) gaps.push("Thresholds read this test's own trades, from nothing, and not the rest of your sector.");

  const recorded = new Map<number, boolean>();
  if (setup.deployment_id !== undefined) {
    const said = rows(z.object({ cause: z.string(), go: z.number() }), db.query("SELECT cause, json_extract(content, '$.go') AS go FROM journal WHERE type = 'scout.decided' AND cause LIKE ?").all(`signal:${setup.deployment_id}:${assetsSubject(assets)}:%`));
    for (const r of said) recorded.set(Number(r.cause.split(":").at(-1)), r.go === 1);
  }

  // A template version that is a strategy file (10.1e) runs as written: its own `open` values, each given or
  // its file's own default, and nothing converted. A deployment's stored program still wins over it.
  const program = setup.deployment_id !== undefined ? deploymentProgram(db, setup.deployment_id, versionId) : null;
  // A version names its orbs by id; the test reads it bound to their threads, as everything that runs it does
  // (composer/orb-ref.ts), and keeps the ids for `sys.orbs`.
  const writtenFile = program === null && versionId !== undefined ? fileOfVersion(db, versionId) : null;
  const versionFile = writtenFile === null ? null : bindOrbs(db, writtenFile).file;
  const orbIds = writtenFile === null ? {} : orbIdsOfFile(writtenFile);

  // The values it runs under. The program that runs them is the composer file; the old blocks
  // and their cel-checked reads are no longer its reads.
  let values: Values;
  if (versionFile !== null) {
    // A file names its venue and pair, and a test runs it as written (10.1e: nothing converts it to the test's
    // trade). A test asking for another thread or pair is refused by name, never re-pointed.
    const trades = Object.values(tradeConnectionsOf(versionFile));
    const matchesVenue = (tradeName: string) =>
      tradeName === setup.thread ||
      tradeName === manifest.name ||
      marketThread(db, tradeName)?.hash === setup.release_hash;
    const same = (c: (typeof trades)[number]) => matchesVenue(c.trade) && AssetList.safeParse(c.assets).success && sameAssets(AssetList.parse(c.assets), assets);
    if (trades.length && !trades.some(same)) throw new Refusal(400, `this strategy trades ${trades.map((c) => `${AssetList.safeParse(c.assets).success ? assetsText(AssetList.parse(c.assets)) : "nothing named"} on ${c.trade}`).join(", ")}, not ${assetsText(assets)} on ${setup.thread}`);
    const open = openValuesOfFile(versionFile).map((o) => o.name);
    for (const name of [...Object.keys(setup.values ?? {}), ...Object.keys(setup.sweep ?? {})]) if (!open.includes(name)) throw new Refusal(400, `this strategy has no open value called ${name}`);
    values = { ...openDefaultsOfFile(versionFile), ...setup.values };
    const missing = open.filter((name) => values[name] === undefined);
    if (missing.length) throw new Refusal(400, `the strategy has no default for ${missing.join(", ")}, so give ${missing.length > 1 ? "them" : "it"}`);
  } else {
    values = { ...setup.values };
  }
  const combos = sweepCombinations(values, setup.sweep);

  // The program, and the check on it: a deployment's stored file, else the version's file.
  // A version's file names its orbs by id; the test runs it bound to their threads (composer/orb-ref.ts).
  const file = program?.file ?? (versionFile !== null ? bindOrbs(db, materializeOpen(versionFile, values)).file : null);
  if (file === null) throw new Refusal(400, "this template version is from the old engine: save it again as a strategy file");
  // The test's own thread at the release it is pinned to, beside every other installed thread: the file is checked
  // against what the orb would run it on, never the newest release under that name.
  const surface = program?.surface ?? surfaceOf([manifest, ...installedThreads(db).map((r) => r.manifest).filter((m) => m.name !== manifest.name)]).surface;
  {
    // A test must not fail mid-replay for a file the composer's own check would have refused synchronously.
    const parsed = JSON.parse(file) as { tree?: unknown };
    if (!parsed.tree) throw new Refusal(400, "the converted strategy file is empty");
    const answer = CheckAnswer.parse(composerCheck(file, surface));
    if (answer.passed !== true) throw new Refusal(400, answer.refusals?.[0]?.reason ?? "the strategy file failed its check");
  }

  // Which rooms the `agentix: 2` file reads, from its `rooms` + `uses`: the intervals (with how far back) and data topics.
  const parsedFile = StudioV2File.parse(JSON.parse(file));
  const fileUses = parsedFile.uses ?? {};
  const fileRooms = parsedFile.rooms ?? {};
  const barIv = new Map<string, number>();
  const extraBarSpecs: { room: string; thread: string; iv: string; last: number }[] = [];
  const subj = assetsSubject(assets);
  for (const r of Object.values(fileRooms)) {
    const full = resolveRoomPattern(r.room, r.from, fileUses);
    const barMatch = /^market\.([^.]+)\.(.+)\.bar\.([^.]+)$/.exec(full);
    if (!barMatch) continue;
    const [, roomThread, , iv] = barMatch;
    if (!roomThread || !iv) continue;
    const isPrimary =
      roomThread === setup.thread ||
      roomThread === manifest.name ||
      marketThread(db, roomThread)?.hash === setup.release_hash;
    if (isPrimary) {
      barIv.set(iv, Math.max(barIv.get(iv) ?? 0, r.last ?? 1));
      if (roomThread !== setup.thread) {
        extraBarSpecs.push({ room: full.replaceAll("{assets}", subj), thread: roomThread, iv, last: r.last ?? 1 });
      }
    } else {
      extraBarSpecs.push({ room: full.replaceAll("{assets}", subj), thread: roomThread, iv, last: r.last ?? 1 });
    }
  }

  // What it needs, against what a test can give: each connection's `in_test` from the file.
  const dataThreads = installedThreads(db);
  const world: World = { market: manifest, trade, dataThreads: dataThreads.map((r) => r.manifest) };
  const native = inTestOfFile(file, world);
  const disarmed = native.disarmed;

  const ms = intervalMs(setup.interval);

  // A stop and a take profit in one bar settle from smaller bars (9.4b): fetch the served
  // intervals below the run's own, if the venue serves them and has their past.
  if (competingExits(file)) {
    for (const iv of manifest.capabilities.market_data?.intervals ?? []) {
      const ivMs = intervalMs(iv);
      if (ivMs >= 60_000 && ivMs < ms) barIv.set(iv, barIv.get(iv) ?? 1);
    }
  }
  // The warm-up comes first, so a block sees a window of the same length from its first step.
  // Skip main-thread canonicalHash here (build plan 10.1d, F22 / D1): the replay worker hashes off the main thread.
  const warmUp = barIv.has(setup.interval) ? barIv.get(setup.interval)! : 1;
  const read = await readBars(askThread, manifest.name, assets, setup.interval, setup.from - (warmUp - 1) * ms, setup.to, { skipFingerprint: true });
  const bars = closedBy(read.bars, setup.interval, setup.to + ms);
  const first = bars.findIndex((b) => b[0] >= setup.from);
  if (first < 0) throw new Error("the thread has no bars in that range");

  const others: Batch["others"] = {};
  for (const [iv, n] of barIv) {
    if (iv === setup.interval) continue;
    const ivMs = intervalMs(iv);
    // A smaller series read only for a tie may not be served by this thread. Its absence is graceful:
    // the replay guesses (it says so in fidelity_gaps) and carries on.
    let other;
    try { other = await readBars(askThread, manifest.name, assets, iv, setup.from - (n - 1) * ivMs, setup.to, { skipFingerprint: true }); }
    catch { continue; }
    others[iv] = { ms: ivMs, bars: other.bars };
  }
  const extraBars: Record<string, { ms: number; bars: readonly Bar[] }> = {};
  for (const spec of extraBarSpecs) {
    if (extraBars[spec.room]) continue;
    const resolved = marketThread(db, spec.thread);
    if (!resolved) continue;
    if (resolved.hash === setup.release_hash) {
      const reused = spec.iv === setup.interval ? { ms, bars } : others[spec.iv];
      if (reused && reused.bars.length > 0) extraBars[spec.room] = reused;
      continue;
    }
    const served = resolved.manifest.capabilities.market_data?.intervals ?? [];
    if (!served.includes(spec.iv)) continue;
    const ivMs = intervalMs(spec.iv);
    try {
      const otherRead = await readBars(
        (tool, input) => sandboxes.ask({ release_hash: resolved.hash, thread: resolved.manifest.name, orb_id: 0, sector_id: 0 }, tool, input),
        resolved.manifest.name,
        assets,
        spec.iv,
        setup.from - (spec.last - 1) * ivMs,
        setup.to,
        { skipFingerprint: true },
      );
      const closed = closedBy(otherRead.bars, spec.iv, setup.to + ivMs);
      if (closed.length > 0) extraBars[spec.room] = { ms: ivMs, bars: closed };
    } catch {
      // Missing secondary thread bars fall through to unsupplied handling.
    }
  }
  const data: Batch["data"] = {};
  const dataTopics: Record<string, string> = {};
  // A file's data connections with a past, each by its own name (batchEvents finds its room by that name).
  for (const { name, thread, topic } of native.data) {
    const source = dataThreads.find((t) => t.manifest.name === thread && t.manifest.capabilities.data?.topics.some((x) => x.name === topic));
    if (!source) continue;
    const days = source.manifest.capabilities.data!.topics.find((x) => x.name === topic)!.history_days;
    if (setup.from - DATA_WINDOW_MS < Date.now() - days * 86_400_000) gaps.push(`${source.manifest.name} keeps ${topic} for ${days} days, so the start of this test has none.`);
    const items = await readData((tool, input) => sandboxes.ask({ release_hash: source.hash, thread: source.manifest.name, orb_id: 0, sector_id: 0 }, tool, input), topic, setup.from - DATA_WINDOW_MS, setup.to);
    data[name] = items;
    dataTopics[name] = topic;
  }

  // A limit in USD, priced from your source's history at each bar, as the door would price it then.
  const isUsd = (l?: { asset: string }) => l?.asset === "fiat:usd";
  const hasUsdLimit = isUsd(rules.orb.max_per_trade) || isUsd(rules.orb.max_position) || isUsd(rules.sector.reserve_floor_usd) || isUsd(rules.tradespace?.max_at_risk_usd);
  let usd: Batch["usd"] = null;
  if (hasUsdLimit) {
    // A spend the desk never fit has no base coin to price the limit with, so it is named here, before the USD read's catch can mistake it for a missing price source.
    const mv = opens.mode.moves(opens.ticket);
    if (mv.kind === "spend" && !mv.base) throw new Error("the trade's base coin isn't stamped yet: fit the trade before asking for its base coin");
    try {
      const asset = atRisk(answered, { ...baseOf(mv), amount: String(baseAmountOf(mv)) }, null).asset;
      const source = priceRelease(db, isSimulated(manifest), byHash(db, setup.release_hash) ?? undefined);
      // Its own interval when it has it, else the finest it has: the two needn't line up.
      const served = source.manifest.capabilities.market_data?.intervals ?? [];
      const interval = served.includes(setup.interval) ? setup.interval : [...served].sort((a, b) => intervalMs(a) - intervalMs(b))[0];
      if (interval) {
        const every = intervalMs(interval);
        const history = await readBars((tool, input) => sandboxes.ask({ release_hash: source.hash, thread: source.manifest.name, orb_id: 0, sector_id: 0 }, tool, input), source.manifest.name, [asset, "fiat:usd"], interval, setup.from - 2 * every, setup.to);
        if (history.bars.length) usd = { asset, ms: every, bars: history.bars };
      }
    } catch {
      // No source, or none with a past: the door's own words say what that does to the limit.
    }
    if (!usd) gaps.push("No price source could say what your USD limit measured back then, so every entry was refused, as the door would.");
  }

  // What each cost is, and where it came from.
  const measured = measuredCosts(db, manifest.name, assets);
  const defaults: Costs = { ...FIXED_DEFAULTS, ...(accountFee ? { fee_bps: accountFee.value } : {}), ...(measured ? { slippage_bps: measured.slippage_bps, delay_ms: measured.delay_ms } : {}) };
  const cost_sources: Partial<Record<CostName, string>> = {};
  for (const name of COSTS) {
    cost_sources[name] =
      setup.costs?.[name] !== undefined ? "you"
      : name === "fee_bps" && accountFee ? accountFee.from
      : (name === "slippage_bps" || name === "delay_ms") && measured ? `your fills (${measured.fills})`
      : "a fixed default";
  }


  const journal = setup.deployment_id !== undefined ? journalForDeployment(db, setup.deployment_id, setup.from, setup.to) : { missions: [], toolAnswered: {}, scoutAnswered: {}, recordedTools: [] };
  // Build events inside the replay worker from compact bars (build plan 10.1d, F22 / D1):
  // only compact bars cross postMessage, and unsupplied connections are checked directly from supplied rooms.
  const suppliedRooms = new Set<string>();
  if (bars.length > 0) suppliedRooms.add(`market.${setup.thread}.${subj}.bar.${setup.interval}`);
  for (const [iv, o] of Object.entries(others)) {
    if (o.bars.length > 0) suppliedRooms.add(`market.${setup.thread}.${subj}.bar.${iv}`);
  }
  for (const [roomName, o] of Object.entries(extraBars)) {
    if (o.bars.length > 0) suppliedRooms.add(roomName);
  }
  for (const role of Object.keys(data)) {
    const r = fileRooms[role] ?? fileRooms[`data_${role}`];
    if (r) suppliedRooms.add(resolveRoomPattern(r.room, r.from, fileUses).replaceAll("{assets}", subj));
  }
  const unsupplied = unsuppliedConnectionsFromRooms(file, suppliedRooms, assets);
  return {
    assets,
    thread: setup.thread,
    trade: opens.json,
    bars,
    ms,
    first,
    others,
    ...(Object.keys(extraBars).length ? { extraBars } : {}),
    data,
    dataTopics,
    fingerprint: "",
    rules,
    allowed,
    instrument: answered,
    starting,
    thresholds,
    usd,
    hasUsdLimit,
    recorded: [...recorded],
    disarmed,
    gaps,
    costs: costCombinations(setup.costs ?? {}).map((asked) => ({ ...defaults, ...asked })),
    feeIn: feeIn ?? "received",
    values,
    sweep: combos,
    cost_sources,
    file,
    surface,
    interval: setup.interval,
    from: setup.from,
    to: setup.to,
    missions: journal.missions,
    unsupplied,
    toolAnswered: journal.toolAnswered,
    recordedTools: journal.recordedTools,
    // When the scout is disarmed as pass, its recorded answers are out (build plan 8.2b):
    // the replay answers each scout ask go=yes itself, so nothing the scout answered may steer it.
    scoutAnswered: setup.scout_pass === true ? {} : journal.scoutAnswered,
    ...(setup.scout_pass === true ? { scout_pass: true } : {}),
    // What the strategy reads as `sys.*` in this run (composer/system.ts).
    sys: testSystem(db, {
      sector: setup.deployment_id !== undefined ? (row(z.object({ sector_id: z.number() }), db.query("SELECT sector_id FROM deployments WHERE id = ?").get(setup.deployment_id))?.sector_id ?? null) : null,
      deployment: setup.deployment_id ?? null,
      version: versionId !== undefined ? (row(z.object({ hash: z.string() }), db.query("SELECT hash FROM template_versions WHERE id = ?").get(versionId))?.hash ?? null) : null,
      orbIds,
    }),
  };
}

/**
 * A test is a calculation, not a place, so it can't hold up the door. The batch is replayed in a
 * Bun Worker through the composer (plan 6.10a), and the report comes back as JSON. It writes
 * nothing: the caller saves it, and there is no sector, orb, mission or journal entry to clean up.
 */
export async function runInSandbox(deps: { id: number; batch: Batch; cancelled: () => boolean; cancelAfter?: number }) {
  const worker = new Worker(new URL("./replay-worker.ts", import.meta.url));
  // A bare terminate settles in Bun, so the cancel watch here force-rejects explicitly.
  let watch: Timer | null = null;
  let settled = false;
  const finish = (fn: () => void) => {
    if (settled) return;
    settled = true;
    if (watch) clearInterval(watch);
    worker.terminate();
    fn();
  };
  const result = new Promise<string>((resolve, reject) => {
    worker.onmessage = (e) => finish(() => resolve(String(e.data)));
    worker.onerror = (e) => finish(() => reject(new Error((e as ErrorEvent).message || "replay crashed")));
    watch = setInterval(() => {
      if (deps.cancelled()) finish(() => reject(new Error("cancelled")));
    }, 250);
  });
  worker.postMessage({ batch: deps.batch, sweep: deps.batch.sweep, cancelAfter: deps.cancelAfter });
  const raw = await result;
  const envelope = JSON.parse(raw) as { workerError?: string; fingerprint?: string; reports?: Record<string, unknown>[]; sweep?: { values: Record<string, number>; realized: string; fills: number }[] };
  const parsed = envelope.reports ?? ([] as Record<string, unknown>[]);
  if (envelope.workerError) throw new Error(envelope.workerError);
  // One set of costs is the report itself: its sums up top, and every fill is written once
  // (from the first). A RANGE keeps each in `results`, and a sweep ranks its combinations by
  // the first set's realized quote.
  const head = (parsed as Record<string, unknown>[])[0];
  if (!head) throw new Error("the test's replay reported nothing");
  const replay = head;
  const replayBatches = (parsed as Record<string, unknown>[]).length > 1 ? parsed as Record<string, unknown>[] : null;
  const sweep = envelope.sweep;
  const fixed = COSTS.filter((c) => deps.batch.cost_sources[c] === "a fixed default");
  const baseGaps = deps.batch.scout_pass
    ? GAPS.filter((g) => !g.startsWith("No manager runs, and the scout only as far as"))
    : GAPS;
  const fidelity_gaps = [
    ...baseGaps,
    ...((replay as { fidelity_gaps?: string[] }).fidelity_gaps ?? []),
    ...deps.batch.gaps,
    ...deps.batch.disarmed.map((d) => `${d.block} needs what a test can't give (${d.why}), so it was disarmed, and it ${d.in_test === "block" ? "blocked every block that reads it" : "passed every time, which makes this test bolder than live"}.`),
    ...(fixed.length ? [`These costs took a fixed default, not your own: ${fixed.join(", ")}.`] : []),
    ...(deps.batch.starting ? [] : ["It had no starting balance, so nothing limited what it could buy."]),
    ...(deps.batch.scout_pass ? ["The scout was disarmed (pass), so every scout go-gate approved automatically."] : []),
    ...(deps.batch.recorded.length ? ["The scout's answers are replayed only for bars where it ran live."] : []),
  ];
  const ohlcv = deps.batch.bars.slice(Math.max(deps.batch.first, deps.batch.bars.length - 500));
  return JSON.stringify({
    bars: deps.batch.bars.length - deps.batch.first, ohlcv, fingerprint: envelope.fingerprint || deps.batch.fingerprint, values: deps.batch.values,
    costs: replay.costs, fills: replay.fills, refused: replay.refused, unmatched: replay.unmatched, kills: replay.kills,
    dust_left: replay.dust_left, realized: replay.realized, fees: replay.fees, still_open: replay.still_open, held_at_end: replay.held_at_end,
    cost_sources: deps.batch.cost_sources, fidelity_gaps,
    ...(replayBatches ? { results: replayBatches } : {}),
    ...(sweep ? { sweep } : {}),
  });
}


export const moveTest = (db: Database, id: number, from: TestState, to: TestState, also: Record<string, string | null> = {}) =>
  move(db, testMachine, "tests", id, from, to, also);

/**
 * Rooms with no past (quote, depth, bars without history, live-only data topics) are disarmed per
 * `rooms.<name>.in_test`. A capability's policy is applied when a call is reached.
 */
export function inTestOfFile(file: string, w: World): { disarmed: Batch["disarmed"]; data: { name: string; thread: string; topic: string }[] } {
  const parsed = StudioV2File.parse(JSON.parse(file));
  const uses = parsed.uses ?? {};
  const rooms = parsed.rooms ?? {};
  const disarmed: Batch["disarmed"] = [];
  const data: { name: string; thread: string; topic: string }[] = [];
  for (const [name, r] of Object.entries(rooms)) {
    const full = resolveRoomPattern(r.room, r.from, uses);
    let what: string | null = null;
    const market = /^market\.[^.]+\..+\.(bar\.([^.]+)|quote|depth)$/.exec(full);
    const topic = /^data\.([^.]+)\.(.+)$/.exec(full);
    if (market) {
      if (market[1] === "quote") what = "a quote";
      else if (market[1] === "depth") what = "depth";
      else if ((w.market?.capabilities.market_data?.history_days ?? 0) <= 0) what = `${market[2]} bars`;
    } else if (topic) {
      const [, thread, name_] = topic;
      const past = w.dataThreads.some((m) => m.name === thread && (m.capabilities.data?.topics.find((t) => t.name === name_)?.history_days ?? 0) > 0);
      if (past) data.push({ name, thread: thread!, topic: name_! });
      else what = `the ${name_} topic`;
    }
    if (what === null) continue;
    if (!r.in_test) throw new Refusal(400, `${name} needs ${what}, which a test can't give, and it doesn't say in_test`);
    disarmed.push({ block: name, in_test: r.in_test, why: `${what} has no past to replay` });
  }
  return { disarmed, data };
}

/**
 * Whether an `agentix: 2` strategy rests exits that compete within one bar: an oco, a bracket on entry,
 * or a resting stop beside a take profit or a closing limit.
 */
const TreeNode = z.looseObject({
  kind: z.string().optional(),
  tool: z.string().optional(),
  input: z.record(z.string(), z.unknown()).optional(),
  children: z.array(z.unknown()).optional(),
  then: z.array(z.unknown()).optional(),
  else: z.array(z.unknown()).optional(),
});
const SpotExitCheck = z.looseObject({
  type: z.string().optional(),
  side: z.string().optional(),
  stop_loss: z.unknown().optional(),
  take_profit: z.unknown().optional(),
});
export function competingExits(file: string): boolean {
  let stop = false, other = false, both = false;
  const closing = new Set(Object.values(MODES).map((m) => m.test?.fills.closeSide).filter((s): s is string => typeof s === "string"));
  const visit = (n: unknown): void => {
    const node = TreeNode.safeParse(n);
    if (!node.success) return;
    const { kind, tool, input, children, then: thenKids, else: elseKids } = node.data;
    if (kind === "call" && typeof tool === "string" && tool.endsWith(".trade") && input) {
      const spot = SpotExitCheck.safeParse(input.spot ?? Object.values(input)[0]);
      if (spot.success) {
        const t = spot.data.type ?? "";
        if (t === "oco" || spot.data.stop_loss !== undefined || spot.data.take_profit !== undefined) both = true;
        if (t.startsWith("stop_loss")) stop = true;
        if (t.startsWith("take_profit") || (t === "limit" && closing.has(spot.data.side ?? ""))) other = true;
      }
    }
    for (const c of children ?? []) visit(c);
    for (const c of thenKids ?? []) visit(c);
    for (const c of elseKids ?? []) visit(c);
  };
  try { visit(z.looseObject({ tree: z.unknown() }).parse(JSON.parse(file)).tree); } catch { return false; }
  return both || (stop && other);
}
