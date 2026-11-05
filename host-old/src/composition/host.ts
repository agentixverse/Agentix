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
import { move, singleFlight } from "@agentix/kernel";
import { hostMachine, type HostState } from "../lifecycle/machines";
import { createSandboxes, type Sandboxes } from "../sandbox/sandboxes";
import { realThreads } from "../sandbox/caller";
import { discoverReleases } from "../threads/releases";
import { blockRunner, type Block } from "../reflex/blocks";
import { acceptBalances, reconcileOrb } from "../reflex/reconcile";
import { createReflex, type Reflex } from "../reflex/reflex";
import { createManagers, type Managers } from "../agents/managers";
import { toModel } from "../agents/model";
import { createScout, noModel } from "../agents/scout";
import { moveTest, runTest, type TestSetup } from "../reflex/studio";
import { z } from "zod";
import { createValuation } from "../trading/valuation";
import { createBus, type Bus } from "../infrastructure/bus";
import { startClock } from "../infrastructure/clock";
import { onAppended } from "../trading/journal";
import { readBars } from "../reflex/bars";
import { createTrading, type Trading } from "../trading/trading";
import { threadFor } from "../trading/door";
import { CONNECT_JOB, connectHandler, requeueUnconnected, type ThreadCaller } from "../tradespace/connect";

/** One recovery step. Each flow that has something to resolve adds its own. */
export type Recoverer = { name: string; run(db: Database): Promise<void> | void };

export class StoppedDuringBoot extends Error {}

type Deps = {
  recoverers?: Recoverer[];
  jobs?: Record<string, JobHandler>;
  /** Runs network threads. Real workerd by default; null means none, and orbs stay `created`. */
  threads?: ThreadCaller | null;
  connectBackoffMs?: number;
  callTimeoutMs?: number;
  sweepMs?: number;
  reflexMs?: number;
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
export function createHost(config: Config, deps: Deps = {}) {
  const log = deps.log ?? defaultLog;
  let state: HostState = "down";
  let db: Database | null = null;
  let queue: HostQueue | null = null;
  let server: ReturnType<typeof serve> | null = null;
  let sandboxes: Sandboxes | null = null;
  let trading: Trading | null = null;
  let reflex: Reflex | null = null;
  let managers: Managers | null = null;
  let bus: Bus | null = null;
  let stopClock: (() => void) | null = null;
  const reconciling = singleFlight(log);
  let unlock: (() => void) | null = null;
  let bootId: number | null = null;
  let previous = "first";
  let starting: Promise<void> | null = null;
  let stopRequested = false;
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
    const b = createBus({ db: () => db, log });
    bus = b;
    const sb = createSandboxes({ bus: b, dataDir: config.dataDir, db: () => db, log, idleMs: deps.blockIdleMs, onHealth: (s, bad) => trading?.healthChanged(s, bad) });
    sandboxes = sb;
    const valuation = createValuation({ db: () => db, sandboxes: sb, timeoutMs: deps.callTimeoutMs });
    const evaluate = blockRunner(sb);
    trading = createTrading({ db: () => db, sandboxes: sb, log, callTimeoutMs: deps.callTimeoutMs, sweepMs: deps.sweepMs, drainMs: config.drainMs, valuation, evaluate, dataDir: config.dataDir });
    const t = trading;
    const model = toModel(config.model);
    const mg = createManagers({ db: () => db, model, dataDir: config.dataDir, trading: t, log });
    managers = mg;
    // Live bars come from the thread that trades the pair, the same as any other read.
    const r = createReflex({
      db: () => db,
      trading: t,
      evaluate,
      dataDir: config.dataDir,
      log,
      judge: model ? createScout(model, config.scoutMs) : noModel,
      venueOf: (dep) => threadForOrb(db!, dep.orb_id).name,
      readBars: async (dep, from, to) => {
        const d = db!;
        const thread = threadForOrb(d, dep.orb_id);
        const scope = { release_hash: thread.release_hash, thread: thread.name, orb_id: dep.orb_id, sector_id: dep.sector_id };
        log("bars-read", { deployment: dep.id });
        const seg = await readBars((m, p) => sb.call(scope, m, p, deps.callTimeoutMs), thread.name, dep.pair, dep.interval, from, to);
        return { ...seg, thread: thread.name };
      },
    });
    reflex = r;
    await sb.reapOrphans(); // workers left by a host that died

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
      "test.run": async (data: unknown) => runStudioTest((data as { id: number }).id, sb, evaluate),
    };
    const q = createQueue(join(config.dataDir, "jobs.db"), jobs);
    await q.open();
    queue = q;
    checkStop();

    server = serve({
      port: config.port,
      token: loadToken(join(config.dataDir, "api.token")),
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
      valuation: () => (threads === null ? null : valuation),
      managers: () => mg,
      studio: () =>
        threads === null
          ? null
          : {
              dataDir: config.dataDir,
              enqueueTest: async (id) => void (await q.add("test.run", { id })),
              accept: (orb) => acceptBalances(db!, sb, orb),
            },
      sandboxes: () => sb.list(),
      stopSandboxes: (orbId, thread) => sb.stopFor(orbId, thread),
      balances: (orbId) => sb.balancesOf(orbId),
      onOrbCreated: async (orbId) => {
        if (threads) await q.addRetrying(CONNECT_JOB, { orb_id: orbId }, 8, deps.connectBackoffMs ?? 2_000);
      },
    });
    log("listening", { port: server.port });

    const recoverers: Recoverer[] = [
      { name: "actions", run: () => t.recover() },
      { name: "signals", run: () => r.recover() },
      { name: "managers", run: (x: Database) => mg.recover(x) },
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

    go("open", { opened_at: Date.now() });
    q.start();
    if (threads !== null) {
      t.startSweep();
      subscribeUnits(d, r, sb);
      // The journal's tail, then the clock, then everything once: what happened while it was down.
      r.catchUp();
      r.checkThresholds();
      mg.tick();
      reconcile(d, sb);
      const tickMs = deps.reflexMs ?? 1000;
      stopClock = startClock({ bus: b, intervals: () => r.intervals(), tickMs, recheckMs: tickMs * 5 });
    }
  }

  // Each unit runs on its own, so one slow thread delays only what depends on it. They hear what
  // happened on the bus; nothing re-reads on a timer.
  function subscribeUnits(d: Database, r: Reflex, sb: Sandboxes) {
    const b = bus!;
    let read = (d.query("SELECT COALESCE(MAX(id), 0) AS id FROM journal").get() as { id: number }).id;
    onAppended(d, () => {
      if (!db) return;
      const fresh = d.query("SELECT id, sector_id, seq, type, cause FROM journal WHERE id > ? ORDER BY id").all(read) as { id: number; sector_id: number; seq: number; type: string; cause: string | null }[];
      for (const e of fresh) {
        read = e.id;
        b.publish({ source: "host", type: e.type, subject: `journal.${e.sector_id}.${e.type}`, body: { seq: e.seq, cause: e.cause } });
      }
    });
    const sectorOf = (subject: string) => Number(subject.split(".")[1]);
    b.subscribe("bar.*", (m) => r.barClosed(m.subject.slice("bar.".length), z.object({ close: z.number() }).parse(m.body).close), "reflex");
    for (const pattern of ["journal.*.fill", "journal.*.mission.*", "journal.*.policy.changed"]) b.subscribe(pattern, (m) => r.checkThresholds(sectorOf(m.subject)), "thresholds");
    b.subscribe("journal.*", () => managers?.tick(), "managers");
    b.subscribe("journal.*.fill", (m) => reconcile(d, sb, sectorOf(m.subject)), "reconciliation");
    // Push first: a venue that pushes moves the reflex at once, and the clock is the fallback.
    b.subscribe("market.*", (m) => {
      const bar = /^market\.([^.]+)\.([^.]+)\.bar\.([^.]+)$/.exec(m.subject);
      const t = z.array(z.number()).safeParse(m.body);
      if (bar && t.success && t.data[0] !== undefined) r.barPushed(bar[1]!, bar[2]!, bar[3]!, t.data[0]);
    }, "reflex");
    b.subscribe("orders.*.report", (m) => trading?.reported(Number(m.subject.split(".")[1]), m.body), "the door");
    b.subscribe("schedule.recheck", () => {
      if (!db) return;
      r.checkThresholds();
      managers?.tick();
      reconcile(d, sb);
    }, "recheck");
  }

  function reconcile(d: Database, sb: Sandboxes, sectorId?: number) {
    if (!db) return;
    const orbs = d.query("SELECT id, sector_id FROM orbs WHERE state = 'connected'").all() as { id: number; sector_id: number }[];
    for (const orb of orbs) if (sectorId === undefined || orb.sector_id === sectorId) reconciling.run(`reconcile:${orb.id}`, () => reconcileOrb(d, sb, orb));
  }

  function threadForOrb(d: Database, orbId: number) {
    const row = threadFor(d, orbId, "trade");
    return { release_hash: row.release_hash, name: row.name };
  }

  async function runStudioTest(id: number, sb: Sandboxes, evaluate: ReturnType<typeof blockRunner>) {
    const d = db;
    if (!d) throw new Error("the database is closed");
    const t = d.query("SELECT state, setup, version_id FROM tests WHERE id = ?").get(id) as { state: string; setup: string; version_id: number };
    if (t.state !== "queued") return; // delivered twice, or cancelled: nothing to do
    moveTest(d, id, "queued", "running");
    const { blocks } = d.query("SELECT blocks FROM template_versions WHERE id = ?").get(t.version_id) as { blocks: string };
    try {
      const report = await runTest({
        setup: JSON.parse(t.setup) as TestSetup,
        blocks: JSON.parse(blocks) as Block[],
        sandboxes: sb,
        evaluate,
        cancelled: () => (d.query("SELECT state FROM tests WHERE id = ?").get(id) as { state: string }).state === "cancelled",
      });
      if (report) moveTest(d, id, "running", "done", { report: JSON.stringify(report) });
    } catch (error) {
      const still = (d.query("SELECT state FROM tests WHERE id = ?").get(id) as { state: string }).state;
      if (still === "running") moveTest(d, id, "running", "failed", { reason: (error as Error).message });
    }
  }

  function teardown() {
    server?.stop(true);
    server = null;
    db?.close();
    db = null;
    unlock?.();
    unlock = null;
    state = "down";
  }

  return {
    status,
    get queue() {
      return queue;
    },

    /** Rejects if boot failed or was stopped. Everything it opened is closed again first. */
    start(): Promise<void> {
      starting ??= boot().catch(async (error: Error) => {
        const stopped = error instanceof StoppedDuringBoot;
        await queue?.stop(0).catch(() => {});
        queue = null;
        await sandboxes?.stopAll();
        if (db && bootId !== null && state === "recovering") {
          go("down", {
            down_at: Date.now(),
            ended: stopped ? "clean" : "failed",
            reason: error.message,
          });
        }
        teardown();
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
        // The API isn't the only way in: the reflex and the door hear it too.
        trading?.closeDoor();
        reflex?.close();
        log("stopping", { reason });
        stopClock?.();
        const units = Promise.allSettled([bus?.drain(), reflex?.drain(), reconciling.drain(), managers?.drain()]);
        await Promise.race([units, Bun.sleep(config.drainMs)]);
        await trading?.stop();
        await queue?.stop(config.drainMs);
        queue = null;
        await sandboxes?.stopAll();
        go("down", { down_at: Date.now(), ended: "clean", reason });
        teardown();
      })();
      return stopping;
    },
  };
}
