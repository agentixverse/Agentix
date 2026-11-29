// Build plan 7.1 part 2: the door-invariant tests run in-process against createHost/trading instead of
// spawning a subprocess host and POSTing /missions. The world here is one db file, one sandbox registry,
// and one trading instance; it mirrors createHost's construction (composition/host.ts) minus API/queue.
import type { Database } from "bun:sqlite";
import { Database as SqliteDb } from "bun:sqlite";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../../src/infrastructure/database";
import { createGates } from "../../src/infrastructure/gate";
import { createRooms } from "../../src/infrastructure/rooms";
import { declaredRooms } from "../../src/infrastructure/declared";
import { createTools } from "../../src/infrastructure/tools";
import { createTrading } from "../../src/trading/trading";
import { createValuation } from "../../src/trading/valuation";
import { createSector } from "../../src/tradespace/sectors";
import { createOrb } from "../../src/tradespace/orbs";
import { createSandboxes, type Sandboxes } from "../../src/sandbox/sandboxes";
import { realThreads } from "../../src/sandbox/caller";
import { connectHandler } from "../../src/tradespace/connect";
import { discoverReleases, listReleases, trustRelease } from "../../src/threads/releases";
import { readJournal, journalRooms } from "../../src/trading/journal";
import { getMission } from "../../src/trading/positions";
import * as orbsMod from "../../src/tradespace/orbs";
import * as sectorsMod from "../../src/tradespace/sectors";
import { standingKills } from "../../src/trading/kills";
import { evaluateThreshold } from "../../src/composer/wasm";
import { Refused } from "../../src/trading/door";
import { threadsBundle } from "./threads-bundle";
import { installEverything } from "./install";

export const THREADS_SOURCE = join(import.meta.dir, "../../../threads");
export const FAULT_THREADS = join(import.meta.dir, "fault-threads");
export const FIXTURE_SOURCE = join(import.meta.dir, "fault-threads");

export type TradingWorld = {
  dir: string;
  db: Database;
  trading: ReturnType<typeof createTrading>;
  sb: Sandboxes;
  sector: any;
  orb: any;
  call: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }>;
  start: (assets: readonly string[], amount?: string, commandId?: string, orbId?: number) => Promise<{ status: number; body: any }>;
  startQty: (assets: readonly string[], qty: { amount: string; asset: string; decimals: number }, commandId?: string, orbId?: number) => Promise<{ status: number; body: any }>;
  startTrade: (trade: unknown, commandId?: string, orbId?: number) => Promise<{ status: number; body: any }>;
  mission: (id: number) => Promise<any>;
  journal: () => Promise<any[]>;
  close: () => Promise<void>;
  kill: () => Promise<void>;
};

let n = 0;
const cmd = () => `cmd-71p2-${Date.now()}-${n++}`;
const QTY = (amount = "10") => ({ amount, asset: "paper:eth", decimals: 0 });

export async function tradingWorld(opts: { extensions?: string[]; env?: Record<string, string>; dir?: string } = {}): Promise<TradingWorld> {
  const dir = opts.dir ?? mkdtempSync(join(tmpdir(), "agx-71p2-"));
  const threads = threadsBundle(["shipped", "fault-threads", "parity-threads", "quote-threads"]);

  const db: Database = new SqliteDb(join(dir, "agentix.db"), { strict: true });
  migrate(db);

  discoverReleases(db, threads, dir, () => {});
  for (const r of listReleases(db)) if (r.state === "scanned") trustRelease(db, r.hash);

  let sbRef: Sandboxes | undefined;
  const rooms = createRooms({ declared: () => [...declaredRooms(db), ...journalRooms()], log: () => {}, onWanted: (thread) => sbRef?.roomsChanged(thread) });
  const gates = createGates({ log: () => {}, onPaper: () => true });
  const sb: Sandboxes = createSandboxes({
    db: () => db,
    dataDir: dir,
    kit: { rooms, tools: () => toolsRef as any, declared: () => declaredRooms(db) },
    log: () => {},
    gates,
    onHealth: (s, bad) => tradingRef?.healthChanged(s, bad),
    onThreadSaid: (scope, _kind, standing) => tradingRef?.threadSaid(scope, _kind as any, standing),
  });
  sbRef = sb;
  const toolsRef = createTools({
    tool: (() => { throw new Error("no tool access from the trading world"); }) as any,
    deliver: (async () => { throw new Error("no deliver from the trading world"); }) as any,
    gates,
    log: () => {},
  } as any);

  const valuation = createValuation({ db: () => db, sandboxes: sb });
  let tradingRef: any;
  const trading = createTrading({
    db: () => db,
    sandboxes: sb,
    log: (() => {}) as any,
    callTimeoutMs: Number(opts.env?.CALL_MS ?? 150),
    sweepMs: Number(opts.env?.SWEEP_MS ?? 60),
    valuation,
    evaluate: evaluateThreshold,
    dataDir: dir,
  } as any);

  tradingRef = trading;
  await trading.recover();
  trading.startSweep();

  // A same-dir reboot (the fuzzer's death, the release-byte swaps in the crashing describes) finds
  // its sector and Main orb already made: no new rows on every boot.
  const existing = (db.query("SELECT * FROM sectors WHERE name = 'Desk'").all() as any[]);
  const sector = existing[0] ?? createSector(db, { command_id: cmd(), name: "Desk", mode: "paper" }).sector;
  installEverything(db, sector.id);
  const existingOrbs = (db.query("SELECT * FROM orbs WHERE sector_id = ? ORDER BY id LIMIT 1").all(sector.id) as any[]);
  const orb = existingOrbs[0] ?? createOrb(db, {
    command_id: cmd(),
    sector_id: sector.id,
    name: "Main",
    network: (opts.extensions ?? ["fault-dex"]).includes("paper-dex") ? "paper-net" : "fault-net",
    extensions: opts.extensions ?? ["fault-dex"],
    ...((opts.extensions ?? ["fault-dex"]).includes("paper-dex") ? { starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }] } : {}),
  }).orb;
  await connectHandler(() => db, realThreads(sb))({ orb_id: orb.id });
  rooms.watch("orders.{thread}.{orb}.report", { name: "the door" }, (msg) => {
    const orbId = Number(msg.room.split(".")[2]);
    if ("body" in msg) for (const report of [...msg.body].reverse()) trading.reported(orbId, report);
  });
  await sb.listening(orb.id);

  type Call = (method: string, path: string, body?: any) => Promise<{ status: number; body: any }>;
  // A stand-in for the host's `h.call` router, dispatching the route patterns door.test.ts uses to the
  // same in-process functions the API server calls.
  const call: Call = async (method, path, body) => {
    const url = new URL(path, "http://local");
    const seg = url.pathname.split("/").filter(Boolean);
    const num = (i: number) => Number(seg[i]);
    const ok = (b: any, status = 200) => ({ status, body: b });
    const refused = (error: unknown) => ({ status: 409, body: { error: (error as Error).message } });
    try {
      if (method === "GET" && seg[0] === "missions" && seg.length === 2) { const m = getMission(db, num(1)); return ok(m ? trading.view(m) : null); }
      if (method === "POST" && seg[0] === "missions" && seg[2] === "close") return ok(trading.view(await trading.close(num(1), undefined, { kind: "user" } as any, { part: (body as any)?.part })) );
      if (method === "POST" && seg[0] === "missions" && seg[2] === "stop") return ok(trading.view(await trading.armStop(num(1), (body as any)?.trigger_price)));
      if (method === "POST" && seg[0] === "actions" && seg[2] === "write_off") return ok(trading.writeOff(seg[1]!, (body as any)?.note ?? ""));
      if (method === "GET" && seg[0] === "sectors" && seg[2] === "journal") return ok(await readJournal(db, num(1), 0, 1000));
      if (method === "POST" && seg[0] === "sectors" && seg[2] === "kill") return ok(await trading.kill(num(1), body?.scope, body?.level, body?.why), 201);
      if (method === "POST" && seg[0] === "sectors" && seg[2] === "lift") return ok(trading.lift(num(1), body?.id));
      if (method === "GET" && seg[0] === "sectors" && seg[2] === "kills") return ok(standingKills(db, num(1)));
      if (method === "GET" && seg[0] === "orbs" && seg.length === 2) return ok(orbsMod.getOrb(db, num(1)));
      if (method === "PUT" && seg[0] === "orbs" && seg[2] === "policy") return ok(orbsMod.setPolicy(db, orbsMod.getOrb(db, num(1)), body));
      if (method === "PUT" && seg[0] === "sectors" && seg[2] === "policy") return ok(sectorsMod.setPolicy(db, num(1), body));
      if (method === "GET" && seg[0] === "sectors" && seg.length === 2) return ok(sectorsMod.getSector(db, num(1)));
      if (method === "POST" && seg[0] === "orbs" && seg.length === 1) { installEverything(db, (body as any).sector_id); const r = createOrb(db, body as any); await connectHandler(() => db, realThreads(sb))({ orb_id: r.orb.id }); rooms.watch("orders.{thread}.{orb}.report", { name: "the door" }, (msg) => { const orbId = Number(msg.room.split(".")[2]); if ("body" in msg) for (const report of [...msg.body].reverse()) trading.reported(orbId, report); }); await sb.listening(r.orb.id); return ok(r.orb, r.created ? 201 : 200); }
      if (method === "POST" && seg[0] === "orbs" && seg[2] === "archive") return ok(orbsMod.archiveOrb(db, num(1)));
      if (method === "DELETE" && seg[0] === "orbs" && seg[2] === "threads") return ok(orbsMod.detachExtension(db, num(1), num(3)));
    } catch (error) {
      if (error instanceof Refused || typeof (error as any)?.status === "number") return refused(error);
      throw error;
    }
    return { status: 404, body: { error: `no route ${method} ${path} in the trading world` } };
  };

  const start = (assets: readonly string[], amount = "10", commandId?: string, orbId?: number) => startQty(assets, QTY(amount), commandId, orbId);
  const startQty = async (assets: readonly string[], qty: { amount: string; asset: string; decimals: number }, commandId?: string, orbId?: number) => {
    try {
      const { mission, created } = await trading.startMission({
        command_id: commandId ?? cmd(),
        orb_id: orbId ?? orb.id,
        trade: { spot: { assets, side: "buy", qty } } as any,
      });
      return { status: created ? 201 : 200, body: trading.view(mission) };
    } catch (error) {
      if (error instanceof Refused || typeof (error as any)?.status === "number") return { status: 409, body: { error: (error as Error).message } };
      throw error;
    }
  };
  const startTrade = async (trade: unknown, commandId?: string, orbId?: number) => {
    try {
      const { mission, created } = await trading.startMission({
        command_id: commandId ?? cmd(),
        orb_id: orbId ?? orb.id,
        trade: trade as any,
      });
      return { status: created ? 201 : 200, body: trading.view(mission) };
    } catch (error) {
      if (error instanceof Refused || typeof (error as any)?.status === "number") return { status: 409, body: { error: (error as Error).message } };
      throw error;
    }
  };

  return {
    dir, db, trading, sb, sector, orb, call,
    start, startQty, startTrade,
    mission: async (id: number) => { const m = getMission(db, id); return m ? trading.view(m) : null; },
    journal: async () => readJournal(db, sector.id, 0, 1000) as any,
    close: async () => { try { await trading.stop(); } catch {} try { await sb.stopAll(); } catch {} try { db.close(); } catch {} },
    kill: async () => { try { await trading.stop(); } catch {} try { await sb.stopAll(); } catch {} try { db.close(); } catch {} },
  };
}
