import type { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { serve, type Status } from "../api/server";
import { capabilities } from "../capabilities/report";
import type { Config } from "../infrastructure/config";
import { assertChecksMatch, migrate, openDatabase } from "../infrastructure/database";
import { acquireLock } from "../infrastructure/lock";
import { loadToken } from "../infrastructure/token";
import { createQueue, type HostQueue, type JobHandler } from "../infrastructure/queue";
import { move } from "../lifecycle/machine";
import { hostMachine, type HostState } from "../lifecycle/machines";
import { createSandboxes, type Sandboxes } from "../sandbox/sandboxes";
import { realThreads } from "../sandbox/caller";
import { discoverReleases } from "../threads/releases";
import { createTrading, type Trading } from "../trading/trading";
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
    const sb = createSandboxes({ dataDir: config.dataDir, db: () => db, log, onHealth: (s, bad) => trading?.healthChanged(s, bad) });
    sandboxes = sb;
    trading = createTrading({ db: () => db, sandboxes: sb, log, callTimeoutMs: deps.callTimeoutMs, sweepMs: deps.sweepMs, drainMs: config.drainMs });
    const t = trading;
    await sb.reapOrphans(); // workers left by a host that died

    const row = d
      .query("INSERT INTO boots (state, pid, started_at) VALUES ('recovering', ?, ?) RETURNING id")
      .get(process.pid, Date.now()) as { id: number };
    bootId = row.id;
    state = "recovering";
    log("host", { state, bootId, previous });
    checkStop();

    const threads = deps.threads === undefined ? realThreads(sb) : deps.threads;
    const jobs = { ...deps.jobs, ...(threads ? { [CONNECT_JOB]: connectHandler(() => db, threads) } : {}) };
    const q = createQueue(join(config.dataDir, "jobs.db"), jobs);
    await q.open();
    queue = q;
    checkStop();

    server = serve({
      port: config.port,
      token: loadToken(join(config.dataDir, "api.token")),
      status,
      db: () => db,
      capabilities: () =>
        capabilities({
          database: db !== null,
          queue: queue !== null,
          threads: !!threads,
          sandbox: threads ? sb.capability() : { status: "absent", reason: "turned off" },
        }),
      trading: () => (threads === null ? null : t),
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
    if (threads !== null) t.startSweep();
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
        log("stopping", { reason });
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
