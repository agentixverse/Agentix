// Build plan 7.3: copying part of one strategy into another is a proposal (strategy-file
// rule 13): the patch adds the group and every connection it reads transitively, a clash
// on a title or connection name is refused by name unless `rename` maps it, the copied
// group carries `copied_from`, and a group saved alone is a template in `draft`
// (state-machine #template: it yields no entry and no exit yet).
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { migrate } from "../src/infrastructure/database";
import {
  approveProposal,
  copyGroup,
  createDeployment,
  listTemplateFiles,
  saveGroupAsTemplate,
  saveStrategyVersion,
  templateState,
} from "../src/reflex/commands";
import { admit, installedRelease } from "../src/threads/releases";
import { Manifest } from "../src/threads/manifest";
import { sha256 } from "@agentix/kernel";
import { Refusal } from "../src/tradespace/errors";

const trendTrade = (): unknown => {
  const cases: { refused_by?: string; step?: string; strategy: unknown }[] = JSON.parse(
    readFileSync(new URL("../../packages/spec/cases/strategy-trend-trade.json", import.meta.url), "utf8")
  );
  const found = cases.find((c) => !c.refused_by && !c.step);
  if (!found) throw new Error("no passing trend-trade case");
  return found.strategy;
};

const SECOND = (): string =>
  JSON.stringify({
    agentix: 1,
    name: "second",
    connections: {},
    tree: { type: "line", children: [{ type: "logic", title: "ready", directions: "d", id: "s_1" }], id: "s_0" },
  });

/** The surface the trend-trade example names: binance bars + trade, the news room, two indicator tools. */
function installSurface(db: Database) {
  const binance = Manifest.parse({
    name: "binance", version: "1.0.0", author: "t", hosts: [], permissions: [], account: "T.",
    requires: { network: "paper@^1" },
    rooms: { "market.binance.{assets}.bar.1h": { body: { type: "object", properties: { close: { type: "number" } }, required: ["close"] } } },
    capabilities: { trade: { spot: { order_types: ["market", "stop_loss"] } }, instruments: { kinds: ["spot"] } },
  });
  const news = Manifest.parse({
    name: "cryptonews", version: "1.0.0", author: "t", hosts: [], permissions: [], account: "T.",
    requires: { network: "paper@^1" },
    rooms: { "data.cryptonews.news-sol": { body: { type: "object", properties: { score: { type: "number" } }, required: ["score"] } } },
    capabilities: {},
  });
  const indicators = Manifest.parse({
    name: "indicators", version: "1.0.0", author: "t", hosts: [], permissions: [], account: "T.",
    requires: { network: "paper@^1" },
    tools: {
      sma: { input: { type: "object", properties: { values: { type: "array", items: { type: "number" } }, period: { type: "number" } }, required: ["values", "period"] }, output: { type: "number" }, pure: true },
      atr: { input: { type: "object", properties: { bars: { type: "array", items: { type: "object" } }, period: { type: "number" } }, required: ["bars", "period"] }, output: { type: "number" }, pure: true },
    },
    capabilities: {},
  });
  for (const [m, h] of [[binance, "binance-1.0.0"], [news, "cryptonews-1.0.0"], [indicators, "indicators-1.0.0"]] as const) {
    admit(db, m, {}, sha256(h), () => {});
    installedRelease(db, m.name);
  }
}

function world(): Database {
  const db = new Database(":memory:", { strict: true });
  migrate(db);
  const now = Date.now();
  db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c-s', 'Desk', 'paper', 'active', ?)", [now]);
  db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'c-o1', 'paper-net', 'Main', 'connected', ?)", [now]);
  db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 'c-t1', 'h1', 'T', ?), (2, 'c-t2', 'h2', 'Second', ?)", [now, now]);
  db.run("INSERT INTO template_versions (id, template_id, hash, blocks, created_at) VALUES (1, 1, 'v1', '[]', ?), (2, 2, 'v2', '[]', ?)", [now, now]);
  installSurface(db);
  saveStrategyVersion(db, 1, JSON.stringify(trendTrade()));
  saveStrategyVersion(db, 2, SECOND());
  return db;
}

const baseOf = (db: Database, templateId: number) =>
  (db.query("SELECT hash FROM template_versions WHERE template_id = ? AND file IS NOT NULL ORDER BY id DESC LIMIT 1").get(templateId) as { hash: string }).hash;

const proposed = (db: Database) =>
  (db.query("SELECT content FROM journal WHERE type = 'template.proposed' ORDER BY seq DESC LIMIT 1").get() as { content: string }).content;

const fileOf = (db: Database, versionId: number) => JSON.parse((db.query("SELECT file FROM template_versions WHERE id = ?").get(versionId) as { file: string }).file);

describe("copying a group", () => {
  test("the guard group brings venue, sol, sma50, atr14, news and size, and passes check", () => {
    const db = world();
    const from = baseOf(db, 1);
    const r = copyGroup(db, { sector_id: 1, template_id: 2, from: { version: from, path: "/children/3" }, to: { path: "/children/-" } });
    expect(r.check.passed).toBe(true);
    const patch = JSON.parse(proposed(db)).patch as { op: string; path: string; value?: unknown }[];
    const addedConns = patch.filter((p) => p.path.startsWith("/connections/")).map((p) => p.path.slice("/connections/".length));
    expect(addedConns.sort()).toEqual(["atr14", "news", "size", "sma50", "sol", "venue"]);
    const groupOp = patch.find((p) => p.path === "/tree/children/-")!;
    expect(groupOp.value).toMatchObject({ type: "all", title: "guard", copied_from: { version: from, path: "/children/3" } });

    const saved = approveProposal(db, r.id);
    const file = JSON.parse(saved.file);
    expect(Object.keys(file.connections).sort()).toEqual(["atr14", "journal", "mission", "news", "scout", "size", "sma50", "sol", "venue"]);
    const guard = file.tree.children.at(-1);
    expect(guard.title).toBe("guard");
    expect(guard.copied_from).toEqual({ version: from, path: "/children/3" });
  });

  test("a connection only read by another copied connection is brought transitively", () => {
    const db = world();
    // The source gains a group whose only direct read is sma50; sol reaches it only through
    // sma50's `when` and its function's input.
    const source = JSON.parse(JSON.stringify(trendTrade())) as { tree: { children: unknown[] }; connections: unknown };
    source.tree.children[0] = { type: "line", title: "only sma", children: [{ type: "logic", title: "above", pass: "sma50.body > 1.0", id: "n_9_1" }], id: "n_9_0" };
    db.run("DELETE FROM template_versions WHERE template_id = 1");
    saveStrategyVersion(db, 1, JSON.stringify(source));
    const r = copyGroup(db, { sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/0" }, to: { path: "/children/-" } });
    expect(r.check.passed).toBe(true);
    const patch = JSON.parse(proposed(db)).patch as { path: string }[];
    expect(patch.filter((p) => p.path.startsWith("/connections/")).map((p) => p.path.slice("/connections/".length)).sort()).toEqual(["sma50", "sol"]);
  });

  test("a destination path that does not apply refuses and journals nothing", () => {
    const db = world();
    expect(() => copyGroup(db, { sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/3" }, to: { path: "/children/99" } })).toThrow(Refusal);
    expect(db.query("SELECT COUNT(*) AS n FROM journal WHERE type = 'template.proposed'").get()).toEqual({ n: 0 });
  });

  test("approving a copy is an ordinary approval: the new version is the only change", () => {
    const db = world();
    const versionsBefore = (db.query("SELECT COUNT(*) AS n FROM template_versions").get() as { n: number }).n;
    const { id } = copyGroup(db, { sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/3" }, to: { path: "/children/-" } });
    expect((db.query("SELECT COUNT(*) AS n FROM template_versions").get() as { n: number }).n).toBe(versionsBefore);
    approveProposal(db, id);
    expect((db.query("SELECT COUNT(*) AS n FROM template_versions").get() as { n: number }).n).toBe(versionsBefore + 1);
  });
});

describe("clash refusal and rename", () => {
  function worldWithTarget(targetFile: string): Database {
    const db = world();
    db.run("DELETE FROM template_versions WHERE template_id = 2");
    saveStrategyVersion(db, 2, targetFile);
    return db;
  }

  test("a clashing block title is refused, naming it", () => {
    const db = worldWithTarget(JSON.stringify({
      agentix: 1, name: "second", connections: {},
      tree: { type: "line", children: [{ type: "logic", title: "bad news", directions: "d", id: "s_1" }], id: "s_0" },
    }));
    expect(() => copyGroup(db, { sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/3" }, to: { path: "/children/-" } }))
      .toThrow(/bad news/);
    expect(db.query("SELECT COUNT(*) AS n FROM journal WHERE type = 'template.proposed'").get()).toEqual({ n: 0 });
  });

  test("a clashing connection name is refused, naming it", () => {
    const db = worldWithTarget(JSON.stringify({
      agentix: 1, name: "second",
      connections: { news: { room: "data.cryptonews.news-sol", last: 20, wake: "each" } },
      tree: { type: "line", children: [{ type: "logic", title: "ready", directions: "d", id: "s_1" }], id: "s_0" },
    }));
    expect(() => copyGroup(db, { sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/3" }, to: { path: "/children/-" } }))
      .toThrow(/news/);
  });

  test("rename maps a clashing title and a clashing connection, and the copy passes", () => {
    const db = worldWithTarget(JSON.stringify({
      agentix: 1, name: "second",
      connections: { news: { room: "data.cryptonews.news-sol", last: 20, wake: "each" } },
      tree: { type: "line", children: [{ type: "logic", title: "bad news", directions: "d", id: "s_1" }], id: "s_0" },
    }));
    const r = copyGroup(db, {
      sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/3" }, to: { path: "/children/-" },
      rename: { "bad news": "good news", news: "headlines" },
    });
    expect(r.check.passed).toBe(true);
    const patch = JSON.parse(proposed(db)).patch as { path: string; value?: unknown }[];
    const group = patch.find((p) => p.path === "/tree/children/-")!.value as { children: { title?: string }[] };
    expect(JSON.stringify(group)).toContain("good news");
    expect(patch.find((p) => p.path === "/connections/headlines")).toBeDefined();
    expect(JSON.stringify(group)).toContain("headlines");
  });

  test("an identity rename doesn't dodge a clash: it is refused, naming it", () => {
    const db = worldWithTarget(JSON.stringify({
      agentix: 1, name: "second",
      connections: { news: { room: "data.cryptonews.news-sol", last: 20, wake: "each" } },
      tree: { type: "line", children: [{ type: "logic", title: "ready", directions: "d", id: "s_1" }], id: "s_0" },
    }));
    expect(() => copyGroup(db, {
      sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/3" }, to: { path: "/children/-" },
      rename: { news: "news" },
    })).toThrow(/news/);
    expect(db.query("SELECT COUNT(*) AS n FROM journal WHERE type = 'template.proposed'").get()).toEqual({ n: 0 });
  });

  test("renaming onto a name the copy also brings refuses, naming it", () => {
    const db = worldWithTarget(JSON.stringify({
      agentix: 1, name: "second",
      connections: { news: { room: "data.cryptonews.news-sol", last: 20, wake: "each" } },
      tree: { type: "line", children: [{ type: "logic", title: "ready", directions: "d", id: "s_1" }], id: "s_0" },
    }));
    expect(() => copyGroup(db, {
      sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/3" }, to: { path: "/children/-" },
      rename: { sol: "news" },
    })).toThrow(/news/);
  });

  test("a chained rename onto an existing target connection refuses, naming it", () => {
    const db = worldWithTarget(JSON.stringify({
      agentix: 1, name: "second",
      connections: { news: { room: "data.cryptonews.news-sol", last: 20, wake: "each" } },
      tree: { type: "line", children: [{ type: "logic", title: "ready", directions: "d", id: "s_1" }], id: "s_0" },
    }));
    expect(() => copyGroup(db, {
      sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/3" }, to: { path: "/children/-" },
      rename: { sol: "news", news: "headlines" },
    })).toThrow(/news/);
    expect(db.query("SELECT COUNT(*) AS n FROM journal WHERE type = 'template.proposed'").get()).toEqual({ n: 0 });
  });

  test("a swap of two connection names passes check", () => {
    const db = world();
    const r = copyGroup(db, {
      sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/3" }, to: { path: "/children/-" },
      rename: { sol: "size", size: "sol" },
    });
    expect(r.check.passed).toBe(true);
    const saved = approveProposal(db, r.id);
    const file = JSON.parse(saved.file);
    expect(file.connections.size.room).toBe("market.binance.{assets}.bar.1h");
    expect(file.connections.sol.value).toMatchObject({ type: "number" });
  });

  test("a rename onto an existing target name is refused, naming it", () => {
    const db = world();
    expect(() => copyGroup(db, {
      sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/3" }, to: { path: "/children/-" },
      rename: { guard: "ready" },
    })).toThrow(Refusal);
  });
});

describe("copy refusal by name", () => {
  test("an unknown source version is refused by name", () => {
    const db = world();
    expect(() => copyGroup(db, { sector_id: 1, template_id: 2, from: { version: "deadbeef", path: "/children/3" }, to: { path: "/children/-" } }))
      .toThrow(/deadbeef/);
  });

  test("a path that is not a group is refused by name", () => {
    const db = world();
    expect(() => copyGroup(db, { sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/0" }, to: { path: "/children/-" } }))
      .toThrow(/\/children\/0/);
  });
});

describe("saving a group alone", () => {
  test("a group saved alone is a template in draft", () => {
    const db = world();
    const source = fileOf(db, (db.query("SELECT id FROM template_versions WHERE template_id = 1 ORDER BY id DESC LIMIT 1").get() as { id: number }).id);
    const guard = source.tree.children[3];
    const r = saveGroupAsTemplate(db, { command_id: "guard-copy-1", name: "guard-copy", group: guard, connections: source.connections });
    expect(templateState(db, r.template.id)).toBe("draft");
    const saved = fileOf(db, r.template.version_id);
    expect(saved.name).toBe("guard-copy");
    expect(saved.tree.title).toBe("guard");
    expect(Object.keys(saved.connections)).toContain("venue");
  });

  test("a template whose file yields an entry and an exit is ready", () => {
    const db = world();
    expect(templateState(db, 1)).toBe("ready");
    expect(templateState(db, 2)).toBe("draft");
  });
});

describe("F7: copyGroup follows modifiers.in/out", () => {
  function worldWithTarget2(targetFile: string): Database {
    const db = world();
    db.run("DELETE FROM template_versions WHERE template_id = 2");
    saveStrategyVersion(db, 2, targetFile);
    return db;
  }
  test("a connection only read by a copied connection's modifiers.in is brought transitively", () => {
    const db = world();
    const source = JSON.parse(JSON.stringify(trendTrade())) as { tree: { children: unknown[] }; connections: Record<string, any> };
    source.tree.children[0] = { type: "line", title: "only news", children: [{ type: "logic", title: "scored", pass: "news.score > 0.0", id: "n_m_1" }], id: "n_m_0" };
    source.connections.news.modifiers = { in: ["{'score': data.body[0].score + sol.body[0].close}"] };
    const fixGuard = (n: any): void => { if (n && typeof n === "object") { if (typeof n.pass === "string") n.pass = n.pass.split("news.body[0].score").join("news.score"); for (const k of Object.keys(n)) fixGuard(n[k]); } }; fixGuard(source.tree);
    db.run("DELETE FROM template_versions WHERE template_id = 1");
    saveStrategyVersion(db, 1, JSON.stringify(source));
    const r = copyGroup(db, { sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/0" }, to: { path: "/children/-" } });
    expect(r.check.passed).toBe(true);
    const patch = JSON.parse(proposed(db)).patch as { path: string }[];
    const added = patch.filter((p) => p.path.startsWith("/connections/")).map((p) => p.path.slice("/connections/".length)).sort();
    expect(added).toEqual(["news", "sol"]);
  });

  test("rename rewrites modifiers.in formulas with renameCel", () => {
    const db = worldWithTarget2(JSON.stringify({
      agentix: 1, name: "second",
      connections: { sol: { room: "market.binance.{assets}.bar.1h", assets: [["binance:SOL", "binance:USDT"]], last: 200, wake: "each" } },
      tree: { type: "line", children: [{ type: "logic", title: "ready", directions: "d", id: "s_1" }], id: "s_0" },
    }));
    const source = JSON.parse(JSON.stringify(trendTrade())) as { tree: { children: unknown[] }; connections: Record<string, any> };
    source.tree.children[0] = { type: "line", title: "only news", children: [{ type: "logic", title: "scored", pass: "news.score > 0.0", id: "n_m_1" }], id: "n_m_0" };
    source.connections.news.modifiers = { in: ["{'score': data.body[0].score + sol.body[0].close}"] };
    const fixGuard = (n: any): void => { if (n && typeof n === "object") { if (typeof n.pass === "string") n.pass = n.pass.split("news.body[0].score").join("news.score"); for (const k of Object.keys(n)) fixGuard(n[k]); } }; fixGuard(source.tree);
    db.run("DELETE FROM template_versions WHERE template_id = 1");
    saveStrategyVersion(db, 1, JSON.stringify(source));
    const r = copyGroup(db, { sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/0" }, to: { path: "/children/-" }, rename: { sol: "bars" } });
    expect(r.check.passed).toBe(true);
    const patch = JSON.parse(proposed(db)).patch as { path: string; value?: any }[];
    const news = patch.find((p) => p.path === "/connections/news")!.value;
    expect(news.modifiers.in[0]).toContain("bars");
    expect(JSON.stringify(news.modifiers.in)).not.toContain("sol.body");
    expect(patch.find((p) => p.path === "/connections/bars")).toBeDefined();
  });
});

describe("F8: templateState on reads and deploy refusal", () => {
  test("GET /templates list carries state: ready for trend, draft for second", () => {
    const db = world();
    const now = Date.now();
    const file1 = (db.query("SELECT file, id FROM template_versions WHERE template_id = 1 AND file IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { file: string; id: number });
    const file2 = (db.query("SELECT file, id FROM template_versions WHERE template_id = 2 AND file IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { file: string; id: number });
    db.run("INSERT INTO deployments (sector_id, orb_id, version_id, trade, interval, state, command_id, command_hash, created_at, file) VALUES (1, 1, ?, ?, '1m', 'deployed', 'c-f8a', 'h', ?, ?)", [file1.id, "{}", now, file1.file]);
    db.run("INSERT INTO deployments (sector_id, orb_id, version_id, trade, interval, state, command_id, command_hash, created_at, file) VALUES (1, 1, ?, ?, '1m', 'deployed', 'c-f8b', 'h', ?, ?)", [file2.id, "{}", now, file2.file]);
    const entries: any[] = listTemplateFiles(db);
    const byTemplate = Object.fromEntries(entries.map((e: any) => [e.template_id, e.state]));
    expect(byTemplate[1]).toBe("ready");
    expect(byTemplate[2]).toBe("draft");
  });

  test("POST /deployments for a draft template is refused, naming entry or exit", () => {
    const db = world();
    const versionId = (db.query("SELECT id FROM template_versions WHERE template_id = 2 ORDER BY id DESC LIMIT 1").get() as { id: number }).id;
    const trade = { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "5", asset: "x:ok-ok", decimals: 0 }, type: "market" } };
    expect(() => createDeployment(db, { command_id: "c-draft1", version_id: versionId, orb_id: 1, trade, interval: "1m" })).toThrow(/draft/);
    expect(() => createDeployment(db, { command_id: "c-draft2", version_id: versionId, orb_id: 1, trade, interval: "1m" })).toThrow(/entry|exit/);
  });

  test("F8-R2: deploying a draft template with a file is still refused", () => {
    const db = world();
    const versionId = (db.query("SELECT id FROM template_versions WHERE template_id = 2 ORDER BY id DESC LIMIT 1").get() as { id: number }).id;
    const file = (db.query("SELECT file FROM template_versions WHERE id = ?").get(versionId) as { file: string }).file;
    const trade = { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "5", asset: "x:ok-ok", decimals: 0 }, type: "market" } };
    expect(() => createDeployment(db, { command_id: "c-draft-file", version_id: versionId, orb_id: 1, trade, interval: "1m", file })).toThrow(/draft/);
  });
});
