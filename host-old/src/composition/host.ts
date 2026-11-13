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
import { move, onBrokenRule, row, rows, singleFlight } from "@agentix/kernel";
import { hostMachine, type HostState } from "../lifecycle/machines";
import { createSecrets } from "../sandbox/secrets";
import { createSandboxes, type Sandboxes } from "../sandbox/sandboxes";
import { realThreads } from "../sandbox/caller";
import { discoverReleases } from "../threads/releases";
import { createCel, DEFAULT_ENTRY, type Block, type Cel, type Entry } from "../reflex/blocks";
import { acceptBalances, acceptPosition, markOutsideCare, noticeSilence, statementHeard } from "../reflex/reconcile";
import { createReflex, type Reflex } from "../reflex/reflex";
import { createManagers, type Managers } from "../agents/managers";
import { toModel } from "../agents/model";
import { readTools } from "../agents/reads";
import { createMcpEndpoint, type McpEndpoint, type Wanted } from "../api/mcp";
import { intervalMs } from "../reflex/bars";
import { createScout, noModel } from "../agents/scout";
import { moveTest, prepareBatch, readSetup, runInSandbox } from "../reflex/studio";
import { createOfficer, type Officer } from "../agents/compliance";
import { createRunner } from "../agents/runner";
import { clearDust, closeDay, syncIssues } from "../reflex/adjustments";
import type { Valuation } from "../trading/valuation";
import { installedThreads, readVersion } from "../reflex/commands";
import { itemOf, readData } from "../reflex/needs";
import { Quote } from "../threads/market";
import { z } from "zod";
import { createValuation } from "../trading/valuation";
import { createBus, type Bus, type Message } from "../infrastructure/bus";
import { clockFor, startClock, startClockRooms } from "../infrastructure/clock";
import { createGates } from "../infrastructure/gate";
import { createRooms, Listener, RoomRefused, type RoomError, type RoomItem, type Rooms } from "../infrastructure/rooms";
import { assetsSubject } from "../modes/assets";
import { createTools, type Tools } from "../infrastructure/tools";
import { declaredRooms, declaredTool, deliverTool } from "../infrastructure/declared";
import { ThreadError } from "@agentix/spec";
import { onPaper } from "../threads/paper";
import { onAppended } from "../trading/journal";
import { readBars } from "../reflex/bars";
import { createTrading, type Trading } from "../trading/trading";
import { threadFor } from "../trading/door";
import { CONNECT_JOB, connectHandler, requeueUnconnected, type ThreadCaller } from "../tradespace/connect";
import { sameAssets } from "../modes/assets";

/** One recovery step. Each flow that has something to resolve adds its own. */
export type Recoverer = { name: string; run(db: Database): Promise<void> | void };

export class StoppedDuringBoot extends Error {}

type Deps = {
  recoverers?: Recoverer[];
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
const BarShape = z.tuple([z.number(), z.number(), z.number(), z.number(), z.number(), z.number()]);
// How many rechecks an orb can stay silent before it is unverified: one is a slow thread.
const SILENT_RECHECKS = 3;

export function createHost(config: Config, deps: Deps = {}) {
  const log = deps.log ?? defaultLog;
  let state: HostState = "down";
  let db: Database | null = null;
  let queue: HostQueue | null = null;
  let server: ReturnType<typeof serve> | null = null;
  let mcp: McpEndpoint | null = null;
  let wantedOf = new Set<string>();
  let sandboxes: Sandboxes | null = null;
  let trading: Trading | null = null;
  let reflex: Reflex | null = null;
  let officer: Officer | null = null;
  let valuation_: Valuation | null = null;
  let managers: Managers | null = null;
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
    const rm = createRooms({ declared: () => declaredRooms(db), log, onWanted: (thread) => sandboxes?.roomsChanged(thread) });
    rooms = rm;
    if (config.devMode) log("dev-mode", { says: "threads with hosts can reach this machine and its network" });
    const sb = createSandboxes({ ...(deps.masterKey ? { secrets: createSecrets({ db: () => db, masterKey: deps.masterKey }) } : {}), bus: b, devMode: config.devMode, dataDir: config.dataDir, db: () => db, log, idleMs: deps.blockIdleMs, gates, kit: { rooms: rm, tools: () => tools, declared: () => declaredRooms(db) }, onHealth: (s, bad) => trading?.healthChanged(s, bad), onThreadSaid: (s, kind, standing) => trading?.threadSaid(s, kind, standing) });
    sandboxes = sb;
    tools = createTools({ tool: (name) => declaredTool(db, name), deliver: (t, orb, input, deadline) => deliverTool(db, sb, t, orb, input, deadline), gates, log });
    const reading = deps.callTimeoutMs === undefined ? {} : { timeoutMs: deps.callTimeoutMs };
    const valuation = createValuation({ db: () => db, sandboxes: sb, timeoutMs: deps.callTimeoutMs });
    valuation_ = valuation;
    const cel = createCel(sb, config.dataDir);
    const evaluate = cel.evaluate;
    trading = createTrading({ db: () => db, sandboxes: sb, log, callTimeoutMs: deps.callTimeoutMs, sweepMs: deps.sweepMs, drainMs: config.drainMs, valuation, evaluate, dataDir: config.dataDir });
    const t = trading;
    const model = toModel(config.model);
    const runner = createRunner({ model, dataDir: config.dataDir, ...(deps.agentBudgetPerHour !== undefined ? { budgetPerHour: deps.agentBudgetPerHour } : {}) });
    const mg = createManagers({ db: () => db, runner, sandboxes: sb, trading: t, log });
    managers = mg;
    const off = createOfficer({ db: () => db, runner, sandboxes: sb, valuation, log, ...(deps.reviewEveryMs !== undefined ? { reviewEveryMs: deps.reviewEveryMs } : {}) });
    officer = off;
    // Live bars come from the thread that trades the pair, the same as any other read.
    const r = createReflex({
      db: () => db,
      trading: t,
      evaluate,
      dataDir: config.dataDir,
      log,
      judge: model ? createScout(model, config.scoutMs, (s, onRead, deadlineAt) => readTools({ db: () => db, sandboxes: sb }, { by: { kind: "scout" }, sectorId: s.sector_id, orbId: s.orb_id, deadlineAt, onRead })) : noModel,
      venueOf: (dep) => threadForOrb(db!, dep.orb_id).name,
      readBars: async (dep, from, to) => {
        const d = db!;
        const thread = threadForOrb(d, dep.orb_id);
        const scope = { release_hash: thread.release_hash, thread: thread.name, orb_id: dep.orb_id, sector_id: dep.sector_id };
        log("bars-read", { deployment: dep.id });
        const seg = await readBars((tool, input) => sb.ask(scope, tool, input, reading), thread.name, dep.assets, dep.interval, from, to);
        return { ...seg, thread: thread.name };
      },
      history: {
        bars: async (dep, interval, from, to) => {
          const thread = threadForOrb(db!, dep.orb_id);
          return (await readBars((tool, input) => sb.ask({ release_hash: thread.release_hash, thread: thread.name, orb_id: dep.orb_id, sector_id: dep.sector_id }, tool, input, reading), thread.name, dep.assets, interval, from, to)).bars;
        },
        topic: (topic, from, to) => {
          const source = installedThreads(db!).find((x) => x.manifest.capabilities.data?.topics.some((t) => t.name === topic));
          if (!source) throw new Error(`nothing publishes ${topic}`);
          return readData((tool, input) => sb.ask({ release_hash: source.hash, thread: source.manifest.name, orb_id: 0, sector_id: 0 }, tool, input, reading), topic, from, to);
        },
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
      "test.run": async (data: unknown) => runStudioTest((data as { id: number }).id, sb, cel),
    };
    const q = createQueue(join(config.dataDir, "jobs.db"), jobs);
    await q.open();
    queue = q;
    checkStop();

    mcp = createMcpEndpoint({
      token: loadToken(join(config.dataDir, "mcp.token")),
      db: () => db,
      sandboxes: sb,
      bus: () => bus,
      onWantedChanged: () => {
        if (reflex) sayWanted(reflex);
      },
    });
    server = serve({
      port: config.port,
      token: loadToken(join(config.dataDir, "api.token")),
      mcp: () => mcp,
      secrets: () => sb.secrets,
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
      valuation: () => (threads === null ? null : valuation),
      managers: () => mg,
      officer: () => off,
      sandboxesForIssues: () => sb,
      studio: () =>
        threads === null
          ? null
          : {
              dataDir: config.dataDir,
              enqueueTest: async (id) => void (await q.add("test.run", { id })),
              cel,
              accept: async (orb) => acceptBalances(db!, orb),
              acceptPosition: (missionId) => acceptPosition(db!, sb, missionId),
              outsideCare: (orb, assets) => markOutsideCare(db!, orb, assets),
              drill: (orbId, drill) => sb.paperDrill(orbId, drill),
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

    const recoverers: Recoverer[] = [
      { name: "actions", run: () => t.recover() },
      { name: "signals", run: () => r.recover() },
      { name: "managers", run: (x: Database) => mg.recover(x) },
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

    go("open", { opened_at: Date.now() });
    q.start();
    if (threads !== null) {
      t.startSweep();
      subscribeUnits(d, r, sb);
      // The journal's tail, then the clock, then everything once: what happened while it was down.
      r.catchUp();
      r.checkThresholds();
      mg.tick();
      sayWanted(r);
      const orbs = rows(Id, d.query("SELECT id FROM orbs WHERE state = 'connected'").all());
      // Not awaited: a thread that won't start says so later, and doesn't keep the host from opening.
      for (const o of orbs) void sb.listening(o.id);
      const tickMs = deps.reflexMs ?? 1000;
      const oldClock = startClock({ bus: b, intervals: () => [...r.intervals(), ...(mcp?.intervals() ?? []).map((name) => ({ name, ms: intervalMs(name) }))], tickMs, recheckMs: tickMs * 5 });
      const clockRooms = startClockRooms({ rooms: rooms!, tickMs: Math.min(tickMs, 1000) });
      stopClock = () => {
        oldClock();
        clockRooms.stop();
      };
    }
  }

  // Each unit runs on its own, so one slow thread delays only what depends on it. They hear what
  // happened on the bus; nothing re-reads on a timer.
  /** Tells each thread what its listeners want, when that changes. */
  function sayWanted(r: Reflex) {
    roomsChanged();
    const wanted = new Map<string, Wanted[]>(r.wanted());
    for (const [thread, listed] of mcp?.wanted() ?? []) {
      const lists = wanted.get(thread) ?? [];
      for (const w of listed) {
        const same = lists.find((p) => sameAssets(p.assets, w.assets) && p.interval === w.interval);
        if (same) same.quotes ||= w.quotes;
        else lists.push(w);
      }
      wanted.set(thread, lists);
    }
    // A thread nobody listens to any more hears that too, or it would go on broadcasting.
    for (const thread of [...wantedOf, ...wanted.keys()]) {
      const body = { wanted: wanted.get(thread) ?? [] };
      if (JSON.stringify(bus?.latest(`wanted.${thread}`)?.body) !== JSON.stringify(body)) bus?.publish({ source: "host", type: "wanted", subject: `wanted.${thread}`, body });
    }
    wantedOf = new Set(wanted.keys());
  }

  function subscribeUnits(d: Database, r: Reflex, sb: Sandboxes) {
    const b = bus!;
    const recheckMs = (deps.reflexMs ?? 1000) * 5;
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
    for (const pattern of ["journal.*.fill", "journal.*.mission.*", "journal.*.policy.changed"]) b.subscribe(pattern, (m) => r.checkThresholds(sectorOf(m.subject)), "thresholds");
    b.subscribe("journal.*.fill", (m) => r.keepStops(sectorOf(m.subject)), "reflex");
    b.subscribe("journal.*", () => managers?.tick(), "managers");
    for (const pattern of ["journal.*.kill", "journal.*.kill.lifted"]) b.subscribe(pattern, (m) => syncIssues(d, sectorOf(m.subject)), "issues");
    for (const pattern of ["journal.*.issue.opened", "journal.*.issue.chat", "journal.*.adjustment.rejected"]) b.subscribe(pattern, (m) => officer?.tick(sectorOf(m.subject)), "the compliance officer");
    // The host hears rooms (build plan 6.2c): reconciliation the statement rooms, the door the orders rooms,
    // the reflex the bar, quote and data rooms its deployments read. Each through a Listener, so each item
    // is acted on once, and a statement on a gap is the newest whole truth (rooms rule 4).
    const rm = rooms!;
    const heard = new Listener();
    const joined = new Map<string, () => void>();
    const join = (room: string, name: string, handle: (items: RoomItem[], error: RoomError | null) => Promise<void> | void) => {
      if (joined.has(room)) return;
      try {
        joined.set(room, rm.subscribe(room, { last: 1, who: "host", name }, async (msg) => {
          const { items, error } = heard.take(msg);
          if (items.length || error) await handle(items, error);
        }));
      } catch (error) {
        if (!(error instanceof RoomRefused)) throw error;
      }
    };
    const orbOf = (room: string) => row(OrbIds, d.query("SELECT id, sector_id FROM orbs WHERE id = ? AND state = 'connected'").get(Number(room.split(".")[1])));
    /** Joins the rooms the host reads now, and leaves the market rooms nobody reads any more. */
    const joinRooms = () => {
      if (!db) return;
      const want = new Set<string>();
      for (const [venue, list] of r.wanted()) {
        for (const w of list) {
          const word = assetsSubject(w.assets);
          const bar = `market.${venue}.${word}.bar.${w.interval}`;
          want.add(bar);
          join(bar, "reflex", (items) => {
            for (const i of items) {
              const b = i.body as { open: number; high: number; low: number; close: number; volume: number };
              r.barHeard(venue, word, w.interval, [i.time, b.open, b.high, b.low, b.close, b.volume]);
            }
          });
          if (!w.quotes) continue;
          const quote = `market.${venue}.${word}.quote`;
          want.add(quote);
          join(quote, "reflex", (items) => {
            const q = Quote.safeParse(items.at(-1)?.body);
            if (q.success) r.quoteHeard(venue, word, { ...(q.data.bid ? { bid: Number(q.data.bid) } : {}), ...(q.data.ask ? { ask: Number(q.data.ask) } : {}) });
          });
        }
      }
      for (const t of installedThreads(d)) {
        for (const topic of t.manifest.capabilities.data?.topics ?? []) {
          const room = `data.${t.manifest.name}.${topic.name}`;
          want.add(room);
          join(room, "reflex", (items) => {
            for (const i of items) {
              const item = itemOf(i);
              if (item) r.itemHeard(topic.name, item);
            }
          });
        }
      }
      for (const [room, off] of joined) {
        if (want.has(room)) continue;
        off();
        joined.delete(room);
      }
    };
    // An orb's statement and its order reports are said whether or not anyone joined: the host watches
    // every one, from the moment it is said.
    rm.watch("statement.{orb}", { name: "reconciliation" }, async (msg) => {
      const { items, error } = heard.take(msg);
      const newest = items.at(-1);
      if (!newest && !error) return;
      const o = orbOf(msg.room);
      if (!o) return;
      await statementHeard(d, sb, o, error ? { error: error.error } : newest!.body, (id) => trading?.askAbout(id) ?? Promise.resolve());
      if (valuation_) await clearDust(d, valuation_, o);
    });
    rm.watch("orders.{orb}.report", { name: "the door" }, (msg) => {
      const orbId = Number(msg.room.split(".")[1]);
      for (const i of heard.take(msg).items) trading?.reported(orbId, i.body);
    });
    joinRooms();
    roomsChanged = joinRooms;
    // A thread still on the old kit (the test fixtures, until build plan 6.2e) says these on the old
    // subjects: each is copied into its room as one item, and heard there like any other.
    const copyOld = (m: Message) => {
      const parts = m.subject.split(".");
      const room = m.subject;
      const at = m.time;
      try {
        if (parts[0] === "statement" || parts[0] === "orders") {
          const by = { thread: "host", orb: Number(parts[1]), source: m.source };
          const said = ThreadError.safeParse(m.body);
          if (said.success) rm.publishError(by, room, said.data.error);
          else rm.publish(by, room, [{ id: m.id, time: at, body: m.body }]);
        } else if (parts[0] === "market") {
          const by = { thread: parts[1]!, orb: 0, source: m.source };
          const bar = BarShape.safeParse(m.body);
          if (parts[3] === "bar" && bar.success) {
            const [t, open, high, low, close, volume] = bar.data;
            rm.publish(by, room, [{ id: String(t), time: t, visible_at: t + intervalMs(parts[4]!), body: { open, high, low, close, volume } }]);
          } else if (parts[3] === "quote") rm.publish(by, room, [{ id: m.id, time: at, body: m.body }]);
        } else if (parts[0] === "data") rm.publish({ thread: parts[1]!, orb: 0, source: m.source }, room, [m.body]);
      } catch (error) {
        // Rubbish is no statement, and no bar: as the host always took it.
        if (!(error instanceof RoomRefused)) throw error;
        log("old-subject-refused", { subject: m.subject, reason: error.message });
      }
    };
    for (const pattern of ["statement.*", "orders.*.report", "market.*", "data.*"]) b.subscribe(pattern, copyOld, "old subjects");
    // The host's own rechecks hear a clock room (clock rule 4); `schedule.recheck` stays for the shipped threads until 6.2c.
    rm.subscribe(clockFor(recheckMs), { last: 1, who: "host", name: "recheck" }, () => {
      if (!db) return;
      joinRooms();
      r.checkThresholds();
      managers?.tick();
      for (const orb of rows(OrbIds, d.query("SELECT id, sector_id FROM orbs WHERE state = 'connected'").all())) {
        noticeSilence(d, sb, orb, recheckMs * SILENT_RECHECKS);
        void sb.listening(orb.id);
      }
      sayWanted(r);
      officer?.tick();
      for (const { id } of rows(Id, d.query("SELECT id FROM sectors WHERE state = 'active'").all())) closeDay(d, id);
    });
  }

  function threadForOrb(d: Database, orbId: number) {
    const row = threadFor(d, orbId, "trade");
    return { release_hash: row.release_hash, name: row.name };
  }

  async function runStudioTest(id: number, sb: Sandboxes, cel: Cel) {
    const d = db;
    if (!d) throw new Error("the database is closed");
    const t = d.query("SELECT state, setup, version_id FROM tests WHERE id = ?").get(id) as { state: string; setup: string; version_id: number };
    if (t.state !== "queued") return; // delivered twice, or cancelled: nothing to do
    moveTest(d, id, "queued", "running");
    const cancelled = () => (d.query("SELECT state FROM tests WHERE id = ?").get(id) as { state: string }).state === "cancelled";
    try {
      const setup = readSetup(t.setup);
      const batch = await prepareBatch(d, sb, cel, setup, readVersion(d, t.version_id)!);
      if (cancelled()) return;
      const report = await runInSandbox({ id, batch, sandboxes: sb, cel, cancelled });
      if (!cancelled()) moveTest(d, id, "running", "done", { report });
    } catch (error) {
      const still = (d.query("SELECT state FROM tests WHERE id = ?").get(id) as { state: string }).state;
      if (still === "running") moveTest(d, id, "running", "failed", { reason: (error as Error).message });
    }
  }

  function teardown() {
    void mcp?.close();
    mcp = null;
    server?.stop(true);
    server = null;
    db?.close();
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
        const units = Promise.allSettled([bus?.drain(), reflex?.drain(), managers?.drain(), officer?.drain()]);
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
  return hostApi;
}
