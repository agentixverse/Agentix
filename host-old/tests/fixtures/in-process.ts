// Unified Tier 2a in-process host/API/trading builder (no subprocess, no bunqueue, no workerd).
// Uses `:memory:` SQLite, real migrations, real `createRooms`, real `relayJournal`, real `createTrading`,
// and optional real `serve({ port: 0 })` against `fake-venue.ts`.
import { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "@agentix/kernel";
import { serve } from "../../src/api/server";
import { createBus } from "../../src/infrastructure/bus";
import { migrate } from "../../src/infrastructure/database";
import { declaredRooms } from "../../src/infrastructure/declared";
import { createRooms } from "../../src/infrastructure/rooms";
import { Manifest } from "../../src/threads/manifest";
import { admit } from "../../src/threads/releases";
import { createOrb } from "../../src/tradespace/orbs";
import { createSector } from "../../src/tradespace/sectors";
import { journalRooms, relayJournal } from "../../src/trading/journal";
import { createTrading } from "../../src/trading/trading";
import { createValuation } from "../../src/trading/valuation";
import { evaluateThreshold } from "../../src/composer/wasm";
import { createFakeVenue, type FakeVenueOptions } from "./fake-venue";
import { REPO_ROOT } from "./threads-bundle";
import { installEverything } from "./install";

const PAPER_NET_RAW = readFileSync(join(REPO_ROOT, "threads/paper-net/agx.json"), "utf8");
const PAPER_DEX_RAW = readFileSync(join(REPO_ROOT, "threads/paper-dex/agx.json"), "utf8");
const FAULT_DEX_RAW = readFileSync(join(import.meta.dir, "fault-threads/fault-dex/agx.json"), "utf8");

let seq = 0;
const cmd = (p: string) => `ip-${p}-${Date.now().toString(36)}-${seq++}`;

export type InProcessOptions = {
  http?: boolean;
  venue?: FakeVenueOptions;
  extraManifests?: string[];
};

export function createInProcessHost(opts: InProcessOptions = {}) {
  const db = new Database(":memory:", { strict: true });
  migrate(db);

  for (const raw of [PAPER_NET_RAW, PAPER_DEX_RAW, FAULT_DEX_RAW, ...(opts.extraManifests ?? [])]) {
    admit(db, Manifest.parse(JSON.parse(raw)), {}, sha256(raw), () => {});
  }

  const bus = createBus({ log: () => {} });
  const rooms = createRooms({ declared: () => [...declaredRooms(db), ...journalRooms()], log: () => {} });
  relayJournal(db, rooms, () => {});

  const sandboxes = createFakeVenue(opts.venue);
  const valuation = createValuation({ db: () => db, sandboxes });
  const trading = createTrading({
    db: () => db,
    sandboxes,
    log: () => {},
    drainMs: 100,
    valuation,
    evaluate: evaluateThreshold,
    dataDir: tmpdir(),
  } as any);

  const token = `tok-ip-${seq++}`;
  const server = opts.http
    ? serve({
        port: 0,
        token,
        db: () => db,
        status: () => ({ state: "open", port: null, bootId: 1, previous: "first" }),
        readiness: () => ({ ok: true, parts: {} }),
        trading: () => trading,
        sandboxes: () => sandboxes,
        valuation: () => valuation,
        bus: () => bus,
        rooms: () => rooms,
        enqueue: async () => {},
        runTest: () => {},
        cancelTest: async () => false,
        log: () => {},
      } as any)
    : null;

  const baseUrl = server ? `http://127.0.0.1:${server.port}` : "";

  const call = async (method: string, path: string, body?: unknown, auth = true) => {
    if (!server) throw new Error("createInProcessHost({ http: true }) is required for call()");
    const headers: Record<string, string> = {};
    if (auth) headers.authorization = `Bearer ${token}`;
    if (body !== undefined) headers["content-type"] = "application/json";
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await res.text();
    let parsed: any = text;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {}
    return { status: res.status, body: parsed };
  };

  const freshSector = (o: { name?: string; mode?: "paper" | "live"; network?: string; extensions?: string[] } = {}) => {
    const { sector } = createSector(db, { command_id: cmd("s"), name: o.name ?? `S-${seq}`, mode: o.mode ?? "paper" });
    installEverything(db, sector.id);
    const { orb } = createOrb(db, {
      command_id: cmd("o"),
      sector_id: sector.id,
      name: `O-${seq}`,
      network: o.network ?? "paper-net",
      extensions: o.extensions ?? ["paper-dex"],
      starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }],
    });
    db.query("UPDATE orbs SET state = 'connected' WHERE id = ?").run(orb.id);
    return { sector, orb };
  };

  return {
    db,
    bus,
    rooms,
    sandboxes,
    valuation,
    trading,
    server,
    token,
    baseUrl,
    call,
    freshSector,
    close: async () => {
      try {
        await trading.stop();
      } catch {}
      try {
        server?.stop(true);
      } catch {}
      try {
        db.close();
      } catch {}
    },
  };
}
