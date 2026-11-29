// Copying part of one strategy into another is a proposal: the patch adds the combinator
// and every capability/input/room it reads transitively, a clash on a title or reference
// name is refused by name unless `rename` maps it, and a combinator saved alone is a
// template in `draft` (it yields no entry and no exit yet).
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { migrate } from "../../src/infrastructure/database";
import {
  approveProposal,
  copyGroup,
  createDeployment,
  listTemplateFiles,
  saveGroupAsTemplate,
  saveStrategyVersion,
  templateState,
} from "../../src/reflex/commands";
import { admit, installedRelease } from "../../src/threads/releases";
import { Manifest } from "../../src/threads/manifest";
import { sha256 } from "@agentix/kernel";
import { Refusal } from "../../src/tradespace/errors";

const TREND_TRADE = () => ({
  agentix: 2,
  name: "trend-trade",
  uses: {
    main: { orb: "binance" },
    news_feed: { thread: "cryptonews" },
    indicators: { thread: "indicators" },
  },
  inputs: {
    pair: {
      schema: { type: "assets", mode: "spot" },
      by: "fixed",
      default: ["binance:SOL", "binance:USDT"],
    },
    size: {
      schema: { type: "number", exclusiveMinimum: 0 },
      by: "deploy",
      default: 1.0,
    },
  },
  rooms: {
    bars: { from: "main", room: "market.{assets}.bar.1h", assets: ["pair"], last: 60, wake: "each" },
    news: { from: "news_feed", room: "data.cryptonews.news-sol", last: 20, wake: "each" },
  },
  tree: {
    id: "root",
    kind: "line",
    title: "trend-trade",
    children: [
      {
        id: "wait_bar",
        kind: "wait",
        title: "trend ready",
        if: "size(bars.body) >= 50 && indicators.sma({'values': bars.body.map(b, b.close), 'period': 50}) > 0.0",
      },
      {
        id: "buy",
        kind: "call",
        title: "enter",
        tags: ["entry"],
        tool: "main.trade",
        deadline: "30s",
        input: {
          spot: {
            assets: { cel: "pair" },
            side: "buy",
            qty: { cel: "size" },
            type: "market",
          },
        },
        as: "entry",
      },
      {
        id: "stop",
        kind: "call",
        title: "place stop",
        tags: ["stop"],
        tool: "main.trade",
        deadline: "30s",
        input: {
          spot: {
            assets: { cel: "pair" },
            side: "sell",
            qty: { cel: "size" },
            type: "stop_loss",
            trigger_price: { cel: "entry.price * 0.95" },
          },
        },
        as: "stop_ord",
      },
      {
        id: "guard",
        kind: "all",
        title: "guard",
        children: [
          {
            id: "g_news",
            kind: "wait",
            title: "bad news",
            if: "news.body[0].score < -0.5",
          },
          {
            id: "g_trend",
            kind: "wait",
            title: "trend check",
            if: "indicators.sma({'values': bars.body.map(b, b.close), 'period': 50}) > 0.0 && indicators.atr({'bars': bars.body, 'period': 14}) > 0.0 && size > 0.0",
          },
        ],
      },
    ],
  },
});

const SECOND = (): string =>
  JSON.stringify({
    agentix: 2,
    name: "second",
    uses: { stub: { thread: "indicators" } },
    tree: {
      id: "s_0",
      kind: "line",
      children: [{ id: "s_1", kind: "let", title: "ready", values: { ok: "true" } }],
    },
  });

/** The surface the trend-trade fixture names: binance bars + trade, the news room, two indicator tools. */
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
  db.run("INSERT INTO template_versions (id, template_id, hash, created_at) VALUES (1, 1, 'v1', ?), (2, 2, 'v2', ?)", [now, now]);
  installSurface(db);
  saveStrategyVersion(db, 1, JSON.stringify(TREND_TRADE()));
  saveStrategyVersion(db, 2, SECOND());
  return db;
}

const baseOf = (db: Database, templateId: number) =>
  (db.query("SELECT hash FROM template_versions WHERE template_id = ? AND file IS NOT NULL ORDER BY id DESC LIMIT 1").get(templateId) as { hash: string }).hash;

const proposed = (db: Database) =>
  (db.query("SELECT content FROM journal WHERE type = 'template.proposed' ORDER BY seq DESC LIMIT 1").get() as { content: string }).content;

const fileOf = (db: Database, versionId: number) => JSON.parse((db.query("SELECT file FROM template_versions WHERE id = ?").get(versionId) as { file: string }).file);

describe("copying a group", () => {
  test("the guard group brings its uses, inputs, and rooms transitively, and passes check", () => {
    const db = world();
    const from = baseOf(db, 1);
    const r = copyGroup(db, { sector_id: 1, template_id: 2, from: { version: from, path: "/children/3" }, to: { path: "/children/-" } });
    expect(r.check.passed).toBe(true);
    const patch = JSON.parse(proposed(db)).patch as { op: string; path: string; value?: unknown }[];
    const addedUses = patch.filter((p) => p.path.startsWith("/uses/")).map((p) => p.path.slice("/uses/".length));
    const addedInputs = patch.filter((p) => p.path.startsWith("/inputs/")).map((p) => p.path.slice("/inputs/".length));
    const addedRooms = patch.filter((p) => p.path.startsWith("/rooms/")).map((p) => p.path.slice("/rooms/".length));
    expect(addedUses.sort()).toEqual(["indicators", "main", "news_feed"]);
    expect(addedInputs.sort()).toEqual(["pair", "size"]);
    expect(addedRooms.sort()).toEqual(["bars", "news"]);
    const groupOp = patch.find((p) => p.path === "/tree/children/-")!;
    expect(groupOp.value).toMatchObject({ kind: "all", title: "guard" });

    const saved = approveProposal(db, r.id);
    const file = JSON.parse(saved.file);
    expect(Object.keys(file.uses).sort()).toEqual(["indicators", "main", "news_feed", "stub"]);
    expect(Object.keys(file.inputs).sort()).toEqual(["pair", "size"]);
    expect(Object.keys(file.rooms).sort()).toEqual(["bars", "news"]);
    const guard = file.tree.children.at(-1);
    expect(guard.title).toBe("guard");
  });

  test("a room's `from` handle and `assets` input are brought transitively", () => {
    const db = world();
    const source = TREND_TRADE();
    source.tree.children[0] = {
      id: "only_bars",
      kind: "line",
      title: "only bars",
      children: [{ id: "b_1", kind: "wait", title: "has bar", if: "bars.body[0].close > 0.0" }],
    } as never;
    db.run("DELETE FROM template_versions WHERE template_id = 1");
    saveStrategyVersion(db, 1, JSON.stringify(source));
    const r = copyGroup(db, { sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/0" }, to: { path: "/children/-" } });
    expect(r.check.passed).toBe(true);
    const patch = JSON.parse(proposed(db)).patch as { path: string }[];
    expect(patch.filter((p) => p.path.startsWith("/rooms/")).map((p) => p.path.slice("/rooms/".length))).toEqual(["bars"]);
    expect(patch.filter((p) => p.path.startsWith("/uses/")).map((p) => p.path.slice("/uses/".length))).toEqual(["main"]);
    expect(patch.filter((p) => p.path.startsWith("/inputs/")).map((p) => p.path.slice("/inputs/".length))).toEqual(["pair"]);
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
      agentix: 2,
      name: "second",
      uses: { stub: { thread: "indicators" } },
      tree: { id: "s_0", kind: "line", children: [{ id: "s_1", kind: "let", title: "bad news", values: { ok: "true" } }] },
    }));
    expect(() => copyGroup(db, { sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/3" }, to: { path: "/children/-" } }))
      .toThrow(/bad news/);
    expect(db.query("SELECT COUNT(*) AS n FROM journal WHERE type = 'template.proposed'").get()).toEqual({ n: 0 });
  });

  test("a clashing room name is refused, naming it", () => {
    const db = worldWithTarget(JSON.stringify({
      agentix: 2,
      name: "second",
      uses: { existing_news: { thread: "cryptonews" } },
      rooms: { news: { from: "existing_news", room: "data.cryptonews.news-sol", last: 20, wake: "each" } },
      tree: { id: "s_0", kind: "line", children: [{ id: "s_1", kind: "let", title: "ready", values: { ok: "true" } }] },
    }));
    expect(() => copyGroup(db, { sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/3" }, to: { path: "/children/-" } }))
      .toThrow(/news/);
  });

  test("rename maps a clashing title and a clashing room, and the copy passes", () => {
    const db = worldWithTarget(JSON.stringify({
      agentix: 2,
      name: "second",
      uses: { existing_news: { thread: "cryptonews" } },
      rooms: { news: { from: "existing_news", room: "data.cryptonews.news-sol", last: 20, wake: "each" } },
      tree: { id: "s_0", kind: "line", children: [{ id: "s_1", kind: "let", title: "bad news", values: { ok: "true" } }] },
    }));
    const r = copyGroup(db, {
      sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/3" }, to: { path: "/children/-" },
      rename: { "bad news": "good news", news: "headlines" },
    });
    expect(r.check.passed).toBe(true);
    const patch = JSON.parse(proposed(db)).patch as { path: string; value?: unknown }[];
    const group = patch.find((p) => p.path === "/tree/children/-")!.value as { children: { title?: string }[] };
    expect(JSON.stringify(group)).toContain("good news");
    expect(patch.find((p) => p.path === "/rooms/headlines")).toBeDefined();
    expect(JSON.stringify(group)).toContain("headlines");
  });

  test("an identity rename doesn't dodge a clash: it is refused, naming it", () => {
    const db = worldWithTarget(JSON.stringify({
      agentix: 2,
      name: "second",
      uses: { existing_news: { thread: "cryptonews" } },
      rooms: { news: { from: "existing_news", room: "data.cryptonews.news-sol", last: 20, wake: "each" } },
      tree: { id: "s_0", kind: "line", children: [{ id: "s_1", kind: "let", title: "ready", values: { ok: "true" } }] },
    }));
    expect(() => copyGroup(db, {
      sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/3" }, to: { path: "/children/-" },
      rename: { news: "news" },
    })).toThrow(/news/);
    expect(db.query("SELECT COUNT(*) AS n FROM journal WHERE type = 'template.proposed'").get()).toEqual({ n: 0 });
  });

  test("renaming onto an existing target reference refuses, naming it", () => {
    const db = worldWithTarget(JSON.stringify({
      agentix: 2,
      name: "second",
      uses: { existing_news: { thread: "cryptonews" } },
      rooms: { news: { from: "existing_news", room: "data.cryptonews.news-sol", last: 20, wake: "each" } },
      tree: { id: "s_0", kind: "line", children: [{ id: "s_1", kind: "let", title: "ready", values: { ok: "true" } }] },
    }));
    expect(() => copyGroup(db, {
      sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/3" }, to: { path: "/children/-" },
      rename: { bars: "news" },
    })).toThrow(/news/);
  });

  test("a chained rename onto an existing target room refuses, naming it", () => {
    const db = worldWithTarget(JSON.stringify({
      agentix: 2,
      name: "second",
      uses: { existing_news: { thread: "cryptonews" } },
      rooms: { news: { from: "existing_news", room: "data.cryptonews.news-sol", last: 20, wake: "each" } },
      tree: { id: "s_0", kind: "line", children: [{ id: "s_1", kind: "let", title: "ready", values: { ok: "true" } }] },
    }));
    expect(() => copyGroup(db, {
      sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/3" }, to: { path: "/children/-" },
      rename: { bars: "news", news: "headlines" },
    })).toThrow(/news/);
    expect(db.query("SELECT COUNT(*) AS n FROM journal WHERE type = 'template.proposed'").get()).toEqual({ n: 0 });
  });

  test("a swap of two reference names passes check", () => {
    const db = world();
    const r = copyGroup(db, {
      sector_id: 1, template_id: 2, from: { version: baseOf(db, 1), path: "/children/3" }, to: { path: "/children/-" },
      rename: { bars: "size", size: "bars" },
    });
    expect(r.check.passed).toBe(true);
    const saved = approveProposal(db, r.id);
    const file = JSON.parse(saved.file);
    expect(file.rooms.size.room).toBe("market.{assets}.bar.1h");
    expect(file.inputs.bars).toMatchObject({ schema: { type: "number" } });
  });

  test("rename rewrites room `from`, room `assets`, and CEL references", () => {
    const db = worldWithTarget(JSON.stringify({
      agentix: 2,
      name: "second",
      uses: { main: { orb: "binance" } },
      inputs: { pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["binance:SOL", "binance:USDT"] } },
      tree: { id: "s_0", kind: "line", children: [{ id: "s_1", kind: "let", title: "ready", values: { ok: "true" } }] },
    }));
    const r = copyGroup(db, {
      sector_id: 1,
      template_id: 2,
      from: { version: baseOf(db, 1), path: "/children/3" },
      to: { path: "/children/-" },
      rename: { main: "venue2", pair: "pair2", bars: "bars_1h" },
    });
    expect(r.check.passed).toBe(true);
    const patch = JSON.parse(proposed(db)).patch as { path: string; value?: any }[];
    expect(patch.find((p) => p.path === "/uses/venue2")).toBeDefined();
    expect(patch.find((p) => p.path === "/inputs/pair2")).toBeDefined();
    const barsRoom = patch.find((p) => p.path === "/rooms/bars_1h")!.value;
    expect(barsRoom.from).toBe("venue2");
    expect(barsRoom.assets).toEqual(["pair2"]);
    const group = patch.find((p) => p.path === "/tree/children/-")!.value;
    expect(JSON.stringify(group)).toContain("bars_1h");
  });

  test("a rename onto an existing target title is refused", () => {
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
    const r = saveGroupAsTemplate(db, {
      command_id: "guard-copy-1",
      name: "guard-copy",
      group: guard,
      uses: source.uses,
      inputs: source.inputs,
      rooms: source.rooms,
    });
    expect(templateState(db, r.template.id)).toBe("draft");
    const saved = fileOf(db, r.template.version_id);
    expect(saved.agentix).toBe(2);
    expect(saved.name).toBe("guard-copy");
    expect(saved.tree.title).toBe("guard");
    expect(Object.keys(saved.uses)).toContain("main");
  });

  test("a template whose file yields an entry and an exit is ready", () => {
    const db = world();
    expect(templateState(db, 1)).toBe("ready");
    expect(templateState(db, 2)).toBe("draft");
  });
});

describe("F8: templateState on reads and deploy refusal", () => {
  test("GET /templates list carries state: ready for trend, draft for second", () => {
    const db = world();
    const now = Date.now();
    const file1 = (db.query("SELECT file, id FROM template_versions WHERE template_id = 1 AND file IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { file: string; id: number });
    const file2 = (db.query("SELECT file, id FROM template_versions WHERE template_id = 2 AND file IS NOT NULL ORDER BY id DESC LIMIT 1").get() as { file: string; id: number });
    db.run("INSERT INTO deployments (sector_id, version_id, trade, interval, state, command_id, command_hash, created_at, file) VALUES (1, ?, ?, '1m', 'deployed', 'c-f8a', 'h', ?, ?)", [file1.id, "{}", now, file1.file]);
    db.run("INSERT INTO deployments (sector_id, version_id, trade, interval, state, command_id, command_hash, created_at, file) VALUES (1, ?, ?, '1m', 'deployed', 'c-f8b', 'h', ?, ?)", [file2.id, "{}", now, file2.file]);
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
