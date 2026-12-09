import type { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { serve, type Status } from "../api/server";
import { readiness } from "./readiness";
import type { Config } from "../infrastructure/config";
import { assertChecksMatch, migrate, openDatabase } from "../infrastructure/database";
import { acquireLock } from "../infrastructure/lock";
import { loadToken } from "../infrastructure/token";
import { createQueue, type HostQueue, type JobHandler } from "../infrastructure/queue";
import { Money, move, onBrokenRule, row, rows, singleFlight } from "@agentix/kernel";
import { DEPLOYMENT_UNAPPROVED, TEST_CANCELLABLE, hostMachine, type HostState } from "../lifecycle/machines";
import { createSecrets, createSystemSecrets, resolveMasterKey } from "../sandbox/secrets";
import { createSandboxes, type Sandboxes } from "../sandbox/sandboxes";
import { createInvocationRegistry } from "@agentix/wallet";
import { createTreasuryService } from "../wallet/treasury-service";
import { bookRevertedSend, createHostSignHandler } from "../wallet/sign-handler";
import { realThreads } from "../sandbox/caller";
import { discoverReleases } from "../threads/releases";
import { evaluateThreshold } from "../composer/wasm";
import { acceptBalances, acceptPosition, adoptPosition, markOutsideCare, noticeClockGap, noticeSilence, statementHeard } from "../reflex/reconcile";
import { createThresholds, type ThresholdRunner } from "../reflex/reflex";
import { createComposerManager, type ComposerManager } from "../composer/manager";
import { prepareAllRestartSaves } from "../composer/runtime";
import { killComposerProcs } from "../sandbox/composer-spawn";
import { expireUserAnswers, tickCheckins } from "../composer/checkins";
import { createMissionScouts, type MissionScouts } from "../agents/scout";
import { createFittingScout } from "../agents/fitting";
import { createTemplateScout } from "../agents/template";
import { toModel } from "../agents/model";
import { intervalMs } from "../reflex/bars";
import { createTest, moveTest, prepareBatch, readSetup, runInSandbox, type TestSetup } from "../reflex/studio";
import { runReplay, type ReplayReport, type Batch } from "../reflex/replay";
import { Refusal } from "../tradespace/errors";
import { createOfficer, type Officer } from "../agents/compliance";
import { createRunner } from "../agents/runner";
import { clearDust, closeDay, openOldDeploymentIssue, openRetiredAddressIssue, syncIssues } from "../reflex/adjustments";
import { stopOldDeployments } from "../reflex/winding";
import type { Valuation } from "../trading/valuation";
import { fittedOf, installedThreads, readDeployment, readVersion } from "../reflex/commands";
import { z } from "zod";
import { createValuation, NoValue, USD } from "../trading/valuation";
import { createBus, type Bus } from "../infrastructure/bus";
import { clockFor, clockMs, startClockRooms } from "../infrastructure/clock";
import { createGates } from "../infrastructure/gate";
import { createRooms, RoomRefused, unseenRoomBars, type RoomError, type RoomMessage, type Rooms } from "../infrastructure/rooms";
import { assetsSubject } from "../modes/assets";
import { readTrade } from "../modes";
import { Instrument } from "../threads/market";
import { getSector } from "../tradespace/sectors";
import { randomUUID } from "node:crypto";
import { createTools, type Tools } from "../infrastructure/tools";
import { declaredRooms, declaredTool, deliverTool } from "../infrastructure/declared";
import { ThreadError } from "@agentix/spec";
import { onPaper } from "../threads/paper";
import { append as appendJournal, journalRooms, journalWatcher, relayJournal } from "../trading/journal";
import { readBars } from "../reflex/bars";
import { createTrading, type Trading } from "../trading/trading";
import { measureBarLate } from "../trading/expectations";
import { setDemoMaxTrades, threadFor } from "../trading/door";
import { CONNECT_JOB, connectHandler, requeueUnconnected, type ThreadCaller } from "../tradespace/connect";

/**
 * Fidelity gaps on a compare report (D8): when comparing an older version of a deployment, surface
 * and fitted values are not snapshotted per version (`composer/store.ts:57`), so the older version
 * is replayed under the deployment's current surface and fitted values. Name that gap explicitly.
 */
export function compareFidelityGaps(replayedVersionId: number, currentVersionId: number): string[] {
  if (replayedVersionId === currentVersionId) return [];
  return [
    `version ${replayedVersionId} was replayed under the deployment's current surface and fitted values (current version ${currentVersionId}); surface and fitted values are not snapshotted per version`,
  ];
}

/** One recovery step. Each flow that has something to resolve adds its own. */
export type Recoverer = { name: string; run(db: Database): Promise<void> | void };

export class StoppedDuringBoot extends Error {}

type Deps = {
  recoverers?: Recoverer[];
  /** A test's hook: runs first in a stop's drain, so a fixture can make the drain fail. */
  beforeDrain?: () => void | Promise<void>;
  jobs?: Record<string, JobHandler>;
  /** The longest a rate limit is a wait. */
  gateMaxMs?: number;
  /** How often a paper orb with an order resting wakes. */
  /** Runs network threads. Real workerd by default; null means none, and orbs stay `created`. */
  threads?: ThreadCaller | null;
  connectBackoffMs?: number;
  callTimeoutMs?: number;
  /** Where the secrets' master key comes from. By default, the OS keychain. */
  masterKey?: () => Promise<Buffer | null>;
  sweepMs?: number;
  reflexMs?: number;
  /** A test's override of the 60 s silence limit, so tests stay fast. */
  statementSilentMs?: number;
  /** How often the officer reviews a batch of fills. */
  reviewEveryMs?: number;
  agentBudgetPerHour?: number;
  /** How long a worker for no orb (a block, a test's reads) may sit unused before it stops. */
  blockIdleMs?: number;
  log?: (event: string, detail?: Record<string, unknown>) => void;
};

const defaultLog = (event: string, detail: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ at: Date.now(), event, ...detail }));

// Importing this starts nothing. Everything happens in start(), in one fixed order:
//
//   lock → database → schema at head → note how the last run ended → thread releases → job file
//   → API (read-only) → recover → door opens → workers start
//
// stop() runs it backwards: stop admitting → drain jobs → API → database → lock.
const Id = z.object({ id: z.number() });
const OrbIds = z.object({ id: z.number(), sector_id: z.number() });
// How long an orb may stay silent before it is unverified (laws/reconciliation.mdx): one host safety law, never
// per thread, and not tied to how often the host rechecks. The Master, 2026-11-21, docs-drift #1.
export const STATEMENT_SILENT_MS = 60_000;

export type PriorCompareHalf = { id: number; state: string; report: string | null; version_id: number; command_id: string };

/** Extracts the shared attempt prefix (`compare:<uuid>`) from a compare half's `command_id`. */
export function compareAttemptOf(commandId: string): string | null {
  const m = /^(compare:[^:]+):[ab]$/.exec(commandId);
  return m ? m[1]! : null;
}

/**
 * F15: Reuse saved compare halves only when BOTH halves are `done` at `versionId` and were saved
 * in the same attempt (`compareAttemptOf` matches), so a retry after a failure never pairs a half
 * from one attempt's bars with a half run fresh in the next.
 */
export function reusableComparePair(
  scout: PriorCompareHalf | null | undefined,
  pass: PriorCompareHalf | null | undefined,
  versionId: number,
): { scout: PriorCompareHalf; pass: PriorCompareHalf } | null {
  if (!scout || !pass) return null;
  if (scout.state !== "done" || pass.state !== "done") return null;
  if (scout.version_id !== versionId || pass.version_id !== versionId) return null;
  const a = compareAttemptOf(scout.command_id);
  const b = compareAttemptOf(pass.command_id);
  if (!a || !b || a !== b) return null;
  return { scout, pass };
}

export function createHost(config: Config, deps: Deps = {}) {
  const log = deps.log ?? defaultLog;
  let state: HostState = "down";
  let db: Database | null = null;
  let queue: HostQueue | null = null;
  let server: ReturnType<typeof serve> | null = null;
  let sandboxes: Sandboxes | null = null;
  let trading: Trading | null = null;
  let thresholdRunner: ThresholdRunner | null = null;
  let officer: Officer | null = null;
  let valuation_: Valuation | null = null;
  let managers: MissionScouts | null = null;
  let fitting: ReturnType<typeof createFittingScout> | null = null;
  let template: ReturnType<typeof createTemplateScout> | null = null;
  let composer: ComposerManager | null = null;
  let bus: Bus | null = null;
  let stopClock: (() => void) | null = null;
  let rooms: Rooms | null = null;
  /** Joins the rooms the host reads now: set once the units hear (build plan 6.2c). */
  let roomsChanged: () => void = () => {};
  let tools: Tools | null = null;
  let unlock: (() => void) | null = null;
  let bootId: number | null = null;
  let previous = "first";
  let starting: Promise<void> | null = null;
  let stopRequested = false;
  /** Live compare halves a later retry cancels and awaits (build plan 8.2b). Per instance: separate hosts never share workers. */
  const liveCompares = new Map<number, { stop: () => void; settled: Promise<void> }>();
  let stopping: Promise<void> | null = null;

  const go = (to: HostState, also: Record<string, string | number | null> = {}) => {
    hostMachine.assert(state, to);
    if (db && bootId !== null) move(db, hostMachine, "boots", bootId, state, to, also);
    state = to;
    log("host", { state });
  };

  const status = (): Status => ({ state, port: server?.port ?? null, bootId, previous });

  const checkStop = () => {
    if (stopRequested) throw new StoppedDuringBoot("stopped during boot");
  };

  // A boot row that never reached `down` belonged to a process that died. Only the next boot
  // can write that, and the time it records is when we found out.
  function closeUnfinishedBoots(d: Database) {
    const last = d.query("SELECT id, state, ended FROM boots ORDER BY id DESC LIMIT 1").get() as
      | { id: number; state: HostState; ended: string | null }
      | null;
    const open = d.query("SELECT id, state FROM boots WHERE state != 'down'").all() as {
      id: number;
      state: HostState;
    }[];
    for (const b of open) {
      move(d, hostMachine, "boots", b.id, b.state, "down", {
        down_at: Date.now(),
        ended: "crash",
        reason: `the process died while ${b.state}`,
      });
    }
    if (last) previous = last.state === "down" ? (last.ended ?? "clean") : "crash";
  }

  async function boot() {
    mkdirSync(config.dataDir, { recursive: true });
    unlock = acquireLock(join(config.dataDir, "host.lock"));
    checkStop();

    const d = openDatabase(join(config.dataDir, "agentix.db"));
    db = d;
    const ran = migrate(d);
    assertChecksMatch(d);
    log("schema", { ran });
    closeUnfinishedBoots(d);
    discoverReleases(d, config.threadsDir, config.dataDir, log);
    // A rule of our own broke, so the record can't be trusted: stop loudly, and boot recovery picks up.
    onBrokenRule((error) => {
      log("broken-rule", { reason: error.message });
      console.error(`[host] stopping: ${error.message}`);
      void hostApi.stop("a rule of our own broke").finally(() => process.exit(1));
    });
    const b = createBus({ log });
    bus = b;
    // The two verbs (build plan 6.2a): rooms, and calls checked on the way in and out, sharing the old calls' gate.
    const gates = createGates({ maxMs: deps.gateMaxMs, log, onPaper: (orbId) => !!db && onPaper(db, orbId) });
    // A thread on the kit hears which of its rooms have listeners whenever that changes (build plan 6.2b).
    const rm = createRooms({ declared: () => [...declaredRooms(db), ...journalRooms()], log, onWanted: (instanceId, wanted) => { if (instanceId !== null) sandboxes?.roomsChanged(instanceId, wanted); }, onBarLate: (room, intervalMs_, barClose, sent) => { if (db) measureBarLate(db, { room, intervalMs: intervalMs_, barClose, sent }); } });
    rooms = rm;
    if (config.devMode) log("dev-mode", { says: "threads with hosts can reach this machine and its network" });
    setDemoMaxTrades(config.demoMaxTrades ?? null);
    const walletInvocations = createInvocationRegistry();
    const masterKey = deps.masterKey ?? (() => resolveMasterKey(config.dataDir, config.masterKey ?? null));
    const treasurySvc = createTreasuryService({
      db: () => db,
      systemSecrets: createSystemSecrets({
        db: () => db,
        masterKey,
      }),
    });
    // Boot-time retired addresses check (wallet-folders.md section 8): raises issue if any retired address holds balance.
    void treasurySvc
      .checkRetiredAddressesBalances((finding) => {
        if (db) openRetiredAddressIssue(db, finding);
      })
      .catch((e) =>
        log("retired-addresses-check-error", { message: e instanceof Error ? e.message : String(e) }),
      );
    // Boot-time unsettled wallet_sends recovery (12.3k M1): delegates to @agentix/wallet recover().
    void treasurySvc.recoverUnsettledSends().catch((e) =>
      log("wallet-recover-error", { message: e instanceof Error ? e.message : String(e) }),
    );
    const hostSign = createHostSignHandler({
      db: () => db,
      getProviderForConnection: treasurySvc.getProviderForConnection,
      invocations: walletInvocations,
      onJournal: (entry) => {
        if (!db) return;
        const act = db
          .query<{ sector_id: number; mission_id: number | null }, [string]>(
            "SELECT sector_id, mission_id FROM actions WHERE id = ?",
          )
          .get(entry.actionId);
        if (!act) return;
        try {
          appendJournal(db, {
            sector_id: act.sector_id,
            mission_id: act.mission_id,
            type: "wallet.signed",
            by: { kind: "door" },
            content: {
              action_id: entry.actionId,
              account_id: entry.accountId,
              chain: entry.chain,
              ...(entry.txHash ? { tx_hash: entry.txHash } : {}),
              ...(entry.blockNumber !== undefined ? { block_number: entry.blockNumber.toString() } : {}),
              status: entry.status,
              fee_wei: entry.feeWei.toString(),
              l1_fee_wei: entry.l1FeeWei.toString(),
              ...(entry.sponsor ? { sponsor: entry.sponsor } : {}),
            },
          });
          bookRevertedSend(db, entry);
        } catch (err) {
          log("wallet.signed.journal_error", { actionId: entry.actionId, error: String(err) });
        }
      },
    });
    const walletProvider = hostSign.buildWalletProvider();
    const sb = createSandboxes({ ...(deps.masterKey ? { secrets: createSecrets({ db: () => db, masterKey: deps.masterKey }) } : {}), masterKey: config.masterKey, devMode: config.devMode, dataDir: config.dataDir, db: () => db, log, idleMs: deps.blockIdleMs, gates, kit: { rooms: rm, tools: () => tools, declared: () => declaredRooms(db) }, walletProvider, invocations: walletInvocations, onHealth: (s, bad) => trading?.healthChanged(s, bad), onThreadSaid: (s, kind, standing) => trading?.threadSaid(s, kind, standing) });
    sandboxes = sb;
    void sb.secrets
      .resealLegacySecrets()
      .then((r) => {
        if (r.resealed > 0 || r.failed > 0) log("secrets.reseal", r);
      })
      .catch((err) => {
        log("secrets.reseal_skipped", { reason: err instanceof Error ? err.message : String(err) });
      });
    tools = createTools({ tool: (name, target) => declaredTool(db, name, target), deliver: (t, target, input, deadline) => deliverTool(db, sb, t, target, input, deadline), gates, log });
    const reading = deps.callTimeoutMs === undefined ? {} : { timeoutMs: deps.callTimeoutMs };
    const valuation = createValuation({ db: () => db, sandboxes: sb, timeoutMs: deps.callTimeoutMs });
    valuation_ = valuation;
    const evaluate = evaluateThreshold;
    trading = createTrading({ db: () => db, sandboxes: sb, log, callTimeoutMs: deps.callTimeoutMs, sweepMs: deps.sweepMs, drainMs: config.drainMs, valuation, evaluate, dataDir: config.dataDir });
    const t = trading;
    const model = toModel(config.model);
    const runner = createRunner({ model, ...(deps.agentBudgetPerHour !== undefined ? { budgetPerHour: deps.agentBudgetPerHour } : {}) });
    const cm = createComposerManager({ db: () => db, trading: () => trading, rooms: () => rooms, tools: () => tools, dataDir: config.dataDir, log });
    composer = cm;
    const mg = createMissionScouts({ db: () => db, runner, tools: () => tools, rooms: () => rooms, blockTool: cm.blockTool, log });
    managers = mg;
    const fs = createFittingScout({ db: () => db, runner, log, tools: () => tools, rooms: () => rooms });
    fitting = fs;
    template = createTemplateScout({ db: () => db, runner, tools: () => tools, rooms: () => rooms, log });
    const off = createOfficer({ db: () => db, runner, sandboxes: sb, tools: () => tools, valuation, log, ...(deps.reviewEveryMs !== undefined ? { reviewEveryMs: deps.reviewEveryMs } : {}) });
    officer = off;
    const r = createThresholds({ db: () => db, trading: t, evaluate, log });
    thresholdRunner = r;
    await sb.reapOrphans(); // workers left by a host that died
    await hostSign.recoverPendingSends(); // recover any in-flight wallet_sends without re-signing

    const row = d
      .query("INSERT INTO boots (state, pid, started_at) VALUES ('recovering', ?, ?) RETURNING id")
      .get(process.pid, Date.now()) as { id: number };
    bootId = row.id;
    state = "recovering";
    log("host", { state, bootId, previous });
    checkStop();

    const threads = deps.threads === undefined ? realThreads(sb) : deps.threads;
    const jobs = {
      ...deps.jobs,
      ...(threads ? { [CONNECT_JOB]: connectHandler(() => db, threads) } : {}),
      "test.run": async (data: unknown) => runStudioTest((data as { id: number }).id, sb),
    };
    const q = createQueue(join(config.dataDir, "jobs.db"), jobs);
    await q.open();
    queue = q;
    checkStop();

    const token = loadToken(join(config.dataDir, "api.token"));
    server = serve({
      hostname: config.hostname,
      port: config.port,
      token,
      secrets: () => sb.secrets,
      treasury: () => treasurySvc,
      status,
      db: () => db,
      parts: () =>
        readiness({
          database: db !== null,
          queue: queue !== null,
          threads: !!threads,
          sandbox: threads ? sb.readiness() : { status: "absent", reason: "turned off" },
          agents: model ? { status: "ready" } : { status: "absent", reason: "no model is set: AGENTIX_MODEL" },
        }),
      trading: () => (threads === null ? null : t),
      bus: () => bus,
      rooms: () => rooms,
      tools: () => tools,
      valuation: () => (threads === null ? null : valuation),
      managers: () => mg,
      blockTool: () => cm.blockTool,
      fitting: () => fs,
      officer: () => off,
      sandboxesForIssues: () => sb,
      studio: () =>
        threads === null
          ? null
          : {
              dataDir: config.dataDir,
              enqueueTest: async (id) => void (await q.add("test.run", { id })),
              accept: async (orb) => acceptBalances(db!, orb),
              acceptPosition: (missionId, orbId) => acceptPosition(db!, sb, missionId, orbId),
              outsideCare: (orb, assets) => markOutsideCare(db!, orb, assets),
              adopt: (orb, assets, qty, commandId) => adoptPosition(db!, sb, orb, assets, qty, commandId),
              drill: (orbId, drill) => sb.paperDrill(orbId, drill),
              compare: (deploymentId: number, from: number, to: number) => runCompare(deploymentId, from, to, sb, valuation),
            },
      sandboxes: () => sb.list(),
      stopSandboxes: (orbId, thread) => sb.stopFor(orbId, thread),
      leaveRevoked: () => trading?.leaveRevoked() ?? Promise.resolve(),
      balances: (orbId) => sb.statementOf(orbId, null),
      deposit: (orbId, id, money) => sb.paperDeposit(orbId, id, money),
      onOrbCreated: async (orbId) => {
        if (threads) await q.addRetrying(CONNECT_JOB, { orb_id: orbId }, 8, deps.connectBackoffMs ?? 2_000);
      },
    });
    log("listening", { port: server.port });
    log("address", { address: `http://127.0.0.1:${server.port}/#token=${token}` });

    const recoverers: Recoverer[] = [
      { name: "actions", run: (x: Database) => t.recover(() => prepareAllRestartSaves(x)) },
      {
        name: "issues",
        // What stood when the host went down still needs you.
        run: (x: Database) => {
          for (const { id } of rows(Id, x.query("SELECT id FROM sectors").all())) syncIssues(x, id);
        },
      },
      {
        name: "tests",
        // A test cut off by a crash is failed, and running it again costs nothing.
        run: (x: Database) => {
          for (const { id } of x.query("SELECT id FROM tests WHERE state = 'running'").all() as { id: number }[]) {
            moveTest(x, id, "running", "failed", { reason: "the host restarted during this test" });
          }
        },
      },
      ...(threads ? [{ name: "orbs still connecting", run: (x: Database) => requeueUnconnected(x, q, deps.connectBackoffMs) }] : []),
      ...(deps.recoverers ?? []),
    ];
    for (const r of recoverers) {
      checkStop();
      await r.run(d);
      log("recovered", { step: r.name });
    }
    checkStop();

    // Deployments from before strategy files are settled before the door opens (10.1e): nothing that answers a
    // request or a room has run yet. It reads only the database, so it runs with or without threads.
    stopOldDeployments(d, openOldDeploymentIssue, log);
    go("open", { opened_at: Date.now() });
    q.start();
    if (threads !== null) {
      t.startSweep();
      subscribeUnits(d, r, sb);
      r.checkThresholds();
      mg.tick();
      const orbs = rows(Id, d.query("SELECT id FROM orbs WHERE state = 'connected'").all());
      // Not awaited: a thread that won't start says so later, and doesn't keep the host from opening.
      for (const o of orbs) void sb.listening(o.id);
      const tickMs = deps.reflexMs ?? 1000;
      const clockRooms = startClockRooms({ rooms: rooms!, tickMs: Math.min(tickMs, 1000) });
      stopClock = () => clockRooms.stop();
    }
  }

  // Each unit runs on its own, so one slow thread delays only what depends on it. They hear what
  // happened on the bus; nothing re-reads on a timer.
  function subscribeUnits(d: Database, r: ThresholdRunner, sb: Sandboxes) {
    const recheckMs = (deps.reflexMs ?? 1000) * 5;
    // Rooms wake each independent watcher; its own cursor reads every entry by sector and seq (journal rule 10).
    relayJournal(d, rooms!, log);
    const heardJournal = (name: string, types: ((t: string) => boolean) | null, act: (sector: number) => void) => {
      const wake = journalWatcher(d, types, (entry) => act(entry.sector_id));
      for (const pattern of ["journal.{sector}", "journal.{sector}.{mission}"]) {
        rooms!.watch(pattern, { name }, (m) => wake(Number(m.room.split(".")[1])));
      }
    };
    heardJournal("thresholds", (t) => t === "fill" || t.startsWith("mission.") || t === "policy.changed", (s) => r.checkThresholds(s));
    heardJournal("managers", null, () => managers?.tick());
    heardJournal("fitting", (t) => t === "chat" || t === "deployment.fitting", () => fitting?.tick());
    heardJournal("template", (t) => t === "chat", () => template?.tick());
    heardJournal("issues", (t) => t === "kill" || t === "kill.lifted", (s) => syncIssues(d, s));
    heardJournal("the compliance officer", (t) => t === "issue.opened" || t === "issue.chat" || t === "adjustment.rejected", (s) => officer?.tick(s));
    const rm = rooms!;
    const orbOfInstance = (instanceId: number | null) =>
      instanceId === null
        ? null
        : row(OrbIds, d.query("SELECT id, sector_id FROM orbs WHERE instance_id = ? AND state = 'connected'").get(instanceId));
    // An orb's statement and its order reports are said whether or not anyone joined: the host watches
    // every one, from the moment it is said.
    rm.watch("statement.{thread}", { name: "reconciliation" }, async (msg, instanceId) => {
      const newest = "body" in msg ? msg.body[0] : undefined;
      if (newest === undefined && !("error" in msg)) return;
      const o = orbOfInstance(instanceId);
      if (!o) return;
      await statementHeard(d, sb, o, "error" in msg ? { error: msg.error } : newest, (id) => trading?.askAbout(id) ?? Promise.resolve());
      if (valuation_) await clearDust(d, valuation_, o);
    });
    rm.watch("orders.{thread}.report", { name: "the door" }, (msg, instanceId) => {
      const o = orbOfInstance(instanceId);
      if (!o) return;
      // The recent reports, newest first: applied oldest first. A report applied already moves nothing,
      // since a fill is a running total and a final action stays final (trading's `apply`).
      if ("body" in msg) for (const report of [...msg.body].reverse()) trading?.reported(o.id, report);
    });
    void composer?.tick();
    // The host's own rechecks hear a clock room (clock rule 4).
    const recheckRoom = clockFor(recheckMs);
    const recheckTickMs = clockMs(recheckRoom.slice(6)) ?? Math.max(recheckMs, 1000);
    rm.subscribe(recheckRoom, { last: 1, who: "host", name: "recheck" }, () => {
      if (!db) return;
      r.checkThresholds();
      void composer?.tick();
      tickCheckins(db);
      expireUserAnswers(db);
      managers?.tick();
      fitting?.tick();
      noticeClockGap(d, recheckTickMs);
      for (const orb of rows(OrbIds, d.query("SELECT id, sector_id FROM orbs WHERE state = 'connected'").all())) {
        noticeSilence(d, sb, orb, deps.statementSilentMs ?? STATEMENT_SILENT_MS);
        void sb.listening(orb.id);
      }
      officer?.tick();
      for (const { id } of rows(Id, d.query("SELECT id FROM sectors WHERE state = 'active'").all())) closeDay(d, id);
    });
  }

  function threadForOrb(d: Database, orbId: number) {
    const row = threadFor(d, orbId, "trade");
    return { release_hash: row.release_hash, name: row.name };
  }

  async function runStudioTest(id: number, sb: Sandboxes) {
    const d = db;
    if (!d) throw new Error("the database is closed");
    const t = d.query("SELECT state, setup, version_id FROM tests WHERE id = ?").get(id) as { state: string; setup: string; version_id: number };
    if (t.state !== "queued") return; // delivered twice, or cancelled: nothing to do
    moveTest(d, id, "queued", "running");
    const cancelled = () => stopRequested || !db || (d.query("SELECT state FROM tests WHERE id = ?").get(id) as { state: string }).state === "cancelled";
    try {
      const setup = readSetup(t.setup);
      let stopWatch: ReturnType<typeof setInterval> | null = null;
      const untilCancelled = new Promise<never>((_, reject) => {
        stopWatch = setInterval(() => {
          if (cancelled()) reject(new Error("cancelled"));
        }, 100);
      });
      untilCancelled.catch(() => {});
      let batch: Awaited<ReturnType<typeof prepareBatch>>;
      try {
        batch = await Promise.race([prepareBatch(d, sb, setup, cancelled, t.version_id), untilCancelled]);
      } finally {
        if (stopWatch) clearInterval(stopWatch);
      }
      if (cancelled()) return;
      const report = await runInSandbox({ id, batch, cancelled });
      if (!cancelled()) moveTest(d, id, "running", "done", { report });
    } catch (error) {
      if (stopRequested || !db) return;
      const still = (d.query("SELECT state FROM tests WHERE id = ?").get(id) as { state: string }).state;
      if (still === "running") moveTest(d, id, "running", "failed", { reason: (error as Error).message });
    }
  }

  /** A test's state, or null if there is no such test. */
  const testState = (d: Database, id: number) => row(z.object({ state: z.string() }), d.query("SELECT state FROM tests WHERE id = ?").get(id));
  const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
  /** Compares in flight, by deployment and window: a duplicate request joins one, never cancels it. */
  const comparing = new Map<string, { run: ReturnType<typeof compareOnce>; retry: boolean }>();
  /** What the scout's gates were worth over a period a deployment ran live, as two tests (build plan 8.2b). */
  function runCompare(deploymentId: number, from: number, to: number, sb: Sandboxes, valuation: Valuation, retry = false): ReturnType<typeof compareOnce> {
    const key = `${deploymentId}:${from}:${to}`;
    const live = comparing.get(key);
    // Joined, never cancelled. If a first run ends without a report (a test of it was cancelled), a duplicate
    // waiting on it is a retry: the first to see the failure starts one, and the rest join that one. Whoever
    // joins a retry gets its answer, a failure included, so one failure never makes more than one retry.
    if (live) return live.retry ? live.run : live.run.catch(() => comparing.get(key)?.run ?? runCompare(deploymentId, from, to, sb, valuation, true));
    const run = compareOnce(deploymentId, from, to, sb, valuation).finally(() => comparing.delete(key));
    comparing.set(key, { run, retry });
    return run;
  }
  async function compareOnce(deploymentId: number, from: number, to: number, sb: Sandboxes, valuation: Valuation) {
    const d = db;
    if (!d) throw new Refusal(503, "the database isn't open");
    if (stopRequested) throw new Refusal(409, "the host is stopping");
    const dep = readDeployment(d, deploymentId);
    if (dep.trade == null) throw new Refusal(400, `deployment ${deploymentId} states no trade to retest`);
    if (dep.interval == null) throw new Refusal(400, `deployment ${deploymentId} states no interval to retest`);
    if (DEPLOYMENT_UNAPPROVED.some((s) => s === dep.state)) throw new Refusal(400, `deployment ${deploymentId} was never approved, so it has no live period to compare`);
    // Refuse with reasons, never a 500: a window the deployment never ran, a lane that stopped inside it,
    // or a venue that has no bars to replay. "Ran" comes from the missions table, whose deployment_id the
    // composer always writes (the journal's deployment_id stays NULL for mission.started entries). A mission
    // started inside the window proves the deployment was approved by then: only launched deployments start one.
    // The version replayed is the one that ran in the window, from the version each of its missions started
    // on (the row mission.started announces): an upgrade since then must not swap in another strategy.
    // Starts are chosen by their journal time, the same rows the replay reads (journalForDeployment), so a
    // mission whose row was made just before the window but whose start is journaled inside it counts here too.
    const ran = rows(z.object({ version_id: z.number().nullable(), first: z.number() }), d.query("SELECT m.version_id, MIN(j.at) AS first FROM journal j JOIN missions m ON m.id = j.mission_id WHERE j.type = 'mission.started' AND m.deployment_id = ? AND j.at >= ? AND j.at < ? GROUP BY m.version_id ORDER BY first").all(deploymentId, from, to));
    if (!ran.length) throw new Refusal(400, `deployment ${deploymentId} ran nothing between ${from} and ${to}`);
    const unversioned = ran.find((r) => r.version_id == null);
    if (unversioned) throw new Refusal(400, `deployment ${deploymentId}'s mission started at ${unversioned.first} records no version, so the comparison can't tell what ran`);
    if (ran.length > 1) throw new Refusal(400, `deployment ${deploymentId} ran version ${ran[0]!.version_id} and then version ${ran[1]!.version_id} from ${ran[1]!.first}, inside that window: split the window there`);
    const versionId = ran[0]!.version_id!;
    const firstOrb = z.object({ orb_id: z.number() }).safeParse(Object.values(dep.lanes)[0]).data?.orb_id;
    if (firstOrb == null) throw new Refusal(400, `deployment ${deploymentId} has no lane to retest on`);
    const stopped = row(
      z.object({ connection: z.string(), orb_id: z.number(), stopped_at: z.number() }),
      d
        .query(
          `SELECT b.handle AS connection, o.id AS orb_id, b.stopped_at
           FROM deployment_bindings b JOIN orbs o ON o.instance_id = b.instance_id
           WHERE b.deployment_id = ? AND b.stopped_at IS NOT NULL AND b.stopped_at >= ? AND b.stopped_at < ? LIMIT 1`,
        )
        .get(deploymentId, from, to),
    );
    if (stopped) throw new Refusal(400, `deployment ${deploymentId}'s lane ${stopped.connection} on orb ${stopped.orb_id} was stopped at ${stopped.stopped_at}, inside that window, so the comparison can't cover it`);
    const thread = threadForOrb(d, firstOrb).name;
    // No orb_id: the comparison replays recorded history only, reading no live statement and raising no kill.
    const base = { version_id: versionId, thread, trade: dep.trade, interval: dep.interval, from, to, deployment_id: deploymentId, values: fittedOf(dep).values };
    // One test replays the scout's recorded answers; the other disarms every scout block as pass.
    // Command ids are compare's own and unpredictable, so a caller can't squat them; halves are found
    // again by provenance (deployment_id/from/to/scout_pass in the row's setup, which the public POST /tests
    // doesn't accept and can't forge). Rows are never deleted: a stale half is cancelled and its worker
    // awaited before a fresh row is written for that half.
    type Half = { label: "scout" | "pass"; id: number; report?: ReplayReport };
    const halves: Half[] = [];
    const priorHalf = (label: "scout" | "pass"): PriorCompareHalf | null => row(
      z.object({ id: z.number(), state: z.string(), report: z.string().nullable(), version_id: z.number(), command_id: z.string() }),
      d.query(
        "SELECT id, state, report, version_id, command_id FROM tests WHERE json_extract(setup, '$.deployment_id') = ? AND json_extract(setup, '$.from') = ? AND json_extract(setup, '$.to') = ? AND json_extract(setup, '$.scout_pass') = ? ORDER BY created_at DESC, id DESC LIMIT 1"
      ).get(deploymentId, from, to, label === "pass" ? 1 : 0),
    ) ?? null;
    const priorByLabel = { scout: priorHalf("scout"), pass: priorHalf("pass") } as const;
    const reuse = reusableComparePair(priorByLabel.scout, priorByLabel.pass, versionId);
    const attemptId = randomUUID();
    for (const label of ["scout", "pass"] as const) {
      if (reuse) {
        const saved = reuse[label];
        const report: ReplayReport = JSON.parse(saved.report!);
        halves.push({ label, id: saved.id, report });
        continue;
      }
      const prior = priorByLabel[label];
      // Whether the public cancel endpoint tipped it or the run itself is in flight, a retry awaits
      // the old worker's stop and settle before any fresh row is written for that half.
      const live = prior ? liveCompares.get(prior.id) : undefined;
      const cancellable = TEST_CANCELLABLE.find((s) => s === prior?.state);
      if (prior && cancellable) {
        try { moveTest(d, prior.id, cancellable, "cancelled"); } catch { /* already terminal */ }
      }
      if (live) { try { live.stop(); } catch { /* the worker is already gone */ } await live.settled; }
      if (prior) liveCompares.delete(prior.id);
      const r = createTest(d, { command_id: `compare:${attemptId}:${label === "pass" ? "b" : "a"}`, ...base, scout_pass: label === "pass" });
      moveTest(d, r.id, "queued", "running");
      halves.push({ label, id: r.id });
    }
    const queued = halves;
    // One frozen input for both halves: prepare a single batch, then replay it twice. The disarmed half
    // only drops the recorded scout answers; it reads the same bars, balances and program version.
    let batch: Batch | null = null;
    if (queued.some((q) => !q.report)) {
      const pending = queued.find((q) => !q.report)!;
      const stored = readSetup(row(z.object({ setup: z.string() }), d.query("SELECT setup FROM tests WHERE id = ?").get(pending.id))!.setup);
      const version = row(z.object({ version_id: z.number() }), d.query("SELECT version_id FROM tests WHERE id = ?").get(pending.id))!.version_id;
      // Registered before preparation starts, so stop() can interrupt a compare that is still
      // awaiting prepareBatch: its stop sets the flag the cancelled callback reads.
      let preparationStopped = false;
      let resolvePrepare: () => void = () => {};
      const prepareEntry = { stop: () => { preparationStopped = true; }, settled: new Promise<void>((resolve) => { resolvePrepare = resolve; }) };
      liveCompares.set(pending.id, prepareEntry);
      try {
        // A terminal state at either half also counts: a cancel during preparation must not
        // launch a replay afterwards.
        const terminal = () => queued.some((q) => {
          if (q.report) return false;
          const t = testState(d, q.id);
          return t?.state === "cancelled" || t?.state === "failed";
        });
        const cancelled = () => preparationStopped || stopRequested || !db || terminal();
        batch = await prepareBatch(d, sb, stored, cancelled, version);
        if (cancelled()) throw new Refusal(409, `compare's test ${pending.id} was cancelled`);
      } catch (error) {
        // Cleanup first, for 409s and other failures alike: a cancelled comparison still marks its
        // running halves failed rather than leaving them running. Tolerated when shutdown already
        // closed the database.
        try {
          for (const p of queued) if (!p.report) {
            const still = testState(d, p.id)!.state;
            if (still === "running") moveTest(d, p.id, "running", "failed", { reason: messageOf(error) });
          }
        } catch { /* the database is closed; the comparison is settling anyway */ }
        // A cancellation or shutdown 409 passes through untouched: it is not a prepare failure.
        if (error instanceof Refusal && error.status === 409) throw error;
        // Every other prepare failure here is a 400 with the reason, never a 500: the wrapper tells the
        // caller what about that window could not be replayed (an empty bar range, the venue's
        // instrument missing, and so on).
        throw new Refusal(400, `compare cannot prepare that window: ${messageOf(error)}`);
      } finally {
        if (liveCompares.get(pending.id) === prepareEntry) liveCompares.delete(pending.id);
        resolvePrepare();
      }
    }
    const replay = async (i: number): Promise<{ test_id: number; report: ReplayReport }> => {
      const q = queued[i]!;
      if (q.report) return { test_id: q.id, report: q.report };
      // A live entry a later retry can cancel and await: cancelling either half stops both, and the
      // interval is cleared on every exit, so a settled comparison leaks no poller.
      let resolveSettled: () => void = () => {};
      const entry = { stop: () => {}, settled: new Promise<void>((resolve) => (resolveSettled = resolve)) };
      liveCompares.set(q.id, entry);
      let timer: ReturnType<typeof setInterval> | null = null;
      const cancelled = new Promise<never>((_res, rej) => {
        timer = setInterval(() => {
          if (stopRequested || !db) { if (timer) clearInterval(timer); entry.stop(); rej(new Refusal(409, `compare's test ${q.id} shut down`)); return; }
          // Either half's cancel stops this one too: the halves settle or fall together.
          for (const half of queued) {
            const t = testState(d, half.id);
            if (t?.state === "cancelled") {
              for (const other of queued) if (other.id !== half.id && !other.report) {
                const o = testState(d, other.id);
                if (o?.state === "running") moveTest(d, other.id, "running", "cancelled");
              }
              if (timer) { clearInterval(timer); timer = null; }
              try { entry.stop(); } catch { /* the worker is already gone */ }
              rej(new Refusal(409, `compare's test ${q.id} was cancelled`));
              break;
            }
          }
        }, 50);
      });
      cancelled.catch(() => {});
      const rr = runReplay(q.label === "pass" && batch ? { ...batch, scout_pass: true, scoutAnswered: {} } : batch!);
      entry.stop = rr.stop;
      try {
        const { reports } = await Promise.race([rr.report, cancelled]);
        const report = reports[0]!;
        if (!report) throw new Error("the replay reported nothing");
        moveTest(d, q.id, "running", "done", { report: JSON.stringify(report) });
        return { test_id: q.id, report };
      } catch (error) {
        const t = testState(d, q.id);
        if (t?.state === "running") moveTest(d, q.id, "running", "failed", { reason: messageOf(error) });
        throw error;
      } finally {
        if (timer) clearInterval(timer);
        try { entry.stop(); } catch { /* the worker is already gone */ }
        liveCompares.delete(q.id);
        resolveSettled();
      }
    };
    let withScout: { test_id: number; report: ReplayReport }, withoutScout: { test_id: number; report: ReplayReport };
    try {
      withScout = await replay(0);
      withoutScout = await replay(1);
    } catch (error) {
      // A failed first half mustn't leave its sibling running with no poller on it: settle the
      // sibling, and await its worker, before the failure is reported.
      for (const half of queued) if (!half.report) {
        const t = testState(d, half.id);
        if (t?.state === "running") moveTest(d, half.id, "running", "failed", { reason: messageOf(error) });
        const live = liveCompares.get(half.id);
        if (live) { try { live.stop(); } catch { /* the worker is already gone */ } await live.settled; }
        liveCompares.delete(half.id);
      }
      throw error;
    }
    // Decimals come from the instrument per asset, on a saved rerun as on a fresh one: never a
    // hardcoded 6, and never the quote's scale applied to a base asset. Values join the deployment's
    // own sector mode through valueInUsd like every money view.
    let instrument = batch?.instrument;
    if (instrument === undefined) {
      const hasDiff = [...Object.keys(withScout.report.realized), ...Object.keys(withoutScout.report.realized)].some((asset) => withScout.report.realized[asset] !== withoutScout.report.realized[asset]);
      const storedSetup = readSetup(row(z.object({ setup: z.string() }), d.query("SELECT setup FROM tests WHERE id = ?").get(withScout.test_id))!.setup);
      let answered: Instrument | null = null;
      try {
        answered = Instrument.nullable().parse(await sb.instrument({ kind: "public", release_hash: storedSetup.release_hash, thread: storedSetup.thread }, readTrade(storedSetup.trade).ticket.assets));
        if (stopRequested) throw new Refusal(409, `compare's test ${withScout.test_id} shut down`);
      } catch (error) {
        // A shutdown 409 is not a missing instrument: it settles the comparison, not a refusal to price.
        if (error instanceof Refusal && error.status === 409) throw error;
        // The instrument read throws when the venue is down: on a saved rerun, a missing scale for a
        // nonzero difference can't be priced honestly, so the comparison refuses rather than guesses.
        if (hasDiff) throw new Refusal(400, `compare can't price the saved difference: its venue no longer serves its instrument (${messageOf(error)})`);
      }
      if (answered == null && hasDiff) throw new Refusal(400, "compare can't price the saved difference: its venue no longer serves its instrument");
      instrument = answered ?? undefined;
    }
    const decimalsOf = (asset: string): number | undefined =>
      instrument === undefined || instrument === null ? undefined
        : asset === instrument.quote ? instrument.quote_decimals
        : asset === instrument.base ? instrument.qty_decimals
        : undefined;
    const mode = getSector(d, dep.sector_id).mode;
    let total = 0n;
    let source = "paper-net";
    const priced: string[] = [];
    const unpriced: { asset: string; why: string }[] = [];
    for (const asset of new Set([...Object.keys(withScout.report.realized), ...Object.keys(withoutScout.report.realized)])) {
      const diff = BigInt(withScout.report.realized[asset] ?? "0") - BigInt(withoutScout.report.realized[asset] ?? "0");
      const decimals = decimalsOf(asset);
      if (decimals === undefined) { unpriced.push({ asset, why: `the instrument declares no scale for ${asset}` }); continue; }
      try {
        const value = await valuation.value(Money.of(diff.toString(), asset, decimals), { mode, orbId: firstOrb });
        total += value.usd.amount;
        source = value.source;
        priced.push(asset);
      } catch (error) {
        if (!(error instanceof NoValue)) throw error;
        unpriced.push({ asset, why: error.message });
      }
    }
    // An asset with no price is a null difference with a reason, never a zero amount.
    const difference_usd = unpriced.length === 0
      ? { amount: Money.of(total.toString(), USD.asset, USD.decimals).toWire().amount, asset: USD.asset, decimals: USD.decimals, source, as_of: Date.now(), coverage: { priced, unpriced } }
      : null;
    const difference_reason = unpriced.length === 0
      ? undefined
      : `no price for ${unpriced.map((u) => u.asset).join(", ")}: ${unpriced[0]!.why}`;
    const fidelity_gaps = compareFidelityGaps(versionId, dep.version_id);
    return {
      deployment_id: deploymentId,
      from, to,
      with_scout: { test_id: withScout.test_id, report: withScout.report },
      without_scout: { test_id: withoutScout.test_id, report: withoutScout.report },
      difference_usd,
      fidelity_gaps,
      ...(difference_reason === undefined ? {} : { difference_reason }),
    };
  }

  function teardown() {
    server?.stop(true);
    server = null;
    try {
      db?.close();
    } catch {
      // If the underlying DB file was unlinked (e.g. SQLITE_IOERR_VNODE), still release the lock.
    }
    db = null;
    unlock?.();
    unlock = null;
    state = "down";
  }

  const hostApi = {
    status,
    get queue() {
      return queue;
    },

    /** Synchronous: kills every workerd still running. The process's exit calls it (main.ts). */
    killWorkers(): void {
      (async () => {
        // teardown: stop every compare worker too, so a host shutdown never orphans a replay.
        for (const entry of liveCompares.values()) { try { entry.stop(); } catch { /* the worker is already gone */ } }
        await Promise.allSettled([...liveCompares.values()].map((e) => e.settled));
        liveCompares.clear();
      })();
      // A composer left by a wedged stop dies with the host, the same sweep that stopped it (F1).
      killComposerProcs();
      sandboxes?.killWorkers();
    },

    /** Rejects if boot failed or was stopped. Everything it opened is closed again first. */
    start(): Promise<void> {
      starting ??= boot().catch(async (error: Error) => {
        const stopped = error instanceof StoppedDuringBoot;
        await queue?.stop(0).catch(() => {});
        queue = null;
        await sandboxes?.stopAll();
        try {
          if (db && bootId !== null && state === "recovering") {
            go("down", {
              down_at: Date.now(),
              ended: stopped ? "clean" : "failed",
              reason: error.message,
            });
          }
        } finally {
          teardown();
        }
        throw error;
      });
      return starting;
    },

    stop(reason = "stop"): Promise<void> {
      stopping ??= (async () => {
        stopRequested = true;
        if (starting) await starting.catch(() => {});
        if (state !== "open") return; // boot unwound itself
        go("draining"); // from here /ready is false and nothing new is admitted
        trading?.closeDoor();
        log("stopping", { reason });
        stopClock?.();
        const units = Promise.allSettled([bus?.drain(), thresholdRunner?.drain(), managers?.drain(), officer?.drain(), fitting?.drain(), template?.drain()]);
        await Promise.race([units, Bun.sleep(config.drainMs)]);
        // A drain step that throws doesn't skip the rest: the workers stop and the stop is recorded either way,
        // as `failed`, and the error goes up to whoever asked for the stop.
        let failure: { error: unknown } | null = null;
        try {
          await deps.beforeDrain?.();
          await trading?.stop();
          await queue?.stop(config.drainMs);
          queue = null;
        } catch (error) {
          failure = { error };
        }
        // Compare workers read the captured database on cancel/failure: stop and settle every
        // live compare before an earlier teardown step can close it. Retries can register fresh
        // entries while an old one settles, so drain until the map is empty.
        while (liveCompares.size) {
          const snapshot = [...liveCompares.values()];
          for (const entry of snapshot) { try { entry.stop(); } catch { /* the worker is already gone */ } }
          await Promise.allSettled(snapshot.map((e) => e.settled));
        }
        liveCompares.clear();
        try {
          await composer?.stopAll();
        } catch (error) {
          failure ??= { error };
        }
        try {
          await sandboxes?.stopAll();
        } catch (error) {
          failure ??= { error };
        }
        try {
          if (failure) {
            const { error } = failure;
            go("down", { down_at: Date.now(), ended: "failed", reason: `the stop failed: ${error instanceof Error ? error.message : String(error)}` });
            throw error;
          }
          go("down", { down_at: Date.now(), ended: "clean", reason });
        } finally {
          teardown();
        }
      })();
      return stopping;
    },
  };
  return hostApi;
}
