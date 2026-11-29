// Build plan 4.1a: a strategy's life, against docs/reference/laws/state-machine.mdx#deployment. Pause, resume
// and undeploy, on a real host with real workerd, and what each does to entries, exits and kills.
import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
setDefaultTimeout(30_000);
import { assertHealthy, startTestHost, stopDedicated, uniqueCmd, type TestHost } from "../fixtures/test-host";
import { writableThreadsDir } from "../fixtures/threads-bundle";
import { waitUntil } from "../fixtures/wait";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../../src/infrastructure/database";
import { socketFolderPath } from "../../src/sandbox/sandboxes";
import { stopDeployments } from "../../src/reflex/commands";
import { activeLanesOf } from "../../src/reflex/lanes";
import { Refusal } from "../../src/tradespace/errors";
import { archiveOrb } from "../../src/tradespace/orbs";
import { fillLegs, post as postLegs } from "../../src/trading/books";
import { requireEntriesOpen } from "../../src/reflex/winding";
import { sandboxPids, stopHost } from "../fixtures/stop";
import { saveTemplate } from "../fixtures/template";
import { installEverythingOver } from "../fixtures/install";

const FIXTURE = join(import.meta.dir, "fixtures/host.ts");
const FIXTURES = join(import.meta.dir, "../fixtures");
const QTY = { amount: "5", asset: "paper:eth", decimals: 0 };
let shared: TestHost | null = null;
const dedicated: TestHost[] = [];
const cmd = () => uniqueCmd("dep");

beforeAll(async () => {
  shared = await startTestHost({ bundles: ["shipped", "fault-threads"] });
}, 30_000);

afterEach(async () => {
  await stopDedicated(dedicated);
  assertHealthy(shared);
}, 30_000);
afterAll(async () => {
  await shared?.stop();
}, 30_000);

async function until(check: () => Promise<boolean>, what: string, ms = 15_000) {
  await waitUntil(check, what, { timeoutMs: ms, intervalMs: 20 });
}

async function boot(dir: string, threads: string, extra: Record<string, string> = {}) {
  const h = await startTestHost({ dir, threadsDir: threads, env: extra });
  dedicated.push(h);
  return { proc: h.proc, call: h.call };
}

async function world(more?: (threads: string) => void, extra: Record<string, string> = {}, isolate = false) {
  let th: TestHost;
  if (!isolate && !more && Object.keys(extra).length === 0) {
    shared ??= await startTestHost({ bundles: ["shipped", "fault-threads"] });
    th = shared;
  } else {
    const threads = more ? writableThreadsDir(["shipped", "fault-threads"]) : undefined;
    if (more && threads) more(threads);
    th = await startTestHost({ bundles: ["shipped", "fault-threads"], threadsDir: threads, env: extra });
    dedicated.push(th);
  }
  const h = { proc: th.proc, call: th.call };
  const dir = th.dir;
  const threads = th.threadsDir;
  const sector = (await h.call("POST", "/sectors", { command_id: cmd(), name: "Desk", mode: "paper" })).body;
  await installEverythingOver(h.call, sector.id);
  const orb = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", network: "fault-net", extensions: ["fault-dex"] })).body;
  await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", "connected");
  // A template is its file (10.1e). `exit` other than "false" sells on the first bar; `reads` names a data thread whose
  // news-eth room it reads, so its entry waits on news that never comes.
  const template = async (exit = "false", reads?: string) => {
    const t = (await saveTemplate(h, strategyFor(["x:ok-ok", "x:USDC"], exit, reads))).body;
    return { ...t, exit, reads };
  };
  const strategyFor = (assets: string[], exit: string, reads?: string) => {
    const readsHandle = reads ? reads.replace(/[^a-z0-9_]/g, "_") : undefined;
    return {
      agentix: 2,
      name: "dep-test",
      directions: "Test deployment.",
      explore: { every: "1s" },
      uses: {
        main: { orb: "fault-dex" },
        ...(reads && readsHandle ? { [readsHandle]: { thread: reads } } : {}),
      },
      inputs: {
        pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: assets },
      },
      ...(exit !== "false" || reads !== undefined
        ? {
            rooms: {
              ...(exit === "false" ? {} : { bars: { from: "main", room: "market.{assets}.bar.1h", assets: ["pair"], last: 2, wake: "each" } }),
              ...(reads && readsHandle ? { news: { from: readsHandle, room: `data.${reads}.news-eth`, last: 1, wake: "each", in_test: "pass" } } : {}),
            },
          }
        : {}),
      tree: {
        id: "t_root",
        kind: "line",
        title: "top",
        children: [
          ...(reads === undefined ? [] : [{ id: "t_news", kind: "wait", title: "news", if: "size(news.body) > 0 && has(news.body[0].score) && news.body[0].score > 1.0" }]),
          ...(exit === "false"
            ? [
                { id: "t_buy", kind: "call", title: "buy", tags: ["entry"], tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "5" } } }, as: "entry" },
                { id: "t_stop", kind: "call", title: "stop", tags: ["stop"], tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "5" }, trigger_price: { cel: "0.01" } } }, as: "stop_ord" },
                { id: "t_done", kind: "wait", if: "stop_ord.state == 'filled'" },
              ]
            : [
                { id: "t_buy", kind: "call", title: "buy", tags: ["entry"], tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "5" } } }, as: "entry" },
                { id: "t_wait", kind: "wait", title: "wait", if: "size(bars.body) >= 2" },
                { id: "t_sell", kind: "call", title: "sell", tags: ["exit"], tool: "main.close", deadline: "1h", input: { spot: { assets: { cel: "pair" }, fraction: 1.0 } } },
              ]),
        ],
      },
    };
  };
  const deploy = async (t: any, assets = ["x:ok-ok", "x:USDC"]) => {
    const d = await h.call("POST", "/deployments", {
      command_id: cmd(),
      version_id: t.version_id,
      sector_id: sector.id,
      trade: { spot: { assets: assets, side: "buy", qty: QTY } },
      interval: "1s",
      file: JSON.stringify(strategyFor(assets, t.exit ?? "false", t.reads)),
    });
    expect(d.status).toBeLessThan(300);
    return (await h.call("POST", `/deployments/${d.body.id}/approve`, { values_hash: d.body.values_hash })).body;
  };
  const state = async (id: number) => (await h.call("GET", `/deployments/${id}`)).body.state as string;
  const journal = async () => (await h.call("GET", `/sectors/${sector.id}/journal`)).body as any[];
  const kills = async () => (await h.call("GET", `/sectors/${sector.id}/kills`)).body as any[];
  const started = async (id: number) => {
    const entries = await journal();
    return entries.filter((e) => e.type === "mission.started" && e.content.deployment_id === id);
  };
  const firstLive = async (id: number) => {
    await until(async () => (await started(id)).length > 0, "a mission");
    const m = (await started(id))[0].mission_id as number;
    await until(async () => (await h.call("GET", `/missions/${m}`)).body.state === "live", "live");
    return m;
  };
  const mission = async (id: number) => (await h.call("GET", `/missions/${id}`)).body.state as string;
  const close = async (m: number) => {
    await h.call("POST", `/missions/${m}/close`, { part: 1 });
    await until(async () => (await mission(m)) === "closed", "closed");
  };
  return { ...h, dir, threads, sector, orb, template, deploy, state, journal, kills, started, firstLive, mission, close, strategyFor };
}

const post = (w: Awaited<ReturnType<typeof world>>, id: number, what: string, body?: object) => w.call("POST", `/deployments/${id}/${what}`, body);

test("stopping a deployment host also stops its sandbox processes", async () => {
  const w = await world(undefined, {}, true);
  await until(async () => sandboxPids(w.dir).length > 0, "a sandbox to start");
  expect(await stopHost(w.proc)).toBe(true);
  expect(sandboxPids(w.dir)).toEqual([]);
}, 60_000);

test("a drain step that throws still stops every sandbox, records the stop as failed, and exits 1", async () => {
  const w = await world(() => {}, { FAIL_DRAIN: "1" });
  await until(async () => sandboxPids(w.dir).length > 0, "a sandbox to start");
  w.proc.kill("SIGTERM");
  expect(await w.proc.exited).toBe(1);
  expect(sandboxPids(w.dir)).toEqual([]);
  expect(existsSync(socketFolderPath(w.dir))).toBe(false);
  const db = new Database(join(w.dir, "agentix.db"), { readonly: true });
  const last = db.query("SELECT state, ended, reason FROM boots ORDER BY id DESC LIMIT 1").get() as { state: string; ended: string; reason: string };
  db.close();
  expect(last.state).toBe("down");
  expect(last.ended).toBe("failed");
  expect(last.reason).toContain("the drain fault the test asked for");
}, 60_000);

describe("pause and resume", () => {
  test("paused, nothing new opens and exits keep running; resuming opens again, and doesn't replay what it missed", async () => {
    const w = await world();
    const d = await w.deploy(await w.template("bars_held >= 2"), ["x:pushed-ok", "x:USDC"]);
    const m = await w.firstLive(d.id);
    expect((await post(w, d.id, "pause")).body.state).toBe("paused");
    const beforePause = (await w.started(d.id)).length;
    // Its exit still fires while paused.
    await until(async () => (await w.mission(m)) === "closed", "the exit to run");
    await Bun.sleep(2500);
    expect(await w.started(d.id)).toHaveLength(beforePause);
    // Paused, the composer asks for nothing: no entry is even tried, so nothing is refused either.
    expect((await w.journal()).filter((e) => e.type === "blocked")).toEqual([]);
    const resumedAt = Date.now();
    expect((await post(w, d.id, "resume")).body.state).toBe("deployed");
    await until(async () => (await w.started(d.id)).length > beforePause, "an entry after resuming");
    const missions = await w.started(d.id);
    expect(missions.at(-1).at).toBeGreaterThan(resumedAt - 3000);
  }, 40_000);

  test("twice is the same answer, and only what can move does", async () => {
    const w = await world();
    const d = await w.deploy(await w.template());
    expect((await post(w, d.id, "pause")).status).toBe(200);
    expect((await post(w, d.id, "pause")).body.state).toBe("paused");
    expect((await post(w, d.id, "resume")).status).toBe(200);
    expect((await post(w, d.id, "resume")).body.state).toBe("deployed");
    await post(w, d.id, "pause");
    expect((await post(w, d.id, "undeploy")).body.state).toBe("stopped");
    expect((await post(w, d.id, "resume")).status).toBe(409);
    expect((await post(w, d.id, "pause")).status).toBe(409);
    expect((await post(w, d.id, "undeploy")).body.state).toBe("stopped");
    const asked = await w.call("POST", "/deployments", { command_id: cmd(), version_id: (await w.template()).version_id, sector_id: w.sector.id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1s" });
    expect((await post(w, asked.body.id, "pause")).status).toBe(409);
    expect((await post(w, asked.body.id, "undeploy")).body.error).toContain("decline");
  }, 40_000);
});

describe("undeploy", () => {
  test("nothing open stops at once, on the record, leaving no kill and no issue", async () => {
    const w = await world();
    const d = await w.deploy(await w.template());
    await post(w, d.id, "pause");
    const r = await post(w, d.id, "undeploy");
    expect(r.body.state).toBe("stopped");
    expect(await w.kills()).toEqual([]);
    const entries = await w.journal();
    expect(entries.some((e) => e.type === "kill" && e.content.reason === "wound_down")).toBe(true);
    expect((await w.call("GET", `/sectors/${w.sector.id}/issues?state=open`)).body).toEqual([]);
  }, 40_000);

  test("with something open and no choice, it asks, naming what's open, and changes nothing", async () => {
    const w = await world();
    const d = await w.deploy(await w.template());
    const m = await w.firstLive(d.id);
    const r = await post(w, d.id, "undeploy");
    expect(r.status).toBe(409);
    expect(r.body.open_missions.map((o: any) => o.id)).toEqual([m]);
    expect(r.body.choices).toEqual([{ close: true }, { close: false }]);
    expect(await w.state(d.id)).toBe("deployed");
  }, 40_000);

  test("keep: nothing new opens, you can't lift it, and the last close stops it in the same commit", async () => {
    const w = await world();
    const d = await w.deploy(await w.template());
    const m = await w.firstLive(d.id);
    expect((await post(w, d.id, "undeploy", { close: false })).body.state).toBe("winding_down");
    const [kill] = await w.kills();
    expect([kill.reason, kill.level]).toEqual(["wound_down", "reduce"]);
    expect((await w.call("POST", `/sectors/${w.sector.id}/lift`, { id: kill.id })).status).toBe(409);
    expect((await post(w, d.id, "resume")).status).toBe(409);
    expect((await w.mission(m))).toBe("live");
    // You chose this, so nothing comes to you about it.
    await Bun.sleep(300);
    expect((await w.call("GET", `/sectors/${w.sector.id}/issues?state=open`)).body).toEqual([]);
    await w.close(m);
    expect(await w.state(d.id)).toBe("stopped");
    expect(await w.kills()).toEqual([]);
    await Bun.sleep(1500);
    expect(await w.started(d.id)).toHaveLength(1);
  }, 40_000);

  test("close: only this deployment's missions, through the door", async () => {
    const w = await world();
    const [a, b] = [await w.deploy(await w.template()), await w.deploy(await w.template(), ["x:ok-ok", "x:USDT"])];
    const [ma, mb] = [await w.firstLive(a.id), await w.firstLive(b.id)];
    await post(w, a.id, "undeploy", { close: true });
    await until(async () => (await w.state(a.id)) === "stopped", "it to stop");
    expect(await w.mission(ma)).toBe("closed");
    expect(await w.mission(mb)).toBe("live");
    expect(await w.state(b.id)).toBe("deployed");
    expect(await w.kills()).toEqual([]);
  }, 40_000);

  test("close, with a mission frozen: it waits for the freeze, then closes by itself", async () => {
    const w = await world();
    const d = await w.deploy(await w.template());
    const m = await w.firstLive(d.id);
    const frozen = (await w.call("POST", `/sectors/${w.sector.id}/kill`, { scope: { kind: "mission", id: m }, level: "freeze", why: "looking at it" })).body;
    await post(w, d.id, "undeploy", { close: true });
    await Bun.sleep(600);
    expect(await w.mission(m)).toBe("live");
    expect(await w.state(d.id)).toBe("winding_down");
    await w.call("POST", `/sectors/${w.sector.id}/lift`, { id: frozen.id });
    await until(async () => (await w.state(d.id)) === "stopped", "the sweep to close it");
  }, 40_000);

  test("a crash while winding down carries on: the kill stands, and the last close stops it", async () => {
    const w = await world(undefined, {}, true);
    const d = await w.deploy(await w.template());
    const m = await w.firstLive(d.id);
    await post(w, d.id, "undeploy", { close: false });
    w.proc.kill("SIGKILL");
    await w.proc.exited;
    const again = await boot(w.dir, w.threads);
    expect((await again.call("GET", `/deployments/${d.id}`)).body.state).toBe("winding_down");
    expect((await again.call("GET", `/sectors/${w.sector.id}/kills`)).body.map((k: any) => k.reason)).toContain("wound_down");
    await again.call("POST", `/missions/${m}/close`, { part: 1 });
    await until(async () => (await again.call("GET", `/deployments/${d.id}`)).body.state === "stopped", "it to stop");
  }, 60_000);
});

describe("a signal already on its way", () => {
  test("the door asks the state: only a deployed strategy may open", () => {
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c', 'S', 'paper', 'active', 1)");
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'o', 'n', 'o', 'connected', 1)");
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 't', 'h', 'T', 1)");
    db.run("INSERT INTO template_versions (id, template_id, hash, created_at) VALUES (1, 1, 'v', 1)");
    const add = (id: number, state: string) => db.run("INSERT INTO deployments (id, sector_id, version_id, command_id, command_hash, trade, interval, state, created_at) VALUES (?, 1, 1, ?, 'h', ?, '1s', ?, 1)", [id, `d${id}`, JSON.stringify({ spot: { assets: ["x:A", "x:B"], side: "buy", qty: { amount: "1", asset: "x:A", decimals: 0 }, type: "market" } }), state]);
    add(1, "deployed");
    add(2, "paused");
    add(3, "winding_down");
    expect(requireEntriesOpen(db, 1)).toBeNull();
    expect(requireEntriesOpen(db, 2)).toContain("paused");
    expect(requireEntriesOpen(db, 3)).toContain("winding_down");
  });
});

describe("the ten faults of 2026-11-07 (build plan 6.8c)", () => {
  test("fault 3: an orb that goes winds its deployment down on the record, with the wound_down kill", () => {
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c', 'S', 'paper', 'active', 1)");
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'o', 'n', 'o', 'connected', 1)");
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 't', 'h', 'T', 1)");
    db.run("INSERT INTO template_versions (id, template_id, hash, created_at) VALUES (1, 1, 'v', 1)");
    db.run("INSERT INTO deployments (id, sector_id, version_id, command_id, command_hash, trade, interval, state, created_at) VALUES (1, 1, 1, 'd1', 'h', ?, '1s', 'deployed', 1)", [JSON.stringify({ spot: { assets: ["x:A", "x:B"], side: "buy", qty: { amount: "1", asset: "x:A", decimals: 0 }, type: "market" } })]);
    db.run("INSERT INTO deployment_lanes (deployment_id, connection, orb_id, stopped_at) VALUES (1, 'trade', 1, 1)");
    stopDeployments(db, 1);
    expect((db.query("SELECT state FROM deployments WHERE id = 1").get() as { state: string }).state).toBe("stopped");
    // Like undeploying with nothing open: the kill is on the record, and lifted as it stops.
    const kills = (db.query("SELECT type, content FROM journal WHERE type IN ('kill', 'kill.lifted') ORDER BY seq").all() as { type: string; content: string }[]).map((e) => ({ type: e.type, ...JSON.parse(e.content) }));
    expect(kills.some((k) => k.type === "kill" && k.reason === "wound_down" && k.scope.kind === "strategy" && k.scope.id === 1)).toBe(true);
    expect(kills.some((k) => k.type === "kill.lifted")).toBe(true);
  });

  // Ends in 7.2a, which enters `fitting` when a value or a lane is left open.
  test.todo("fault 8: a deployment with a value left open enters fitting before it waits for approval (build plan 7.2a)");
});

describe("what a strategy reads", () => {
  const feed = (threads: string, name: string, more: object) => {
    mkdirSync(join(threads, name, "logic"), { recursive: true });
    writeFileSync(join(threads, name, "logic/worker.js"), `import { thread } from "agentix:thread";\nexport default thread({ serves: { items: () => ({ items: [] }) } });\n`);
    writeFileSync(join(threads, name, "agx.json"), JSON.stringify({ name, version: "1.0.0", author: "t", hosts: [], permissions: [], listens: [], capabilities: { simulated: true, data: { topics: [{ name: "news-eth", history_days: 0, body: { type: "object", properties: { score: { type: "number" } } } }] } }, ...more }));
  };
  // A data room names its thread (`data.<thread>.<topic>`, 10.1e): a strategy reads that thread, and another publishing
  // the same topic doesn't stand in for it. Revoking one winds down only the strategies that read it.
  test("revoking the thread it reads winds it down; one reading another thread carries on", async () => {
    const w = await world((t) => {
      feed(t, "news-a", {});
      feed(t, "news-b", {});
    });
    const a = await w.deploy(await w.template("false", "news-a"));
    const b = await w.deploy(await w.template("false", "news-b"), ["x:ok-ok", "x:USDT"]);
    const hash = async (name: string) => (await w.call("GET", "/threads")).body.find((t: any) => t.name === name).hash;
    await w.call("POST", `/threads/${await hash("news-a")}/revoke`);
    expect(await w.state(a.id)).toBe("stopped");
    expect(await w.state(b.id)).toBe("deployed");
    await w.call("POST", `/threads/${await hash("news-b")}/revoke`);
    expect(await w.state(b.id)).toBe("stopped");
  }, 40_000);

  test("an extension publishing what a running strategy reads can't be detached", async () => {
    const w = await world((t) => feed(t, "news-x", { requires: { network: "paper@^1" } }));
    const orb = (await w.call("POST", `/orbs/${w.orb.id}/threads`, { thread: "news-x" })).body;
    expect(orb.error).toBeUndefined();
    const d = await w.deploy(await w.template("false", "news-x"));
    const x = orb.threads.find((t: any) => t.name === "news-x");
    const r = await w.call("DELETE", `/orbs/${w.orb.id}/threads/${x.id}`);
    expect(r.status).toBe(409);
    expect(r.body.error).toContain("news-x");
    await post(w, d.id, "undeploy");
    expect((await w.call("DELETE", `/orbs/${w.orb.id}/threads/${x.id}`)).status).toBe(200);
  }, 40_000);
});

describe("6.9 M4: a deployment belongs to its sector", () => {
  // A two-connection strategy: each order block trades on its own connection.
  const strategyForTwo = (assets: string[]) => ({
    agentix: 2,
    name: "dep-test",
    directions: "Test deployment.",
    explore: { every: "1s" },
    uses: {
      venuea: { orb: "fault-dex" },
      venueb: { orb: "fault-dex" },
    },
    inputs: {
      pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: assets },
    },
    tree: {
      id: "t_root",
      kind: "line",
      title: "top",
      children: [
        { id: "t_buy_a", kind: "call", title: "buy A", tags: ["entry"], tool: "venuea.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "5" } } }, as: "entry_a" },
        { id: "t_buy_b", kind: "call", title: "buy B", tags: ["entry"], tool: "venueb.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "5" } } }, as: "entry_b" },
        { id: "t_stop_a", kind: "call", title: "stop A", tags: ["stop"], tool: "venuea.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "5" }, trigger_price: { cel: "0.01" } } }, as: "stop_a" },
        { id: "t_stop_b", kind: "call", title: "stop B", tags: ["stop"], tool: "venueb.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "5" }, trigger_price: { cel: "0.01" } } }, as: "stop_b" },
        { id: "t_done", kind: "wait", if: "stop_a.state == 'filled' && stop_b.state == 'filled'" },
      ],
    },
  });

  const secondOrb = async (w: any, name = "Second") => {
    const o = (await w.call("POST", "/orbs", { command_id: cmd(), sector_id: w.sector.id, name, network: "fault-net", extensions: ["fault-dex"] })).body;
    await until(async () => (await w.call("GET", `/orbs/${o.id}`)).body.state === "connected", "connected");
    return o;
  };

  test("a strategy deploys on two orbs, one lane each, and both trade", async () => {
    const w = await world();
    const orb2 = await secondOrb(w);
    const t = await w.template();
    const file = JSON.stringify(strategyForTwo(["x:ok-ok", "x:USDC"]));
    const d = await w.call("POST", "/deployments", {
      command_id: cmd(),
      version_id: t.version_id,
      sector_id: w.sector.id,
      lanes: { venuea: w.orb.id, venueb: orb2.id },
      trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } },
      interval: "1s",
      file,
    });
    expect(d.status).toBeLessThan(300);
    const view = (await w.call("GET", `/deployments/${d.body.id}`)).body;
    expect(view.lanes).toEqual({
      venuea: { orb_id: w.orb.id, source: "you" },
      venueb: { orb_id: orb2.id, source: "you" },
    });
    expect(view.orb_id).toBe(w.orb.id); // the first lane's orb, for readers not yet lane-aware (M5)
    const approved = await w.call("POST", `/deployments/${d.body.id}/approve`, { values_hash: d.body.values_hash });
    expect(approved.body.state).toBe("deployed");
    await w.firstLive(d.body.id);
    // The pre-M5 bridge routes every order through the first lane's orb; per-lane orb routing is M5's test.
    await until(async () => ((await w.journal()).filter((e) => e.type === "fill")).length >= 2, "two fills");
  }, 60_000);

  test("a lane nobody named is chosen when one orb fits, refused when two do, naming both", async () => {
    const w = await world();
    const t = await w.template();
    const file = JSON.stringify(w.strategyFor(["x:ok-ok", "x:USDC"], "false"));
    const base = { version_id: t.version_id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1s", file };
    const one = await w.call("POST", "/deployments", { command_id: cmd(), sector_id: w.sector.id, ...base });
    expect(one.status).toBeLessThan(300);
    expect(one.body.lanes).toEqual({ main: { orb_id: w.orb.id, source: "chosen" } });
    const orb2 = await secondOrb(w);
    const two = await w.call("POST", "/deployments", { command_id: cmd(), sector_id: w.sector.id, ...base });
    expect(two.status).toBe(400);
    expect(two.body.error).toContain("Main");
    expect(two.body.error).toContain("Second");
  }, 60_000);

  test("a lane on an orb lacking an order type is refused, naming the connection, the orb and the type", async () => {
    const w = await world();
    const lots = (await w.call("POST", "/orbs", { command_id: cmd(), sector_id: w.sector.id, name: "Lots", network: "fault-net", extensions: ["lots-dex"] })).body;
    await until(async () => (await w.call("GET", `/orbs/${lots.id}`)).body.state === "connected", "connected");
    const t = await w.template();
    const d = await w.call("POST", "/deployments", {
      command_id: cmd(),
      version_id: t.version_id,
      sector_id: w.sector.id,

      lanes: { main: lots.id },
      trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } },
      interval: "1s",
      file: JSON.stringify({ ...w.strategyFor(["x:ok-ok", "x:USDC"], "false"), uses: { main: { orb: "lots-dex" } } }),
    });
    expect(d.status).toBe(400);
    expect(d.body.error).toContain("main");
    expect(d.body.error).toContain("stop_loss");
    expect(d.body.error).toContain(String(lots.id));
  }, 60_000);

  test("moving a lane changes the values hash; a changed file changes it too; the old hash is refused", async () => {
    const w = await world();
    const orb2 = await secondOrb(w);
    const t = await w.template();
    const d = await w.call("POST", "/deployments", {
      command_id: cmd(),
      version_id: t.version_id,
      sector_id: w.sector.id,
      lanes: { main: w.orb.id },
      trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } },
      interval: "1s",
      file: JSON.stringify(w.strategyFor(["x:ok-ok", "x:USDC"], "false")),
    });
    expect(d.status).toBeLessThan(300);
    const shown = d.body.values_hash as string;
    const move = (what: string, arg: unknown) => {
      const db = new Database(join(w.dir, "agentix.db"));
      // The shared host writes this database in the background; wait for its lock rather than fail.
      db.exec("PRAGMA busy_timeout = 5000");
      try { db.run(what, [arg as never, d.body.id as never]); } finally { db.close(); }
    };
    move("UPDATE deployment_lanes SET orb_id = ? WHERE deployment_id = ? AND connection = 'main'", orb2.id);
    const afterMove = (await w.call("GET", `/deployments/${d.body.id}`)).body;
    expect(afterMove.values_hash).not.toBe(shown);
    expect((await w.call("POST", `/deployments/${d.body.id}/approve`, { values_hash: shown })).status).toBe(409);
    const other = w.strategyFor(["x:ok-ok", "x:USDC"], "false") as any;
    other.explore = { every: "5s" };
    move("UPDATE deployments SET file = ? WHERE id = ?", JSON.stringify(other));
    const afterFile = (await w.call("GET", `/deployments/${d.body.id}`)).body;
    expect(afterFile.values_hash).not.toBe(afterMove.values_hash);
    expect((await w.call("POST", `/deployments/${d.body.id}/approve`, { values_hash: afterMove.values_hash })).status).toBe(409);
  }, 60_000);
});

describe("6.9 M4-2: helper review #1 fixes", () => {
  test("F2: an unknown lanes key on the legacy path is refused, naming it (no file, lanes: { typo })", async () => {
    const w = await world();
    const t = await w.template();
    const d = await w.call("POST", "/deployments", {
      command_id: cmd(), version_id: t.version_id, sector_id: w.sector.id,
      lanes: { typo: w.orb.id },
      trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1s",
    });
    expect(d.status).toBe(400);
    expect(d.body.error).toContain("typo");
  }, 60_000);
  test("F4: an orb_id-only deploy still meets each trade lane (review finding F4)", async () => {
    const w = await world();
    const t = await w.template();
    // An orb in another sector: the shorthand may not file a lane on it without checking.
    const other = (await w.call("POST", "/sectors", { command_id: cmd(), name: "Other", mode: "paper" })).body;
    await installEverythingOver(w.call, other.id);
    const orb2 = (await w.call("POST", "/orbs", { command_id: cmd(), sector_id: other.id, name: "Foreign", network: "fault-net", extensions: ["fault-dex"] })).body;
    await until(async () => (await w.call("GET", `/orbs/${orb2.id}`)).body.state === "connected", "connected");
    const d = await w.call("POST", "/deployments", {
      command_id: cmd(), version_id: t.version_id, sector_id: w.sector.id, orb_id: orb2.id,
      file: JSON.stringify(w.strategyFor(["x:ok-ok", "x:USDC"], "false")),
      trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1s",
    });
    expect(d.status).toBe(400);
    expect(d.body.error).toContain("not in sector");
  }, 60_000);

  test("F3: a malformed strategy file is refused with 400, not a 500", async () => {
    const w = await world();
    const t = await w.template();
    const d = await w.call("POST", "/deployments", {
      command_id: cmd(), version_id: t.version_id, sector_id: w.sector.id,
      file: "{not-json",
    });
    expect(d.status).toBe(400);
    expect(d.body.error).toContain("not json");
  }, 60_000);

  test("idempotency: reposting the same command_id after the lane world changed returns the original deployment, not a 400", async () => {
    const w = await world();
    const file = JSON.stringify(w.strategyFor(["x:ok-ok", "x:USDC"], "false"));
    const body = { command_id: cmd(), version_id: (await w.template()).version_id, sector_id: w.sector.id, file, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1s" };
    const first = await w.call("POST", "/deployments", body);
    expect(first.status).toBe(201);
    const id = first.body.id;
    const orb2 = (await w.call("POST", "/orbs", { command_id: cmd(), sector_id: w.sector.id, name: "Second", network: "fault-net", extensions: ["fault-dex"] })).body;
    await until(async () => (await w.call("GET", `/orbs/${orb2.id}`)).body.state === "connected", "connected");
    const again = await w.call("POST", "/deployments", body);
    expect(again.status).toBe(200);
    expect(again.body.id).toBe(id);
  }, 60_000);
});

describe("GET /deployments", () => {
  test("lists deployments in the sector, same view as the single read", async () => {
    const w = await world(undefined, {}, true);
    const t = await w.template();
    const d = await w.deploy(t);
    expect(d.state).toBe("deployed");
    const list = (await w.call("GET", `/deployments?sector_id=${w.sector.id}`)).body as any[];
    expect(list).toHaveLength(1);
    expect(list[0].id).toBe(d.id);
    expect(list[0].state).toBe("deployed");
    expect(list[0].values_hash).toBe(d.values_hash);
    expect(list[0].orb_id).toBe(w.orb.id);
    // The host sends `sources` (each value's origin); it never sends a `from`.
    expect(list[0].sources).toEqual(d.sources);
    expect(list[0].sources).toMatchObject({ trade: { source: "you" }, interval: { source: "you" } }); // 6.9 adds lane:<conn> entries
    expect(list[0].from).toBeUndefined();
    const one = (await w.call("GET", `/deployments/${d.id}`)).body;
    expect(list[0]).toEqual(one);
    const other = (await w.call("GET", "/deployments?sector_id=999")).body;
    expect(other).toEqual([]);
    const all = (await w.call("GET", "/deployments")).body as any[];
    expect(all.map((e) => e.id)).toEqual([d.id]);
  }, 60_000);
});

describe("archiving one lane (6.9): an orb that goes stops only its own lane", () => {
  // A deployment with one lane on each orb, nothing stuck open anywhere.
  const laneWorld = () => {
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    db.run("INSERT INTO sectors (id, user_id, command_id, name, mode, state, created_at) VALUES (1, 1, 'c', 'S', 'paper', 'active', 1)");
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (1, 1, 'o1', 'n', 'One', 'connected', 1)");
    db.run("INSERT INTO orbs (id, sector_id, command_id, network, name, state, created_at) VALUES (2, 1, 'o2', 'n', 'Two', 'connected', 1)");
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 't', 'h', 'T', 1)");
    db.run("INSERT INTO template_versions (id, template_id, hash, created_at) VALUES (1, 1, 'v', 1)");
    const trade = JSON.stringify({ spot: { assets: ["x:A", "x:B"], side: "buy", qty: { amount: "1", asset: "x:A", decimals: 0 }, type: "market" } });
    db.run("INSERT INTO deployments (id, sector_id, version_id, command_id, command_hash, trade, interval, state, created_at) VALUES (1, 1, 1, 'd1', 'h', ?, '1s', 'deployed', 1)", [trade]);
    db.run("INSERT INTO deployment_lanes (deployment_id, connection, orb_id) VALUES (1, 'venuea', 1)");
    db.run("INSERT INTO deployment_lanes (deployment_id, connection, orb_id) VALUES (1, 'venueb', 2)");
    return db;
  };
  const stateOf = (db: Database, id: number) => (db.query("SELECT state FROM deployments WHERE id = ?").get(id) as { state: string }).state;

  test("archiving orb 2 with nothing open stops only orb 2's lane and leaves the strategy running on orb 1", () => {
    const db = laneWorld();
    archiveOrb(db, 2);
    expect((db.query("SELECT state FROM orbs WHERE id = 2").get() as { state: string }).state).toBe("archived");
    // Orb 2's lane is stopped; orb 1's is not, and the strategy keeps running.
    expect(activeLanesOf(db, 1)).toEqual([{ deployment_id: 1, connection: "venuea", orb_id: 1, stopped_at: null }]);
    expect(stateOf(db, 1)).toBe("deployed");
  });

  test("archiving the last lane winds the deployment down", () => {
    const db = laneWorld();
    archiveOrb(db, 1);
    expect(activeLanesOf(db, 1).map((l) => l.connection)).toEqual(["venueb"]);
    expect(stateOf(db, 1)).toBe("deployed");
    archiveOrb(db, 2);
    expect(activeLanesOf(db, 1)).toEqual([]);
    expect(stateOf(db, 1)).toBe("stopped");
  });

  test("archiving orb 2 while a mission holds a position on orb 2 is refused", () => {
    // The mission's home is orb 1, but it holds on orb 2: the archive must see that.
    const db = laneWorld();
    db.run("INSERT INTO missions (id, sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 1, 1, 'user', 'live', 'm-1', 'h', 1)");
    postLegs(db, { sectorId: 1, orbId: 2, seq: 1, entry: "fill:m1:1", legs: fillLegs({ missionId: 1, opens: true, qty: { amount: "1", asset: "erc20:eth", decimals: 18 }, moved: [{ amount: "1", asset: "erc20:eth", decimals: 18 }] }) });
    let status = 0;
    try {
      archiveOrb(db, 2);
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      status = error.status;
    }
    expect(status).toBe(409);
  });
});

describe("F3-R2: a file deployment over HTTP with values and no legacy trade/interval", () => {
  test("POST /deployments with a strategy file and values persists them as fitted, source you", async () => {
    const w = await world();
    const t = await w.template();
    // The fixture's strategy with its two literal CELs turned into open values.
    const base: any = {
      agentix: 2,
      name: "dep-open",
      directions: "Test deployment with deploy inputs.",
      uses: { main: { orb: "fault-dex" } },
      inputs: {
        pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["x:ok-ok", "x:USDC"] },
        qty: { schema: { type: "number", exclusiveMinimum: 0 }, by: "deploy" },
        trigger: { schema: { type: "number", exclusiveMinimum: 0 }, by: "deploy" },
      },
      tree: {
        id: "t_root",
        kind: "line",
        title: "top",
        children: [
          { id: "t_buy", kind: "call", title: "buy", tags: ["entry"], tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "qty" } } }, as: "entry" },
          { id: "t_stop", kind: "call", title: "stop", tags: ["stop"], tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "qty" }, trigger_price: { cel: "trigger" } } }, as: "stop_ord" },
          { id: "t_done", kind: "wait", if: "stop_ord.state == 'filled'" },
        ],
      },
    };
    const r = await w.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, orb_id: w.orb.id, file: JSON.stringify(base), values: { qty: 7, trigger: 99 } });
    expect(r.status).toBe(201);
    expect(r.body.state).toBe("awaiting_approval");
    expect(r.body.trade).toBeNull();
    expect(r.body.interval).toBeNull();
    const fitted = JSON.parse(r.body.fitted as string);
    expect(fitted.values).toEqual({ qty: 7, trigger: 99 });
    expect(r.body.sources.qty).toEqual({ source: "you" });
    expect(r.body.sources.trigger).toEqual({ source: "you" });
  }, 60_000);
});





test("stopping a host with a full roster stops every composer and leaves no socket folder", async () => {
  // Exact and host-scoped: the owners' socket paths come from this host's own `composer.started`
  // events, so no other host running on the same machine can disturb the assertions.
  const { existsSync } = await import("node:fs");
  const { startTestHost } = await import("../fixtures/test-host.js");
  const h = await startTestHost({ bundles: ["shipped", "fault-threads"] });
  dedicated.push(h);
  const socketsOf = (dep: number) => {
    const hits = h.events.filter((e: any) => e.event === "composer.started" && e.deployment === dep);
    const raw = hits[0] ? (hits[0] as any).sockets : null;
    if (raw != null && (typeof raw !== "string" || !raw.includes("agx-c-"))) return null;
    return raw != null ? String(raw) : null;
  };
  const stoppedEvent = (dep: number) => h.events.some((e: any) => e.event === "composer.stopped" && e.deployment === dep);
  const finish = async () => {
    try {
      await h.stop();
    } finally {
      // No orphans even when an assertion above throws.
      if (h.proc.exitCode === null) h.proc.kill("SIGTERM");
    }
  };
  const sector = (await h.call("POST", "/sectors", { command_id: uniqueCmd("dep"), name: "Desk", mode: "paper" })).body;
  await installEverythingOver(h.call, sector.id);
  const orb = (await h.call("POST", "/orbs", { command_id: uniqueCmd("dep"), sector_id: sector.id, name: "Main", network: "fault-net", extensions: ["fault-dex"] })).body;
  await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", "connected");
  // A template is its file (10.1e): the strategy below, saved as its own template each time.
  const template = async () => (await saveTemplate(h, strategy)).body;
  const strategy = {
    agentix: 2,
    name: "dep",
    directions: "d",
    explore: { every: "1s" },
    uses: { main: { orb: "fault-dex" } },
    inputs: {
      pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["x:ok-ok", "x:USDC"] },
    },
    tree: {
      id: "t_root",
      kind: "line",
      title: "t",
      children: [
        { id: "t_buy", kind: "call", title: "buy", tags: ["entry"], tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "5" } } }, as: "entry" },
        { id: "t_stop", kind: "call", title: "stop", tags: ["stop"], tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "5" }, trigger_price: { cel: "0.01" } } }, as: "stop_ord" },
        { id: "t_done", kind: "wait", if: "stop_ord.state == 'filled'" },
      ],
    },
  };
  const deploys: number[] = [];
  for (let i = 0; i < 8; i++) {
    const t = await template();
    const dr = (await h.call("POST", "/deployments", {
      command_id: uniqueCmd("dep"),
      version_id: t.version_id,
      sector_id: sector.id,
      trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "5", asset: "x:USDC", decimals: 6 } } },
      interval: "1s",
      file: JSON.stringify(strategy),
    })).body;
    const d = (await h.call("POST", `/deployments/${dr.id}/approve`, { values_hash: dr.values_hash })).body;
    expect(d.state).toBe("deployed");
    deploys.push(d.id);
  }
  // Run a full roster first; the manager starts one composer per deployed deployment.
  // (Event-driven: a fixed sleep flakes of the manager's tick under load.)
  await until(async () => deploys.every((d) => socketsOf(d) !== null), "every deployment started", 30_000);
  for (const dep of deploys) expect(existsSync(socketsOf(dep)!)).toBe(true);
  // Some wind down next: their composers stop via the manager's sync (parallel, settled), and
  // their socket folders must go with them while the host is still running.
  const dead = deploys.slice(0, 2);
  expect((await h.call("POST", `/deployments/${dead[0]}/undeploy`, { close: true })).status).toBe(200);
  expect((await h.call("POST", `/deployments/${dead[1]}/undeploy`, { close: true })).status).toBe(200);
  await until(async () => dead.every((d) => !existsSync(socketsOf(d)!)), "the undeployed composers' folders are gone", 30_000);
  for (const dep of dead) expect(stoppedEvent(dep)).toBe(true);
  // A full roster is the precondition; without it this test proves nothing.
  const alive = deploys.filter((d) => !dead.includes(d));
  expect(alive.length).toBeGreaterThanOrEqual(6);
  for (const dep of alive) expect(existsSync(socketsOf(dep)!)).toBe(true);
  // `stop()` is the fixture's graceful stop: it throws on a host that does not exit 0, or on any
  // surviving workerd, so a clean return inside this expectation means both.
  await finish();
  for (const dep of deploys) expect(existsSync(socketsOf(dep)!)).toBe(false);
}, 90_000);
