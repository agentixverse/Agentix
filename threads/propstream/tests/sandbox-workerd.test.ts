// Full Agentix sandbox integration test: installs the built threads/propstream/ release into a real SQLite DB,
// spawns it inside Agentix's real `sandboxesWithKit` (`workerd` process, KitObject, real encrypted `env.secrets`,
// real SQLite `env.store`), boots the real patched `fiber.wasm`, talks over live 127.0.0.1 HTTP to a real
// Propstream Arena server with Ed25519 signatures, then stops workerd and restarts a brand-new sandbox on the
// same DB to prove the exact same Fiber node pubkey and store survive a full sandbox restart.
import { afterEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Arena } from "../../../deploy/propstream/server/src/arena";
import { openDb } from "../../../deploy/propstream/server/src/db";
import { MockFiberRpc } from "../../../deploy/propstream/server/src/fiber-rpc";
import { createHandler, Ed25519Auth } from "../../../deploy/propstream/server/src/http";
import { MockPriceTape } from "../../../deploy/propstream/server/src/tape";
import { DEFAULT_CONFIG, e18 } from "../../../deploy/propstream/server/src/types";
import { migrate, openDatabase } from "../../../host/src/infrastructure/database/connection";
import {
  discoverReleases,
  installedRelease,
  listReleases,
  sandboxesWithKit,
  trustRelease,
} from "../../../packages/sandbox/src/index";
import type { View } from "../src/types";

setDefaultTimeout(45_000);

const REPO_ROOT = join(import.meta.dir, "../../..");
const THREADS_DIR = join(REPO_ROOT, "threads");
const HAS_WASM = existsSync(join(THREADS_DIR, "propstream/logic/fiber_wasm_bg.wasm"));

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

describe.skipIf(!HAS_WASM)("propstream inside Agentix real workerd sandbox", () => {
  test("boots real fiber.wasm, talks to live Arena, and restores the same pubkey after sandbox restart", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "agx-propstream-sb-"));
    const dbPath = join(dataDir, "agentix.db");
    const db = openDatabase(dbPath);
    migrate(db);

    const now = Date.now();
    const { id: userId } = db.query("INSERT INTO users (created_at) VALUES (?) RETURNING id").get(now) as { id: number };
    const { id: sectorId } = db
      .query(
        "INSERT INTO sectors (user_id, command_id, command_hash, name, mode, state, policy, created_at) VALUES (?, ?, '', 'Live', 'live', 'active', '{}', ?) RETURNING id",
      )
      .get(userId, `cmd-sector-${now}`, now) as { id: number };

    const logs: Array<{ event: string; detail?: Record<string, unknown> }> = [];
    const log = (event: string, detail?: Record<string, unknown>) => logs.push({ event, detail });

    // Discover & trust threads/propstream/ (dev-mode local host flag puts it in `scanned` until trusted).
    discoverReleases(db, THREADS_DIR, dataDir, log);
    const found = listReleases(db).find((r) => r.name === "propstream");
    expect(found).toBeDefined();
    if (found!.state !== "installed") trustRelease(db, found!.hash);
    const rel = installedRelease(db, "propstream");
    expect(rel).not.toBeNull();
    expect(rel!.state).toBe("installed");

    const { id: instanceId } = db
      .query("INSERT INTO instances (sector_id, thread, release_hash, state, created_at) VALUES (?, 'propstream', ?, 'attached', ?) RETURNING id")
      .get(sectorId, rel!.hash, now) as { id: number };
    const { id: orbId } = db
      .query(
        `INSERT INTO orbs (sector_id, command_id, command_hash, network, name, context, state, policy, instance_id, created_at)
         VALUES (?, ?, '', 'propstream', 'Propstream Arena', '', 'connected', '{}', ?, ?) RETURNING id`,
      )
      .get(sectorId, `cmd-orb-${now}`, instanceId, now) as { id: number };

    // Start a real Propstream Arena HTTP server on 127.0.0.1.
    const arenaDb = openDb(":memory:");
    const tape = new MockPriceTape();
    const tick = { pair: "solana", price: e18("100"), at: Date.now() };
    tape.push(tick);
    const arena = new Arena({
      db: arenaDb,
      tape,
      fiber: new MockFiberRpc(() => Date.now()),
      config: DEFAULT_CONFIG,
      now: () => Date.now(),
    });
    await arena.start();
    arena.onTick(tick);
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: createHandler(arena, new Ed25519Auth(() => Date.now())) });

    const prevArenaUrl = process.env.AGENTIX_THREAD_PROPSTREAM_PROPSTREAM_ARENA_URL;
    const prevMasterKey = process.env.AGENTIX_MASTER_KEY;
    process.env.AGENTIX_THREAD_PROPSTREAM_PROPSTREAM_ARENA_URL = `http://127.0.0.1:${server.port}`;
    process.env.AGENTIX_MASTER_KEY = "11".repeat(32);

    const target = {
      kind: "instance" as const,
      instanceId,
      thread: "propstream",
      releaseHash: rel!.hash,
      orbId,
      sectorId,
    };

    const s1 = sandboxesWithKit({ dataDir, db: () => db, log, devMode: true });
    let s2: ReturnType<typeof sandboxesWithKit> | null = null;
    cleanups.push(async () => {
      await s1.sandboxes.stopAll();
      if (s2) await s2.sandboxes.stopAll();
      server.stop(true);
      arenaDb.close();
      db.close();
      if (prevArenaUrl === undefined) delete process.env.AGENTIX_THREAD_PROPSTREAM_PROPSTREAM_ARENA_URL;
      else process.env.AGENTIX_THREAD_PROPSTREAM_PROPSTREAM_ARENA_URL = prevArenaUrl;
      if (prevMasterKey === undefined) delete process.env.AGENTIX_MASTER_KEY;
      else process.env.AGENTIX_MASTER_KEY = prevMasterKey;
      rmSync(dataDir, { recursive: true, force: true });
    });

    // Run 1: fresh sandbox boots fiber.wasm, generates seed in env.secrets, persists store to SQLite.
    const view1 = (await s1.tools.call("propstream.arena_status", {}, { host: true, target })) as View;
    expect(view1.is_fiber_not_built).toBe(false);
    expect(view1.has_error).toBe(false);
    expect(view1.has_round).toBe(true);
    expect(view1.phase_state).toBe("cool_off");
    expect(view1.wallet_state).toBe("paused_insufficient_funds");
    expect(view1.node_pubkey).toMatch(/^[0-9a-f]{66}$/i);

    const secretRow = db
      .query("SELECT name FROM instance_secrets WHERE instance_id = ? AND name = 'fiber_seed'")
      .get(instanceId) as { name: string } | null;
    expect(secretRow?.name).toBe("fiber_seed");

    const storeKeys = (db.query("SELECT key FROM thread_store WHERE thread = 'propstream'").all() as Array<{ key: string }>).map(
      (r) => r.key,
    );
    expect(storeKeys.some((k) => k.includes("/fiber/dirty/") || k.endsWith("/fiber/snapshot"))).toBe(true);
    expect(storeKeys.some((k) => k.endsWith("/propstream/state"))).toBe(true);

    // Stop workerd completely and spin up a brand-new sandbox against the same SQLite DB + master key.
    await s1.sandboxes.stopAll();
    s2 = sandboxesWithKit({ dataDir, db: () => db, log, devMode: true });

    const view2 = (await s2.tools.call("propstream.arena_status", {}, { host: true, target })) as View;
    expect(view2.is_fiber_not_built).toBe(false);
    expect(view2.has_error).toBe(false);
    expect(view2.has_round).toBe(true);
    expect(view2.node_pubkey).toBe(view1.node_pubkey);
  });
});
