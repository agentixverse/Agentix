import type { Database } from "bun:sqlite";
import { timingSafeEqual } from "node:crypto";
import { join, resolve, sep } from "node:path";
import { z } from "zod";
import type { Bus } from "../infrastructure/bus";
import type { Part } from "../composition/readiness";
import { type HostState, RELEASE_UI_BLOCKED, TEST_CANCELLABLE } from "../lifecycle/machines";
import { previewWiring, resolveInstanceConsumers } from "../reflex/wiring";
import { ThreadUnavailable } from "../sandbox/sandboxes";
import { issueMachine, missionMachine } from "../lifecycle/machines";
import { canonicalHash, stateSchema } from "@agentix/kernel";
import { chainTypeOf } from "@agentix/wallet";
import { approveAdjustment, closeReview, issuesList, rejectAdjustment } from "../reflex/adjustments";
import type { Officer } from "../agents/compliance";
import type { Sandboxes } from "../sandbox/sandboxes";
import { AssetId, isOneOf, Money, MoneyWire, row, rows, stopIfBroken } from "@agentix/kernel";
import { NoValue, priceSource, setPriceSource, type Valuation } from "../trading/valuation";
import { createMoneyViews, type Price } from "../trading/figures";
import { approveDeployment, approveProposal, approveUpgrade, copyGroup, createDeployment, createFromAsk, createTemplateFile, deleteTemplateFile, fileOfVersion, openValuesOfFile, declineDeployment, deploymentChat, deploymentView, existingDeployment, holdUpgrade, listDeployments, listTemplateFiles, readDeployment, pauseDeployment, rejectProposal, resumeDeployment, saveGroupAsTemplate, templateChat, undeployDeployment } from "../reflex/commands";
import { COSTS, createTest, type CostSettings, moveTest, sweepCombinations } from "../reflex/studio";
import { intervalMs, type Bar } from "../reflex/bars";
import { marketThread } from "../reflex/lanes";
import { impliedRoomList, isSimulated, kindOf } from "../threads/manifest";
import { onPaper } from "../threads/paper";
import { append, joinJournal, journalWatcher, rateEntry, readMissionJournal } from "../trading/journal";
import { getMission, homeOrbOf, listMissions, orbsOf, type Mission } from "../trading/positions";
import { declineRelease, listReleases, trustRelease, type Release } from "../threads/releases";
import { OrbPolicy, Refused, SectorPolicy, TradespacePolicy } from "../trading/door";
import * as tradespacePolicy from "../tradespace/policy";
import { KillRefused, LEVELS, standingKills } from "../trading/kills";
import { missionFigures, missionHeartbeat, missionLastPrices, missionsOfSector, realizedFromFills } from "../trading/mission-list";
import { revokeRelease, waitingOn } from "../trading/revoking";
import { KillScope, readJournal } from "../trading/journal";
import { composerCheck, composerOrderSchema, thresholdCompiles } from "../composer/wasm";
import { installedSurface } from "../composer/surface";
import { CallFailed, CallRefused, type Tools } from "../infrastructure/tools";
import type { Trading } from "../trading/trading";
import { SecretRefused, createSystemSecrets, resolveMasterKey, type Secrets } from "../sandbox/secrets";
import { createTreasuryService, type TreasuryService } from "../wallet/treasury-service";
import { parseGasReserveWei } from "../trading/chain-limits";
import { byHash, installedRelease, loadRelease, releaseDocs } from "../threads/releases";
import { serveReleasePanel } from "../threads/ui";
import type { MissionScouts } from "../agents/scout";
import { answerUserQuestion, setCheckin, stopCheckin } from "../composer/checkins";
import { Refusal } from "../tradespace/errors";
import * as orbs from "../tradespace/orbs";
import * as sectors from "../tradespace/sectors";
import * as sectorThreads from "../tradespace/sector-threads";
import { ExpectationTable } from "../trading/expectations";
import { AssetList } from "../modes/assets";
import { TradeJson } from "../modes";
import { venueTotalsOf } from "../reflex/reconcile";

export type Status = { state: HostState; port: number | null; bootId: number | null; previous: string };

const json = (body: unknown, status = 200) => Response.json(body, { status });

// volume is null when the venue reports no trade sizes (room.bar).
const BarTupleSchema = z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number().nullable()]);
const BarBodySchema = z.object({
  open: z.number(),
  high: z.number(),
  low: z.number(),
  close: z.number(),
  volume: z.number().nullable(),
});
const SpecBarItemSchema = z.object({
  time: z.number(),
  body: BarBodySchema,
});
const FlatBarItemSchema = z.object({
  time: z.number().optional(),
  t: z.number().optional(),
  open: z.number().optional(),
  o: z.number().optional(),
  high: z.number().optional(),
  h: z.number().optional(),
  low: z.number().optional(),
  l: z.number().optional(),
  close: z.number().optional(),
  c: z.number().optional(),
  volume: z.number().nullable().optional(),
  v: z.number().nullable().optional(),
});

export function normalizeMarketBars(raw: unknown): Bar[] {
  const candidates = (() => {
    if (Array.isArray(raw)) return raw;
    const obj = z.record(z.string(), z.unknown()).safeParse(raw);
    if (!obj.success) return [];
    if (Array.isArray(obj.data.bars)) return obj.data.bars;
    if (Array.isArray(obj.data.items)) return obj.data.items;
    return [];
  })();

  const out: Bar[] = [];
  for (const entry of candidates) {
    const tup = BarTupleSchema.safeParse(entry);
    if (tup.success) {
      out.push(tup.data);
      continue;
    }
    const spec = SpecBarItemSchema.safeParse(entry);
    if (spec.success) {
      const { time, body } = spec.data;
      out.push([time, body.open, body.high, body.low, body.close, body.volume]);
      continue;
    }
    const flat = FlatBarItemSchema.safeParse(entry);
    if (flat.success) {
      const d = flat.data;
      const t = d.time ?? d.t;
      const o = d.open ?? d.o;
      const h = d.high ?? d.h;
      const l = d.low ?? d.l;
      const c = d.close ?? d.c;
      const v = d.volume ?? d.v ?? 0;
      if (t !== undefined && o !== undefined && h !== undefined && l !== undefined && c !== undefined) {
        out.push([t, o, h, l, c, v]);
      }
    }
  }
  out.sort((a, b) => a[0] - b[0]);
  return out;
}

export async function handleMarketBars(input: {
  db: Database;
  req: Request;
  tools?: Pick<Tools, "call"> | null;
}): Promise<Response> {
  const { db, req, tools } = input;
  const q = new URL(req.url).searchParams;
  const requestedThread = q.get("thread")?.trim();
  if (!requestedThread) return json({ error: "thread query parameter is required" }, 400);
  const rawAssets = q.get("assets")?.trim();
  if (!rawAssets) return json({ error: "assets query parameter is required" }, 400);
  const assetsList = AssetList.safeParse(rawAssets.split(",").map((s) => s.trim()).filter(Boolean));
  if (!assetsList.success) return json({ error: "assets must be a valid comma-separated asset list" }, 400);
  const interval = q.get("interval")?.trim() || "5m";
  let stepMs: number;
  try {
    stepMs = intervalMs(interval);
  } catch {
    return json({ error: `unsupported interval ${interval}`, intervals: [] }, 400);
  }
  const rawOrbId = q.get("orb_id");
  let orbId: number | undefined;
  if (rawOrbId !== null && rawOrbId !== "") {
    const parsedOrb = Number(rawOrbId);
    if (!Number.isInteger(parsedOrb) || parsedOrb <= 0) return json({ error: "orb_id must be a positive integer" }, 400);
    orbId = parsedOrb;
  }
  const toRaw = q.get("to");
  const to = toRaw !== null && toRaw !== "" ? Number(toRaw) : Date.now();
  const fromRaw = q.get("from");
  const from = fromRaw !== null && fromRaw !== "" ? Number(fromRaw) : to - 300 * stepMs;
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
    return json({ error: "from and to must be finite timestamps with to > from" }, 400);
  }
  const resolved = marketThread(db, requestedThread);
  if (!resolved) return json({ error: `no installed thread called ${requestedThread}`, intervals: [] }, 400);
  const intervals = resolved.manifest.capabilities.market_data?.intervals ?? [];
  if (!intervals.includes(interval)) {
    return json({ error: `${requestedThread} serves no ${interval} bars`, intervals }, 400);
  }
  if (!tools) return json({ error: "tool caller is unavailable" }, 503);
  const attachedInst =
    orbId !== undefined
      ? row(
          z.object({ id: z.number(), sector_id: z.number(), release_hash: z.string() }),
          db
            .query(
              `SELECT i.id, i.sector_id, i.release_hash FROM orbs o
               JOIN instances i ON i.id = o.instance_id
               WHERE o.id = ? AND i.thread = ? AND i.state = 'attached' LIMIT 1`,
            )
            .get(orbId, resolved.manifest.name),
        )
      : null;
  const target: import("../infrastructure/tools").CallTarget = attachedInst
    ? {
        kind: "instance",
        instanceId: attachedInst.id,
        sectorId: attachedInst.sector_id,
        thread: resolved.manifest.name,
        releaseHash: attachedInst.release_hash,
        orbId: orbId!,
      }
    : { kind: "public", thread: resolved.manifest.name, releaseHash: resolved.hash };
  try {
    const res = await tools.call(
      `${resolved.manifest.name}.bars`,
      { assets: assetsList.data, interval, from, to },
      { host: true, target },
    );
    const bars = normalizeMarketBars(res);
    return json({
      thread: resolved.manifest.name,
      requested_thread: requestedThread,
      interval,
      assets: assetsList.data,
      simulated: isSimulated(resolved.manifest),
      intervals,
      bars,
    });
  } catch (err) {
    return json({ error: err instanceof Error ? err.message : String(err) }, 502);
  }
}

// Commands, not row shapes. strictObject refuses unknown keys, so an orb update carrying
// sector_id is an error rather than a move to someone else's sector (05 F01).
const text = z.string().trim().min(1).max(200);
const commandId = z.string().min(8).max(200);
const PutSecret = z.strictObject({ thread: z.string().min(1), value: z.string() });
const CreateSector = z.strictObject({ command_id: commandId, name: text, mode: z.enum(["paper", "live"]) });
const UpdateSector = z.strictObject({ name: text.optional() });
const CreateOrbWallet = z.strictObject({
  provider_connection_id: z.string().min(1).optional(),
  provider_connections: z.record(z.string(), z.string().min(1)).optional(),
  gas_reserve: z.string().optional(),
  provisioning_id: z.string().min(1).optional(),
});
const CreateOrb = z.strictObject({
  command_id: commandId,
  sector_id: z.number().int().positive(),
  name: text,
  context: z.string().max(20_000).optional(),
  network: text,
  starting: z.array(MoneyWire).min(1).max(50).optional(),
  costs: z.strictObject({ fee_bps: z.number().int().min(0).max(10_000).optional(), slippage_bps: z.number().int().min(0).max(10_000).optional(), delay_ms: z.number().int().min(0).max(5_000).optional(), volume_share_bps: z.number().int().min(1).max(10_000).optional(), fee_in: z.enum(["received", "quote"]).optional() }).optional(),
  wallet: CreateOrbWallet.optional(),
});
const TestProviderConnection = z.strictObject({ provider: z.string().min(1), config: z.record(z.string(), z.unknown()) });
const CreateProviderConnection = z.strictObject({ name: text, provider: z.string().min(1), config: z.record(z.string(), z.unknown()) });
const ExportAddressKey = z.strictObject({
  addressId: z.string().min(1),
  browserPublicKeySpki: z.string().min(1).optional(),
  passphrase: z.string().min(1).optional(),
});
const AddAddressNetwork = z.strictObject({
  network: z.string().min(1),
  gasReserve: z.string().regex(/^\d+$/),
  issueId: z.number().int().positive().optional(),
});
const RequestOrbNetwork = z.strictObject({
  network: z.string().min(1),
});
const UpdateTreasuryChain = z.strictObject({
  nodes: z.array(z.string().min(1)).min(1),
  native: z.string().min(1).optional(),
  explorer: z.string().optional(),
  name: z.string().min(1).optional(),
});
const PositiveOrbId = z.union([
  z.number().int().positive(),
  z.string().regex(/^[1-9]\d*$/).transform((s) => Number(s)),
]);
const AmountUnits = z.enum(["base", "human"]).optional();
const TreasuryWithdraw = z.strictObject({
  orbId: PositiveOrbId,
  toAddress: z.string().min(1),
  asset: z.string().min(1),
  amount: z.string().min(1),
  amountUnits: AmountUnits,
  decimals: z.number().int().min(0).max(36).optional(),
  chain: z.string().min(1),
  tokenAddress: z.string().min(1).optional(),
  transferId: z.string().min(1).optional(),
});
const TreasuryOrbToOrb = z.strictObject({
  fromOrbId: PositiveOrbId,
  toOrbId: PositiveOrbId,
  asset: z.string().min(1),
  amount: z.string().min(1),
  amountUnits: AmountUnits,
  decimals: z.number().int().min(0).max(36).optional(),
  chain: z.string().min(1),
  tokenAddress: z.string().min(1).optional(),
  transferId: z.string().min(1).optional(),
});
const Deposit = z.strictObject({ command_id: commandId, money: z.array(MoneyWire).min(1).max(50) });
const OutsideCare = z.strictObject({ assets: AssetList });
const Adopt = z.strictObject({ assets: AssetList, qty: MoneyWire, command_id: commandId.optional() });
const Drill = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("lose_reply") }),
  z.strictObject({ kind: z.literal("reject_next") }),
  z.strictObject({ kind: z.literal("change_balance"), money: MoneyWire }),
  z.strictObject({ kind: z.literal("close_position"), assets: AssetList, explained: z.boolean() }),
  z.strictObject({ kind: z.literal("foreign_position"), assets: AssetList, qty: MoneyWire }),
  z.strictObject({ kind: z.literal("silence"), on: z.boolean() }),
  z.strictObject({ kind: z.literal("rate_limit"), retry_after_ms: z.number().int().positive().max(300_000) }),
]);
const UpdateOrb = z.strictObject({ name: text.optional(), context: z.string().max(20_000).optional() });
const Qty = z.strictObject({ amount: z.string().regex(/^[1-9]\d*$/), asset: AssetId, decimals: z.number().int().min(0).max(36) });
// The range rule lives at the door (trading.close refuses a part above 1);
// the route only checks that a part was sent. A part above 1 reaches the
// door and is refused there (laws/permutations, close-more-than), not here.
const CloseMission = z.strictObject({ part: z.number().positive() });
const ArmStop = z.strictObject({ trigger_price: z.string().regex(/^\d+(\.\d+)?$/) });
const Reject = z.strictObject({ note: z.string().trim().min(1).max(1000).optional() });
const Chat = z.strictObject({ text: z.string().trim().min(1).max(4000) });
const Checkin = z.strictObject({ every_ms: z.number().int() });
const Answer = z.strictObject({ block: z.string().trim().min(1), answer: z.enum(["yes", "no"]) });
const WriteOff = z.strictObject({ note: z.string().trim().min(1).max(2000) });
const RESERVED = new Set(["open", "high", "low", "close", "volume", "position", "entry_price", "bars_held", "open_missions", "fills", "realized", "assets", "interval", "qty", "trade", "true", "false", "null", "data", "quote"]);
const ValueName = z.string().regex(/^[a-z_][a-z0-9_]*$/).refine((n) => !RESERVED.has(n), "that name means something already");
const NamedValues = z.record(ValueName, z.number().finite());
// A template is its strategy file (10.1e): checked at save against the installed surface, stored as its first version.
const CreateTemplateFile = z.strictObject({ command_id: commandId, name: text, file: z.string() });
const CreateDeployment = z.strictObject({ command_id: commandId, version_id: z.number().int().positive().optional(), sector_id: z.number().int().positive().optional(), orb_id: z.number().int().positive().optional(), lanes: z.record(z.string(), z.number().int().positive()).optional(), trade: TradeJson.optional(), interval: text.optional(), values: z.record(z.string().regex(/^[a-z_][a-z0-9_]*$/), z.number().finite()).optional(), file: z.string().min(1).max(200_000).optional(), explore: z.union([z.literal("once"), z.strictObject({ every: text.regex(/^[1-9][0-9]*[smhdw]$/) })]).optional(), ask: z.string().trim().min(1).max(4000).optional() }).superRefine((v, ctx) => {
  // A strategy file's open values are named by the file (one-trade.json's `qty`), so reserved names
  // are allowed with a file; without one they stay refused, as before.
  if (v.file === undefined && v.values) {
    for (const name of Object.keys(v.values)) {
      if (RESERVED.has(name)) ctx.addIssue({ code: "custom", message: "that name means something already", path: ["values", name] });
    }
  }
});
const Approve = z.strictObject({ values_hash: z.string().min(1) });
const TemplateChat = z.strictObject({ sector_id: z.number().int().positive(), text: z.string().trim().min(1).max(4000) });
// Copying a group (build plan 7.3): sector_id is the journal's, as on template chat.
const CopyGroup = z.strictObject({ sector_id: z.number().int().positive(), from: z.strictObject({ version: z.string().min(1), path: z.string() }), to: z.strictObject({ path: z.string() }), rename: z.record(z.string(), z.string()).optional() });
const SaveGroup = z.strictObject({
  command_id: commandId,
  name: text,
  group: z.unknown(),
  uses: z.record(z.string(), z.unknown()).optional(),
  inputs: z.record(z.string(), z.unknown()).optional(),
  rooms: z.record(z.string(), z.unknown()).optional(),
});
// Offering a template's newest strategy file to a deployment (build plan 7.2b).
const Upgrade = z.strictObject({ version: z.string().min(1).optional() }).default({});
const Undeploy = z.strictObject({ close: z.boolean().optional() }).default({});
const CostValue = z.number().int().min(0).max(100_000);
const CreateTest = z.strictObject({
  command_id: commandId,
  version_id: z.number().int().positive(),
  thread: text,
  trade: TradeJson,
  interval: text,
  from: z.number().int().positive(),
  to: z.number().int().positive(),
  // Each one value, or a range the test runs once per. Left out, each takes a default the report names.
  costs: z.strictObject(Object.fromEntries(COSTS.map((c) => [c, z.union([CostValue, z.array(CostValue).min(1).max(32)]).optional()]))).optional(),
  starting: z.array(MoneyWire).min(1).max(50).optional(),
  orb_id: z.number().int().positive().optional(),
  deployment_id: z.number().int().positive().optional(),
  scout_pass: z.boolean().optional(),
  fee_in: z.enum(["received", "quote"]).optional(),
  values: NamedValues.optional(),
  // Each name's range: the test runs once per combination, and ranks them.
  sweep: z.record(ValueName, z.array(z.number().finite()).min(1).max(32)).optional(),
});
// What the scout's gates were worth, over a period a deployment ran live (build plan 8.2b).
const Compare = z.strictObject({ from: z.number().int().positive(), to: z.number().int().positive() });
// You press the kill switch: a scope in that sector, a level, and why.
const Revoke = z.strictObject({ flatten: z.literal(true).optional() }).default({});
const Kill = z.strictObject({ scope: KillScope, level: z.enum(LEVELS), why: z.string().trim().min(1).max(2000) });
const Lift = z.strictObject({ id: text });
const PriceSource = z.strictObject({ thread: text });
const ValueOf = z.strictObject({ money: MoneyWire, at: z.number().int().positive().optional() });

export type Api = {
  hostname?: string;
  port: number;
  token: string;
  status: () => Status;
  /** Which parts of the host work right now, and why not. */
  parts: () => Record<string, Part>;
  db: () => Database | null;
  trading: () => Trading | null;
  bus: () => Bus | null;
  /** The rooms the host runs (rooms.ts): the journal's, and every thread's. The stream joins the journal's. */
  rooms?: () => import("../infrastructure/rooms").Rooms | null;
  /** Read-only tool caller for fetching thread-backed market data (e.g. mission chart bars). */
  tools?: () => Pick<import("../infrastructure/tools").Tools, "call"> | null;
  /** The endpoint for outside assistants, with its own token. Null until it exists. */
  secrets: () => Secrets;
  valuation: () => Valuation | null;
  managers: () => Pick<MissionScouts, "chat">;
  blockTool: () => (missionId: number, name: "fill", input: { selector: string; name: string; value: unknown }) => Promise<unknown>;
  fitting: () => { available: () => boolean };
  officer: () => Pick<Officer, "chat" | "view">;
  sandboxesForIssues: () => Pick<Sandboxes, "statementOf">;
  studio: () => { dataDir: string; enqueueTest: (id: number) => Promise<void>; accept: (orb: { id: number; sector_id: number }) => Promise<void>; acceptPosition: (missionId: number, orbId?: number) => Promise<void>; outsideCare: (orb: { id: number; sector_id: number }, assets: AssetList) => void; adopt: (orb: { id: number; sector_id: number }, assets: AssetList, qty: z.infer<typeof MoneyWire>, commandId?: string) => Promise<{ mission: Mission; created: boolean }>; drill: (orbId: number, drill: unknown) => Promise<unknown>; compare: (deploymentId: number, from: number, to: number) => Promise<unknown> } | null;
  sandboxes: () => unknown;
  stopSandboxes: (orbId: number, thread?: string) => Promise<void>;
  leaveRevoked: () => Promise<void>;
  balances: (orbId: number) => Promise<unknown>;
  deposit: (orbId: number, id: string, money: unknown[]) => Promise<unknown>;
  /** Called after a new orb commits. A crash in between is covered by boot recovery. */
  onOrbCreated: (orbId: number) => Promise<void>;
  /** Optional injected treasury service (defaults to host-managed instance). */
  treasury?: () => TreasuryService;
};

function testView(db: Database, id: number) {
  const t = db.query("SELECT id, version_id, state, report, reason FROM tests WHERE id = ?").get(id) as { id: number; version_id: number; state: string; report: string | null; reason: string | null } | null;
  if (!t) throw new Refusal(404, `no test ${id}`);
  return { ...t, report: t.report ? JSON.parse(t.report) : null };
}

// The shell: what GET /threads and the trust buttons answer, line by line from one release.
// The added slices (9.2d) are the manifest rows the install screen shows: listens/calls
// and contributes' panels/journal_types (docs/reference/threads/trust.mdx, Step "Trust"),
// plus manifest.ui's slots (docs/reference/threads/panels.mdx, "Slots") — a different thing from contributes.panels.
export const publicRelease = (r: Release) => ({
  hash: r.hash,
  name: r.name,
  version: r.version,
  state: r.state,
  trusted_by: r.trusted_by,
  scan: r.scan,
  kind: kindOf(r.manifest),
  offline: Boolean(r.manifest.offline),
  hosts: r.manifest.hosts,
  permissions: r.manifest.permissions,
  account: r.manifest.account ?? null,
  // How it is listed (manifest: display only, grants nothing).
  author: r.manifest.author,
  display_name: r.manifest.display_name ?? null,
  description: r.manifest.description ?? null,
  categories: r.manifest.categories ?? [],
  repository: r.manifest.repository ?? null,
  license: r.manifest.license ?? null,
  capabilities: r.manifest.capabilities,
  custody: r.manifest.network?.custody ?? null,
  sign: r.manifest.capabilities.sign
    ? {
        chains: r.manifest.capabilities.sign.chains,
        contracts: r.manifest.capabilities.sign.contracts ?? [],
      }
    : undefined,
  // What it serves, for the thread page's "What it can do": the rooms it publishes and its own tools.
  publishes: [...impliedRoomList(r.manifest).map((x) => x.pattern), ...Object.keys(r.manifest.rooms ?? {})],
  tools: Object.entries(r.manifest.tools ?? {}).map(([name, t]) => ({
    name,
    description: typeof (t.input as { description?: unknown })?.description === "string" ? (t.input as { description: string }).description : null,
    pure: t.pure === true,
  })),
  listens: r.manifest.listens?.map((l) => l.room) ?? [],
  panels: Object.keys(r.manifest.contributes?.panels ?? {}),
  ui: Object.keys(r.manifest.ui ?? {}),
  journal_types: Object.keys(r.manifest.contributes?.journal_types ?? {}),
});

const sectorThreadView = (t: sectorThreads.SectorThread, icon: string | null = null) => ({ name: t.name, kind: t.kind, installed: t.installed, installed_at: t.installed_at, instance_id: t.instance_id, release: { ...publicRelease(t.release), icon }, incompatible_reason: t.incompatible_reason, used_by: t.used_by });

function authorized(req: Request, token: string): boolean {
  const given = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${token}`);
  return given.length === want.length && timingSafeEqual(given, want);
}

/**
 * The sector's journal as it happens: the app hears each entry instead of asking again. It joins the sector's own room
 * and watches the sector's mission rooms as they come to exist (journal rule 8). A room's message is its newest entries,
 * newest first: each entry is sent once, oldest first, and a listener that missed one reads it by `seq` (journal rule 10).
 */
function stream(api: Api, sectorId: number, lastEventId?: string | null) {
  const rooms = api.rooms?.();
  if (!rooms) throw new Refusal(503, "the host isn't running its rooms");
  const db = api.db();
  if (!db) throw new Refusal(503, "the database isn't open");
  const parsedLastId = lastEventId && /^\d+$/.test(lastEventId.trim()) ? Number(lastEventId.trim()) : null;
  const offs: (() => void)[] = [];
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      const encoder = new TextEncoder();
      c.enqueue(encoder.encode(": connected\n\n"));
      // Replay any missed entries after Last-Event-ID on SSE reconnect.
      if (parsedLastId !== null) {
        const missed = readJournal(db, sectorId, parsedLastId, 500);
        for (const e of missed) {
          c.enqueue(encoder.encode(`id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`));
        }
      }
      // Journal rule 10: a room delivers only its newest entry, so read missed entries by seq on each wake.
      const wake = journalWatcher(db, null, (e) => {
        c.enqueue(encoder.encode(`id: ${e.seq}\nevent: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`));
      });
      const send = () => wake(sectorId);
      offs.push(joinJournal(rooms, { sector: sectorId }, `journal.${sectorId}`, { name: `stream:${sectorId}` }, send));
      offs.push(
        rooms.watch("journal.{sector}.{mission}", { name: `stream:${sectorId}` }, (m) => {
          if (m.room.startsWith(`journal.${sectorId}.`)) send();
        })
      );
      const keepalive = setInterval(() => {
        try {
          c.enqueue(encoder.encode(": keepalive\n\n"));
        } catch {
          clearInterval(keepalive);
        }
      }, 25_000);
      offs.push(() => clearInterval(keepalive));
    },
    cancel: () => {
      for (const off of offs) off();
    },
  });
  return new Response(body, { headers: { "content-type": "text/event-stream", "cache-control": "no-store" } });
}

// Only ever on loopback. Reads work once the database is open; anything that changes the
// tradespace waits for the door.
export function serve(api: Api) {
  type Asked = {
    req: Request;
    db: Database;
    at: string;
    sub: string;
    trading: () => Trading;
    requireStudio: () => NonNullable<ReturnType<Api["studio"]>>;
    body: <T>(schema: z.ZodType<T>) => Promise<T>;
    num: (s: string | undefined) => number;
    issueState: () => { state?: "open" | "resolved" };
  };

  // A release's icon as a data URL, or null: no studio (no stored files), no icon, or files that can't be read.
  const iconOf = (hash: string): string | null => {
    const dataDir = api.studio()?.dataDir;
    if (!dataDir) return null;
    try {
      return releaseDocs(dataDir, hash).icon;
    } catch {
      return null;
    }
  };

  // Lazy default TreasuryService so host boot works without changing composition/host.ts,
  // while unit tests can still inject a custom service via api.treasury.
  let defaultTreasury: TreasuryService | null = null;
  const treasury = (): TreasuryService => {
    if (api.treasury) return api.treasury();
    if (!defaultTreasury) {
      const dataDir = api.studio()?.dataDir ?? process.env.AGENTIX_DATA_DIR ?? process.cwd();
      const systemSecrets = createSystemSecrets({
        db: api.db,
        masterKey: () => resolveMasterKey(dataDir, process.env.AGENTIX_MASTER_KEY),
      });
      defaultTreasury = createTreasuryService({ db: api.db, systemSecrets });
    }
    return defaultTreasury;
  };

  // Every route, by method and path. Bun matches them; each is guarded the same way by `guarded`.
  const ROUTES: Record<string, (c: Asked) => Promise<Response>> = {
    "POST /templates": async ({ db, body }) => {
        const asked = await body(CreateTemplateFile);
        const r = createTemplateFile(db, asked);
        return json({ ...r.template, state: r.state }, r.created ? 201 : 200);
    },
    "DELETE /templates/:id": async ({ db, num, at }) => {
        return json(deleteTemplateFile(db, num(at)));
    },
    "GET /templates": async ({ db, req, trading }) => {
        // The studio's list (build plan 9.2e): one entry per distinct strategy file across deployments,
        // the current sector's first. Instruments are read per entry from the thread's own answer and
        // simply not answered when the thread won't say — no tick is invented.
        const page = new URLSearchParams(new URL(req.url).search);
        const sid = page.get("sector_id");
        const sectorId = sid !== null && Number.isInteger(Number(sid)) && Number(sid) > 0 ? Number(sid) : undefined;
        const entries = listTemplateFiles(db, sectorId === undefined ? {} : { sectorId });
        // The cache holds only what the thread answers (tick/lot/min); `via` is
        // the pair's own name, attached per pair — two templates sharing this
        // (orb, assets, mode) must not inherit each other's via.
        const instrumentsByKey = new Map<string, Promise<{ tick_size: string; lot_step: string; min_qty: string } | null>>();
        const MAX_IN_FLIGHT = 8;
        const queue: { run: () => Promise<void> }[] = [];
        let inFlight = 0;
        const enqueue = <T,>(fn: () => Promise<T>): Promise<T> =>
          new Promise<T>((resolve, reject) => {
            queue.push({ run: () => fn().then(resolve, reject).then(() => {}, () => {}) });
            pump();
          });
        const pump = () => {
          while (inFlight < MAX_IN_FLIGHT && queue.length) {
            const item = queue.shift()!;
            inFlight++;
            item.run().finally(() => {
              inFlight--;
              pump();
            });
          }
        };
        const out = await Promise.all(
          entries.map(async (e) => {
            const instruments: { via: string; tick_size: string; lot_step: string; min_qty: string }[] = [];
            for (const pair of e.pairs) {
              try {
                const key = `${e.orb_id}|${pair.assets.join("|")}|${pair.mode}`;
                let pending = instrumentsByKey.get(key);
                if (!pending) {
                  pending = enqueue(() => trading().instrumentFor(e.orb_id, pair.assets as [string, string], pair.mode)).then(
                    (i) => ({ tick_size: i.tick_size, lot_step: i.lot_step, min_qty: i.min_qty }),
                    () => null,
                  );
                  instrumentsByKey.set(key, pending);
                }
                const hit = await pending;
                if (hit) instruments.push({ via: pair.via, ...hit });
              } catch {
                continue; // this pair, this orb: nothing to show beside the fields. The check is never held up by it.
              }
            }
            return { name: e.name, hash: e.hash, file: e.file, sectors: e.sectors, created_at: e.created_at, updated_at: e.updated_at, template_id: e.template_id, state: e.state, instruments };
          }),
        );
        return json(out);
    },
    "POST /templates/check": async ({ db, body }) => {
        // The studio's save check (9.2e): the file against the installed surface, the composer's answer verbatim.
        const asked = await body(z.object({ file: z.string() }));
        return json(composerCheck(asked.file, installedSurface(db).surface));
    },
    "GET /composer/order-schema": async ({ db, req }) => {
        const q = new URL(req.url).searchParams;
        const trade = q.get("trade") ?? "";
        const mode = q.get("mode") ?? "spot";
        const orderType = q.get("order_type") ?? "";
        return json(composerOrderSchema(installedSurface(db).surface, trade, mode, orderType));
    },
    "GET /market/bars": async ({ db, req }) => handleMarketBars({ db, req, tools: api.tools?.() }),
    "GET /missions/:id/bars": async ({ db, req, num, at }) => {
        const missionId = num(at);
        const m = getMission(db, missionId);
        if (!m) return json({ error: `no mission ${missionId}` }, 404);
        const q = new URL(req.url).searchParams;
        const interval = q.get("interval") ?? "1m";
        const to = Number(q.get("to") ?? Date.now());
        const from = Number(q.get("from") ?? (to - 3 * 3600_000));
        const rawAssets = q.get("assets");
        let assets: [string, string] = ["paper:sol", "paper:usdc"];
        if (rawAssets) {
            const parts = rawAssets.split(",").map((s) => s.trim()).filter(Boolean);
            if (parts.length === 2) assets = [parts[0]!, parts[1]!];
        } else {
            const act = row(z.object({ trade: z.string().nullable() }), db.query("SELECT trade FROM actions WHERE mission_id = ? AND kind = 'trade' AND trade IS NOT NULL ORDER BY id ASC LIMIT 1").get(missionId));
            if (act?.trade) {
                try {
                    const parsed = z.record(z.string(), z.object({ assets: z.array(z.string()).optional() })).safeParse(JSON.parse(act.trade));
                    const first = parsed.success ? Object.values(parsed.data)[0] : undefined;
                    if (Array.isArray(first?.assets) && first.assets.length === 2) {
                        assets = [first.assets[0]!, first.assets[1]!];
                    }
                } catch {}
            }
        }
        const laneOrb = m.deployment_id !== null
            ? row(z.object({ orb_id: z.number() }), db.query("SELECT o.id AS orb_id FROM deployment_bindings b JOIN orbs o ON o.instance_id = b.instance_id WHERE b.deployment_id = ? AND b.stopped_at IS NULL ORDER BY b.handle LIMIT 1").get(m.deployment_id))?.orb_id
            : undefined;
        const orbId = homeOrbOf(db, missionId) ?? orbsOf(db, missionId)[0] ?? laneOrb;
        if (!orbId) return json({ items: [], simulated: true, interval, assets });
        const sub = row(
            z.object({ id: z.number(), sector_id: z.number(), name: z.string(), release_hash: z.string() }),
            db.query(`SELECT i.id, i.sector_id, i.thread AS name, i.release_hash FROM orbs o JOIN instances i ON i.id = o.instance_id JOIN thread_registry r ON r.hash = i.release_hash WHERE o.id = ? AND i.state = 'attached' AND json_extract(r.manifest, '$.capabilities.market_data') IS NOT NULL LIMIT 1`).get(orbId),
        );
        const toolCaller = api.tools?.();
        if (!sub || !toolCaller) return json({ items: [], simulated: true, interval, assets });
        try {
            const res = await toolCaller.call(
                `${sub.name}.bars`,
                { assets, interval, from, to },
                { host: true, target: { kind: "instance", instanceId: sub.id, sectorId: sub.sector_id, thread: sub.name, releaseHash: sub.release_hash, orbId } },
            );
            const obj = z.record(z.string(), z.unknown()).safeParse(res);
            return json({ ...(obj.success ? obj.data : { items: [] }), interval, assets, thread: sub.name });
        } catch (err) {
            return json({ items: [], simulated: true, interval, assets, thread: sub.name, error: err instanceof Error ? err.message : String(err) });
        }
    },
    "POST /deployments/preview-wiring": async ({ db, body }) => {
        const PreviewWiringIn = z.object({
          file: z.string().optional(),
          version_id: z.number().int().positive().optional(),
          sector_id: z.number().int().positive().nullable().optional(),
          orb_id: z.number().int().positive().nullable().optional(),
          lanes: z.record(z.string(), z.number().int().positive()).nullable().optional(),
          compare_to_deployment_id: z.number().int().positive().nullable().optional(),
        });
        const input = await body(PreviewWiringIn);
        return json(previewWiring(db, input));
    },
    "POST /deployments": async ({ db, requireStudio, body }) => {
        const asked = await body(CreateDeployment);
        // An idempotent retry returns the deployment already made, before fitting: fitting is
        // answered against today's lane world, which may no longer match the original POST.
        const seen = existingDeployment(db, asked.command_id, canonicalHash(asked));
        if (seen) return json(deploymentView(db, seen), 200);
        if (asked.ask !== undefined) {
            if (asked.orb_id === undefined) return json({ error: "an ask names its orb" }, 400);
            const r = createFromAsk(db, { command_id: asked.command_id, orb_id: asked.orb_id, ask: asked.ask }, { modelReady: api.fitting()?.available() ?? false });
            return json(r.deployment, r.created ? 201 : 200);
        }
        if (asked.version_id === undefined) return json({ error: "identifying which template to run is required, or an ask" }, 400);
        const r = createDeployment(db, { ...asked, version_id: asked.version_id }, null, { modelReady: api.fitting()?.available() ?? false });
        return json(r.deployment, r.created ? 201 : 200);
    },
    "GET /deployments": async ({ db, req }) => {
        const page = new URLSearchParams(new URL(req.url).search);
        const sid = page.get("sector_id");
        if (sid !== null) {
            const parsed = Number(sid);
            if (!Number.isInteger(parsed) || parsed <= 0) return json({ error: "sector_id must be a positive integer" }, 400);
            return json(listDeployments(db, { sectorId: parsed }));
        }
        return json(listDeployments(db, {}));
    },
    "POST /deployments/:id/chat": async ({ db, body, num, at }) => {
        return json(deploymentChat(db, { deployment_id: num(at), text: (await body(Chat)).text }), 202);
    },
    "GET /deployments/:id": async ({ db, num, at }) => {
        return json(readDeployment(db, num(at)));
    },
    "POST /deployments/:id/approve": async ({ db, body, num, at }) => {
        return json(approveDeployment(db, num(at), (await body(Approve)).values_hash));
    },
    "POST /deployments/:id/decline": async ({ db, num, at }) => {
        return json(declineDeployment(db, num(at)));
    },
    "POST /deployments/:id/pause": async ({ db, num, at }) => {
        return json(pauseDeployment(db, num(at)));
    },
    "POST /deployments/:id/resume": async ({ db, num, at }) => {
        return json(resumeDeployment(db, num(at)));
    },
    "POST /deployments/:id/undeploy": async ({ db, trading, body, num, at }) => {
        const { close } = await body(Undeploy);
        const d = undeployDeployment(db, num(at), close);
        if (close && d.state === "winding_down") await trading().exitScope(d.sector_id, { kind: "strategy", id: d.id }, { kind: "user" });
        return json(readDeployment(db, num(at)));
    },
    "POST /deployments/:id/upgrade": async ({ db, body, num, at }) => {
        const asked = await body(Upgrade);
        return json(holdUpgrade(db, num(at), asked.version));
    },
    "POST /deployments/:id/upgrade/approve": async ({ db, body, num, at }) => {
        return json(approveUpgrade(db, num(at), (await body(Approve)).values_hash));
    },
    "POST /templates/:id/chat": async ({ db, body, num, at }) => {
        const asked = await body(TemplateChat);
        return json(templateChat(db, { sector_id: asked.sector_id, template_id: num(at), text: asked.text }), 202);
    },
    "POST /templates/:id/copy": async ({ db, body, num, at }) => {
        const asked = await body(CopyGroup);
        return json(copyGroup(db, { sector_id: asked.sector_id, template_id: num(at), from: asked.from, to: asked.to, rename: asked.rename }), 202);
    },
    "POST /templates/save-group": async ({ db, body }) => {
        const asked = await body(SaveGroup);
        const r = saveGroupAsTemplate(db, {
          command_id: asked.command_id,
          name: asked.name,
          group: asked.group,
          uses: asked.uses,
          inputs: asked.inputs,
          rooms: asked.rooms,
        });
        return json(r, r.created ? 201 : 200);
    },
    "POST /templates/proposals/:entry/approve": async ({ db, num, at }) => {
        return json(approveProposal(db, num(at)));
    },
    "POST /templates/proposals/:entry/reject": async ({ db, num, at }) => {
        return json(rejectProposal(db, num(at)));
    },
    "POST /tests": async ({ db, requireStudio, body }) => {
        const asked = await body(CreateTest);
        // Every value it would run under must be an open value the strategy file states; one it
        // doesn't is refused here, to you, not mid-run.
        const versionFile = fileOfVersion(db, asked.version_id);
        if (versionFile !== null) {
          const open = openValuesOfFile(versionFile).map((o) => o.name);
          for (const name of [...Object.keys(asked.values ?? {}), ...Object.keys(asked.sweep ?? {})]) if (!open.includes(name)) throw new Refusal(400, `this strategy has no open value called ${name}`);
        }
        const r = createTest(db, { ...asked, ...(asked.costs ? { costs: asked.costs as CostSettings } : {}) });
        if (r.created) await requireStudio().enqueueTest(r.id);
        return json(testView(db, r.id), r.created ? 201 : 200);
    },
    "POST /deployments/:id/compare": async ({ requireStudio, body, num, at }) => {
        // What the scout's gates were worth over a period the deployment ran live (build plan 8.2b):
        // two tests of its version, both reports saved, with the difference in USD.
        const asked = await body(Compare);
        return json(await requireStudio().compare(num(at), asked.from, asked.to));
    },
    "GET /tests": async ({ db, req }) => {
        const url = new URL(req.url);
        const rawVer = url.searchParams.get("version_id");
        const rawLim = url.searchParams.get("limit");
        const versionId = rawVer !== null && rawVer !== "" ? Number(rawVer) : null;
        if (versionId !== null && (!Number.isInteger(versionId) || versionId <= 0)) throw new Refusal(400, "version_id must be a positive integer");
        const limit = rawLim !== null && rawLim !== "" ? Math.min(100, Math.max(1, Number(rawLim) || 20)) : 20;
        const Row = z.object({ id: z.number(), version_id: z.number(), state: z.string(), report: z.string().nullable(), reason: z.string().nullable(), created_at: z.number() });
        const list = z.array(Row).parse(
          versionId !== null
            ? db.query("SELECT id, version_id, state, report, reason, created_at FROM tests WHERE version_id = ? ORDER BY id DESC LIMIT ?").all(versionId, limit)
            : db.query("SELECT id, version_id, state, report, reason, created_at FROM tests ORDER BY id DESC LIMIT ?").all(limit),
        );
        return json(list.map((t) => ({ ...t, report: t.report ? JSON.parse(t.report) : null })));
    },
    "GET /tests/:id": async ({ db, num, at }) => {
        return json(testView(db, num(at)));
    },
    "POST /tests/:id/cancel": async ({ db, num, at }) => {
        const t = testView(db, num(at));
        if (!isOneOf(TEST_CANCELLABLE, t.state)) throw new Refusal(409, `test ${t.id} is ${t.state}`);
        moveTest(db, t.id, t.state, "cancelled");
        return json(testView(db, t.id));
    },
    "POST /orbs/:id/accept_balances": async ({ db, requireStudio, num, at }) => {
        const orb = orbs.requireNotArchived(orbs.getOrb(db, num(at)));
        await requireStudio().accept(orb);
        return json(standingKills(db, orb.sector_id));
    },
    "POST /missions/:id/accept_position": async ({ db, trading, requireStudio, num, at, req }) => {
        const id = num(at);
        if (!getMission(db, id)) throw new Refusal(404, `no mission ${id}`);
        // Zero bytes means "no orb named" (existing callers). Byte length, not decoded text: a BOM-only
        // body decodes to nothing and must still fail. Any nonempty body must name an orb — a missing
        // orb_id is a 400, never silent inference.
        let orbId: number | undefined;
        const raw = new Uint8Array(await req.arrayBuffer());
        if (raw.length) {
          let parsed: unknown;
          try {
            parsed = JSON.parse(new TextDecoder("utf-8", { ignoreBOM: true }).decode(raw));
          } catch {
            throw new Refusal(400, "the body is not JSON");
          }
          const checked = z.strictObject({ orb_id: z.number().int().positive() }).safeParse(parsed);
          if (!checked.success) throw new Refusal(400, z.prettifyError(checked.error));
          orbId = checked.data.orb_id;
        }
        await requireStudio().acceptPosition(id, orbId);
        return json(trading().view(getMission(db, id)!));
    },
    "POST /orbs/:id/outside_care": async ({ db, requireStudio, body, num, at }) => {
        const orb = orbs.requireNotArchived(orbs.getOrb(db, num(at)));
        requireStudio().outsideCare(orb, (await body(OutsideCare)).assets);
        return json(standingKills(db, orb.sector_id));
    },
    "POST /orbs/:id/adopt": async ({ db, trading, requireStudio, body, num, at }) => {
        const orb = orbs.requireNotArchived(orbs.getOrb(db, num(at)));
        const { assets, qty, command_id } = await body(Adopt);
        const { mission, created } = await requireStudio().adopt(orb, assets, qty, command_id);
        return json(trading().view(mission), created ? 201 : 200);
    },
    "POST /orbs/:id/drills": async ({ db, requireStudio, body, num, at }) => {
        const orb = orbs.requireNotArchived(orbs.getOrb(db, num(at)));
        const drill = await body(Drill);
        if (!onPaper(db, orb.id)) throw new Refusal(409, "only a paper orb runs drills");
        append(db, { sector_id: orb.sector_id, mission_id: null, type: "drill", by: { kind: "user" }, content: { orb_id: orb.id, drill } });
        await requireStudio().drill(orb.id, drill);
        return json({ ok: true });
    },
    "GET /missions": async ({ db, req }) => {
        const page = new URL(req.url).searchParams;
        const states = (page.get("state") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
        const machine = stateSchema(missionMachine);
        for (const s of states) if (!machine.safeParse(s).success) throw new Refusal(400, `no mission state ${s}`);
        const numOr = (k: string) => { const v = page.get(k); return v === null ? undefined : Number(v); };
        return json(listMissions(db, { states, from: numOr("from"), to: numOr("to"), after: numOr("after") ?? 0, limit: numOr("limit") ?? 500 }));
    },
    "GET /missions/:id": async ({ db, trading, num, at }) => {
        const m = getMission(db, num(at));
        if (!m) throw new Refusal(404, `no mission ${at}`);
        const view = trading().view(m);
        const hb = missionHeartbeat(db, { id: m.id, deployment_id: m.deployment_id, state: m.state, assets: view.assets });
        let closeInfo: { realized?: unknown; closed_by?: string | null } = {};
        if (m.state === "closed") {
            const closedRow = db.query("SELECT content FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'mission.closed' ORDER BY seq DESC LIMIT 1").get(m.sector_id, m.id) as { content: string } | null;
            if (closedRow) {
                const parsed = JSON.parse(closedRow.content) as { realized?: unknown; by?: string };
                closeInfo = { realized: parsed.realized ?? realizedFromFills(db, m.sector_id, m.id) ?? [], closed_by: parsed.by ?? null };
            }
        }
        const [figures, last_price] = await Promise.all([
            missionFigures(db, m, api.valuation()),
            missionLastPrices(db, m, view.assets, api.valuation()),
        ]);
        return json({ ...view, ...hb, ...closeInfo, figures, last_price });
    },
    "POST /missions/:id/close": async ({ trading, body, num, at }) => {
        return json(trading().view(await trading().close(num(at), undefined, undefined, { part: (await body(CloseMission)).part })));
    },
    "GET /sectors/:id/issues": async ({ db, num, at, issueState }) => {
        return json(issuesList(db, { sectorId: num(at), ...issueState() }));
    },
    "GET /issues": async ({ db, issueState }) => {
        return json(issuesList(db, issueState()));
    },
    "GET /issues/:id": async ({ num, at }) => {
        return json(api.officer().view(num(at)));
    },
    "POST /issues/:id/chat": async ({ body, num, at }) => {
        return json({ seq: api.officer().chat(num(at), (await body(Chat)).text) }, 202);
    },
    "POST /issues/:id/dismiss": async ({ db, num, at }) => {
        closeReview(db, num(at), "you looked and waved it away", { kind: "user" });
        return json(api.officer().view(num(at)));
    },
    "POST /adjustments/:id/approve": async ({ db, num, at }) => {
        return json(await approveAdjustment(db, api.sandboxesForIssues(), num(at)));
    },
    "POST /adjustments/:id/reject": async ({ db, body, num, at }) => {
        return json(rejectAdjustment(db, num(at), (await body(Reject)).note));
    },
    "POST /actions/:id/approve": async ({ body, at }) => {
        const trading = api.trading();
        if (!trading) throw new Refusal(503, "trading is not running");
        // Decision 68: `min_out` (base-unit integer string) is required for `unpriced_token` holds
        // and ignored for any other hold.
        const parsed = await body(z.object({ min_out: z.string().optional() })).catch(() => ({ min_out: undefined }));
        return json(await trading.approveAction(at, { min_out: parsed.min_out }));
    },
    "POST /actions/:id/decline": async ({ body, at }) => {
        const trading = api.trading();
        if (!trading) throw new Refusal(503, "trading is not running");
        const parsed = await body(z.object({ reason: z.string().optional() })).catch(() => ({ reason: undefined }));
        return json(trading.declineAction(at, parsed.reason));
    },
    "POST /missions/:id/chat": async ({ body, num, at }) => {
        return json({ seq: api.managers().chat(num(at), (await body(Chat)).text) }, 202);
    },
    "POST /missions/:id/checkins": async ({ db, body, num, at }) => {
        return json(setCheckin(db, num(at), (await body(Checkin)).every_ms));
    },
    "DELETE /missions/:id/checkins": async ({ db, num, at }) => {
        return json(stopCheckin(db, num(at)));
    },
    "POST /missions/:id/answer": async ({ db, body, num, at }) => {
        const a = await body(Answer);
        const r = await answerUserQuestion(db, num(at), a.block, a.answer, { deliver: api.blockTool() });
        if (r.late) throw new Refusal(409, "the deadline passed: your answer was recorded as no");
        return json({ seq: r.seq });
    },
    "GET /missions/:id/journal": async ({ db, req, num, at }) => {
        const mission = num(at);
        if (!getMission(db, mission)) throw new Refusal(404, `no mission ${mission}`);
        const page = new URL(req.url).searchParams;
        return json(readMissionJournal(db, mission, Number(page.get("after") ?? 0), Number(page.get("limit") ?? 500)));
    },
    "POST /journal/:id/feedback": async ({ db, body, num, at }) => {
        const f = await body(z.object({ rating: z.enum(["up", "down"]).optional(), comment: z.string().max(2000).optional() }));
        if (!db.query("SELECT 1 FROM journal WHERE id = ?").get(num(at))) throw new Refusal(404, `no journal entry ${num(at)}`);
        if (f.rating === undefined && f.comment === undefined) throw new Refusal(400, "a rating, a comment, or both");
        return json({ seq: rateEntry(db, num(at), f) }, 202);
    },
    "POST /missions/:id/stop": async ({ trading, body, num, at }) => {
        return json(trading().view(await trading().armStop(num(at), (await body(ArmStop)).trigger_price)));
    },
    "POST /actions/:id/write_off": async ({ trading, body, at }) => {
        return json(trading().writeOff(at, (await body(WriteOff)).note));
    },
    "GET /sectors/:id/journal": async ({ db, req, num, at }) => {
        return json(readJournal(db, sectors.getSector(db, num(at)).id, Number(new URL(req.url).searchParams.get("after") ?? 0)));
    },
    "GET /sectors/:id/stream": async ({ db, req, num, at }) => {
        return stream(api, sectors.getSector(db, num(at)).id, req.headers.get("last-event-id"));
    },
    "GET /price_source": async ({ db }) => {
        return json({ thread: priceSource(db) });
    },
    "PUT /price_source": async ({ db, body }) => {
        const { thread } = await body(PriceSource);
        setPriceSource(db, thread);
        return json({ thread });
    },
    "POST /sectors/:id/value": async ({ db, body, num, at }) => {
        const sector = sectors.getSector(db, num(at));
        const b = await body(ValueOf);
        const v = api.valuation();
        if (!v) throw new Refusal(503, "the host isn't running threads, so nothing can be priced");
        try {
          const r = await v.value(Money.from(b.money), { mode: sector.mode === "paper" ? "sector" : "live", sectorId: sector.id, at: b.at });
          return json({ usd: r.usd.toWire(), as_of: r.as_of, source: r.source, closed: r.closed });
        } catch (error) {
          if (error instanceof NoValue) throw new Refusal(409, error.message);
          throw error;
        }
    },
    "GET /sectors/:id/value": async ({ db, num, at }) => {
        const sector = sectors.getSector(db, num(at));
        const v = api.valuation();
        if (!v) throw new Refusal(503, "the host isn't running threads, so nothing can be priced");
        const mode = sector.mode === "paper" ? "paper" : "sector";
        const views = createMoneyViews({
          db,
          price: async (asset, o) => { try { const { quote, source } = await v.quoteOf(asset, { mode, at: o.at, sectorId: o.sectorId, orbId: o.orbId }); return { bid: quote.bid, ask: quote.ask, as_of: quote.as_of, closed: quote.closed === true, source }; } catch { return null; } },
          prices: async (assets, o) => {
            const out = new Map<string, Price | { error: string }>();
            try {
              const batch = await v.quotesOf(assets, { mode, at: o.at, sectorId: o.sectorId, orbId: o.orbId });
              for (const [asset, entry] of batch) out.set(asset, "quote" in entry ? { bid: entry.quote.bid, ask: entry.quote.ask, as_of: entry.quote.as_of, closed: entry.quote.closed === true, source: entry.source } : { error: entry.error });
            } catch (error) {
              const msg = error instanceof Error ? error.message : String(error);
              for (const asset of assets) out.set(asset, { error: msg });
            }
            return out;
          },
        });
        return json(await views.sectorValue(sector.id));
    },
    "GET /orbs/:id/value": async ({ db, num, at }) => {
        const orb = orbs.requireNotArchived(orbs.getOrb(db, num(at)));
        const v = api.valuation();
        if (!v) throw new Refusal(503, "the host isn't running threads, so nothing can be priced");
        const mode = sectors.getSector(db, orb.sector_id).mode === "paper" ? "paper" : "sector";
        const views = createMoneyViews({
          db,
          price: async (asset, o) => { try { const { quote, source } = await v.quoteOf(asset, { mode, at: o.at, sectorId: o.sectorId, orbId: o.orbId }); return { bid: quote.bid, ask: quote.ask, as_of: quote.as_of, closed: quote.closed === true, source }; } catch { return null; } },
          prices: async (assets, o) => {
            const out = new Map<string, Price | { error: string }>();
            try {
              const batch = await v.quotesOf(assets, { mode, at: o.at, sectorId: o.sectorId, orbId: o.orbId });
              for (const [asset, entry] of batch) out.set(asset, "quote" in entry ? { bid: entry.quote.bid, ask: entry.quote.ask, as_of: entry.quote.as_of, closed: entry.quote.closed === true, source: entry.source } : { error: entry.error });
            } catch (error) {
              const msg = error instanceof Error ? error.message : String(error);
              for (const asset of assets) out.set(asset, { error: msg });
            }
            return out;
          },
        });
        return json(await views.orbValue(orb.id));
    },
    "GET /sectors/:id/figures": async ({ db, num, at }) => {
        const sector = sectors.getSector(db, num(at));
        const v = api.valuation();
        if (!v) throw new Refusal(503, "the host isn't running threads, so nothing can be priced");
        const mode = sector.mode === "paper" ? "paper" : "sector";
        const views = createMoneyViews({
          db,
          price: async (asset, o) => { try { const { quote, source } = await v.quoteOf(asset, { mode, at: o.at, sectorId: o.sectorId, orbId: o.orbId }); return { bid: quote.bid, ask: quote.ask, as_of: quote.as_of, closed: quote.closed === true, source }; } catch { return null; } },
          prices: async (assets, o) => {
            const out = new Map<string, Price | { error: string }>();
            try {
              const batch = await v.quotesOf(assets, { mode, at: o.at, sectorId: o.sectorId, orbId: o.orbId });
              for (const [asset, entry] of batch) out.set(asset, "quote" in entry ? { bid: entry.quote.bid, ask: entry.quote.ask, as_of: entry.quote.as_of, closed: entry.quote.closed === true, source: entry.source } : { error: entry.error });
            } catch (error) {
              const msg = error instanceof Error ? error.message : String(error);
              for (const asset of assets) out.set(asset, { error: msg });
            }
            return out;
          },
        });
        return json(await views.figures(sector.id));
    },
    "GET /bus": async (_) => {
        return json({ ...(api.bus()?.stats() ?? { subjects: {}, subscribers: [] }), rooms: api.rooms?.()?.listeners() ?? [], room_counts: api.rooms?.()?.counts() ?? {} });
    },
    "GET /sectors/:id/kills": async ({ db, num, at }) => {
        return json(standingKills(db, sectors.getSector(db, num(at)).id));
    },
    "GET /sectors/:id/missions": async ({ db, num, at }) => {
        const sector = sectors.getSector(db, num(at));
        return json(await missionsOfSector(db, sector.id, api.valuation()));
    },
    "POST /sectors/:id/kill": async ({ db, trading, body, num, at }) => {
        const id = sectors.getSector(db, num(at)).id;
        const b = await body(Kill);
        return json(await trading().kill(id, b.scope, b.level, b.why), 201);
    },
    "POST /sectors/:id/lift": async ({ db, trading, body, num, at }) => {
        return json(trading().lift(sectors.getSector(db, num(at)).id, (await body(Lift)).id));
    },
    "GET /tradespace/policy": async ({ db }) => {
        return json(tradespacePolicy.getTradespacePolicy(db));
    },
    "PUT /tradespace/policy": async ({ db, requireStudio, body }) => {
        const policy = await body(TradespacePolicy);
        // Checked when they change, so one that can't run is refused here, to you, instead of
        // failing on every check after.
        for (const t of policy.thresholds ?? []) if (!thresholdCompiles(t.code)) throw new Refusal(400, `threshold ${t.id} can't be compiled`);
        return json(tradespacePolicy.setTradespacePolicy(db, policy));
    },
    "PUT /sectors/:id/policy": async ({ db, requireStudio, body, num, at }) => {
        const id = sectors.getSector(db, num(at)).id;
        const policy = await body(SectorPolicy);
        if (policy.expectations !== undefined) {
            const checked = ExpectationTable.safeParse(policy.expectations);
            if (!checked.success) throw new Refusal(400, `expectations: ${z.prettifyError(checked.error)}`);
        }
        // A threshold the composer can't compile is refused here, to you, instead of
        // failing on every check after.
        for (const t of policy.thresholds ?? []) if (!thresholdCompiles(t.code)) throw new Refusal(400, `threshold ${t.id} can't be compiled`);
        return json(sectors.setPolicy(db, id, policy));
    },
    "PUT /orbs/:id/policy": async ({ db, body, num, at }) => {
        const orb = orbs.getOrb(db, num(at));
        const policy = await body(OrbPolicy);
        if (policy.expectations !== undefined) {
            const checked = ExpectationTable.safeParse(policy.expectations);
            if (!checked.success) throw new Refusal(400, `expectations: ${z.prettifyError(checked.error)}`);
        }
        return json(orbs.setPolicy(db, orb, policy));
    },
    "GET /threads": async ({ db }) => {
        return json(listReleases(db).map((r) => ({ ...publicRelease(r), icon: iconOf(r.hash), ...(r.state === "revoking" ? { waiting: waitingOn(db, r.hash) } : {}) })));
    },
    // What a release shows and never runs: its README, CHANGELOG and icon, from its hash-checked files.
    "GET /threads/:id/docs": async ({ db, requireStudio, at }) => {
        const rel = byHash(db, at);
        if (!rel) throw new Refusal(404, `no release ${at}`);
        return Response.json(releaseDocs(requireStudio().dataDir, rel.hash), {
          headers: { "Cache-Control": "private, max-age=31536000, immutable" },
        });
    },
    "GET /threads/:id/assets": async ({ db, at, req }) => {
        const rel = byHash(db, at) ?? installedRelease(db, at);
        if (!rel) throw new Refusal(404, `no thread or release ${at}`);
        const tools = api.tools?.();
        if (!tools) throw new Refusal(503, "tools are not available");
        const sp = new URL(req.url).searchParams;
        const networkParam = sp.get("network") ?? undefined;
        const assetsParam = sp.get("assets");
        const queryParam = sp.get("query") ?? undefined;
        const afterParam = sp.get("after") ?? undefined;
        const limitRaw = sp.get("limit");
        const limitParam = limitRaw !== null ? Number(limitRaw) : undefined;
        const orbIdRaw = sp.get("orb_id");
        const orbId = orbIdRaw !== null ? Number(orbIdRaw) : undefined;

        let allowedNetworks: Set<string> | null = null;
        if (orbId !== undefined && Number.isInteger(orbId) && orbId > 0) {
          const netRows = db
            .query<{ network: string }, [number]>(
              `SELECT an.network
               FROM address_networks an
               JOIN orb_addresses oa ON oa.id = an.address_id
               WHERE oa.orb_id = ? AND oa.released_at IS NULL`,
            )
            .all(orbId);
          if (netRows.length > 0) {
            allowedNetworks = new Set(netRows.map((r) => r.network));
          }
        }

        const input: Record<string, unknown> = {};
        if (networkParam) input.network = networkParam;
        else if (allowedNetworks && allowedNetworks.size === 1) input.network = [...allowedNetworks][0];
        if (assetsParam) input.assets = assetsParam.split(",").map((s) => s.trim()).filter(Boolean);
        if (queryParam) input.query = queryParam;
        if (afterParam) input.after = afterParam;
        if (limitParam !== undefined && Number.isFinite(limitParam) && limitParam > 0) input.limit = limitParam;

        const res = await tools.call(
          `${rel.name}.assets`,
          input,
          { host: true, target: { kind: "public", thread: rel.name, releaseHash: rel.hash } },
        );
        // Surface unapproved networks declared in this thread's sign.chains so the PairPicker can
        // let the owner ask the thread to add them via EIP-3085 (Decision 78).
        let unapproved_networks: Array<{ network: string; name: string; pending_issue_id: number | null }> | undefined;
        if (orbId !== undefined && Number.isInteger(orbId) && orbId > 0) {
          const signChains = rel.manifest.capabilities.sign?.chains ?? [];
          const unapproved = signChains.filter((c) => !allowedNetworks?.has(c));
          if (unapproved.length > 0) {
            const chainNames = new Map(
              db
                .query<{ caip2: string; name: string }, []>("SELECT caip2, name FROM chains")
                .all()
                .map((r) => [r.caip2, r.name]),
            );
            const openPropRows = db
              .query<{ id: number; blocked: string | null }, [number]>(
                "SELECT id, blocked FROM issues WHERE orb_id = ? AND kind = 'network_proposed' AND state = 'open'",
              )
              .all(orbId);
            const pendingByNet = new Map<string, number>();
            const BlockedNetwork = z.object({ network: z.string().optional() });
            for (const pr of openPropRows) {
              try {
                const parsed = pr.blocked ? BlockedNetwork.safeParse(JSON.parse(pr.blocked)) : null;
                if (parsed?.success && parsed.data.network) pendingByNet.set(parsed.data.network, pr.id);
              } catch { /* ignore malformed */ }
            }
            unapproved_networks = unapproved.map((net) => ({
              network: net,
              name: chainNames.get(net) ?? net,
              pending_issue_id: pendingByNet.get(net) ?? null,
            }));
          }
        }
        if (allowedNetworks && res && typeof res === "object" && "items" in res && Array.isArray(res.items)) {
          const filtered = res.items.filter(
            (item: unknown) =>
              item !== null &&
              typeof item === "object" &&
              (!("network" in item) || item.network === null || allowedNetworks!.has(String(item.network))),
          );
          return json({ ...res, items: filtered, ...(unapproved_networks ? { unapproved_networks } : {}) });
        }
        if (res && typeof res === "object" && unapproved_networks) {
          return json({ ...res, unapproved_networks });
        }
        return json(res);
    },
    "GET /sandboxes": async (_) => {
        return json(api.sandboxes());
    },
    // Instance secrets (12.6b): serves both orb instances and data-thread instances. Nothing here reads a value back.
    "PUT /instances/:id/secrets/:sub": async ({ db, body, num, at, sub }) => {
      const instanceId = num(at);
      const inst = row(
        z.object({
          id: z.number(),
          sector_id: z.number(),
          thread: z.string(),
          release_hash: z.string(),
          state: z.string(),
          sector_state: z.string(),
          orb_id: z.number().nullable(),
          orb_state: z.string().nullable(),
        }),
        db
          .query(
            `SELECT i.id, i.sector_id, i.thread, i.release_hash, i.state,
                    s.state AS sector_state, o.id AS orb_id, o.state AS orb_state
             FROM instances i
             JOIN sectors s ON s.id = i.sector_id
             LEFT JOIN orbs o ON o.instance_id = i.id
             WHERE i.id = ?`,
          )
          .get(instanceId),
      );
      if (!inst) throw new Refusal(404, `no instance ${instanceId}`);
      if (inst.state !== "attached") throw new Refusal(409, `instance ${instanceId} is not active`);
      if (inst.sector_state !== "active") throw new Refusal(409, `sector ${inst.sector_id} is archived`);
      if (inst.orb_id !== null && inst.orb_state === "archived") throw new Refusal(409, `orb ${inst.orb_id} is archived`);
      if (!byHash(db, inst.release_hash)?.manifest.permissions.includes("secrets")) {
        throw new Refusal(400, `${inst.thread} does not declare the secrets permission`);
      }
      const { value } = await body(z.object({ value: z.string(), thread: z.string().optional() }));
      const name = decodeURIComponent(sub);
      try {
        await api.secrets().put({ instance_id: inst.id }, name, value);
      } catch (error) {
        if (error instanceof SecretRefused) throw new Refusal(400, error.message);
        throw error;
      }
      append(db, {
        sector_id: inst.sector_id,
        mission_id: null,
        type: "secret.stored",
        by: { kind: "user" },
        content: { instance_id: inst.id, ...(inst.orb_id !== null ? { orb_id: inst.orb_id } : {}), thread: inst.thread, name },
      });
      return json({ instance_id: inst.id, thread: inst.thread, name });
    },
    "DELETE /instances/:id/secrets/:sub": async ({ db, num, at, sub }) => {
      const instanceId = num(at);
      const inst = row(
        z.object({
          id: z.number(),
          sector_id: z.number(),
          thread: z.string(),
          state: z.string(),
          sector_state: z.string(),
          orb_id: z.number().nullable(),
          orb_state: z.string().nullable(),
        }),
        db
          .query(
            `SELECT i.id, i.sector_id, i.thread, i.state,
                    s.state AS sector_state, o.id AS orb_id, o.state AS orb_state
             FROM instances i
             JOIN sectors s ON s.id = i.sector_id
             LEFT JOIN orbs o ON o.instance_id = i.id
             WHERE i.id = ?`,
          )
          .get(instanceId),
      );
      if (!inst) throw new Refusal(404, `no instance ${instanceId}`);
      if (inst.state !== "attached") throw new Refusal(409, `instance ${instanceId} is not active`);
      if (inst.sector_state !== "active") throw new Refusal(409, `sector ${inst.sector_id} is archived`);
      if (inst.orb_id !== null && inst.orb_state === "archived") throw new Refusal(409, `orb ${inst.orb_id} is archived`);
      const name = decodeURIComponent(sub);
      try {
        api.secrets().delete({ instance_id: inst.id }, name);
      } catch (error) {
        if (error instanceof SecretRefused) throw new Refusal(400, error.message);
        throw error;
      }
      return json({ instance_id: inst.id, thread: inst.thread, name, deleted: true });
    },
    // One of an instance's own tools (manifest.tools), for its panel's `init` and `data-ask="tool:…"`/`"download:…"`
    // (docs/reference/threads/panels.mdx). Never a capability's tool: nothing here can move money.
    "POST /instances/:id/tools/:sub": async ({ db, body, num, at, sub }) => {
      const instanceId = num(at);
      const inst = row(
        z.object({ id: z.number(), sector_id: z.number(), thread: z.string(), release_hash: z.string(), state: z.string(), sector_state: z.string(), orb_id: z.number().nullable() }),
        db
          .query(
            `SELECT i.id, i.sector_id, i.thread, i.release_hash, i.state, s.state AS sector_state, o.id AS orb_id
             FROM instances i JOIN sectors s ON s.id = i.sector_id LEFT JOIN orbs o ON o.instance_id = i.id
             WHERE i.id = ?`,
          )
          .get(instanceId),
      );
      if (!inst) throw new Refusal(404, `no instance ${instanceId}`);
      if (inst.state !== "attached") throw new Refusal(409, `instance ${instanceId} is not active`);
      if (inst.sector_state !== "active") throw new Refusal(409, `sector ${inst.sector_id} is archived`);
      const name = decodeURIComponent(sub);
      const manifest = byHash(db, inst.release_hash)?.manifest;
      if (!manifest?.tools || !Object.hasOwn(manifest.tools, name)) throw new Refusal(404, `${inst.thread} has no tool of its own called ${name}`);
      const tools = api.tools?.();
      if (!tools) throw new Refusal(503, "tools are not available");
      const input = (await body(z.unknown())) ?? {};
      try {
        const output = await tools.call(
          `${inst.thread}.${name}`,
          input,
          {
            host: true,
            target: { kind: "instance", instanceId: inst.id, sectorId: inst.sector_id, thread: inst.thread, releaseHash: inst.release_hash, orbId: inst.orb_id },
          },
          { deadlineMs: 45_000, urgent: true },
        );
        return json({ output });
      } catch (error) {
        if (error instanceof CallRefused) throw new Refusal(404, error.message);
        if (error instanceof CallFailed) {
          const status = error.error.kind === "invalid" || error.error.kind === "refused" ? 400 : 503;
          throw new Refusal(status, error.message, { error: error.error });
        }
        throw error;
      }
    },
    "GET /instances/:id/secrets": async ({ db, num, at }) => {
      const instanceId = num(at);
      const inst = row(z.object({ id: z.number(), thread: z.string() }), db.query("SELECT id, thread FROM instances WHERE id = ?").get(instanceId));
      if (!inst) throw new Refusal(404, `no instance ${instanceId}`);
      return json({ instance_id: inst.id, thread: inst.thread, secrets: api.secrets().list({ instance_id: inst.id }) });
    },
    "GET /instances/:id/consumers": async ({ db, num, at }) => {
      const instanceId = num(at);
      const SandboxEntry = z.object({
        id: z.string(),
        thread: z.string(),
        orb_id: z.number().nullable(),
        instance_id: z.number().nullable().optional(),
        release_hash: z.string(),
        state: z.string(),
        pid: z.number(),
        in_flight_calls: z.number().optional(),
      });
      const rawList = api.sandboxes();
      const parsedList = z.array(SandboxEntry).safeParse(rawList);
      const liveList = parsedList.success
        ? parsedList.data.map((s) => ({
            ...s,
            instance_id: s.instance_id ?? null,
            in_flight_calls: s.in_flight_calls ?? 0,
          }))
        : [];
      return json(
        resolveInstanceConsumers(
          db,
          { listeners: () => api.rooms?.()?.listeners() ?? [] },
          { list: () => liveList },
          instanceId,
        ),
      );
    },
    "GET /orbs/:id/account": async ({ db, num, at }) => {
        // The account's own totals as the venue last stated them (statement rule 5, reconciliation rule 8), or null.
        const orb = orbs.getOrb(db, num(at));
        return json(venueTotalsOf(db, orb.id));
    },
    "GET /orbs/:id/balances": async ({ db, num, at }) => {
        // It can start a worker, so like any other work it waits for the door.
        const state = api.status().state;
        if (state !== "open") return json({ error: `the host is ${state}` }, 503);
        const orb = orbs.requireNotArchived(orbs.getOrb(db, num(at)));
        const v = api.valuation();
        // Every holding is answered, priced or unpriced with the reason (valuation rule 2; permutations: read balances
        // on a created orb is 200): with no threads running, nothing can be priced, and each asset says so.
        if (!v) return json(await createMoneyViews({ db, price: async () => { throw new NoValue("the host isn't running threads, so nothing can be priced"); } }).orbBalances(orb.id));
        const mode = sectors.getSector(db, orb.sector_id).mode === "paper" ? "paper" : "sector";
        const views = createMoneyViews({
          db,
          price: async (asset, o) => { try { const { quote, source } = await v.quoteOf(asset, { mode, at: o.at, sectorId: o.sectorId, orbId: o.orbId }); return { bid: quote.bid, ask: quote.ask, as_of: quote.as_of, closed: quote.closed === true, source }; } catch { return null; } },
          prices: async (assets, o) => {
            const out = new Map<string, Price | { error: string }>();
            try {
              const batch = await v.quotesOf(assets, { mode, at: o.at, sectorId: o.sectorId, orbId: o.orbId });
              for (const [asset, entry] of batch) out.set(asset, "quote" in entry ? { bid: entry.quote.bid, ask: entry.quote.ask, as_of: entry.quote.as_of, closed: entry.quote.closed === true, source: entry.source } : { error: entry.error });
            } catch (error) {
              const msg = error instanceof Error ? error.message : String(error);
              for (const asset of assets) out.set(asset, { error: msg });
            }
            return out;
          },
        });
        return json(await views.orbBalances(orb.id));
    },
    "GET /orbs/:id/networks": async ({ db, num, at }) => {
        const orb = orbs.getOrb(db, num(at));
        const inst = orb.instance_id
          ? row(
              z.object({ id: z.number(), thread: z.string(), release_hash: z.string() }),
              db.query("SELECT id, thread, release_hash FROM instances WHERE id = ?").get(orb.instance_id),
            )
          : null;
        const rel = (inst ? byHash(db, inst.release_hash) : null) ?? installedRelease(db, orb.network);
        const signChains: readonly string[] = rel?.manifest.capabilities.sign?.chains ?? [];
        const addrRows = db
          .query<{ id: string; chain_type: string; address: string }, [number]>(
            "SELECT id, chain_type, address FROM orb_addresses WHERE orb_id = ? AND released_at IS NULL",
          )
          .all(orb.id);
        const addrIds = addrRows.map((a) => a.id);
        const enabledByNet = new Map<string, { gasReserve: string | null; addedBy: string; addedAt: string; addressId: string }>();
        if (addrIds.length > 0) {
          const placeholders = addrIds.map(() => "?").join(", ");
          const netRows = db
            .query<{ address_id: string; network: string; gas_reserve: string | null; added_by: string; added_at: number }, string[]>(
              `SELECT address_id, network, gas_reserve, added_by, added_at FROM address_networks WHERE address_id IN (${placeholders})`,
            )
            .all(...addrIds);
          for (const nr of netRows) {
            enabledByNet.set(nr.network, {
              gasReserve: nr.gas_reserve,
              addedBy: nr.added_by,
              addedAt: new Date(nr.added_at).toISOString(),
              addressId: nr.address_id,
            });
          }
        }
        const chainRows = new Map(
          db
            .query<{ caip2: string; name: string; native: string; nodes: string }, []>(
              "SELECT caip2, name, native, nodes FROM chains",
            )
            .all()
            .map((r) => [r.caip2, r]),
        );
        const pendingByNet = new Map<string, number>();
        const openProps = db
          .query<{ id: number; blocked: string | null }, [number]>(
            "SELECT id, blocked FROM issues WHERE orb_id = ? AND kind = 'network_proposed' AND state = 'open'",
          )
          .all(orb.id);
        const BlockedNetwork = z.object({ network: z.string().optional() });
        for (const pr of openProps) {
          try {
            const p = pr.blocked ? BlockedNetwork.safeParse(JSON.parse(pr.blocked)) : null;
            if (p?.success && p.data.network) pendingByNet.set(p.data.network, pr.id);
          } catch { /* ignore */ }
        }
        const ordered = [...new Set([...signChains, ...enabledByNet.keys()])];
        const networks = ordered.map((net) => {
          const chain = chainRows.get(net);
          const enabled = enabledByNet.get(net) ?? null;
          const isSolana = net.startsWith("solana:");
          const nativeSymbol = chain?.native ?? (isSolana ? "SOL" : "ETH");
          const nativeDecimals = isSolana ? 9 : 18;
          const defaultGasReserve = isSolana ? "0.05" : nativeSymbol === "HSK" ? "0.1" : "0.01";
          return {
            network: net,
            name: chain?.name ?? net,
            nativeSymbol,
            nativeDecimals,
            defaultGasReserve,
            enabled: enabled !== null,
            gasReserve: enabled?.gasReserve ?? null,
            addedBy: enabled?.addedBy ?? null,
            pendingIssueId: pendingByNet.get(net) ?? null,
            guardConfigured: true,
          };
        });
        return json({ orb_id: orb.id, thread: orb.network, networks });
    },
    "POST /orbs/:id/networks/request": async ({ db, num, at, body }) => {
        const state = api.status().state;
        if (state !== "open") return json({ error: `the host is ${state}` }, 503);
        const orb = orbs.requireNotArchived(orbs.getOrb(db, num(at)));
        const sector = sectors.getSector(db, orb.sector_id);
        if (sector.mode !== "live") {
          throw new Refusal(400, "paper orbs do not have chain wallet networks");
        }
        const asked = await body(RequestOrbNetwork);
        const tools = api.tools?.();
        if (!tools) throw new Refusal(503, "tools are not available");
        const inst = orb.instance_id
          ? row(
              z.object({ id: z.number(), sector_id: z.number(), thread: z.string(), release_hash: z.string(), state: z.string() }),
              db.query("SELECT id, sector_id, thread, release_hash, state FROM instances WHERE id = ?").get(orb.instance_id),
            )
          : null;
        if (!inst || inst.state !== "attached") {
          throw new Refusal(409, `orb ${orb.id} does not have an attached network thread instance`);
        }
        const rel = byHash(db, inst.release_hash) ?? installedRelease(db, inst.thread);
        const signChains: readonly string[] = rel?.manifest.capabilities.sign?.chains ?? [];
        if (!signChains.includes(asked.network)) {
          throw new Refusal(400, `${inst.thread} does not declare ${asked.network} in sign.chains`);
        }
        const AddNetworkResult = z.object({ network: z.string(), status: z.enum(["approved", "proposed"]) });
        const res = AddNetworkResult.parse(await tools.call(
          `${inst.thread}.add_network`,
          { network: asked.network },
          {
            host: true,
            target: {
              kind: "instance",
              instanceId: inst.id,
              sectorId: inst.sector_id,
              thread: inst.thread,
              releaseHash: inst.release_hash,
              orbId: orb.id,
            },
          },
        ));
        if (res.status === "approved") {
          return json({ status: "approved", network: res.network }, 200);
        }
        const openIssue = db
          .query<{ id: number }, [number, string]>(
            "SELECT id FROM issues WHERE orb_id = ? AND kind = 'network_proposed' AND state = 'open' AND json_extract(blocked, '$.network') = ? ORDER BY id DESC LIMIT 1",
          )
          .get(orb.id, asked.network);
        const view = openIssue ? api.officer().view(openIssue.id) : null;
        return json(
          {
            status: "proposed",
            network: res.network,
            issue_id: openIssue?.id ?? null,
            proposal: view && "payload" in view ? view.payload : null,
            host_chain: view && "host_chain" in view ? view.host_chain : null,
          },
          202,
        );
    },
    "GET /sectors": async ({ db }) => {
        return json(sectors.listSectors(db));
    },
    "POST /sectors": async ({ db, body }) => {
        const { sector, created } = sectors.createSector(db, await body(CreateSector));
        return json(sector, created ? 201 : 200);
    },
    "GET /sectors/:id": async ({ db, num, at }) => {
        return json(sectors.getSector(db, num(at)));
    },
    "PATCH /sectors/:id": async ({ db, body, num, at }) => {
        return json(sectors.updateSector(db, num(at), await body(UpdateSector)));
    },
    "POST /sectors/:id/archive": async ({ db, num, at }) => {
        return json(sectors.archiveSector(db, num(at)));
    },
    // Which threads a sector installed (host-issues-threads M4; context/workers/tasks/host-issues-threads-m4.md).
    "GET /sectors/:id/threads": async ({ db, num, at }) => {
        return json(sectorThreads.listSectorThreads(db, num(at)).map((t) => sectorThreadView(t, iconOf(t.release.hash))));
    },
    "POST /sectors/:id/threads/:sub/install": async ({ db, num, at, sub }) => {
        return json(sectorThreadView(sectorThreads.installSectorThread(db, num(at), sub)));
    },
    "DELETE /sectors/:id/threads/:sub": async ({ db, num, at, sub }) => {
        return json(sectorThreadView(sectorThreads.uninstallSectorThread(db, num(at), sub)));
    },
    "GET /sectors/:id/orbs": async ({ db, num, at }) => {
        return json(orbs.listOrbs(db, sectors.getSector(db, num(at)).id));
    },
    "GET /wallet/providers": async () => {
        return json({ providers: treasury().listProviders() });
    },
    "GET /sectors/:id/treasury/providers": async ({ num, at }) => {
        return json({ providers: treasury().listProviderConnections(num(at)) });
    },
    "POST /sectors/:id/treasury/providers/test": async ({ db, num, at, body }) => {
        sectors.getSector(db, num(at));
        const input = await body(TestProviderConnection);
        return json(await treasury().testProviderConnection(input));
    },
    "POST /sectors/:id/treasury/providers": async ({ num, at, body }) => {
        const input = await body(CreateProviderConnection);
        const connection = await treasury().createProviderConnection(num(at), input);
        return json({ connection }, 201);
    },
    "GET /sectors/:id/treasury/providers/:sub": async ({ num, at, sub }) => {
        return json({ connection: treasury().getProviderConnection(num(at), decodeURIComponent(sub)) });
    },
    "POST /sectors/:id/treasury/providers/:sub/health": async ({ num, at, sub }) => {
        return json(await treasury().checkProviderConnectionHealth(num(at), decodeURIComponent(sub)));
    },
    "GET /sectors/:id/treasury/orbs": async ({ num, at }) => {
        return json(treasury().listOrbs(num(at)));
    },
    "POST /sectors/:id/treasury/addresses/:sub/networks": async ({ num, at, sub, body }) => {
        const input = await body(AddAddressNetwork);
        const network = await treasury().addAddressNetwork(num(at), decodeURIComponent(sub), {
          network: input.network as `eip155:${string}` | `solana:${string}`,
          gasReserve: input.gasReserve,
          issueId: input.issueId,
        });
        return json({ network }, 201);
    },
    "POST /sectors/:id/treasury/export": async ({ num, at, body }) => {
        const input = await body(ExportAddressKey);
        return json(await treasury().exportKey(num(at), input));
    },
    "POST /sectors/:id/treasury/withdraw": async ({ db, num, at, body }) => {
        const sectorId = sectors.getSector(db, num(at)).id;
        const input = await body(TreasuryWithdraw);
        const orb = orbs.getOrb(db, input.orbId);
        if (orb.sector_id !== sectorId) {
          throw new Refusal(404, `orb ${input.orbId} not found in sector ${sectorId}`);
        }
        const result = await treasury().withdraw({
          sectorId,
          ...input,
          chain: input.chain as `eip155:${string}`,
          tokenAddress: input.tokenAddress as `0x${string}` | undefined,
        });
        return json({ ...result, transfer: result }, 201);
    },
    "POST /sectors/:id/treasury/orb-to-orb": async ({ db, num, at, body }) => {
        const sectorId = sectors.getSector(db, num(at)).id;
        const input = await body(TreasuryOrbToOrb);
        const fromOrb = orbs.getOrb(db, input.fromOrbId);
        const toOrb = orbs.getOrb(db, input.toOrbId);
        if (fromOrb.sector_id !== sectorId || toOrb.sector_id !== sectorId) {
          throw new Refusal(404, `orb not found in sector ${sectorId}`);
        }
        const result = await treasury().transferBetweenOrbs({
          ...input,
          chain: input.chain as `eip155:${string}`,
          tokenAddress: input.tokenAddress as `0x${string}` | undefined,
        });
        return json({ ...result, transfer: result }, 201);
    },
    "GET /treasury/chains": async () => {
        return json({ chains: treasury().listChains() });
    },
    "PUT /treasury/chains/:id": async ({ at, body }) => {
        const input = await body(UpdateTreasuryChain);
        return json({ chain: treasury().updateChain(decodeURIComponent(at), input) });
    },
    "POST /treasury/chains/:id/health": async ({ at }) => {
        return json(await treasury().checkChainHealth(decodeURIComponent(at)));
    },
    "POST /orbs": async ({ db, body }) => {
        const asked = await body(CreateOrb);
        const { wallet: walletReq, ...orbInput } = asked;
        // Run all orb creation checks BEFORE asking an engine to make an address (Bug 5 / P8).
        const checked = orbs.checkCreateOrb(db, orbInput);
        const provisioningIds: string[] = [];
        let provisionedAccount: { id: string; address: string } | null = null;
        let provisionedGasReserve: string | null = null;
        if (walletReq && !checked.existing) {
          const sector = sectors.getSector(db, asked.sector_id);
          if (sector.mode !== "live") {
            throw new Refusal(400, "paper orbs cannot be provisioned with a wallet");
          }
          const release = listReleases(db).find((r) => r.name === asked.network && r.state === "installed");
          const custody = release?.manifest.network?.custody ?? null;
          if (custody === "wallet") {
            const signChains = release?.manifest.capabilities.sign?.chains ?? [];
            const t = treasury();
            // Group required networks by chain type (12.3l M1: one address per chain type).
            const chainsByType = new Map<"eip155" | "solana", string[]>();
            const isCaip2 = (s: string): s is `${"eip155" | "solana"}:${string}` => /^(eip155|solana):.+/.test(s);
            for (const c of signChains) {
              const ct = isCaip2(c) ? chainTypeOf(c).namespace : "eip155";
              const list = chainsByType.get(ct) ?? [];
              list.push(c);
              chainsByType.set(ct, list);
            }
            if (chainsByType.size === 0) chainsByType.set("eip155", []);

            // Validate provider coverage for the initial chain(s) being activated at orb creation (P2).
            const plan: Array<{ chainType: "eip155" | "solana"; connId: string; chains: string[] }> = [];
            for (const [chainType, chains] of chainsByType) {
              const connId = walletReq.provider_connections?.[chainType] ?? walletReq.provider_connection_id;
              if (!connId) {
                throw new Refusal(400, `missing provider connection for chain type "${chainType}"`);
              }
              await t.validateProviderCoversChains(asked.sector_id, connId, chains.slice(0, 1));
              plan.push({ chainType, connId, chains });
            }

            const baseProvId = walletReq.provisioning_id ?? asked.command_id;
            for (const item of plan) {
              const provId = plan.length === 1 ? baseProvId : `${baseProvId}:${item.chainType}`;
              const normalizedGasReserve =
                walletReq.gas_reserve !== undefined
                  ? parseGasReserveWei(walletReq.gas_reserve, item.chainType === "solana" ? 9 : 18).toString()
                  : undefined;
              if (provisionedGasReserve === null) provisionedGasReserve = normalizedGasReserve ?? null;
              const acct = await t.provisionOrbAddress({
                sectorId: asked.sector_id,
                providerConnectionId: item.connId,
                orbId: null,
                chainType: item.chainType,
                network: item.chains[0] as `eip155:${string}` | `solana:${string}` | undefined,
                gasReserve: normalizedGasReserve,
                provisioningId: provId,
                label: asked.name,
              });
              provisioningIds.push(provId);
              if (!provisionedAccount) provisionedAccount = acct;
            }
          }
        }
        let orbResult: { orb: ReturnType<typeof orbs.createOrb>["orb"]; created: boolean };
        try {
          orbResult = orbs.createOrb(db, orbInput);
        } catch (err) {
          for (const pid of provisioningIds) {
            treasury().releaseUnboundProvisionedAccount(pid);
          }
          throw err;
        }
        const { orb, created } = orbResult;
        if (provisioningIds.length > 0) {
          for (const pid of provisioningIds) {
            const bound = treasury().bindProvisionedAccount(pid, orb.id);
            if (bound && !provisionedAccount) provisionedAccount = bound;
          }
        } else if (walletReq && checked.existing) {
          const existingProvId = walletReq.provisioning_id ?? asked.command_id;
          const bound = treasury().bindProvisionedAccount(existingProvId, orb.id);
          if (bound) provisionedAccount = bound;
        }
        // The orb is committed. A failure here must not report that it wasn't: the next boot,
        // or asking to connect, picks it up (10 F04).
        if (orb.state === "created") await api.onOrbCreated(orb.id).catch((e) => console.error(`[orbs] ${e.message}`));
        const payload = provisionedAccount
          ? {
              ...orb,
              address: provisionedAccount.address,
              wallet_account_id: provisionedAccount.id,
              wallet: {
                id: provisionedAccount.id,
                address: provisionedAccount.address,
                gas_reserve: provisionedGasReserve ?? "0",
              },
            }
          : orb;
        return json(payload, created ? 201 : 200);
    },
    "GET /orbs/:id": async ({ db, num, at }) => {
        return json(orbs.getOrb(db, num(at)));
    },
    "PATCH /orbs/:id": async ({ db, body, num, at }) => {
        return json(orbs.updateOrb(db, num(at), await body(UpdateOrb)));
    },
    "POST /orbs/:id/connect": async ({ db, num, at }) => {
        // Automatic retries give up eventually. This asks again, and it is safe to repeat.
        const orb = orbs.requireNotArchived(orbs.getOrb(db, num(at)));
        if (orb.state === "created") await api.onOrbCreated(orb.id);
        return json(orb);
    },
    "POST /orbs/:id/archive": async ({ db, num, at }) => {
        const orb = orbs.archiveOrb(db, num(at));
        await api.stopSandboxes(orb.id); // nothing may run for an archived orb
        return json(orb);
    },
    "POST /orbs/:id/deposit": async ({ db, body, num, at }) => {
        const orb = orbs.getOrb(db, num(at));
        const { command_id, money } = await body(Deposit);
        return json(await api.deposit(orb.id, command_id, money));
    },
    "POST /threads/:id/trust": async ({ db, at }) => {
        const trusted = trustRelease(db, at);
        // Orbs whose thread moved to this release start again on the new code.
        const moved = rows(z.object({ orb_id: z.number() }), db.query("SELECT o.id AS orb_id FROM instances i JOIN orbs o ON o.instance_id = i.id WHERE i.release_hash = ? AND i.state = 'attached'").all(trusted.hash));
        for (const { orb_id } of moved) await api.stopSandboxes(orb_id, trusted.name);
        return json(publicRelease(trusted));
    },
    "POST /threads/:id/decline": async ({ db, at }) => {
        return json(publicRelease(declineRelease(db, at)));
    },
    "POST /threads/:id/revoke": async ({ db, at, body }) => {
        revokeRelease(db, at, await body(Revoke));
        await api.leaveRevoked();
        return json(publicRelease(byHash(db, at)!));
    },
    "GET /threads/:id/ui/:sub": async ({ db, requireStudio, at, sub }) => {
        const rel = byHash(db, at);
        if (!rel) throw new Refusal(404, `no release ${at}`);
        if (isOneOf(RELEASE_UI_BLOCKED, rel.state)) {
          throw new Refusal(409, `release ${rel.hash.slice(0, 12)} is ${rel.state}`);
        }
        const { manifest, files } = loadRelease(requireStudio().dataDir, rel.hash);
        const payload = serveReleasePanel(manifest, files, rel.hash, sub);
        return Response.json(payload, {
          status: 200,
          headers: { "Cache-Control": "private, max-age=31536000, immutable" },
        });
    },
  };

  const num = (s: string | undefined) => {
    const n = Number(s);
    if (!Number.isInteger(n) || n <= 0) throw new Refusal(404, `no such id ${s}`);
    return n;
  };

  /** What every route shares: your token, an open database, a door that's open for what changes things, and one way to say no. */
  const safely = (work: () => Promise<Response> | Response) => async () => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof Refusal) return json({ error: error.message, ...error.details }, error.status);
      if (error instanceof Refused) return json({ error: error.message, step: error.step }, "status" in error && typeof error.status === "number" ? error.status : 409);
      if (error instanceof KillRefused) return json({ error: error.message }, 409);
      if (error instanceof ThreadUnavailable) return json({ error: error.message }, 502);
      stopIfBroken(error);
      console.error(error);
      return json({ error: "internal error" }, 500);
    }
  };

  const guarded = (handler: (c: Asked) => Promise<Response>) => async (req: Request & { params: Record<string, string> }) => {
    const app = appResponse(req);
    if (app) return app;
    return safely(async () => {
      if (!authorized(req, api.token)) return json({ error: "a valid token is required" }, 401);
      const db = api.db();
      if (!db) return json({ error: "the database isn't open" }, 503);
      if (req.method !== "GET") {
        const state = api.status().state;
        if (state !== "open") return json({ error: `the host is ${state}` }, 503);
      }
      return handler({
        req,
        db,
        at: req.params.at ?? "",
        sub: req.params.sub ?? "",
        num,
        trading: () => {
          const t = api.trading();
          if (!t) throw new Refusal(409, "the door needs the sandbox, which is off");
          return t;
        },
        requireStudio: () => {
          const s = api.studio();
          if (!s) throw new Refusal(409, "the reflex needs the sandbox, which is off");
          return s;
        },
        body: async (schema) => {
          const parsed = schema.safeParse(await req.json().catch(() => undefined));
          if (!parsed.success) throw new Refusal(400, z.prettifyError(parsed.error));
          return parsed.data;
        },
        issueState: () => {
          const state = stateSchema(issueMachine).safeParse(new URL(req.url).searchParams.get("state"));
          return state.success ? { state: state.data } : {};
        },
      });
    })();
  };


  // The app (9.1): only a browser page load gets the app front. A page load is a GET whose
  // Sec-Fetch-Dest is document, falling back to an Accept starting with text/html when
  // that header is absent. The app's own fetch calls never set either, so the API keeps
  // every answer it had — a navigation to an API-shaped path (/sectors/1) gets the
  // shell, never 401 JSON; a plain fetch there keeps its JSON. Files resolve inside
  // app/dist only; anything outside falls through to the shell.
  const APP_DIR = join(import.meta.dir, "../../../app/dist");

  function isPageLoad(req: Request): boolean {
    const dest = req.headers.get("sec-fetch-dest");
    if (dest === "document") return true;
    if (dest !== null) return false;
    // No sec-fetch metadata (an older browser, a desktop client): an explicit
    // text/html Accept AND no bearer token. Without the token check, an API
    // client asking for HTML would get the shell instead of its 401.
    if ((req.headers.get("authorization") ?? "").startsWith("Bearer ")) return false;
    return (req.headers.get("accept") ?? "").startsWith("text/html");
  }

  function appResponse(req: Request): Response | null {
    // Files first (G1), before the split: a browser <script>/<link>/<img> request
    // carries Sec-Fetch-Dest: script|style|image, never document, so every existing
    // file under app/dist answers regardless of the page rule below.
    if (req.method !== "GET" && req.method !== "HEAD") return null;
    const pathname = new URL(req.url).pathname;
    // G2: the page branch is GET only; HEAD never gets the shell.
    const page = req.method === "GET" && isPageLoad(req);
    // A file-shaped path (a dot in the last segment, or under /assets/) is looked
    // up; anything else that is not a page load is an API call, and it skips the
    // lookup entirely — a fetch to /sectors/1 must never touch the disk.
    const last = pathname.split("/").pop() ?? "";
    const fileNamed = last.includes(".") || pathname.startsWith("/assets/");
    if (!page && !fileNamed) return null;
    const name = pathname === "/" ? "index.html" : pathname.replace(/^\/+/, "");
    const file = resolve(APP_DIR, name);
    const inside = file === join(APP_DIR, "index.html") || file.startsWith(APP_DIR + sep);
    const real = inside && Bun.file(file).size > 0 ? Bun.file(file) : null;
    if (real) {
      const index = file === join(APP_DIR, "index.html");
      return new Response(real, {
        headers: {
          "content-security-policy": "frame-src 'none'",
          "content-type": real.type,
          "x-content-type-options": "nosniff",
          ...(index ? { "cache-control": "no-store" } : {}),
        },
      });
    }
    // An asset that isn't there is a 404, never the shell with a 200.
    if (pathname.startsWith("/assets/")) return json({ error: "not found" }, 404);
    // Only then the page rule: a page load gets the shell for any path.
    if (page) {
      const index = Bun.file(join(APP_DIR, "index.html"));
      if (index.size === 0) return null;
      return new Response(index, {
        headers: { "content-security-policy": "frame-src 'none'", "cache-control": "no-store" },
      });
    }
    return null;
  }

  const routes: Record<string, Record<string, ReturnType<typeof guarded>>> = {};
  for (const [key, handler] of Object.entries(ROUTES)) {
    const gap = key.indexOf(" ");
    (routes[key.slice(gap + 1).replace("/:id", "/:at")] ??= {})[key.slice(0, gap)] = guarded(handler);
  }

  return Bun.serve({
    hostname: api.hostname ?? "127.0.0.1",
    port: api.port,
    idleTimeout: 0, // a stream may be quiet for as long as nothing happens
    routes: {
      ...routes,
      "/health": { GET: () => json(api.status()) },
      "/ready": {
        GET: () => {
          const s = api.status();
          return json({ ready: s.state === "open", state: s.state, parts: api.parts() }, s.state === "open" ? 200 : 503);
        },
      },
    },
    // What no route matched. The app is served here (9.1), ahead of the token gate:
    // a browser page load gets the app's shell; every other request keeps the
    // same answer whether or not it exists, unless you hold the token.
    fetch: (req) => {
      const app = appResponse(req);
      if (app) return app;
      return safely(() => (authorized(req, api.token) ? json({ error: "not found" }, 404) : json({ error: "a valid token is required" }, 401)))();
    },
  });
}
