// host-issues-threads M4: a sector installs the threads it uses (context/workers/tasks/host-issues-threads-m4.md).
import { Database } from "bun:sqlite";
import { sha256 } from "@agentix/kernel";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fromWhere, readTools, sources } from "../../src/agents/reads";
import { migrate } from "../../src/infrastructure/database";
import { MIGRATIONS } from "../../src/infrastructure/migrations";
import { approveDeployment, createDeployment } from "../../src/reflex/commands";
import { Manifest } from "../../src/threads/manifest";
import { admit } from "../../src/threads/releases";
import { Refusal } from "../../src/tradespace/errors";
import { createOrb } from "../../src/tradespace/orbs";
import { installSectorThread, listSectorThreads, requireInstalledIn, threadsOfFile, uninstallSectorThread } from "../../src/tradespace/sector-threads";
import { createSector } from "../../src/tradespace/sectors";

const THREADS = join(import.meta.dir, "../../../threads");
const manifestOf = (name: string) => JSON.parse(readFileSync(join(THREADS, name, "agx.json"), "utf8"));

function world() {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  for (const name of ["paper-net", "binance-testnet", "indicators"]) {
    const m = manifestOf(name);
    admit(db, Manifest.parse(m), {}, sha256(JSON.stringify(m)), () => {});
  }
  const news = Manifest.parse({ name: "news", version: "1.0.0", author: "t", hosts: [], permissions: [], capabilities: { data: { topics: [{ name: "news-eth", history_days: 0, body: { type: "object", properties: { score: { type: "number" } }, required: ["score"] } }] } } });
  admit(db, news, {}, sha256("news-1.0.0"), () => {});
  const a = createSector(db, { command_id: "s-a", name: "A", mode: "paper" }).sector;
  const b = createSector(db, { command_id: "s-b", name: "B", mode: "paper" }).sector;
  return { db, a: a.id, b: b.id };
}

const refusal = (f: () => unknown): Refusal => {
  try {
    f();
  } catch (e) {
    if (e instanceof Refusal) return e;
    throw e;
  }
  throw new Error("expected a refusal");
};

describe("M4: threads installed per sector", () => {
  test("a new sector has nothing installed, and lists every tradespace thread as available", () => {
    const { db, a } = world();
    const rows = listSectorThreads(db, a);
    expect(rows.map((r) => r.name)).toEqual(["binance-testnet", "indicators", "news", "paper-net"]);
    expect(rows.find((r) => r.name === "news")!.kind).toBe("data");
    expect(rows.every((r) => !r.installed && r.installed_at === null)).toBe(true);
    expect(rows.find((r) => r.name === "indicators")!.kind).toBe("data");
  });

  test("install is idempotent: the same row and the same installed_at", () => {
    const { db, a } = world();
    const first = installSectorThread(db, a, "paper-net", 1000);
    const again = installSectorThread(db, a, "paper-net", 2000);
    expect(first.installed).toBe(true);
    expect(again).toEqual(first);
    expect(again.installed_at).toBe(1000);
    expect((db.query("SELECT COUNT(*) AS n FROM sector_threads").get() as { n: number }).n).toBe(1);
  });

  test("install answers 404 for an unknown sector, or a name with no installed release", () => {
    const { db, a } = world();
    expect(refusal(() => installSectorThread(db, 999, "paper-net")).status).toBe(404);
    expect(refusal(() => installSectorThread(db, a, "nope")).status).toBe(404);
  });

  test("making an orb from an uninstalled thread answers 409 with the sentence", () => {
    const { db, a } = world();
    const r = refusal(() => createOrb(db, { command_id: "o-1", sector_id: a, name: "P", network: "paper-net" }));
    expect(r.status).toBe(409);
    expect(r.message).toBe(`an orb made by paper-net uses paper-net, which isn't installed in sector ${a}: install it first`);
    installSectorThread(db, a, "paper-net");
    expect(createOrb(db, { command_id: "o-1", sector_id: a, name: "P", network: "paper-net" }).created).toBe(true);
  });

  test("scope: one thread, two sectors, installed in only one", () => {
    const { db, a, b } = world();
    installSectorThread(db, a, "paper-net");
    expect(createOrb(db, { command_id: "o-a", sector_id: a, name: "P", network: "paper-net" }).created).toBe(true);
    expect(refusal(() => createOrb(db, { command_id: "o-b", sector_id: b, name: "P", network: "paper-net" })).status).toBe(409);
    expect(listSectorThreads(db, a).find((r) => r.name === "paper-net")!.installed).toBe(true);
    expect(listSectorThreads(db, b).find((r) => r.name === "paper-net")!.installed).toBe(false);
  });

  test("uninstalling a thread in use answers 409 naming its users; unused, it uninstalls", () => {
    const { db, a } = world();
    installSectorThread(db, a, "paper-net");
    installSectorThread(db, a, "indicators");
    const { orb } = createOrb(db, { command_id: "o-1", sector_id: a, name: "P", network: "paper-net" });
    const file = JSON.stringify({ agentix: 2, name: "t", uses: { main: { orb: "paper-net" }, ind: { thread: "indicators" } }, tree: { id: "r", kind: "line", children: [] } });
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-t', 'h', 'T', 1)");
    db.run("INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (1, 1, 'v', ?, 1)", [file]);
    db.run("INSERT INTO deployments (id, sector_id, version_id, state, file, command_id, command_hash, created_at) VALUES (5, ?, 1, 'deployed', ?, 'c-d', 'h', 1)", [a, file]);
    const r = refusal(() => uninstallSectorThread(db, a, "paper-net"));
    expect(r.status).toBe(409);
    expect(r.message).toBe(`paper-net is used by orb #${orb.id} and deployment #5`);
    expect(refusal(() => uninstallSectorThread(db, a, "indicators")).message).toBe("indicators is used by deployment #5");
    expect(listSectorThreads(db, a).find((x) => x.name === "paper-net")!.used_by).toEqual({ orbs: [orb.id], deployments: [5] });
    // A stopped deployment is no user.
    db.run("UPDATE deployments SET state = 'stopped' WHERE id = 5");
    const gone = uninstallSectorThread(db, a, "indicators");
    expect(gone.installed).toBe(false);
    expect(gone.installed_at).toBeNull();
  });
});

describe("M4: a deployment's uses, at check and at deploy", () => {
  const ROOM = "market.test.prices";
  const ext = Manifest.parse({
    name: "test", version: "1.0.0", author: "test", hosts: [], permissions: [], account: "Test.", network: { id: "paper", custody: "thread" },
    rooms: { [ROOM]: { body: { type: "object", properties: { x: { type: "number" } } } } },
    capabilities: { simulated: true, statement: {}, trade: { spot: { order_types: ["market"] } }, instruments: { kinds: ["spot"] } },
  });
  const file = JSON.stringify({
    agentix: 2, name: "t", explore: { every: "1m" }, directions: "test",
    uses: { main: { orb: "test" } },
    rooms: { prices: { from: "main", room: ROOM, last: 1, wake: "each" } },
    tree: { id: "t_0", kind: "line", children: [{ id: "t_1", kind: "let", title: "t", values: { ok: "true" } }] },
  });
  // The template's own file has an entry and an exit, so it isn't a draft (7.3).
  const call = (id: string, tag: string, side: string, type: string) => ({ id, kind: "call", tags: [tag], tool: "main.trade", deadline: "30s", input: { spot: { assets: { cel: "pair" }, side, type, qty: { cel: "1.0" }, ...(type === "stop_loss" ? { trigger_price: { cel: "80.0" } } : {}) } }, as: id });
  const versionFile = JSON.stringify({ agentix: 2, name: "v", uses: { main: { orb: "test" } }, inputs: { pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["x:a", "x:USDC"] } }, tree: { id: "root", kind: "line", children: [call("buy", "entry", "buy", "market"), call("stop", "stop", "sell", "stop_loss")] } });
  const TRADE = { spot: { assets: ["x:a", "x:USDC"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 }, type: "market" } };
  function deployWorld() {
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', 1)");
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o1', 'paper-net', 'Main', 'connected', 1)");
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-t', 'h', 'T', 1)");
    db.run("INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (1, 1, 'v', ?, 1)", [versionFile]);
    admit(db, ext, {}, sha256("test-1.0.0"), () => {});
    const instId = (db.query("INSERT INTO instances (sector_id, thread, release_hash, state, created_at) VALUES (1, 'test', ?, 'attached', 1) RETURNING id").get(sha256("test-1.0.0")) as { id: number }).id;
    db.run("UPDATE orbs SET instance_id = ? WHERE id = 1", [instId]);
    return db;
  }
  const create = (db: Database, cmd: string) => createDeployment(db, { command_id: cmd, version_id: 1, sector_id: 1, trade: TRADE, interval: "1m", file }, null).deployment;

  test("check: a file that uses an uninstalled thread is refused, and nothing is stored", () => {
    const db = deployWorld();
    const r = refusal(() => create(db, "c-d1"));
    expect(r.status).toBe(409);
    expect(r.message).toBe("this deployment uses test, which isn't installed in sector 1: install it first");
    expect((db.query("SELECT COUNT(*) AS n FROM deployments").get() as { n: number }).n).toBe(0);
    installSectorThread(db, 1, "test");
    expect(create(db, "c-d1").id).toBeGreaterThan(0);
  });

  test("deploy: approval is refused when the thread isn't installed any more", () => {
    const db = deployWorld();
    installSectorThread(db, 1, "test");
    const d = create(db, "c-d2");
    // Uninstall can't happen while it's in use, so the row is withdrawn under it, as a hand edit would.
    db.run("UPDATE sector_threads SET state = 'uninstalled' WHERE sector_id = 1 AND name = 'test'");
    const r = refusal(() => approveDeployment(db, d.id, d.values_hash));
    expect(r.status).toBe(409);
    expect(r.message).toBe(`deployment #${d.id} uses test, which isn't installed in sector 1: install it first`);
  });
});

describe("M4: an agent and the officer are offered only what the sector installed", () => {
  test("a data thread the sector didn't install is not offered; an orb's attached, installed threads are", () => {
    const { db, a } = world();
    installSectorThread(db, a, "paper-net");
    const { orb } = createOrb(db, { command_id: "o-1", sector_id: a, name: "P", network: "paper-net" });
    db.run("UPDATE orbs SET state = 'connected' WHERE id = ?", [orb.id]);
    const officer = { by: { kind: "compliance" as const }, sectorId: a, orbId: null };
    // Red before M4: news (a data thread) was offered tradespace-wide.
    expect(sources(db, officer as never).map((s) => s.thread)).toEqual(["paper-net"]);
    installSectorThread(db, a, "news");
    expect(sources(db, officer as never).map((s) => s.thread).sort()).toEqual(["news", "paper-net"]);
    // binance-testnet is in the tradespace but neither installed nor attached here: never offered.
    expect(sources(db, { by: { kind: "agent" }, sectorId: a, orbId: orb.id } as never).some((s) => s.thread === "binance-testnet")).toBe(false);
  });
});

describe("M4: the migration backfill", () => {
  test("an existing sector gets what its orbs attach and what its live deployments use", () => {
    const db = new Database(":memory:", { strict: true });
    const before = MIGRATIONS.findIndex((m) => m.id === "0045-sector-threads");
    migrate(db, MIGRATIONS.slice(0, before));
    const m = manifestOf("paper-net");
    admit(db, Manifest.parse(m), {}, sha256(JSON.stringify(m)), () => {});
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', 1)");
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o', 'paper', 'P', 'connected', 1)");
    db.run("INSERT INTO threads (orb_id, release_hash, name, role, state, created_at) VALUES (1, ?, 'paper-net', 'network', 'attached', 1)", [sha256(JSON.stringify(m))]);
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-t', 'h', 'T', 1)");
    db.run("INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (1, 1, 'v', '{}', 1)");
    const uses = (u: object) => JSON.stringify({ agentix: 2, uses: u });
    db.run("INSERT INTO deployments (sector_id, version_id, state, file, command_id, command_hash, created_at) VALUES (1, 1, 'paused', ?, 'c-1', 'h', 1)", [uses({ ind: { thread: "indicators" } })]);
    db.run("INSERT INTO deployments (sector_id, version_id, state, file, command_id, command_hash, created_at) VALUES (1, 1, 'stopped', ?, 'c-2', 'h', 1)", [uses({ x: { orb: "binance-testnet" } })]);
    migrate(db);
    const names = (db.query("SELECT name FROM sector_threads WHERE sector_id = 1 AND state = 'installed' ORDER BY name").all() as { name: string }[]).map((r) => r.name);
    expect(names).toEqual(["indicators", "paper-net"]);
  });
});

describe("M4 step A: the host's own handles in uses", () => {
  test("the system's roles need no install; a typo like binanse is refused, named", () => {
    const { db, a } = world();
    installSectorThread(db, a, "paper-net");
    expect(() => requireInstalledIn(db, a, ["paper-net", "scout", "user", "journal"], "this deployment")).not.toThrow();
    const r = refusal(() => requireInstalledIn(db, a, threadsOfFile(JSON.stringify({ uses: { main: { orb: "paper-net" }, x: { thread: "binanse" } } })), "this deployment"));
    expect(r.status).toBe(409);
    expect(r.message).toBe(`this deployment uses binanse, which isn't installed in sector ${a}: install it first`);
  });
});

describe("M4 step B: an orb's tools say which orb they are for (seq 266)", () => {
  test("the officer, handed a paper orb #1 and a binance-testnet orb #2, sees each tool named for its orb, and no paper: example", () => {
    const { db, a } = world();
    for (const name of ["paper-net", "binance-testnet"]) installSectorThread(db, a, name);
    const paperOrb = createOrb(db, { command_id: "o-p", sector_id: a, name: "P", network: "paper-net" }).orb;
    const binanceOrb = createOrb(db, { command_id: "o-b", sector_id: a, name: "B", network: "binance-testnet" }).orb;
    db.run("UPDATE orbs SET state = 'connected'");
    const tools = readTools({ db: () => db, tools: () => null }, { by: { kind: "compliance" }, sectorId: a, orbId: null } as never) as Record<string, { description?: string }>;
    const said = (name: string) => tools[name]!.description!;
    expect(said("binance_testnet_depth")).toEndWith(`From binance-testnet, for orb #${binanceOrb.id} (network binance-testnet). Pass only assets that binance_testnet_instruments lists for this orb.`);
    expect(said("paper_net_quote")).toEndWith(`From paper-net, for orb #${paperOrb.id} (network paper-net). Pass only assets that paper_net_instruments lists for this orb.`);
    const binance = Object.entries(tools).filter(([n]) => n.startsWith("binance_testnet_"));
    expect(binance.length).toBeGreaterThan(0);
    for (const [, t] of binance) {
      expect(t.description).toContain(`orb #${binanceOrb.id}`);
      expect(t.description).not.toContain("paper:");
    }
  });

  test("a data thread, on no orb, keeps From <thread>.", () => {
    expect(fromWhere({ thread: "news", instanceId: 1, sectorId: 1, releaseHash: "h", orb: null, tools: [] })).toBe("From news.");
  });
});

describe("M4: sector mode enforcement on thread install and listing", () => {
  const realNetwork = (name: string, fork = false) =>
    Manifest.parse({
      name,
      version: "1.0.0",
      author: "test",
      hosts: ["https://api.example.com"],
      permissions: ["secrets"],
      account: "Real venue.",
      network: { id: name, custody: "thread" },
      capabilities: {
        ...(fork ? { fork: true } : {}),
        statement: {},
        credentials: { kinds: ["api_key"] },
        trade: { spot: { order_types: ["market"] } },
        instruments: { kinds: ["spot"] },
      },
    });

  test("live sectors refuse simulated network threads, paper sectors refuse live-only network threads, and both allow fork-capable and data threads", () => {
    const { db, a: paperId } = world();
    for (const m of [realNetwork("live-only", false), realNetwork("fork-net", true)]) {
      admit(db, m, {}, sha256(JSON.stringify(m)), () => {});
    }
    const liveId = createSector(db, { command_id: "s-live", name: "Live", mode: "live" }).sector.id;

    // Listing shows every thread; each one this mode can't install says why.
    const blocked = (id: number) => listSectorThreads(db, id).filter((r) => r.incompatible_reason !== null).map((r) => r.name);
    const all = ["binance-testnet", "fork-net", "indicators", "live-only", "news", "paper-net"];
    expect(listSectorThreads(db, liveId).map((r) => r.name)).toEqual(all);
    expect(listSectorThreads(db, paperId).map((r) => r.name)).toEqual(all);
    expect(blocked(liveId)).toEqual(["binance-testnet", "paper-net"]);
    expect(blocked(paperId)).toEqual(["live-only"]);
    expect(listSectorThreads(db, liveId).find((r) => r.name === "paper-net")?.incompatible_reason).toBe("a live sector can't install simulated thread paper-net");

    // Live sector refuses simulated network threads, allows real (live-only & fork-capable) and data threads.
    const simInLive = refusal(() => installSectorThread(db, liveId, "paper-net"));
    expect(simInLive.status).toBe(400);
    expect(simInLive.message).toBe("a live sector can't install simulated thread paper-net");
    expect(refusal(() => installSectorThread(db, liveId, "binance-testnet")).status).toBe(400);
    expect(installSectorThread(db, liveId, "live-only").installed).toBe(true);
    expect(installSectorThread(db, liveId, "fork-net").installed).toBe(true);
    expect(installSectorThread(db, liveId, "indicators").installed).toBe(true);

    // Paper sector refuses live-only network threads, allows simulated, fork-capable, and data threads.
    const liveInPaper = refusal(() => installSectorThread(db, paperId, "live-only"));
    expect(liveInPaper.status).toBe(400);
    expect(liveInPaper.message).toBe("live-only does not support fork mode; it can only run in a live sector");
    expect(installSectorThread(db, paperId, "paper-net").installed).toBe(true);
    expect(installSectorThread(db, paperId, "fork-net").installed).toBe(true);
    expect(installSectorThread(db, paperId, "news").installed).toBe(true);
  });

  test("legacy mismatched rows already in sector_threads remain visible so they can be uninstalled, then cannot be re-installed", () => {
    const { db } = world();
    const liveId = createSector(db, { command_id: "s-live-legacy", name: "Live", mode: "live" }).sector.id;
    db.run("INSERT INTO sector_threads (sector_id, name, installed_at, state) VALUES (?, 'paper-net', 1, 'installed')", [liveId]);

    const legacy = listSectorThreads(db, liveId).find((r) => r.name === "paper-net");
    expect(legacy?.installed).toBe(true);
    expect(legacy?.incompatible_reason).toBeNull();
    const gone = uninstallSectorThread(db, liveId, "paper-net");
    expect(gone.installed).toBe(false);
    expect(listSectorThreads(db, liveId).find((r) => r.name === "paper-net")?.incompatible_reason).toBe("a live sector can't install simulated thread paper-net");
    expect(refusal(() => installSectorThread(db, liveId, "paper-net")).status).toBe(400);
  });

  test("live sectors also refuse simulated data threads while paper sectors allow them", () => {
    const { db, a: paperId } = world();
    const simData = Manifest.parse({
      name: "sim-feed",
      version: "1.0.0",
      author: "test",
      hosts: [],
      permissions: [],
      capabilities: {
        simulated: true,
        data: { topics: [{ name: "ticks", history_days: 1, body: { type: "object", properties: { v: { type: "number" } } } }] },
      },
    });
    admit(db, simData, {}, sha256(JSON.stringify(simData)), () => {});
    const liveId = createSector(db, { command_id: "s-live-simdata", name: "Live", mode: "live" }).sector.id;

    expect(listSectorThreads(db, liveId).find((r) => r.name === "sim-feed")?.incompatible_reason).toBe("a live sector can't install simulated thread sim-feed");
    const simDataInLive = refusal(() => installSectorThread(db, liveId, "sim-feed"));
    expect(simDataInLive.status).toBe(400);
    expect(simDataInLive.message).toBe("a live sector can't install simulated thread sim-feed");

    expect(listSectorThreads(db, paperId).find((r) => r.name === "sim-feed")?.incompatible_reason).toBeNull();
    expect(installSectorThread(db, paperId, "sim-feed").installed).toBe(true);
  });
});
