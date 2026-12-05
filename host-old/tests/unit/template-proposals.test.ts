// Build plan 7.2b: the scout writes a change to a template. A proposal is a journal entry and nothing
// more until approved (strategy-file rules 11-12); approving saves one new version only when check
// passed and the base is still newest; an upgrade moves new missions only (overview rule 5,
// deployments rule 6), the deployment's state never moves, and a running mission keeps its version.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { migrate } from "../../src/infrastructure/database";
import { storeProgram } from "../../src/composer/store";
import { installedSurface } from "../../src/composer/surface";
import {
  approveProposal,
  approveUpgrade,
  holdUpgrade,
  proposeTemplateChange,
  readDeployment,
  rejectProposal,
  saveStrategyVersion,
  templateChat,
} from "../../src/reflex/commands";
import { admit, installedRelease } from "../../src/threads/releases";
import { Manifest } from "../../src/threads/manifest";
import { canonicalHash, sha256 } from "@agentix/kernel";
import { Refusal } from "../../src/tradespace/errors";

const ROOM = "market.test.prices";

const strategyFile = (directions: string): string =>
  JSON.stringify({
    agentix: 2,
    name: "t",
    explore: { every: "1m" },
    directions,
    uses: { main: { orb: "test" } },
    rooms: { prices: { from: "main", room: ROOM, last: 1, wake: "each" } },
    tree: { id: "t_0", kind: "line", children: [{ id: "t_1", kind: "let", title: "t", values: { ok: "true" } }] },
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
  db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o1', 'paper-net', 'Main', 'connected', ?)", [now]);
  db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-t', 'h', 'T', ?)", [now]);
  db.run("INSERT INTO template_versions (id, template_id, hash, created_at) VALUES (1, 1, 'v', ?)", [now]);
  db.run(
    "INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, command_id, command_hash, created_at) VALUES (1, 1, 1, ?, '1m', 'deployed', 'c-d', 'h', ?)",
    [JSON.stringify({ spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "5", asset: "paper:eth", decimals: 0 }, type: "market" } }), now]
  );
  admit(db, releaseManifest(), {}, sha256("test-1.0.0"), () => {});
  installedRelease(db, "test");
  db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, 1, 'test', ?, 'attached', ?)", [sha256("test-1.0.0"), now]); db.run("UPDATE orbs SET instance_id = 1 WHERE id = 1");
  db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (1, 'main', (SELECT instance_id FROM orbs WHERE id = 1))");
  const { surface, surface_hash } = installedSurface(db);
  const v = saveStrategyVersion(db, 1, strategyFile("base"));
  storeProgram(db, 1, v.file, surface, surface_hash);
  db.run("UPDATE deployments SET version_id = ? WHERE id = 1", [v.id]);
  return db;
}

/** A mission that started under the deployment's current (old) version. */
function runningMission(db: Database): number {
  const old = (db.query("SELECT version_id FROM deployments WHERE id = 1").get() as { version_id: number }).version_id;
  const r = db
    .query(
      `INSERT INTO missions (sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at)
       VALUES (1, 1, ?, 'host', 'exploring', 'c-m1', 'h-m1', ?) RETURNING id`
    )
    .get(old, Date.now()) as { id: number };
  return r.id;
}

const counts = (db: Database) => ({
  templates: (db.query("SELECT COUNT(*) AS n FROM templates").get() as { n: number }).n,
  versions: (db.query("SELECT COUNT(*) AS n FROM template_versions").get() as { n: number }).n,
  journal: (db.query("SELECT COUNT(*) AS n FROM journal").get() as { n: number }).n,
});

const entries = (db: Database, type: string) =>
  (db.query("SELECT * FROM journal WHERE type = ? ORDER BY seq").all(type) as { id: number; seq: number; content: string }[]).map((e) => ({ ...e, content: JSON.parse(e.content) }));

const GOOD_PATCH = [{ op: "replace", path: "/directions", value: "changed by the scout" }];
const BAD_CHECK_PATCH = [{ op: "remove", path: "/tree" }];

describe("agentix.propose", () => {
  test("a proposal saves nothing until approved, and journals template.proposed", () => {
    const db = world();
    const before = counts(db);
    const base = (db.query("SELECT hash FROM template_versions WHERE file IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { hash: string }).hash;
    const r = proposeTemplateChange(db, { sector_id: 1, template_version: base, patch: GOOD_PATCH });
    expect(r.check.passed).toBe(true);
    expect(counts(db)).toEqual({ ...before, journal: before.journal + 1 });
    const proposed = entries(db, "template.proposed");
    expect(proposed).toHaveLength(1);
    expect(proposed[0]!.content).toMatchObject({ base_version: base, patch: GOOD_PATCH, hash: r.hash, check: { passed: true } });
  });

  test("a patch that does not apply is refused and journals nothing", () => {
    const db = world();
    const before = counts(db);
    const base = (db.query("SELECT hash FROM template_versions WHERE file IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { hash: string }).hash;
    expect(() => proposeTemplateChange(db, { sector_id: 1, template_version: base, patch: [{ op: "test", path: "/directions", value: "not what it says" }] })).toThrow(Refusal);
    expect(counts(db)).toEqual(before);
  });

  test("an unknown base version is refused by name", () => {
    const db = world();
    expect(() => proposeTemplateChange(db, { sector_id: 1, template_version: "deadbeef", patch: GOOD_PATCH })).toThrow(/no strategy file for version deadbeef/);
    expect(counts(db).journal).toBe(0);
  });
});

describe("approve and reject", () => {
  test("approving saves one new version, then no newer upgrade is offered for it", () => {
    const db = world();
    const base = (db.query("SELECT hash FROM template_versions WHERE file IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { hash: string }).hash;
    const { id } = proposeTemplateChange(db, { sector_id: 1, template_version: base, patch: GOOD_PATCH });
    const versionsBefore = counts(db).versions;
    const templatesBefore = counts(db).templates;
    const saved = approveProposal(db, id);
    expect(counts(db).versions).toBe(versionsBefore + 1);
    expect(counts(db).templates).toBe(templatesBefore);
    expect(saved.hash).toBe(canonicalHash(JSON.parse(saved.file)));
    expect(JSON.parse(saved.file).directions).toBe("changed by the scout");
    expect(entries(db, "template.approved")[0]!.content).toMatchObject({ proposal_id: id, version: saved.hash, hash: saved.hash });
  });

  test("a proposal that fails check cannot be approved, and names why", () => {
    const db = world();
    const base = (db.query("SELECT hash FROM template_versions WHERE file IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { hash: string }).hash;
    const { id, check } = proposeTemplateChange(db, { sector_id: 1, template_version: base, patch: BAD_CHECK_PATCH });
    expect(check.passed).toBe(false);
    const versionsBefore = counts(db).versions;
    expect(() => approveProposal(db, id)).toThrow(Refusal);
    expect(counts(db).versions).toBe(versionsBefore);
    expect(entries(db, "template.approved")).toHaveLength(0);
  });

  test("approving against an old base is refused: someone changed it since", () => {
    const db = world();
    const base = (db.query("SELECT hash FROM template_versions WHERE file IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { hash: string }).hash;
    const { id } = proposeTemplateChange(db, { sector_id: 1, template_version: base, patch: GOOD_PATCH });
    // Someone else's change lands first.
    saveStrategyVersion(db, 1, strategyFile("someone else"));
    expect(() => approveProposal(db, id)).toThrow(/someone changed it since/);
  });

  test("rejecting journals template.rejected and the proposal cannot be approved after", () => {
    const db = world();
    const base = (db.query("SELECT hash FROM template_versions WHERE file IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { hash: string }).hash;
    const { id } = proposeTemplateChange(db, { sector_id: 1, template_version: base, patch: GOOD_PATCH });
    rejectProposal(db, id);
    expect(entries(db, "template.rejected")[0]!.content).toMatchObject({ proposal_id: id });
    const versionsBefore = counts(db).versions;
    expect(() => approveProposal(db, id)).toThrow(Refusal);
    expect(counts(db).versions).toBe(versionsBefore);
  });

  test("a proposal approves once", () => {
    const db = world();
    const base = (db.query("SELECT hash FROM template_versions WHERE file IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { hash: string }).hash;
    const { id } = proposeTemplateChange(db, { sector_id: 1, template_version: base, patch: GOOD_PATCH });
    approveProposal(db, id);
    expect(() => approveProposal(db, id)).toThrow(Refusal);
  });
});

describe("the upgrade offer", () => {
  test("no upgrade is offered while the deployment runs the newest version", () => {
    const db = world();
    expect(readDeployment(db, 1).upgrade).toBeUndefined();
  });

  test("a newer version shows the upgrade offer, and holding then approving moves only new missions", () => {
    const db = world();
    const mission = runningMission(db);
    const oldVersion = (db.query("SELECT version_id FROM deployments WHERE id = 1").get() as { version_id: number }).version_id;
    const base = (db.query("SELECT hash FROM template_versions WHERE file IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { hash: string }).hash;
    const { id } = proposeTemplateChange(db, { sector_id: 1, template_version: base, patch: GOOD_PATCH });
    const saved = approveProposal(db, id);
    // The deployment still runs the old version until the upgrade is taken.
    expect(readDeployment(db, 1).upgrade).toEqual({ version: saved.hash, hash: saved.hash });
    expect((db.query("SELECT version_id FROM deployments WHERE id = 1").get() as { version_id: number }).version_id).toBe(oldVersion);

    const held = holdUpgrade(db, 1);
    expect(held.pending_upgrade).toEqual({ version: saved.hash, hash: held.pending_upgrade!.hash });
    expect(() => approveUpgrade(db, 1, "wrong")).toThrow(Refusal);
    expect((db.query("SELECT version_id FROM deployments WHERE id = 1").get() as { version_id: number }).version_id).toBe(oldVersion);

    const after = approveUpgrade(db, 1, held.pending_upgrade!.hash!);
    expect(after.state).toBe("deployed");
    expect(after.version_id).not.toBe(oldVersion);
    // The running mission keeps the version it started under (overview rule 5).
    expect((db.query("SELECT version_id FROM missions WHERE id = ?").get(mission) as { version_id: number }).version_id).toBe(oldVersion);
    expect((db.query("SELECT state FROM deployments WHERE id = 1").get() as { state: string }).state).toBe("deployed");
    // The upgrade is spent: nothing more is offered.
    expect(readDeployment(db, 1).upgrade).toBeUndefined();
    expect(readDeployment(db, 1).pending_upgrade).toBeUndefined();
  });

  test("holding an upgrade whose file needs a lane this deployment hasn't is refused, naming it (6.9 review F5)", () => {
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    db.exec("PRAGMA foreign_keys = OFF");
    const now = Date.now();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', '{}', 's1', 'h', ?)", [now]);
    db.run("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, 1, 'paper-net', 'h', 'attached', ?)", [now]);
    db.run("INSERT INTO orbs (id, sector_id, instance_id, name, network, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 1, 'Main', 'paper-net', 'connected', '{}', 'o1', 'h', ?)", [now]);
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-t', 'h', 'T', ?)", [now]);
    const fileWith = (uses: Record<string, unknown>) => JSON.stringify({ agentix: 2, name: "t", uses: { venue: { orb: "test" }, ...uses }, tree: { id: "t_0", kind: "line", children: [] } });
    const oldFile = fileWith({});
    const newFile = fileWith({ side: { orb: "test" } });
    db.run("INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (1, 1, 'v-old', ?, ?)", [oldFile, now]);
    db.run("INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (2, 1, 'v-new', ?, ?)", [newFile, now]);
    db.run("INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, command_id, command_hash, created_at, file) VALUES (1, 1, 1, ?, '1m', 'deployed', 'c-d', 'h', ?, ?)", [JSON.stringify({ spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "5", asset: "paper:eth", decimals: 0 }, type: "market" } }), now, oldFile]);
    db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id, stopped_at) VALUES (1, 'venue', (SELECT instance_id FROM orbs WHERE id = 1), NULL)");
    // venue's lane names a thread the orb doesn't have (test): meetsLane refuses, naming it.
    expect(() => holdUpgrade(db, 1)).toThrow(/no attached thread test/);
  });
});

describe("template chat", () => {
  test("user words land in the sector's journal with no mission", () => {
    const db = world();
    const { seq } = templateChat(db, { sector_id: 1, template_id: 1, text: "add a take profit" });
    const row = db.query("SELECT * FROM journal WHERE seq = ? AND sector_id = 1").get(seq) as { mission_id: number | null; type: string; by_kind: string; content: string };
    expect(row.type).toBe("chat");
    expect(row.mission_id).toBeNull();
    expect(row.by_kind).toBe("user");
    expect(JSON.parse(row.content)).toEqual({ text: "add a take profit" });
  });

  test("chat about no template is refused", () => {
    const db = world();
    expect(() => templateChat(db, { sector_id: 1, template_id: 999, text: "x" })).toThrow(Refusal);
  });

  test("F2: template chat carries cause naming the template", () => {
    const db = world();
    const { seq } = templateChat(db, { sector_id: 1, template_id: 1, text: "add a take profit" });
    const row = db.query("SELECT cause FROM journal WHERE seq = ? AND sector_id = 1").get(seq) as { cause: string | null };
    expect(row.cause).toBe("template:1");
  });

  test("F2: template chat wakes the template scout, which proposes via agentix.propose", async () => {
    const db = world();
    const { createTemplateScout } = await import("../../src/agents/template");
    templateChat(db, { sector_id: 1, template_id: 1, text: "change directions" });
    const base = (db.query("SELECT hash FROM template_versions WHERE file IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { hash: string }).hash;
    const patch = [{ op: "replace", path: "/directions", value: "changed by the scout" }];
    const scouts = createTemplateScout({
      db: () => db,
      log: () => {},
      runner: {
        available: () => true,
        judge: async () => null,
        async run(req: any) {
          const tool = req.tools?.agentix_propose;
          expect(tool).toBeDefined();
          const result = await tool.execute({ template_version: base, patch });
          return { text: "proposed", toolCalls: [{ toolName: "agentix_propose", input: { template_version: base, patch }, result }] };
        },
      },
      tools: () => null,
      rooms: () => null,
    });
    scouts.tick();
    await scouts.drain();
    const proposed = entries(db, "template.proposed");
    expect(proposed).toHaveLength(1);
    expect(proposed[0]!.content).toMatchObject({ base_version: base, patch });
    const said = entries(db, "scout.said");
    expect(said.length).toBeGreaterThanOrEqual(1);
  });

  test("F2-R2: the scout prompt carries the template id, name, newest version hash and file", async () => {
    const db = world();
    const { createTemplateScout } = await import("../../src/agents/template");
    templateChat(db, { sector_id: 1, template_id: 1, text: "change directions" });
    const base = (db.query("SELECT hash FROM template_versions WHERE file IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { hash: string }).hash;
    let seen: any = null;
    const scouts = createTemplateScout({
      db: () => db,
      log: () => {},
      runner: { available: () => true, judge: async () => null, async run(req: any) { seen = req; return { text: "ok" }; } },
      tools: () => null,
      rooms: () => null,
    });
    scouts.tick();
    await scouts.drain();
    expect(seen).not.toBeNull();
    const prompt = JSON.stringify(seen);
    expect(prompt).toContain("template:1");
    expect(prompt).toContain("Template 1");
    expect(prompt).toContain("T");
    expect(prompt).toContain(base);
    expect(prompt).toContain("base");
  });

  test("F2-R2: seq scoping is per sector, so a chat in sector 1 never hides one in sector 2", async () => {
    const db = world();
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (2, 1, 'c-s2', 'Other', 'paper', 'active', ?)", [Date.now()]);
    const { createTemplateScout } = await import("../../src/agents/template");
    templateChat(db, { sector_id: 1, template_id: 1, text: "sector one" });
    templateChat(db, { sector_id: 2, template_id: 1, text: "sector two" });
    let calls = 0;
    const scouts = createTemplateScout({
      db: () => db,
      log: () => {},
      runner: { available: () => true, judge: async () => null, async run() { calls++; return { text: "answered" }; } },
      tools: () => null,
      rooms: () => null,
    });
    scouts.tick();
    await scouts.drain();
    expect(calls).toBe(2);
    const said = entries(db, "scout.said");
    expect(said).toHaveLength(2);
    expect(said.map((e: any) => e.sector_id).sort()).toEqual([1, 2]);
  });
});
