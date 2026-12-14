import type { Database } from "bun:sqlite";
import { z } from "zod";
import { canonicalHash, move, Refusal, row, rows, testMachine, type MoneyWire, type TestState } from "@agentix/kernel";
import {
  AssetList,
  assetsKey,
  assetsSubject,
  assetsText,
  baseAmountOf,
  baseOf,
  checkTestable,
  declaresOrder,
  readTrade,
  sameAssets,
  TradeRefused,
  type ReadTrade,
  type TradeJson,
} from "@agentix/modes";
import { Instrument } from "@agentix/spec";
import { byHash, isSimulated, supportsFork, type SandboxPort, type SandboxScope } from "../../ports";
import { OrbPolicy, SectorPolicy, tradespacePolicy } from "../../trading/door";
import type { Rules } from "../../trading/engine";
import { atRisk } from "../../trading/instruments";
import { priceRelease } from "../../trading/valuation";
import { closedBy, intervalMs, readBars, type Bar } from "../bars";
import { fileOfVersion, installedThreads, openDefaultsOfFile, openValuesOfFile } from "../commands";
import { TOOL_ASK_CAUSE } from "../composer/recorded-tool";
import { deploymentProgram, materializeOpen } from "../composer/store";
import { surfaceOf } from "../composer/surface";
import { testSystem } from "../composer/system";
import { CheckAnswer, composerCheck, type Threshold } from "../composer/wasm";
import { marketThread, resolveRoomPattern, tradeConnectionsOf } from "../lanes";
import { DATA_WINDOW_MS, readData } from "../needs";
import type { PureInvokeFn } from "../pure-tools";
import type { Values } from "../thresholds";
import { COSTS, replayBatch, type Batch, type BatchEvent, type CostName, type Costs, type ReplayReport } from "./replay";

export { COSTS };
export type CostSettings = Partial<Record<CostName, number | number[]>>;

const FIXED_DEFAULTS: Costs = { fee_bps: 10, slippage_bps: 5, delay_ms: 0, volume_share_bps: 10_000 };
const MOST_RUNS = 256;
export const FILLS_TO_MEASURE = 30;
const GAPS = [
  "Fills happen at a bar's open, plus slippage. A live fill may be later or partial.",
  "The venue never rejects, loses a reply or goes down.",
  "No manager runs, and the scout only as far as its recorded answers go.",
  "Reads and evaluations take no time.",
  "Its rules are today's, and whether its market was closed back then isn't known.",
];

export type TestSetup = {
  thread: string;
  release_hash: string;
  trade: TradeJson;
  interval: string;
  from: number;
  to: number;
  costs?: CostSettings;
  fee_in?: "received" | "quote";
  starting?: MoneyWire[];
  orb_id?: number;
  deployment_id?: number;
  scout_pass?: boolean;
  values?: Values;
  sweep?: Record<string, number[]>;
};

const asList = (v: number | number[] | undefined) => (v === undefined ? [undefined] : Array.isArray(v) ? v : [v]);

function costCombinations(set: CostSettings): Partial<Costs>[] {
  return COSTS.reduce<Partial<Costs>[]>(
    (all, name) => all.flatMap((c) => asList(set[name]).map((v) => (v === undefined ? c : { ...c, [name]: v }))),
    [{}],
  );
}

export function sweepCombinations(base: Values, sweep: Record<string, number[]> = {}): Values[] {
  const names = Object.keys(sweep);
  if (!names.length) return [];
  return names.reduce<Values[]>((all, name) => all.flatMap((v) => sweep[name]!.map((x) => ({ ...v, [name]: x }))), [base]);
}

export function readSetup(raw: string): TestSetup {
  const s = JSON.parse(raw) as TestSetup;
  if (!s.trade) throw new Error("this test record has no trade: it is from before modes");
  return s;
}

function testTrade(raw: unknown): ReadTrade {
  try {
    const t = readTrade(raw);
    checkTestable(t.mode);
    return t;
  } catch (error) {
    if (error instanceof TradeRefused) throw new Refusal(400, error.message);
    throw error;
  }
}

export function createTest(
  db: Database,
  c: {
    command_id: string;
    version_id: number;
    thread: string;
    trade: TradeJson;
    interval: string;
    from: number;
    to: number;
    costs?: CostSettings;
    fee_in?: "received" | "quote";
    starting?: MoneyWire[];
    orb_id?: number;
    deployment_id?: number;
    scout_pass?: boolean;
    values?: Values;
    sweep?: Record<string, number[]>;
  },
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
  const intervals = release.manifest.capabilities?.market_data?.intervals ?? [];
  if (!intervals.includes(c.interval)) {
    throw new Refusal(400, `${c.thread} serves no ${c.interval} bars${intervals.length ? `; it serves ${intervals.join(", ")}` : ""}, so a test has no past to replay`);
  }
  if (c.to <= c.from) throw new Refusal(400, "to must be after from");
  testTrade(c.trade);
  if (c.to > Date.now()) throw new Refusal(400, "to is in the future, and a test only runs over bars that have closed");
  const runs = costCombinations(c.costs ?? {}).length + sweepCombinations({}, c.sweep).length;
  if (runs > MOST_RUNS) throw new Refusal(400, `these ranges make more than ${MOST_RUNS} runs`);
  const setup: TestSetup = { ...rest, release_hash: release.hash };
  const made = db
    .query("INSERT INTO tests (version_id, setup, state, command_id, command_hash, created_at) VALUES (?, ?, 'queued', ?, ?, ?) RETURNING id")
    .get(version_id, JSON.stringify(setup), command_id, hash, Date.now()) as { id: number };
  return { created: true, id: made.id };
}

export function moveTest(db: Database, id: number, from: TestState, to: TestState, extra?: { report?: unknown; reason?: string | null }) {
  const fields: Record<string, string | number | null> = {};
  if (extra?.report !== undefined) fields.report = JSON.stringify(extra.report);
  if (extra?.reason !== undefined) fields.reason = extra.reason;
  move(db, testMachine, "tests", id, from, to, fields);
}

const StudioV2File = z.looseObject({
  uses: z
    .record(z.string(), z.looseObject({ orb: z.string().optional(), thread: z.string().optional(), in_test: z.enum(["pass", "block", "skip"]).optional() }))
    .optional(),
  rooms: z
    .record(z.string(), z.looseObject({ from: z.string(), room: z.string(), last: z.number().optional(), in_test: z.enum(["pass", "block"]).optional() }))
    .optional(),
  tree: z.unknown().optional(),
});

export function journalForDeployment(db: Database, deploymentId: number, from: number, to: number) {
  const scoped = "mission_id IN (SELECT id FROM missions WHERE deployment_id = ?)";
  const missions = rows(
    z.object({ mission_id: z.number(), at: z.number() }),
    db.query(`SELECT mission_id, at FROM journal WHERE type = 'mission.started' AND mission_id IS NOT NULL AND ${scoped} AND at >= ? AND at < ?`).all(deploymentId, from, to),
  ).map((r) => ({ at: r.at, mission: r.mission_id }));
  const toolAnswered: Batch["toolAnswered"] = {};
  for (const r of rows(
    z.object({ cause: z.string(), at: z.number(), content: z.string() }),
    db
      .query(
        `SELECT cause, at, content FROM journal WHERE type = 'tool.answered' AND mission_id IS NOT NULL AND ${scoped} AND at >= ? AND at < ? AND cause IS NOT NULL AND substr(cause, 1, ?) != ?`,
      )
      .all(deploymentId, from, to, TOOL_ASK_CAUSE.length, TOOL_ASK_CAUSE),
  )) {
    const body = JSON.parse(r.content) as { connection?: string; tool?: string; answer?: unknown };
    toolAnswered[r.cause] = { cause: r.cause, at: r.at, connection: body.connection ?? "", tool: body.tool ?? "", answer: body.answer };
  }
  const recordedTools = rows(
    z.object({ cause: z.string(), mission_id: z.number(), at: z.number(), visible_at: z.number(), seq: z.number(), content: z.string() }),
    db
      .query(
        `SELECT j.cause, j.mission_id, j.at, j.visible_at, j.seq, j.content
         FROM journal j
         JOIN missions m ON m.id = j.mission_id AND m.sector_id = j.sector_id AND m.deployment_id = j.deployment_id
         JOIN deployments d ON d.id = j.deployment_id AND d.sector_id = j.sector_id
         WHERE j.type = 'tool.answered' AND j.by_kind = 'composer' AND d.id = ?
           AND j.visible_at >= ? AND j.visible_at < ? AND substr(j.cause, 1, ?) = ?
         ORDER BY j.visible_at, j.seq`,
      )
      .all(deploymentId, from, to, TOOL_ASK_CAUSE.length, TOOL_ASK_CAUSE),
  );
  const scoutAnswered: Batch["scoutAnswered"] = {};
  for (const r of rows(
    z.object({ cause: z.string(), at: z.number(), visible_at: z.number(), seq: z.number(), content: z.string(), mission_id: z.number() }),
    db.query(`SELECT cause, at, visible_at, seq, content, mission_id FROM journal WHERE type = 'scout.answered' AND mission_id IS NOT NULL AND ${scoped} AND visible_at >= ? AND visible_at < ? ORDER BY seq`).all(deploymentId, from, to),
  )) {
    const body = JSON.parse(r.content) as { tool?: string | null; input?: unknown };
    (scoutAnswered[r.cause] ??= []).push({ cause: r.cause, at: r.at, visible_at: r.visible_at, seq: r.seq, tool: body.tool ?? null, input: body.input, mission: r.mission_id });
  }
  return { missions, toolAnswered, scoutAnswered, recordedTools };
}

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
  return unsupplied.sort();
}

export async function prepareBatch(
  db: Database,
  sandboxes: Pick<SandboxPort, "ask" | "instrument" | "statementOf">,
  setup: TestSetup,
  cancelled?: () => boolean,
  versionId?: number,
): Promise<Batch> {
  const manifest = byHash(db, setup.release_hash)?.manifest;
  if (!manifest) throw new Error(`no release ${setup.release_hash}`);
  const opens = readTrade(setup.trade);
  const openErr = opens.mode.openProblem(opens.ticket);
  if (openErr) throw new Error(openErr);
  checkTestable(opens.mode);
  const assets = opens.ticket.assets;
  const scope: SandboxScope = { kind: "public", release_hash: setup.release_hash, thread: manifest.name };
  const askThread = (tool: string, input: unknown) => {
    if (cancelled?.()) throw new Refusal(409, "the test was cancelled during preparation");
    return sandboxes.ask(scope, tool, input);
  };

  if (!manifest.capabilities?.instruments) throw new Error(`${setup.thread} declares no instruments, so there are no rules to test against`);
  const answered = Instrument.nullable().parse(await sandboxes.instrument(scope, assets));
  if (cancelled?.()) throw new Refusal(409, "the test was cancelled during preparation");
  if (!answered) throw new Error(`${setup.thread} has no ${assetsText(assets)}`);
  const trade = (manifest.capabilities.trade ?? null) as import("@agentix/modes").Trade | null;
  const orderTypes: Record<string, readonly string[]> = {};
  for (const [m, spec] of Object.entries(trade ?? {})) {
    if (spec?.order_types) orderTypes[m] = spec.order_types;
  }
  const allowed = {
    modes: Object.keys(trade ?? {}),
    stop: !!trade && declaresOrder(trade, "stop_loss"),
    oco: !!trade && declaresOrder(trade, "oco"),
    orderTypes,
    kinds: manifest.capabilities.instruments.kinds,
  };

  const rules: Rules = { orb: {}, sector: {} };
  let thresholds: Threshold[] = [];
  let starting = setup.starting ?? null;
  let accountFee: { value: number; from: string } | null = null;
  let feeIn = setup.fee_in ?? null;
  const gaps: string[] = [];
  let orbMode: string | undefined;
  if (setup.orb_id !== undefined) {
    const orb = row(
      z.object({ policy: z.string(), sector_policy: z.string(), mode: z.string() }),
      db.query("SELECT o.policy, s.policy AS sector_policy, s.mode FROM orbs o JOIN sectors s ON s.id = o.sector_id WHERE o.id = ?").get(setup.orb_id),
    );
    if (!orb) throw new Refusal(404, `no orb ${setup.orb_id}`);
    rules.orb = OrbPolicy.parse(JSON.parse(orb.policy));
    orbMode = orb.mode;
    const sector = SectorPolicy.parse(JSON.parse(orb.sector_policy));
    rules.sector = {
      ...(sector.modes !== undefined ? { modes: sector.modes } : {}),
      ...(sector.max_open_missions !== undefined ? { max_open_missions: sector.max_open_missions } : {}),
      ...(sector.reserve_floor_usd !== undefined ? { reserve_floor_usd: sector.reserve_floor_usd } : {}),
    };
    thresholds = sector.thresholds ?? [];
    const statement = await sandboxes.statementOf(setup.orb_id, null);
    starting ??= statement.balances;
    if (statement.fees?.taker_bps !== undefined) accountFee = { value: statement.fees.taker_bps, from: orb.mode === "paper" ? "this paper orb's setting" : "your account" };
    feeIn ??= statement.fees?.fee_in ?? null;
  } else {
    gaps.push("No orb was named, so your policy and your sector's thresholds weren't applied.");
  }
  const tradespace = tradespacePolicy(db);
  if (tradespace.max_at_risk_usd && orbMode === "live") rules.tradespace = { max_at_risk_usd: tradespace.max_at_risk_usd };
  if (orbMode === "live") thresholds = [...tradespace.thresholds, ...thresholds];
  if (thresholds.length) gaps.push("Thresholds read this test's own trades, from nothing, and not the rest of your sector.");

  const program = setup.deployment_id !== undefined ? deploymentProgram(db, setup.deployment_id, versionId) : null;
  const versionFile = program === null && versionId !== undefined ? fileOfVersion(db, versionId) : null;

  let values: Values;
  if (versionFile !== null) {
    const trades = Object.values(tradeConnectionsOf(versionFile));
    const matchesVenue = (tradeName: string) =>
      tradeName === setup.thread || tradeName === manifest.name || marketThread(db, tradeName)?.hash === setup.release_hash;
    const same = (c: (typeof trades)[number]) => matchesVenue(c.trade) && AssetList.safeParse(c.assets).success && sameAssets(AssetList.parse(c.assets), assets);
    if (trades.length && !trades.some(same)) {
      throw new Refusal(400, `this strategy trades on a different venue/pair than ${assetsText(assets)} on ${setup.thread}`);
    }
    const open = openValuesOfFile(versionFile).map((o) => o.name);
    for (const name of [...Object.keys(setup.values ?? {}), ...Object.keys(setup.sweep ?? {})]) {
      if (!open.includes(name)) throw new Refusal(400, `this strategy has no open value called ${name}`);
    }
    values = { ...openDefaultsOfFile(versionFile), ...setup.values };
    const missing = open.filter((name) => values[name] === undefined);
    if (missing.length) throw new Refusal(400, `the strategy has no default for ${missing.join(", ")}, so give ${missing.length > 1 ? "them" : "it"}`);
  } else {
    values = { ...setup.values };
  }
  const combos = sweepCombinations(values, setup.sweep);

  const file = program?.file ?? (versionFile !== null ? materializeOpen(versionFile, values) : null);
  if (file === null) throw new Refusal(400, "strategy file is missing");
  const surface = program?.surface ?? surfaceOf([manifest, ...installedThreads(db).map((r) => r.manifest).filter((m) => m.name !== manifest.name)]).surface;
  {
    const parsed = JSON.parse(file) as { tree?: unknown };
    if (!parsed.tree) throw new Refusal(400, "the strategy file is empty");
    const answer = CheckAnswer.parse(composerCheck(file, surface));
    if (answer.passed !== true) throw new Refusal(400, answer.refusals?.[0]?.reason ?? "the strategy file failed its check");
  }

  const parsedFile = StudioV2File.parse(JSON.parse(file));
  const fileUses = parsedFile.uses ?? {};
  const fileRooms = parsedFile.rooms ?? {};
  const barIv = new Map<string, number>();
  const subj = assetsSubject(assets);
  for (const r of Object.values(fileRooms)) {
    const full = resolveRoomPattern(r.room, r.from, fileUses);
    const barMatch = /^market\.([^.]+)\.(.+)\.bar\.([^.]+)$/.exec(full);
    if (!barMatch) continue;
    const [, , , iv] = barMatch;
    if (iv) barIv.set(iv, Math.max(barIv.get(iv) ?? 0, r.last ?? 1));
  }

  const ms = intervalMs(setup.interval);
  const warmUp = barIv.has(setup.interval) ? barIv.get(setup.interval)! : 1;
  const read = await readBars(askThread, manifest.name, assets, setup.interval, setup.from - (warmUp - 1) * ms, setup.to, { skipFingerprint: true });
  const bars = closedBy(read.bars, setup.interval, setup.to + ms);
  const first = bars.findIndex((b) => b[0] >= setup.from);
  if (first < 0) throw new Error("the thread has no bars in that range");

  const others: Batch["others"] = {};
  for (const [iv, n] of barIv) {
    if (iv === setup.interval) continue;
    const ivMs = intervalMs(iv);
    try {
      const other = await readBars(askThread, manifest.name, assets, iv, setup.from - (n - 1) * ivMs, setup.to, { skipFingerprint: true });
      others[iv] = { ms: ivMs, bars: other.bars };
    } catch {
      continue;
    }
  }

  const data: Batch["data"] = {};
  const dataTopics: Record<string, string> = {};
  const dataThreads = installedThreads(db);
  for (const [role, r] of Object.entries(fileRooms)) {
    const full = resolveRoomPattern(r.room, r.from, fileUses);
    const m = /^data\.([^.]+)\.(.+)$/.exec(full);
    if (!m) continue;
    const [, thread, topic] = m;
    const source = dataThreads.find((t) => t.manifest.name === thread && t.manifest.capabilities?.data?.topics.some((x) => x.name === topic));
    if (!source || !topic) continue;
    const items = await readData(
      (tool, input) => sandboxes.ask({ kind: "public", release_hash: source.hash, thread: source.manifest.name }, tool, input),
      topic,
      setup.from - DATA_WINDOW_MS,
      setup.to,
    );
    data[role] = items;
    dataTopics[role] = topic;
  }

  const isUsd = (l?: { asset: string }) => l?.asset === "fiat:usd";
  const hasUsdLimit = isUsd(rules.orb.max_per_trade) || isUsd(rules.orb.max_position) || isUsd(rules.sector.reserve_floor_usd) || isUsd(rules.tradespace?.max_at_risk_usd);
  let usd: Batch["usd"] = null;
  if (hasUsdLimit) {
    const mv = opens.mode.moves(opens.ticket);
    try {
      const asset = atRisk(answered, { ...baseOf(mv), amount: String(baseAmountOf(mv)) }, null).asset;
      const source = priceRelease(db, isSimulated(manifest), byHash(db, setup.release_hash) ?? undefined);
      const served = source.manifest.capabilities?.market_data?.intervals ?? [];
      const interval = served.includes(setup.interval) ? setup.interval : [...served].sort((a, b) => intervalMs(a) - intervalMs(b))[0];
      if (interval) {
        const every = intervalMs(interval);
        const history = await readBars(
          (tool, input) => sandboxes.ask({ kind: "public", release_hash: source.hash, thread: source.manifest.name }, tool, input),
          source.manifest.name,
          [asset, "fiat:usd"],
          interval,
          setup.from - 2 * every,
          setup.to,
        );
        if (history.bars.length) usd = { asset, ms: every, bars: history.bars };
      }
    } catch {
      // leave usd null
    }
    if (!usd) gaps.push("No price source could say what your USD limit measured back then, so every entry was refused, as the door would.");
  }

  const defaults: Costs = { ...FIXED_DEFAULTS, ...(accountFee ? { fee_bps: accountFee.value } : {}) };
  const cost_sources: Partial<Record<CostName, string>> = {};
  for (const name of COSTS) {
    cost_sources[name] = setup.costs?.[name] !== undefined ? "you" : name === "fee_bps" && accountFee ? accountFee.from : "a fixed default";
  }

  const journal = setup.deployment_id !== undefined ? journalForDeployment(db, setup.deployment_id, setup.from, setup.to) : { missions: [], toolAnswered: {}, scoutAnswered: {}, recordedTools: [] };
  const suppliedRooms = new Set<string>();
  if (bars.length > 0) suppliedRooms.add(`market.${setup.thread}.${subj}.bar.${setup.interval}`);
  for (const [iv, o] of Object.entries(others)) if (o.bars.length > 0) suppliedRooms.add(`market.${setup.thread}.${subj}.bar.${iv}`);
  for (const role of Object.keys(data)) {
    const r = fileRooms[role];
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
    recorded: [],
    disarmed: [],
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
    scoutAnswered: setup.scout_pass === true ? {} : journal.scoutAnswered,
    ...(setup.scout_pass === true ? { scout_pass: true } : {}),
    sys: testSystem(db, {
      sector: setup.deployment_id !== undefined ? (row(z.object({ sector_id: z.number() }), db.query("SELECT sector_id FROM deployments WHERE id = ?").get(setup.deployment_id))?.sector_id ?? null) : null,
      deployment: setup.deployment_id ?? null,
      version: versionId !== undefined ? (row(z.object({ hash: z.string() }), db.query("SELECT hash FROM template_versions WHERE id = ?").get(versionId))?.hash ?? null) : null,
      orbIds: {},
    }),
  };
}

export async function runInSandbox(deps: { id: number; batch: Batch; cancelled: () => boolean; cancelAfter?: number }) {
  const worker = new Worker(new URL("./replay-worker.ts", import.meta.url));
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
  const envelope = JSON.parse(raw) as {
    workerError?: string;
    fingerprint?: string;
    reports?: ReplayReport[];
    sweep?: { values: Record<string, number>; realized: string; fills: number }[];
  };
  if (envelope.workerError) throw new Error(envelope.workerError);
  const parsed = envelope.reports ?? [];
  const head = parsed[0];
  if (!head) throw new Error("the test's replay reported nothing");
  const fixed = COSTS.filter((c) => deps.batch.cost_sources[c] === "a fixed default");
  const baseGaps = deps.batch.scout_pass ? GAPS.filter((g) => !g.startsWith("No manager")) : GAPS;
  return {
    ...head,
    ...(parsed.length > 1 ? { results: parsed } : {}),
    ...(envelope.sweep?.length ? { sweep: envelope.sweep } : {}),
    fingerprint: envelope.fingerprint ?? deps.batch.fingerprint,
    cost_sources: deps.batch.cost_sources,
    gaps: [...baseGaps, ...deps.batch.gaps, ...(head.fidelity_gaps ?? []), ...(fixed.length ? [`${fixed.join(", ")} used fixed defaults.`] : [])],
  };
}

/**
 * Direct in-process quick replay helper (for API routes, Studio previews, and tests)
 * supporting optional parameter sweeps without spawning a Worker.
 */
export async function runQuickReplay(
  batch: Batch,
  opts?: { sweep?: Record<string, number>[]; pureInvoke?: PureInvokeFn },
): Promise<{
  report: ReplayReport;
  reports: ReplayReport[];
  sweep?: { values: Record<string, number>; realized: string; fills: number }[];
}> {
  const reports = await replayBatch(batch, { pureInvoke: opts?.pureInvoke });
  const report = reports[0];
  if (!report) throw new Error("replay produced no report");
  let ranked: { values: Record<string, number>; realized: string; fills: number }[] | undefined;
  const combos = opts?.sweep ?? batch.sweep;
  if (combos?.length && batch.costs[0] !== undefined && batch.file) {
    const baseFile = JSON.parse(batch.file) as { inputs?: Record<string, { default?: unknown }> };
    const rows: { values: Record<string, number>; made: bigint; fills: number }[] = [];
    for (const combo of combos) {
      const comboFile = JSON.parse(JSON.stringify(baseFile)) as { inputs?: Record<string, { default?: unknown }> };
      for (const [k, v] of Object.entries(combo)) {
        if (comboFile.inputs?.[k]) comboFile.inputs[k]!.default = v;
      }
      const rep = (await replayBatch({ ...batch, values: combo, file: JSON.stringify(comboFile), costs: [batch.costs[0]!] }, { pureInvoke: opts?.pureInvoke }))[0]!;
      rows.push({ values: combo, made: BigInt(rep.realized[batch.instrument.quote] ?? "0"), fills: rep.fills.length });
    }
    rows.sort((x, y) => (x.made === y.made ? 0 : x.made > y.made ? -1 : 1));
    ranked = rows.map((r) => ({ values: r.values, realized: String(r.made), fills: r.fills }));
  }
  return { report, reports, ...(ranked ? { sweep: ranked } : {}) };
}
