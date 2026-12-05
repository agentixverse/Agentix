import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "@agentix/kernel";
import { serve } from "../../src/api/server";
import { createBus } from "../../src/infrastructure/bus";
import { migrate, openDatabase } from "../../src/infrastructure/database";
import { createRooms } from "../../src/infrastructure/rooms";
import { boundedToolRecord, ExecutionProvenance } from "../../src/composer/recorded-tool";
import { Manifest } from "../../src/threads/manifest";
import { admit, trustRelease } from "../../src/threads/releases";
import { createOrb } from "../../src/tradespace/orbs";
import { installSectorThread } from "../../src/tradespace/sector-threads";
import { createSector } from "../../src/tradespace/sectors";
import { append } from "../../src/trading/journal";
import { approveDeployment, readDeployment } from "../../src/reflex/commands";

const REPO = join(import.meta.dir, "../../..");
const PAPER_NET = JSON.parse(readFileSync(join(REPO, "threads/paper-net/agx.json"), "utf8"));
const INDICATORS = JSON.parse(readFileSync(join(REPO, "threads/indicators/agx.json"), "utf8"));

const TWO_ORB_STRATEGY = JSON.stringify({
  agentix: 2,
  name: "Two-orb integration",
  uses: {
    main: { orb: "paper-net" },
    hedge: { orb: "paper-net" },
  },
  rooms: {
    main_stmt: { room: "statement.main", last: 1 },
    hedge_stmt: { room: "statement.hedge", last: 1 },
  },
  tree: {
    kind: "sequence",
    children: [
      { kind: "call", tool: "main.trade", money: true, input: {} },
      { kind: "call", tool: "hedge.trade", money: true, input: {} },
    ],
  },
});

const dirs: string[] = [];
const servers: ReturnType<typeof serve>[] = [];

afterEach(() => {
  for (const s of servers.splice(0)) s.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("wiring inspector HTTP API, live consumers & post-upgrade provenance", () => {
  test("POST /deployments/preview-wiring and GET /instances/:id/consumers (100 -> 1 -> 0, sleeping stays asleep, sector isolation)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agx-wiring-api-"));
    dirs.push(dir);
    const db = openDatabase(join(dir, "agentix.db"));
    migrate(db);
    const hashNet = sha256("paper-net-v1-int");
    const hashInd = sha256("indicators-v1-int");
    admit(db, Manifest.parse(PAPER_NET), {}, hashNet, () => {});
    admit(db, Manifest.parse(INDICATORS), {}, hashInd, () => {});

    const { sector: s1 } = createSector(db, { command_id: "s1", name: "Desk 1", mode: "paper" });
    installSectorThread(db, s1.id, "paper-net");
    const { orb: operating } = createOrb(db, { command_id: "o1", sector_id: s1.id, name: "Operating", network: "paper-net", starting: [{ amount: "1000", asset: "paper:usdc", decimals: 6 }] });
    const { orb: reserve } = createOrb(db, { command_id: "o2", sector_id: s1.id, name: "Reserve", network: "paper-net", starting: [{ amount: "1000", asset: "paper:usdc", decimals: 6 }] });

    const { sector: s2 } = createSector(db, { command_id: "s2", name: "Desk 2", mode: "paper" });
    installSectorThread(db, s2.id, "paper-net");
    const { orb: otherOrb } = createOrb(db, { command_id: "o3", sector_id: s2.id, name: "Other", network: "paper-net", starting: [{ amount: "1000", asset: "paper:usdc", decimals: 6 }] });

    const rooms = createRooms({
      declared: () => [{ thread: "paper-net", pattern: "market.paper-net.{assets}.bar.{interval}", check: () => null }],
      log: () => {},
    });
    const bus = createBus({ log: () => {} });
    let wokeCount = 0;
    const api = serve({
      port: 0,
      db: () => db,
      status: () => ({ state: "open" as const, pid: process.pid, started_at: Date.now() }),
      rooms: () => rooms,
      bus: () => bus,
      sandboxes: () => [], // sleeping
      sandboxesForIssues: () => ({ statementOf: async () => { wokeCount++; return { as_of: 0, balances: [], positions: [] }; } }),
      valuation: () => null,
      secrets: () => ({ list: () => [], put: async () => {}, delete: async () => {}, get: async () => null }) as never,
      log: () => {},
      dataDir: dir,
      token: "test-token",
    } as never);
    servers.push(api);
    const base = `http://127.0.0.1:${api.port}`;
    const headers = { "content-type": "application/json", authorization: "Bearer test-token" };

    // 1. POST /deployments/preview-wiring
    const prevRes = await fetch(`${base}/deployments/preview-wiring`, {
      method: "POST",
      headers,
      body: JSON.stringify({ file: TWO_ORB_STRATEGY, sector_id: s1.id, lanes: { main: operating.id, hedge: reserve.id } }),
    });
    expect(prevRes.status).toBe(200);
    const prev = (await prevRes.json()) as { ready_to_deploy: boolean; approval_hash: string | null; wiring: { handles: { handle: string; target: { orb_id: number } }[] } };
    expect(prev.ready_to_deploy).toBe(true);
    expect(prev.approval_hash).toBeTruthy();
    expect(prev.wiring.handles.find((h) => h.handle === "hedge")?.target.orb_id).toBe(reserve.id);
    expect(prev.wiring.handles.find((h) => h.handle === "main")?.target.orb_id).toBe(operating.id);

    // 2. GET /instances/:id/consumers — 100 -> 1 -> 0, sleeping worker stays asleep, sector 2 isolated
    const instId = operating.instance_id!;
    const unsub1 = rooms.subscribe("market.paper-net.paper:eth-paper:usdc.bar.1h", { who: "host", name: "deployment:1:v1:bars", last: 1, instanceId: instId }, () => {});
    const unsub2 = rooms.subscribe("market.paper-net.paper:eth-paper:usdc.bar.1h", { who: "host", name: "deployment:2:v1:bars", last: 100, instanceId: instId }, () => {});

    const c100 = (await (await fetch(`${base}/instances/${instId}/consumers`, { headers })).json()) as { worker_state: string; rooms: { effective_last: number; consumers: { deployment_id: number }[] }[] };
    expect(c100.worker_state).toBe("sleeping");
    expect(c100.rooms[0]!.effective_last).toBe(100);
    expect(c100.rooms[0]!.consumers.map((c) => c.deployment_id)).toEqual([1, 2]);
    expect(wokeCount).toBe(0);

    // Sector 2 instance sees 0 consumers
    const cOther = (await (await fetch(`${base}/instances/${otherOrb.instance_id!}/consumers`, { headers })).json()) as { rooms: unknown[] };
    expect(cOther.rooms).toEqual([]);

    unsub2();
    const c1 = (await (await fetch(`${base}/instances/${instId}/consumers`, { headers })).json()) as { rooms: { effective_last: number }[] };
    expect(c1.rooms[0]!.effective_last).toBe(1);

    unsub1();
    const c0 = (await (await fetch(`${base}/instances/${instId}/consumers`, { headers })).json()) as { rooms: unknown[] };
    expect(c0.rooms).toEqual([]);

    // 3. Real `composer:<depId>` listener name (the exact name createComposerManager uses) expands declared keys & depths
    const now = Date.now();
    const sharedFeedStrat = JSON.stringify({
      agentix: 2,
      name: "Composer consumer",
      uses: { main: { orb: "paper-net" } },
      rooms: {
        ticker: { from: "main", room: "market.paper-net.paper:eth-paper:usdc.bar.1h", last: 1 },
        ma100: { from: "main", room: "market.paper-net.paper:eth-paper:usdc.bar.1h", last: 100 },
      },
      tree: { id: "root", kind: "wait", if: "false" },
    });
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (9, 't9', 'ht9', 'T9', ?)", [now]);
    db.run("INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (9, 9, 'v9', ?, ?)", [sharedFeedStrat, now]);
    db.run("INSERT INTO deployments (id, sector_id, version_id, state, sources, file, command_id, command_hash, created_at) VALUES (9, ?, 9, 'deployed', '{}', ?, 'd9', 'hd9', ?)", [s1.id, sharedFeedStrat, now]);
    db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (9, 'main', ?)", [instId]);

    const unsubComp = rooms.subscribe("market.paper-net.paper:eth-paper:usdc.bar.1h", { who: "host", name: "composer:9", last: 100, instanceId: instId }, () => {});
    const cComp = (await (await fetch(`${base}/instances/${instId}/consumers`, { headers })).json()) as {
      rooms: { room: string; effective_last: number; consumers: { deployment_id: number; key: string | null; last: number }[] }[];
    };
    expect(cComp.rooms).toHaveLength(1);
    expect(cComp.rooms[0]!.effective_last).toBe(100);
    expect(cComp.rooms[0]!.consumers.map((c) => ({ dep: c.deployment_id, key: c.key, last: c.last }))).toEqual([
      { dep: 9, key: "ma100", last: 100 },
      { dep: 9, key: "ticker", last: 1 },
    ]);
    unsubComp();

    db.close();
  });

  test("past execution provenance still attributes Reserve & original release v1 after release upgrade to v2 + DB reopen", () => {
    const dir = mkdtempSync(join(tmpdir(), "agx-wiring-prov-"));
    dirs.push(dir);
    const dbPath = join(dir, "agentix.db");
    const hashV1 = sha256("paper-net-prov-v1");
    const hashV2 = sha256("paper-net-prov-v2");

    let reserveOrbId = 0;
    let reserveInstId = 0;
    {
      const db = openDatabase(dbPath);
      migrate(db);
      admit(db, Manifest.parse(PAPER_NET), {}, hashV1, () => {});
      const { sector } = createSector(db, { command_id: "s1", name: "Desk", mode: "paper" });
      installSectorThread(db, sector.id, "paper-net");
      const { orb: operating } = createOrb(db, { command_id: "o1", sector_id: sector.id, name: "Operating", network: "paper-net", starting: [{ amount: "1000", asset: "paper:usdc", decimals: 6 }] });
      const { orb: reserve } = createOrb(db, { command_id: "o2", sector_id: sector.id, name: "Reserve", network: "paper-net", starting: [{ amount: "1000", asset: "paper:usdc", decimals: 6 }] });
      reserveOrbId = reserve.id;
      reserveInstId = reserve.instance_id!;

      const now = Date.now();
      db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 't1', 'ht1', 'T', ?)", [now]);
      db.run("INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (1, 1, 'v1', ?, ?)", [TWO_ORB_STRATEGY, now]);
      db.run("INSERT INTO deployments (id, sector_id, version_id, state, sources, file, command_id, command_hash, created_at) VALUES (1, ?, 1, 'awaiting_approval', '{}', ?, 'd1', 'hd1', ?)", [sector.id, TWO_ORB_STRATEGY, now]);
      db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (1, 'main', ?)", [operating.instance_id!]);
      db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (1, 'hedge', ?)", [reserve.instance_id!]);

      const view = readDeployment(db, 1);
      approveDeployment(db, 1, view.values_hash);

      // Record an execution on Reserve under v1
      const prov = ExecutionProvenance.parse({
        authority: "door",
        outcome: "paper_executed",
        handle: "hedge",
        operation: "trade",
        instance_id: reserveInstId,
        release_hash: hashV1,
        orb_id: reserveOrbId,
        request_id: "ask-reserve-1",
      });
      append(db, {
        sector_id: sector.id,
        deployment_id: 1,
        mission_id: null,
        type: "tool.answered",
        by: { kind: "composer" },
        cause: "v2:tool:ask-reserve-1",
        content: boundedToolRecord("hedge", "paper-net.trade", {}, { version: 2, status: "done", value: { ok: true } }, prov),
      });

      // Schema enforcement: host_refused provenance MUST reject claiming an answering worker/release
      expect(() =>
        append(db, {
          sector_id: sector.id,
          deployment_id: 1,
          mission_id: null,
          type: "tool.answered",
          by: { kind: "composer" },
          cause: "v2:tool:bad-refused",
          content: {
            connection: "hedge",
            tool: "paper-net.trade",
            input: {},
            answer: { version: 2, status: "failed", error: { kind: "refused", message: "blocked" } },
            provenance: {
              authority: "door",
              outcome: "host_refused",
              handle: "hedge",
              operation: "trade",
              request_id: "bad-refused",
              release_hash: hashV1,
            },
          },
        }),
      ).toThrow();

      // Upgrade paper-net to v2
      admit(db, Manifest.parse({ ...PAPER_NET, version: "2.0.1" }), {}, hashV2, () => {});
      trustRelease(db, hashV2);
      db.close();
    }

    // Reopen DB (simulating restart) and verify past record still names Reserve + v1 while deployment shows v1 reviewed / v2 effective
    const db2 = new Database(dbPath, { readonly: true });
    try {
      const row = db2.query<{ content: string }, []>("SELECT content FROM journal WHERE type = 'tool.answered' ORDER BY seq DESC LIMIT 1").get()!;
      const parsed = JSON.parse(row.content) as { provenance: { orb_id: number; instance_id: number; release_hash: string; outcome: string } };
      expect(parsed.provenance.orb_id).toBe(reserveOrbId);
      expect(parsed.provenance.instance_id).toBe(reserveInstId);
      expect(parsed.provenance.release_hash).toBe(hashV1);
      expect(parsed.provenance.outcome).toBe("paper_executed");

      const dep = readDeployment(db2, 1);
      const hedge = dep.wiring.handles.find((h) => h.handle === "hedge")!;
      expect(hedge.target?.reviewed_release_hash).toBe(hashV1);
      expect(hedge.target?.release_hash).toBe(hashV2);
    } finally {
      db2.close();
    }
  });
});
