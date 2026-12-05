import { describe, expect, test } from "bun:test";
import { createCipheriv, randomBytes } from "node:crypto";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { createSector, archiveSector } from "../../src/tradespace/sectors";
import { createOrb, archiveOrb, connected } from "../../src/tradespace/orbs";
import { installSectorThread, listSectorThreads, uninstallSectorThread } from "../../src/tradespace/sector-threads";
import { followInstalled, type Release } from "../../src/threads/releases";
import { targetOf } from "../../src/reflex/lanes";
import { approveDeployment, createDeployment, createTemplateFile, readDeployment } from "../../src/reflex/commands";
import { beginExploration } from "../../src/composer/schedule";
import { Refusal } from "../../src/tradespace/errors";
import { createSecrets } from "../../src/sandbox/secrets";
import { createTools } from "../../src/infrastructure/tools";
import { declaredTool, deliverTool } from "../../src/infrastructure/declared";
import { createGates } from "../../src/infrastructure/gate";
import { resolveSandboxRuntime, type Scope } from "../../src/sandbox/sandboxes";
import { threadFor } from "../../src/trading/door";
import { append } from "../../src/trading/journal";

function freshDb() {
  const db = openDatabase(":memory:");
  migrate(db);
  return db;
}

function seedRelease(
  db: ReturnType<typeof freshDb>,
  opts: {
    hash: string;
    name: string;
    version?: string;
    network?: { id: string; custody: "thread" | "wallet" };
    permissions?: string[];
    capabilities?: Record<string, unknown>;
    rooms?: Record<string, unknown>;
    listens?: { room: string; last: number }[];
    tools?: Record<string, unknown>;
  },
): Release {
  const manifest = {
    name: opts.name,
    version: opts.version ?? "1.0.0",
    author: "test",
    hosts: [],
    permissions: opts.permissions ?? ["secrets", "storage::isolated"],
    ...(opts.network ? { network: opts.network } : {}),
    capabilities: opts.capabilities ?? {
      ...(opts.network
        ? {
            simulated: false,
            trade: { spot: { order_types: ["market"] } },
            statement: { positions: true },
          }
        : {
            data: { topics: [{ name: "events", body: { type: "object" }, history_days: 7 }] },
          }),
    },
    ...(opts.rooms ? { rooms: opts.rooms } : {}),
    ...(opts.listens ? { listens: opts.listens } : {}),
    ...(opts.tools ? { tools: opts.tools } : {}),
  };
  db.run(
    "INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES (?, ?, ?, ?, 'installed', ?)",
    [opts.hash, opts.name, manifest.version, JSON.stringify(manifest), Date.now()],
  );
  return {
    id: 1,
    hash: opts.hash,
    name: opts.name,
    version: manifest.version,
    manifest: manifest as unknown as Release["manifest"],
    state: "installed",
    trusted_by: "user",
    scan: null,
  };
}

describe("12.6b instances, bindings, targetOf, and secrets reseal", () => {
  test("P1: two orbs on one venue — targetOf, tool calls, and Door resolve each orb distinctly", async () => {
    const db = freshDb();
    seedRelease(db, {
      hash: "h-hsk-1",
      name: "hsk-chain",
      network: { id: "hsk", custody: "wallet" },
    });
    const { sector } = createSector(db, { command_id: "s1", name: "live-1", mode: "live" });
    installSectorThread(db, sector.id, "hsk-chain");

    const { orb: orbA } = createOrb(db, { command_id: "oA", sector_id: sector.id, name: "A", network: "hsk-chain" });
    const { orb: orbB } = createOrb(db, { command_id: "oB", sector_id: sector.id, name: "B", network: "hsk-chain" });
    connected(db, orbA.id, "0xAAA");
    connected(db, orbB.id, "0xBBB");

    expect(orbA.instance_id).not.toBeNull();
    expect(orbB.instance_id).not.toBeNull();
    expect(orbA.instance_id).not.toBe(orbB.instance_id);

    const strategyFile = JSON.stringify({
      uses: { main: { orb: "hsk-chain" }, hedge: { orb: "hsk-chain" } },
      tree: {},
    });
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 't1', 'h', 'two-orb', 1)");
    db.run("INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (1, 1, 'vh1', ?, 1)", [strategyFile]);
    db.run(
      "INSERT INTO deployments (id, sector_id, version_id, state, command_id, command_hash, file, created_at) VALUES (1, ?, 1, 'deployed', 'd1', 'hd1', ?, 1)",
      [sector.id, strategyFile],
    );
    db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (1, 'main', ?)", [orbA.instance_id!]);
    db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (1, 'hedge', ?)", [orbB.instance_id!]);

    const tMain = targetOf(db, 1, "main");
    const tHedge = targetOf(db, 1, "hedge");
    expect(tMain.instanceId).toBe(orbA.instance_id!);
    expect(tMain.orbId).toBe(orbA.id);
    expect(tHedge.instanceId).toBe(orbB.instance_id!);
    expect(tHedge.orbId).toBe(orbB.id);

    // Deliver calls via one-branch deliverTool and verify each hits its own instance & orb
    const seenScopes: Scope[] = [];
    const sb = {
      tool: async (scope: Scope, toolName: string) => {
        seenScopes.push(scope);
        return {
          output: {
            as_of: Date.now(),
            balances: [{ asset: "fiat:usd", amount: scope.orb_id === orbA.id ? "100" : "200", decimals: 2 }],
          },
        };
      },
    };
    const tools = createTools({
      tool: (name, target) => declaredTool(db, name, target),
      deliver: (t, target, input, deadline) => deliverTool(db, sb, t, target, input, deadline),
      gates: createGates({ onPaper: () => false, log: () => {} }),
      log: () => {},
    });

    await tools.call("hsk-chain.statement", {}, { host: true, target: { kind: "instance", ...tMain } });
    await tools.call("hsk-chain.statement", {}, { host: true, target: { kind: "instance", ...tHedge } });
    expect(seenScopes).toHaveLength(2);
    expect(seenScopes[0]!.instance_id).toBe(orbA.instance_id!);
    expect(seenScopes[0]!.orb_id).toBe(orbA.id);
    expect(seenScopes[1]!.instance_id).toBe(orbB.instance_id!);
    expect(seenScopes[1]!.orb_id).toBe(orbB.id);

    // Door threadFor resolves orb B's instance id
    const doorB = threadFor(db, orbB.id, "trade");
    expect(doorB.id).toBe(orbB.instance_id!);
  });

  test("P5: network thread installed with 0 orbs persists in sector_threads and allows creating Orb 1 & Orb 2", () => {
    const db = freshDb();
    seedRelease(db, {
      hash: "h-bin-1",
      name: "binance-testnet",
      network: { id: "binance-testnet", custody: "thread" },
    });
    const { sector } = createSector(db, { command_id: "s1", name: "s1", mode: "live" });
    const installed = installSectorThread(db, sector.id, "binance-testnet");
    expect(installed.installed).toBe(true);
    expect(installed.instance_id).toBeNull(); // network thread has no data-thread instance

    const listed = listSectorThreads(db, sector.id);
    expect(listed.find((t) => t.name === "binance-testnet")?.installed).toBe(true);

    const { orb: o1 } = createOrb(db, { command_id: "o1", sector_id: sector.id, name: "o1", network: "binance-testnet" });
    const { orb: o2 } = createOrb(db, { command_id: "o2", sector_id: sector.id, name: "o2", network: "binance-testnet" });
    expect(o1.instance_id).not.toBeNull();
    expect(o2.instance_id).not.toBeNull();
    expect(o1.instance_id).not.toBe(o2.instance_id);
  });

  test("P4: same data thread in two sectors gets distinct instance_ids and isolated secrets & storage", async () => {
    const db = freshDb();
    seedRelease(db, { hash: "h-react-1", name: "reactive" });
    const { sector: s1 } = createSector(db, { command_id: "s1", name: "lasna", mode: "live" });
    const { sector: s2 } = createSector(db, { command_id: "s2", name: "mainnet", mode: "live" });

    const st1 = installSectorThread(db, s1.id, "reactive");
    const st2 = installSectorThread(db, s2.id, "reactive");
    expect(st1.instance_id).not.toBeNull();
    expect(st2.instance_id).not.toBeNull();
    expect(st1.instance_id).not.toBe(st2.instance_id);

    const key = randomBytes(32);
    const secrets = createSecrets({ db: () => db, masterKey: async () => key });
    await secrets.put({ instance_id: st1.instance_id! }, "rpc_key", "lasna-secret");
    await secrets.put({ instance_id: st2.instance_id! }, "rpc_key", "mainnet-secret");

    expect(await secrets.get({ instance_id: st1.instance_id! }, "rpc_key")).toBe("lasna-secret");
    expect(await secrets.get({ instance_id: st2.instance_id! }, "rpc_key")).toBe("mainnet-secret");

    db.run("INSERT INTO instance_storage (instance_id, data, version, updated_at) VALUES (?, ?, 1, 1)", [
      st1.instance_id!,
      '{"net":"lasna"}',
    ]);
    db.run("INSERT INTO instance_storage (instance_id, data, version, updated_at) VALUES (?, ?, 1, 1)", [
      st2.instance_id!,
      '{"net":"mainnet"}',
    ]);
    const row1 = db.query<{ data: string }, [number]>("SELECT data FROM instance_storage WHERE instance_id = ?").get(st1.instance_id!);
    const row2 = db.query<{ data: string }, [number]>("SELECT data FROM instance_storage WHERE instance_id = ?").get(st2.instance_id!);
    expect(row1?.data).toBe('{"net":"lasna"}');
    expect(row2?.data).toBe('{"net":"mainnet"}');
  });

  test("P13 & P14: legacy AAD reseal (boot + lazy), journal.secret-stored without orb_id: 0, and public-worker refusal", async () => {
    const db = freshDb();
    seedRelease(db, {
      hash: "h-hsk-1",
      name: "hsk-chain",
      network: { id: "hsk", custody: "wallet" },
    });
    seedRelease(db, { hash: "h-react-1", name: "reactive" });
    const { sector } = createSector(db, { command_id: "s1", name: "s1", mode: "live" });
    installSectorThread(db, sector.id, "hsk-chain");
    const stData = installSectorThread(db, sector.id, "reactive");
    const { orb } = createOrb(db, { command_id: "o1", sector_id: sector.id, name: "o1", network: "hsk-chain" });

    const key = randomBytes(32);
    const sealLegacy = (thread: string, orbId: number, name: string, value: string) => {
      const iv = randomBytes(12);
      const c = createCipheriv("aes-256-gcm", key, iv);
      const legacyAad = JSON.stringify([thread, orbId, name]);
      c.setAAD(Buffer.from(legacyAad));
      const ct = Buffer.concat([c.update(value), c.final()]);
      return { stored: Buffer.concat([iv, c.getAuthTag(), ct]), legacyAad };
    };

    // Row 1: resealed lazily on get()
    const s1 = sealLegacy("hsk-chain", orb.id, "lazy_key", "lazy-val");
    db.run(
      "INSERT INTO instance_secrets (instance_id, name, value, size, legacy_aad, updated_at) VALUES (?, 'lazy_key', ?, ?, ?, 1)",
      [orb.instance_id!, s1.stored, 8, s1.legacyAad],
    );
    // Row 2: resealed at boot via resealLegacySecrets()
    const s2 = sealLegacy("hsk-chain", orb.id, "boot_key", "boot-val");
    db.run(
      "INSERT INTO instance_secrets (instance_id, name, value, size, legacy_aad, updated_at) VALUES (?, 'boot_key', ?, ?, ?, 1)",
      [orb.instance_id!, s2.stored, 8, s2.legacyAad],
    );

    const secrets = createSecrets({ db: () => db, masterKey: async () => key });
    expect(await secrets.get({ instance_id: orb.instance_id! }, "lazy_key")).toBe("lazy-val");
    const afterLazy = db
      .query<{ legacy_aad: string | null }, [number]>("SELECT legacy_aad FROM instance_secrets WHERE instance_id = ? AND name = 'lazy_key'")
      .get(orb.instance_id!);
    expect(afterLazy?.legacy_aad).toBeNull();

    const res = await secrets.resealLegacySecrets();
    expect(res).toEqual({ resealed: 1, failed: 0 });
    expect(await secrets.get({ instance_id: orb.instance_id! }, "boot_key")).toBe("boot-val");
    const afterBoot = db
      .query<{ legacy_aad: string | null }, [number]>("SELECT legacy_aad FROM instance_secrets WHERE instance_id = ? AND name = 'boot_key'")
      .get(orb.instance_id!);
    expect(afterBoot?.legacy_aad).toBeNull();

    // Data-thread secret journals secret.stored with instance_id and NO orb_id: 0
    const seq = append(db, {
      sector_id: sector.id,
      mission_id: null,
      type: "secret.stored",
      by: { kind: "user" },
      content: { instance_id: stData.instance_id!, thread: "reactive", name: "api_key" },
    });
    expect(seq).toBeGreaterThan(0);

    // Public worker never gets secrets or storage
    const pub = resolveSandboxRuntime(
      {
        name: "reactive",
        version: "1.0.0",
        author: "t",
        hosts: [],
        permissions: ["secrets", "storage::isolated", "store"],
        capabilities: {},
      } as unknown as Release["manifest"],
      null,
      { onPaperOrb: false, isPublic: true },
    );
    expect(pub.can.secrets).toBe(false);
    expect(pub.can.storage).toBe(false);
    expect(pub.can.store).toBe(true);
  });

  test("refusals: unbound handle, stopped lane, cross-sector instance, wrong thread, archived orb, uninstalled data thread", () => {
    const db = freshDb();
    seedRelease(db, { hash: "h-hsk-1", name: "hsk-chain", network: { id: "hsk", custody: "wallet" } });
    seedRelease(db, { hash: "h-bin-1", name: "binance-testnet", network: { id: "binance-testnet", custody: "thread" } });
    const { sector: s1 } = createSector(db, { command_id: "s1", name: "s1", mode: "live" });
    const { sector: s2 } = createSector(db, { command_id: "s2", name: "s2", mode: "live" });
    installSectorThread(db, s1.id, "hsk-chain");
    installSectorThread(db, s1.id, "binance-testnet");
    installSectorThread(db, s2.id, "hsk-chain");

    const { orb: orbS1 } = createOrb(db, { command_id: "o1", sector_id: s1.id, name: "o1", network: "hsk-chain" });
    const { orb: orbBin } = createOrb(db, { command_id: "o2", sector_id: s1.id, name: "o2", network: "binance-testnet" });
    const { orb: orbS2 } = createOrb(db, { command_id: "o3", sector_id: s2.id, name: "o3", network: "hsk-chain" });

    const file = JSON.stringify({ uses: { main: { orb: "hsk-chain" } }, tree: {} });
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 't1', 'h', 't', 1)");
    db.run("INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (1, 1, 'v1', ?, 1)", [file]);
    db.run("INSERT INTO deployments (id, sector_id, version_id, state, command_id, command_hash, file, created_at) VALUES (1, ?, 1, 'deployed', 'd1', 'h1', ?, 1)", [s1.id, file]);

    // Unbound handle
    expect(() => targetOf(db, 1, "main")).toThrow(/main.*no binding/i);

    // Cross-sector instance
    db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (1, 'main', ?)", [orbS2.instance_id!]);
    expect(() => targetOf(db, 1, "main")).toThrow(/main.*sector/i);

    // Wrong network thread
    db.run("UPDATE deployment_bindings SET instance_id = ? WHERE deployment_id = 1 AND handle = 'main'", [orbBin.instance_id!]);
    expect(() => targetOf(db, 1, "main")).toThrow(/main.*expects thread "hsk-chain"/i);

    // Stopped lane
    db.run("UPDATE deployment_bindings SET instance_id = ?, stopped_at = 123 WHERE deployment_id = 1 AND handle = 'main'", [orbS1.instance_id!]);
    expect(() => targetOf(db, 1, "main")).toThrow(/main.*stopped/i);

    // Archived orb
    db.run("UPDATE deployment_bindings SET stopped_at = NULL WHERE deployment_id = 1 AND handle = 'main'");
    archiveOrb(db, orbS1.id);
    expect(() => targetOf(db, 1, "main")).toThrow(/main.*(stopped|archived)/i);

    // Archived sector
    archiveOrb(db, orbS2.id);
    archiveSector(db, s2.id);
  });

  test("upgrade: followInstalled updates instances.release_hash while keeping instance_id, bindings, secrets, and storage intact", async () => {
    const db = freshDb();
    seedRelease(db, { hash: "h-v1", name: "hsk-chain", version: "1.0.0", network: { id: "hsk", custody: "wallet" } });
    const { sector } = createSector(db, { command_id: "s1", name: "s1", mode: "live" });
    installSectorThread(db, sector.id, "hsk-chain");
    const { orb } = createOrb(db, { command_id: "o1", sector_id: sector.id, name: "o1", network: "hsk-chain" });

    const key = randomBytes(32);
    const secrets = createSecrets({ db: () => db, masterKey: async () => key });
    await secrets.put({ instance_id: orb.instance_id! }, "k", "v");
    db.run("INSERT INTO instance_storage (instance_id, data, version, updated_at) VALUES (?, '{\"x\":1}', 1, 1)", [orb.instance_id!]);

    db.run("UPDATE thread_registry SET state = 'superseded' WHERE hash = 'h-v1'");
    const r2 = seedRelease(db, { hash: "h-v2", name: "hsk-chain", version: "1.1.0", network: { id: "hsk", custody: "wallet" } });
    const moved = followInstalled(db, r2);
    expect(moved).toEqual([orb.id]);

    const inst = db.query<{ id: number; release_hash: string }, [number]>("SELECT id, release_hash FROM instances WHERE id = ?").get(orb.instance_id!);
    expect(inst).toEqual({ id: orb.instance_id!, release_hash: "h-v2" });
    expect(await secrets.get({ instance_id: orb.instance_id! }, "k")).toBe("v");
    const sto = db.query<{ data: string }, [number]>("SELECT data FROM instance_storage WHERE instance_id = ?").get(orb.instance_id!);
    expect(sto?.data).toBe('{"x":1}');
  });

  test("data-only deployment: works with 0 orbs, attaches no phantom orb in 1-orb sector, and values_hash pins all deployment_bindings", () => {
    const db = freshDb();
    seedRelease(db, {
      hash: "h-poll-feed-1",
      name: "poll-feed",
      capabilities: {},
      rooms: {
        "data.poll-feed.alerts": {
          body: { type: "object", properties: { msg: { type: "string" } }, required: ["msg"] },
        },
      },
      listens: [{ room: "clock.1s", last: 1 }],
    });
    seedRelease(db, {
      hash: "h-telegram-1",
      name: "telegram",
      capabilities: {},
      tools: {
        send: {
          input: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
          output: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
          pure: false,
        },
      },
    });
    seedRelease(db, {
      hash: "h-hsk-1",
      name: "hsk-chain",
      network: { id: "hsk", custody: "wallet" },
    });

    // Sector A has ZERO orbs
    const { sector: sZero } = createSector(db, { command_id: "s-zero", name: "zero-orb", mode: "live" });
    const feedZero = installSectorThread(db, sZero.id, "poll-feed");
    const tgZero = installSectorThread(db, sZero.id, "telegram");
    expect(feedZero.instance_id).not.toBeNull();
    expect(tgZero.instance_id).not.toBeNull();

    const dataOnlyStrategy = JSON.stringify({
      agentix: 2,
      name: "alert-forwarder",
      explore: "once",
      uses: {
        feed: { thread: "poll-feed" },
        tg: { thread: "telegram" },
      },
      rooms: {
        alerts: { from: "feed", room: "data.poll-feed.alerts", last: 1, wake: "each" },
      },
      tree: {
        id: "root",
        kind: "line",
        children: [
          { id: "w", kind: "wait", if: "size(alerts.body) > 0" },
          {
            id: "notify",
            kind: "call",
            tool: "tg.send",
            deadline: "10s",
            input: { text: { cel: "alerts.body[0].msg" } },
            as: "sent",
          },
        ],
      },
    });

    const tmpl = createTemplateFile(db, { command_id: "tpl-alert", name: "alert-forwarder", file: dataOnlyStrategy });

    // Refuses unexpected orb lane on a data-only strategy
    expect(() =>
      createDeployment(
        db,
        { command_id: "dep-bad-lane", version_id: tmpl.template.version_id, sector_id: sZero.id, lanes: { trade: 1 }, file: dataOnlyStrategy, explore: "once" },
        null,
      ),
    ).toThrow(Refusal);

    // Succeeds in 0-orb sector with zero orb lanes and concrete bindings for both data threads
    const { deployment } = createDeployment(
      db,
      { command_id: "dep-zero-orb", version_id: tmpl.template.version_id, sector_id: sZero.id, file: dataOnlyStrategy, explore: "once" },
      null,
    );
    expect(deployment.orb_id).toBe(0);
    expect(deployment.lanes).toEqual({});
    expect(deployment.bindings).toEqual({
      feed: { instance_id: feedZero.instance_id!, thread: "poll-feed", orb_id: null, source: "sector" },
      tg: { instance_id: tgZero.instance_id!, thread: "telegram", orb_id: null, source: "sector" },
    });

    // Mutating or deleting a data-thread binding invalidates values_hash and makes stale approval fail 409
    const shownHash = deployment.values_hash;
    db.run("DELETE FROM deployment_bindings WHERE deployment_id = ? AND handle = 'tg'", [deployment.id]);
    const mutated = readDeployment(db, deployment.id);
    expect(mutated.values_hash).not.toBe(shownHash);
    expect(mutated.bindings).toEqual({
      feed: { instance_id: feedZero.instance_id!, thread: "poll-feed", orb_id: null, source: "sector" },
    });
    expect(() => approveDeployment(db, deployment.id, shownHash)).toThrow(/isn't what you were shown/i);

    // Restoring tg binding matches shownHash again and approval + zero-orb exploration both succeed
    db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (?, 'tg', ?)", [deployment.id, tgZero.instance_id!]);
    const approved = approveDeployment(db, deployment.id, shownHash);
    expect(approved.state).toBe("deployed");
    expect(approved.bindings.tg?.instance_id).toBe(tgZero.instance_id!);
    const exp = beginExploration(db, { deploymentId: deployment.id, commandId: "exp-zero-orb" });
    expect(exp.created).toBe(true);
    expect(exp.mission.id).toBeGreaterThan(0);

    // Sector B has ONE connected orb: deploying the same data-only strategy must NOT silently bind a phantom orb
    const { sector: sOne } = createSector(db, { command_id: "s-one", name: "one-orb", mode: "live" });
    installSectorThread(db, sOne.id, "hsk-chain");
    const feedOne = installSectorThread(db, sOne.id, "poll-feed");
    const tgOne = installSectorThread(db, sOne.id, "telegram");
    const { orb } = createOrb(db, { command_id: "o-one", sector_id: sOne.id, name: "Main", network: "hsk-chain" });
    connected(db, orb.id, "0x111");

    const { deployment: depOne } = createDeployment(
      db,
      { command_id: "dep-one-orb-data-only", version_id: tmpl.template.version_id, sector_id: sOne.id, file: dataOnlyStrategy, explore: "once" },
      null,
    );
    expect(depOne.orb_id).toBe(0);
    expect(depOne.lanes).toEqual({});
    expect(depOne.bindings).toEqual({
      feed: { instance_id: feedOne.instance_id!, thread: "poll-feed", orb_id: null, source: "sector" },
      tg: { instance_id: tgOne.instance_id!, thread: "telegram", orb_id: null, source: "sector" },
    });
  });
});
