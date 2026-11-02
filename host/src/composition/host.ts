import type { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { serve, type Status } from "../api/server";
import { capabilities } from "../capabilities/report";
import type { Config } from "../infrastructure/config";
import { assertChecksMatch, migrate, openDatabase } from "../infrastructure/database";
import { acquireLock } from "../infrastructure/lock";
import { createQueue, type HostQueue, type JobHandler } from "../infrastructure/queue";
import { move } from "../lifecycle/machine";
import { hostMachine, type HostState } from "../lifecycle/machines";

/** One recovery step. Each flow that has something to resolve adds its own. */
export type Recoverer = { name: string; run(db: Database): Promise<void> | void };

export class StoppedDuringBoot extends Error {}

type Deps = {
  recoverers?: Recoverer[];
  jobs?: Record<string, JobHandler>;
  log?: (event: string, detail?: Record<string, unknown>) => void;
};

const defaultLog = (event: string, detail: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ at: Date.now(), event, ...detail }));

// Importing this starts nothing. Everything happens in start(), in one fixed order:
//
//   lock → database → schema at head → note how the last run ended → job file → API (read-only)
//   → recover → door opens → workers start
//
// stop() runs it backwards: stop admitting → drain jobs → API → database → lock.
export function createHost(config: Config, deps: Deps = {}) {
  const log = deps.log ?? defaultLog;
  let state: HostState = "down";
  let db: Database | null = null;
  let queue: HostQueue | null = null;
  let server: ReturnType<typeof serve> | null = null;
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

    const row = d
      .query("INSERT INTO boots (state, pid, started_at) VALUES ('recovering', ?, ?) RETURNING id")
      .get(process.pid, Date.now()) as { id: number };
    bootId = row.id;
    state = "recovering";
    log("host", { state, bootId, previous });
    checkStop();

    const q = createQueue(join(config.dataDir, "jobs.db"), deps.jobs ?? {});
    await q.open();
    queue = q;
    checkStop();

    server = serve(config.port, status, () => capabilities({ database: db !== null, queue: queue !== null }));
    log("listening", { port: server.port });

    for (const r of deps.recoverers ?? []) {
      checkStop();
      await r.run(d);
      log("recovered", { step: r.name });
    }
    checkStop();

    go("open", { opened_at: Date.now() });
    q.start();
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
        await queue?.stop(config.drainMs);
        queue = null;
        go("down", { down_at: Date.now(), ended: "clean", reason });
        teardown();
      })();
      return stopping;
    },
  };
}
