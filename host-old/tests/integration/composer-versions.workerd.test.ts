// F1 (Master Round 1): one LoadedVersion per active version. A running mission keeps
// the version it started under across upgrade and host restart (overview rule 5,
// deployments rule 6); a mission begun after the upgrade runs the new version in the
// same live workerd, without restarting the host. mission.started names the file hash.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../../src/infrastructure/database";
import { storeProgram } from "../../src/composer/store";
import { deploymentVersions } from "../../src/composer/store";
import { installedSurface } from "../../src/composer/surface";
import { beginExploration } from "../../src/composer/schedule";
import { startProgram, type RunningProgram } from "../../src/composer/runtime";
import {
  approveDeployment,
  approveProposal,
  approveUpgrade,
  createDeployment,
  holdUpgrade,
  proposeTemplateChange,
  saveStrategyVersion,
} from "../../src/reflex/commands";
import { admit, installedRelease } from "../../src/threads/releases";
import { Manifest } from "../../src/threads/manifest";
import { sha256 } from "@agentix/kernel";

const dirs: string[] = [];
const programs: RunningProgram[] = [];

afterEach(async () => {
  for (const p of programs.splice(0)) await p.stop().catch(() => {});
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ROOM = "market.test.prices";

const strategyFile = (directions: string): string =>
  JSON.stringify({
    agentix: 1,
    name: "t",
    explore: { every: "1m" },
    directions,
    connections: { prices: { room: ROOM, last: 1, wake: "each" } },
    tree: { type: "line", children: [{ type: "logic", title: "t", directions: "d", id: "t_1" }], id: "t_0" },
  });

const releaseManifest = () =>
  Manifest.parse({
    name: "test",
    version: "1.0.0",
    author: "test",
    hosts: [],
    permissions: [],
    account: "Test.",
    network: { id: "paper", custody: "thread" },
    rooms: { [ROOM]: { body: { type: "object", properties: { x: { type: "number" } } } } },
    capabilities: { simulated: true, statement: {}, trade: { spot: { order_types: ["market"] } }, instruments: { kinds: ["spot"] } },
  });

function world(): Database {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const now = Date.now();
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
  admit(db, releaseManifest(), {}, sha256("test-1.0.0"), () => {});
  installedRelease(db, "test");
  db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, 1, 'test', ?, 'attached', ?)", [sha256("test-1.0.0"), now]);
  db.run("INSERT INTO orbs (id, sector_id, instance_id, command_id, network, name, state, created_at) VALUES (1, 1, 1, 'c-o1', 'paper-net', 'Main', 'connected', ?)", [now]);
  db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-t', 'h', 'T', ?)", [now]);
  db.run("INSERT INTO template_versions (id, template_id, hash, created_at) VALUES (1, 1, 'v', ?)", [now]);
  db.run(
    "INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, command_id, command_hash, created_at) VALUES (1, 1, 1, ?, '1m', 'deployed', 'c-d', 'h', ?)",
    [JSON.stringify({ spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "5", asset: "paper:eth", decimals: 0 }, type: "market" } }), now]
  );
  // 0051: the binding names the instance now.
  db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id, stopped_at) VALUES (1, 'venue', 1, NULL)");
  const { surface, surface_hash } = installedSurface(db);
  const v = saveStrategyVersion(db, 1, strategyFile("base"));
  storeProgram(db, 1, v.file, surface, surface_hash);
  db.run("UPDATE deployments SET version_id = ? WHERE id = 1", [v.id]);
  return db;
}

const startedVersion = (db: Database, missionId: number): unknown => {
  const row = db.query("SELECT content FROM journal WHERE mission_id = ? AND type = 'mission.started'").get(missionId) as { content: string } | null;
  return JSON.parse(row!.content as string).version;
};

async function startWorld(db: Database): Promise<RunningProgram> {
  const dir = mkdtempSync(join(tmpdir(), "agentix-f1-"));
  dirs.push(dir);
  const prog = await startProgram({
    db,
    deploymentId: 1,
    sectorId: 1,
    orbId: 1,
    dataDir: dir,
    sendDoorAsk: async () => ({ status: "refused" as const, reason: "test" }),
    callTool: async () => ({ output: null, pure: true }),
  });
  programs.push(prog);
  return prog;
}

function upgradeToV2(db: Database): { v2id: number; v2hash: string } {
  const base = (db.query("SELECT hash FROM template_versions WHERE file IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { hash: string }).hash;
  const { id } = proposeTemplateChange(db, { sector_id: 1, template_version: base, patch: [{ op: "replace", path: "/directions", value: "changed by the scout" }] });
  const v2 = approveProposal(db, id);
  const held = holdUpgrade(db, 1);
  approveUpgrade(db, 1, held.pending_upgrade!.hash!);
  return { v2id: v2.id, v2hash: v2.hash };
}

describe("F1: a running mission keeps its version", () => {
  test("mission.started names the file hash, and v1 survives an upgrade across a restart", async () => {
    const db = world();
    const v1 = (db.query("SELECT id, hash FROM template_versions WHERE file IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { id: number; hash: string });
    const m1 = beginExploration(db, { deploymentId: 1, commandId: "explore:1:1" });
    expect(startedVersion(db, m1.mission!.id)).toBe(v1.hash);
    // A live mission survives a host restart (exploring ones are closed by Q6): put M1 live before starting.
    db.run("UPDATE missions SET state = 'live' WHERE id = ?", [m1.mission!.id]);

    let prog = await startWorld(db);
    await prog.deliver({ kind: "connection", id: `mission:${m1.mission!.id}`, connection: "mission", body: { mission: m1.mission!.id } });
    const afterRun = deploymentVersions(db, 1);
    expect(afterRun.some((v) => v.hash === v1.hash && (v.save ?? "").includes(String(m1.mission!.id)))).toBe(true);

    const { v2id, v2hash } = upgradeToV2(db);
    expect((db.query("SELECT version_id FROM missions WHERE id = ?").get(m1.mission!.id) as { version_id: number }).version_id).toBe(v1.id);

    await prog.stop();
    programs.splice(programs.indexOf(prog), 1);
    prog = await startWorld(db);
    // After the restart both versions are loaded: the v1 mission still sits under the v1 hash.
    const afterRestart = deploymentVersions(db, 1);
    expect(afterRestart.map((v) => v.hash).sort()).toEqual([v1.hash, v2hash].sort());
    const v1save = afterRestart.find((v) => v.hash === v1.hash);
    expect((v1save?.save ?? "")).toContain(String(m1.mission!.id));
    expect((db.query("SELECT version_id FROM missions WHERE id = ?").get(m1.mission!.id) as { version_id: number }).version_id).toBe(v1.id);
    const { v2id: _check } = { v2id };
    expect(_check).toBe(v2id);
  }, 30_000);
});

describe("F1: a new mission after an upgrade runs the new version without restarting", () => {
  test("addVersion swaps new missions to v2 in the same live workerd", async () => {
    const db = world();
    const v1 = (db.query("SELECT id, hash FROM template_versions WHERE file IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { id: number; hash: string });
    const m1 = beginExploration(db, { deploymentId: 1, commandId: "explore:1:1" });
    db.run("UPDATE missions SET state = 'live' WHERE id = ?", [m1.mission!.id]);
    const prog = await startWorld(db);
    await prog.deliver({ kind: "connection", id: `mission:${m1.mission!.id}`, connection: "mission", body: { mission: m1.mission!.id } });
    const handleBefore = prog.handle;

    const { v2id, v2hash } = upgradeToV2(db);
    const v2file = (db.query("SELECT file FROM template_versions WHERE id = ?").get(v2id) as { file: string }).file;
    const { surface } = (await import("../../src/composer/store")).deploymentProgram(db, 1)! as { surface: string };
    await prog.addVersion({ hash: v2hash, file: v2file, surface, save: null });

    expect(prog.handle).toBe(handleBefore);
    expect(prog.currentVersionHash).toBe(v2hash);

    const m2 = beginExploration(db, { deploymentId: 1, commandId: "explore:1:2" });
    expect((db.query("SELECT version_id FROM missions WHERE id = ?").get(m2.mission!.id) as { version_id: number }).version_id).toBe(v2id);
    expect(startedVersion(db, m2.mission!.id)).toBe(v2hash);
    await prog.deliver({ kind: "connection", id: `mission:${m2.mission!.id}`, connection: "mission", body: { mission: m2.mission!.id } });

    const versions = deploymentVersions(db, 1);
    expect(versions.map((v) => v.hash).sort()).toEqual([v1.hash, v2hash].sort());
    expect((versions.find((v) => v.hash === v1.hash)?.save ?? "")).toContain(String(m1.mission!.id));
    expect((versions.find((v) => v.hash === v2hash)?.save ?? "")).toContain(String(m2.mission!.id));
  }, 30_000);
});

describe("F1 sort note: current sorts last", () => {
  test("current sorts last even when its version id sorts first", () => {
    const db = world();
    // A mission started under a newer version than the deployment's current one: ids alone
    // would put current first, so the sort must key on current first.
    const v1 = (db.query("SELECT id FROM template_versions WHERE file IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { id: number });
    const v2 = saveStrategyVersion(db, 1, strategyFile("newer"));
    db.run("UPDATE deployments SET version_id = ? WHERE id = 1", [v1.id]);
    db.run("INSERT INTO missions (sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, ?, 'composer', 'exploring', 'c-m-sort', 'h-sort', ?)", [v2.id, Date.now()]);
    const versions = deploymentVersions(db, 1);
    expect(versions.length).toBe(2);
    expect(versions.at(-1)!.current).toBe(true);
    expect(versions.at(-1)!.versionId).toBe(v1.id);
  });
});

describe("R2 F3: fitted open values are materialized into the runnable file", () => {
  test("approved templates/one-trade.json with fitted qty + trigger emits its buy order with that qty", async () => {
    const db = world();
    const REPO = join(import.meta.dir, "../../..");
    const manifest = Manifest.parse(JSON.parse(readFileSync(join(REPO, "threads/paper-net/agx.json"), "utf8")));
    admit(db, manifest, {}, sha256("paper-net-1.0.0"), () => {});
    installedRelease(db, "paper-net");
    // A lane is met by an orb whose attached thread trades it (concepts/strategies.mdx, every connection is met):
    // here that is paper-net, in place of the world's own test thread.
    db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (2, 1, 'paper-net', ?, 'attached', ?)", [sha256("paper-net-1.0.0"), Date.now()]);
    db.run("UPDATE orbs SET instance_id = 2 WHERE id = 1");
    db.run("UPDATE deployment_bindings SET instance_id = 2 WHERE instance_id = 1");
    db.run("DELETE FROM instances WHERE id = 1");
    const file = readFileSync(join(REPO, "templates/one-trade.json"), "utf8");
    const saved = saveStrategyVersion(db, 1, file);
    const made = createDeployment(db, { command_id: "c-one-trade-r2", version_id: saved.id, orb_id: 1, file, values: { qty: 3, trigger: 99 } } as never, null, { modelReady: false });
    expect(made.deployment.state).toBe("awaiting_approval");
    approveDeployment(db, made.deployment.id, made.deployment.values_hash);
    expect(deploymentVersions(db, made.deployment.id).find((v) => v.current)).toMatchObject({ hash: saved.hash });
    const current = deploymentVersions(db, made.deployment.id).find((v) => v.current)!;
    expect(JSON.parse(current.file).connections.qty).toMatchObject({ set_by: "written", is: 3 });
    expect(JSON.parse(current.file).connections.trigger).toMatchObject({ set_by: "written", is: 99 });
    const dir = mkdtempSync(join(tmpdir(), "agentix-f3-"));
    dirs.push(dir);
    const asks: any[] = [];
    const prog = await startProgram({
      db,
      deploymentId: made.deployment.id,
      sectorId: 1,
      orbId: 1,
      dataDir: dir,
      sendDoorAsk: async (ask: any) => { asks.push(ask); return { status: "sent" as const, trade: "t1", filled: "0" }; },
      callTool: async () => ({ output: null, pure: true }),
    });
    programs.push(prog);
    const m = beginExploration(db, { deploymentId: made.deployment.id, commandId: "explore:one:1" });
    await prog.deliver({ kind: "connection", id: `mission:${m.mission!.id}`, connection: "mission", body: { mission: m.mission!.id } });
    const buy = asks.find((a) => a.to === "venue" && (a.body as any).order?.side === "buy");
    expect(buy).toBeDefined();
    expect(Number((buy.body as any).order.qty)).toBe(3);
    expect(startedVersion(db, m.mission!.id)).toBe(saved.hash);
  }, 30_000);
});
