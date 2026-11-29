// What permuting flows 01–05 found. Each test failed on the code as it stood, and each names the
// rule it proves. docs/reference/laws/permutations.mdx has the tables they came from.
import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
setDefaultTimeout(30_000);
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTrade } from "../fixtures/start-trade";
import { assertHealthy, startTestHost, stopDedicated, uniqueCmd, type TestHost } from "../fixtures/test-host";
import { threadsBundle } from "../fixtures/threads-bundle";
import { waitUntil } from "../fixtures/wait";
import { saveTemplate, strategy, withQty } from "../fixtures/template";
import { installEverythingOver } from "../fixtures/install";

let shared: TestHost | null = null;
const dedicated: TestHost[] = [];
const sharedDeployments: number[] = [];
beforeAll(async () => {
  shared = await startTestHost({ bundles: ["shipped", "fault-threads"] });
}, 30_000);
afterEach(async () => {
  // Undeploy strategies left running on the shared host so their `explore: { every: "1s" }` schedules
  // don't accumulate live missions across later tests (composer/missions.mdx rules 3 and 9).
  for (const id of sharedDeployments.splice(0)) {
    if (shared) await shared.call("POST", `/deployments/${id}/undeploy`, { close: true }).catch(() => {});
  }
  await stopDedicated(dedicated);
  assertHealthy(shared);
}, 30_000);
afterAll(async () => {
  await shared?.stop();
}, 30_000);

const cmd = () => uniqueCmd("find");
const QTY = { amount: "5", asset: "paper:eth", decimals: 0 };

type Host = { proc: TestHost["proc"]; call: TestHost["call"]; kill: () => Promise<void> };
const wrap = (h: TestHost): Host => ({ proc: h.proc, call: h.call, kill: () => h.killHard() });

async function host(dir: string, threads: string, env: Record<string, string> = {}): Promise<Host> {
  const h = await startTestHost({ dir, threadsDir: threads, env });
  dedicated.push(h);
  return wrap(h);
}

async function until(check: () => Promise<boolean>, ms = 10_000, what = "") {
  await waitUntil(check, what || "condition", { timeoutMs: ms, intervalMs: 20 });
}

async function setup(env: Record<string, string> = {}, network = "fault-net", extensions = ["fault-dex"], isolate = false) {
  let th: TestHost;
  if (!isolate && Object.keys(env).length === 0) {
    shared ??= await startTestHost({ bundles: ["shipped", "fault-threads"] });
    th = shared;
  } else {
    const dir = mkdtempSync(join(tmpdir(), "agentix-f-"));
    const threads = threadsBundle(["shipped", "fault-threads"]);
    th = await startTestHost({ dir, threadsDir: threads, env });
    dedicated.push(th);
  }
  const h = wrap(th);
  const { sector, orb } = await desk(h, network, extensions);
  return { dir: th.dir, threads: th.threadsDir, h, sector, orb };
}
async function desk(h: Host, network = "fault-net", extensions = ["fault-dex"]) {
  const sector = (await h.call("POST", "/sectors", { command_id: cmd(), name: "Desk", mode: "paper" })).body;
  await installEverythingOver(h.call, sector.id);
  const orb = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", network, extensions })).body;
  await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", 10_000, "connected");
  return { sector, orb };
}

/** Writes a journal row by hand, as the host would have just before it died. */
function inject(dir: string, sectorId: number, type: string, content: unknown) {
  const db = new Database(join(dir, "agentix.db"));
  const seq = (db.query("SELECT COALESCE(MAX(seq), 0) + 1 AS s FROM journal WHERE sector_id = ?").get(sectorId) as { s: number }).s;
  db.query("INSERT INTO journal (sector_id, seq, type, at, visible_at, by_kind, content) VALUES (?, ?, ?, 1, 1, 'host', ?)").run(sectorId, seq, type, JSON.stringify(content));
  db.close();
}

const ALWAYS = "true";
const NEVER = "false";
const CRASH = "1 / 0 > 0";
// A template is its file (10.1e). The studio's always-in, always-out run is the shared native file, sized as QTY;
// every other template is the deployment's own file with `probe` as its gate.
const template = (h: Host, probe: string, exit = NEVER) =>
  saveTemplate(h, probe === ALWAYS && exit === ALWAYS ? withQty(strategy("studio-always-always"), 5) : strategyFor(["x:ok-ok", "x:USDC"], probe));
const strategyFor = (assets: string[], pass = "true") => ({
  agentix: 1,
  name: "findings-test",
  directions: "Test deployment.",
  explore: { every: "1s" },
  connections: {
    venue: { trade: "fault-dex", mode: "spot", assets },
  },
  tree: {
    id: "t_root",
    type: "line",
    title: "top",
    children: [
      ...(pass === "true" ? [] : [{ id: "t_gate", type: "logic", title: "gate", pass }]),
      { id: "t_buy", type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "5" } }, ask: { deadline: "1h", catch: "up" } },
      { id: "t_stop", type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "5" }, trigger_price: { cel: "0.01" } }, ask: { deadline: "1h", catch: "up" } },
    ],
  },
});
// A deployment waits for you, so these approve exactly what they were shown.
const deploy = async (h: Host, version_id: number, orb: any, assets = ["x:ok-ok", "x:USDC"], pass = "true") => {
  const d = await h.call("POST", "/deployments", {
    command_id: cmd(),
    version_id,
    sector_id: orb.sector_id,
    trade: { spot: { assets: assets, side: "buy", qty: QTY } },
    interval: "1s",
    file: JSON.stringify(strategyFor(assets, pass)),
  });
  if (d.status >= 300) return d;
  const approved = await h.call("POST", `/deployments/${d.body.id}/approve`, { values_hash: d.body.values_hash });
  if (shared && h.proc === shared.proc && approved.status < 300) sharedDeployments.push(d.body.id);
  return approved;
};
const journal = async (h: Host, sector: any) => (await h.call("GET", `/sectors/${sector.id}/journal`)).body as any[];
const start = (h: Host, orb: any, assets: readonly string[], qty = QTY) => startTrade(h, orb, { spot: { assets, side: "buy", qty } });
const kills = async (h: Host, sector: any) => (await h.call("GET", `/sectors/${sector.id}/kills`)).body as any[];

describe("a promise the host made survives a crash", () => {
  test("a flatten whose closes never went out still closes everything at the next boot", async () => {
    const { h, dir, threads, sector, orb } = await setup({}, "fault-net", ["fault-dex"], true);
    const m = (await start(h, orb, ["x:ok-ok", "x:USDC"])).body;
    expect(m.state).toBe("live");
    await h.kill();
    // The kill committed, and the host died before sending a single close.
    inject(dir, sector.id, "kill", { id: `pressed:sector-${sector.id}:x`, reason: "pressed", scope: { kind: "sector", id: sector.id }, level: "flatten", why: "you pressed it" });
    const b = await host(dir, threads);
    await until(async () => (await b.call("GET", `/missions/${m.id}`)).body.state === "closed", 8000, "the close");
  }, 30_000);

  test("a flatten over a frozen orb waits, and goes ahead once the freeze lifts", async () => {
    const { h, dir, threads, sector, orb } = await setup({}, "fault-net", ["fault-dex"], true);
    const m = (await start(h, orb, ["x:ok-ok", "x:USDC"])).body;
    await h.kill();
    inject(dir, sector.id, "kill", { id: `unresolved_at_boot:orb-${orb.id}`, reason: "unresolved_at_boot", scope: { kind: "orb", id: orb.id }, level: "freeze", why: "its thread couldn't answer" });
    inject(dir, sector.id, "kill", { id: `pressed:orb-${orb.id}:x`, reason: "pressed", scope: { kind: "orb", id: orb.id }, level: "flatten", why: "you pressed it" });
    const b = await host(dir, threads);
    await until(async () => (await b.call("GET", `/missions/${m.id}`)).body.state === "closed", 8000, "the close");
  }, 30_000);
});

describe("one bad unit reaches only its own scope", () => {
  test("a threshold that fails its checks is refused when you set it", async () => {
    const { h, sector } = await setup();
    const code = "close(0) > 1"; // a threshold sees the sector's facts, and no bars
    const r = await h.call("PUT", `/sectors/${sector.id}/policy`, { thresholds: [{ id: "linked", code, effect: "reduce" }] });
    expect(r.status).toBe(400);
  });

  test("a threshold that can't even be stored kills new risk in its own sector, and the composer goes on everywhere else", async () => {
    const { h, dir, sector, orb } = await setup();
    const other = await desk(h);
    const t = (await template(h, ALWAYS)).body;
    await deploy(h, t.version_id, other.orb);
    // As if it got in before the check existed.
    const db = new Database(join(dir, "agentix.db"));
    db.exec("PRAGMA busy_timeout = 5000");
    db.run("PRAGMA busy_timeout = 5000"); // the host is writing too
    db.query("UPDATE sectors SET policy = ? WHERE id = ?").run(JSON.stringify({ thresholds: [{ id: "linked", code: "export const evaluate = () => eval('false');", effect: "reduce" }] }), sector.id);
    db.close();
    await until(async () => (await kills(h, sector)).some((x) => x.reason === "threshold_reduce" && x.why.includes("linked")), 8000, "a named kill");
    await until(async () => (await journal(h, other.sector)).some((e) => e.type === "mission.started"), 8000, "other sector mission");
    void orb;
  }, 30_000);

  test("a report the journal can't hold leaves the action unknown, not stuck, and the host still boots", async () => {
    const { h, dir, threads, orb } = await setup({}, "fault-net", ["fault-dex"], true);
    const r = await start(h, orb, ["x:bad_fee-ok", "x:USDC"]);
    expect(r.status).toBe(201);
    expect(r.body.actions[0].state).toBe("unknown");
    await h.kill();
    const b = await host(dir, threads); // throws if boot fails
    expect((await b.call("GET", `/missions/${r.body.id}`)).status).toBe(200);
  }, 30_000);

  test("a price that isn't a number is not a fill", async () => {
    const { h, sector, orb } = await setup();
    const r = await start(h, orb, ["x:bad_price-ok", "x:USDC"]);
    expect(r.body.actions[0].state).toBe("unknown");
    expect((await journal(h, sector)).some((e) => e.type === "fill")).toBe(false);
  });

  test("a venue whose market data hangs doesn't block another sector's composer deployment", async () => {
    const { h, orb } = await setup();
    const other = await desk(h);
    const t = (await template(h, ALWAYS)).body;
    await deploy(h, t.version_id, orb, ["x:hang-ok", "x:USDC"]);
    await deploy(h, t.version_id, other.orb, ["x:ok-ok", "x:USDC"]);
    await until(async () => (await journal(h, other.sector)).some((e) => e.type === "mission.live"), 10_000, "other sector live");
  }, 30_000);
});

// Note: "a signal still being checked when you stop the host doesn't open a mission" was removed in 6.8c:
// it tested the deleted `reflex.entry.checking` failpoint and `no_go` journal entry from the live reflex engine.
// Host draining admitting nothing new is proved by `host.test.ts` and `trading.closeDoor()`.

describe("an archived orb runs nothing", () => {
  test("its deployment stops, and no worker starts for it again", async () => {
    const { h, sector, orb } = await setup();
    const t = (await template(h, NEVER)).body;
    const dep = (await deploy(h, t.version_id, orb)).body;
    await until(async () => (await h.call("GET", "/sandboxes")).body.some((s: any) => s.orb_id === orb.id && s.thread === "fault-dex"), 8000, "a venue worker");
    expect((await h.call("POST", `/orbs/${orb.id}/archive`)).status).toBe(200);
    await Bun.sleep(1000);
    expect((await h.call("GET", "/sandboxes")).body.filter((s: any) => s.orb_id === orb.id)).toEqual([]);
    void sector;
    void dep;
  }, 30_000);
});

describe("nothing is removed from under what depends on it", () => {
  test("the thread a running deployment trades through can't be detached", async () => {
    const { h, orb } = await setup();
    const t = (await template(h, NEVER)).body;
    await deploy(h, t.version_id, orb);
    const dex = orb.threads.find((x: any) => x.name === "fault-dex");
    expect((await h.call("DELETE", `/orbs/${orb.id}/threads/${dex.id}`)).status).toBe(409);
  });

  test("a report of less filled than the record holds is a mismatch, not ignored", async () => {
    const { h, sector, orb } = await setup();
    const m = (await start(h, orb, ["x:shrink-ok", "x:USDC"])).body;
    await until(async () => (await journal(h, sector)).some((e) => e.type === "fill.not_applied"), 8000, "the mismatch");
    const said = (await journal(h, sector)).find((e) => e.type === "fill.not_applied").content.reason;
    expect(said).toContain("the record holds");
    expect((await h.call("GET", `/missions/${m.id}`)).body.position).toBe("5000000000000000000"); // 5, in the instrument's 18 decimals (composer.order)
  }, 15_000);
});

describe("every kill can end", () => {
  test("an unanswering kill from before a crash is gone at boot, since its worker is gone", async () => {
    const { h, dir, threads, sector, orb } = await setup({}, "fault-net", ["fault-dex"], true);
    await h.kill();
    inject(dir, sector.id, "kill", { id: `unanswering:orb-${orb.id}:fault-dex`, reason: "unanswering", scope: { kind: "orb", id: orb.id }, level: "reduce", why: "fault-dex isn't answering" });
    const b = await host(dir, threads);
    expect(await kills(b, sector)).toEqual([]);
    expect((await start(b, orb, ["x:ok-ok", "x:USDC"])).status).toBe(201);
  }, 30_000);

  test("an unexplained balance can't be lifted by hand, only accepted", async () => {
    const { h, dir, sector, orb } = await setup({}, "drift-net", ["fault-dex"]);
    await until(async () => (await journal(h, sector)).some((e) => e.type === "reconcile.baseline"), 8000, "a baseline");
    const db = new Database(join(dir, "agentix.db"));
    db.exec("PRAGMA busy_timeout = 5000");
    db.query("INSERT INTO thread_storage (thread, orb_id, data, updated_at, version) VALUES ('drift-net', ?, '{\"drift\":\"-500\"}', 1, 1)").run(orb.id);
    db.close();
    await until(async () => (await kills(h, sector)).some((x) => x.reason === "unexplained_money"), 8000, "the kill");
    const lift = await h.call("POST", `/sectors/${sector.id}/lift`, { id: `unexplained_money:orb-${orb.id}` });
    expect(lift.status).toBe(409);
  }, 30_000);
});

describe("a verdict reads one moment", () => {
  test("trades that start and finish during a slow balance read never look unexplained", async () => {
    const { h, dir, sector, orb } = await setup({}, "drift-net", ["fault-dex"]);
    await until(async () => (await journal(h, sector)).some((e) => e.type === "reconcile.baseline"), 8000, "a baseline");
    const db = new Database(join(dir, "agentix.db"));
    db.exec("PRAGMA busy_timeout = 5000");
    // Reads take a second and follow each other closely, so almost every trade lands inside one.
    // Only entries: an entry and its close in the same read would cancel out and hide it.
    db.query("INSERT INTO thread_storage (thread, orb_id, data, updated_at, version) VALUES ('drift-net', ?, '{\"delay\":1000}', 1, 1)").run(orb.id);
    db.close();
    for (let i = 0; i < 3; i++) {
      expect((await start(h, orb, [`x:ok-ok${i}`, "x:USDC"])).status).toBe(201);
      await Bun.sleep(500);
    }
    await Bun.sleep(2500);
    expect((await journal(h, sector)).filter((e) => e.type === "reconcile.unexplained")).toEqual([]);
  }, 40_000);
});

describe("a policy limit is in one unit, USD, so every position counts toward it", () => {
  // fault-dex prices every asset at $1, so a unit is a dollar here. An entry is measured 1% high.
  const USD = (dollars: number) => ({ asset: "fiat:usd", amount: String(Math.round(dollars * 100) * 1_000_000) });
  test("a position in another asset counts toward the limit too, at its price", async () => {
    const { h, orb } = await setup();
    // Opened before there was a limit.
    expect((await start(h, orb, ["x:ok-btc", "x:USDC"], { amount: "8", asset: "paper:btc", decimals: 0 })).status).toBe(201);
    await h.call("PUT", `/orbs/${orb.id}/policy`, { max_position: USD(13.5) });
    expect((await start(h, orb, ["x:ok-b", "x:USDC"], { amount: "5", asset: "paper:eth", decimals: 0 })).status).toBe(201);
    // The door refuses the entry that would pass the limit: journaled on its mission, which keeps exploring (composer/missions.1).
    const over = (await start(h, orb, ["x:ok-c", "x:USDC"], { amount: "6", asset: "paper:eth", decimals: 0 })).body;
    expect(over.state).toBe("exploring");
    expect(((await h.call("GET", `/sectors/${over.sector_id}/journal`)).body as any[]).some((e) => e.type === "refused" && e.mission_id === over.id && String(e.content?.reason ?? "").includes("limit"))).toBe(true);
  });

  test("a limit in a coin is refused when it is set, so no trade is ever measured against one", async () => {
    const { h, orb } = await setup();
    const r = await h.call("PUT", `/orbs/${orb.id}/policy`, { max_per_trade: { asset: "paper:usdc", amount: "100000000" } });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("fiat:usd");
  });
});

describe("a dedupe key holds every coordinate of what it dedupes", () => {
  test("the same broken logic block in two sectors is on both their records", async () => {
    const { h, sector, orb } = await setup();
    const other = await desk(h);
    const t = (await template(h, CRASH)).body;
    await deploy(h, t.version_id, orb, ["x:ok-ok", "x:USDC"], CRASH);
    await deploy(h, t.version_id, other.orb, ["x:ok-ok", "x:USDC"], CRASH);
    await until(
      async () =>
        (await journal(h, sector)).some((e) => e.type === "block.cant_say") &&
        (await journal(h, other.sector)).some((e) => e.type === "block.cant_say"),
      10_000,
      "block.cant_say in both sectors"
    );
  }, 30_000);
});

describe("the studio", () => {
  const T0 = Date.UTC(2026, 5, 1);
  test("its workers end when it does", async () => {
    const { h } = await setup({ BLOCK_IDLE_MS: "300" });
    const t = (await template(h, ALWAYS, ALWAYS)).body;
    const run = (await h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "fault-dex", trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1m", from: T0, to: T0 + 20 * 60_000 })).body;
    await until(async () => (await h.call("GET", `/tests/${run.id}`)).body.state === "done", 20_000, "done");
    await until(async () => !(await h.call("GET", "/sandboxes")).body.some((s: any) => s.orb_id === 0), 5000, "no workers for no orb");
  }, 30_000);

  test("a fill is stamped at the open it filled at", async () => {
    const { h } = await setup();
    const t = (await template(h, ALWAYS, ALWAYS)).body;
    const run = (await h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "fault-dex", trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1m", from: T0, to: T0 + 10 * 60_000 })).body;
    await until(async () => (await h.call("GET", `/tests/${run.id}`)).body.state === "done", 20_000, "done");
    const r = (await h.call("GET", `/tests/${run.id}`)).body.report;
    // An entry decided when the window's first bar closes fills at the next bar's open, a minute in, and the fill
    // says so itself (ReplayReport: each fill carries its at and basis). fault-dex serves 1m, not 1s (Q1).
    expect([r.fills[0].at, r.fills[0].basis]).toEqual([T0 + 60_000, "open"]);
  }, 30_000);

  test("a test can't run over bars that haven't closed", async () => {
    const { h } = await setup();
    const t = (await template(h, ALWAYS, ALWAYS)).body;
    const r = await h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "fault-dex", trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1m", from: Date.now() - 10 * 60_000, to: Date.now() + 60_000 });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("in the future");
  });
});
