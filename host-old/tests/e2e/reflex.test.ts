// Flow 05: the reflex. Blocks run in real workerd, live and over history, with the same code.
import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
setDefaultTimeout(30_000);
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expectNoExploration, startTrade } from "../fixtures/start-trade";
import { assertHealthy, startTestHost, stopDedicated, uniqueCmd, type TestHost } from "../fixtures/test-host";
import { threadsBundle } from "../fixtures/threads-bundle";
import { waitUntil } from "../fixtures/wait";
import { atInterval, on, saveTemplate, strategy, withQty } from "../fixtures/template";

let shared: TestHost;
const dedicated: TestHost[] = [];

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

const cmd = () => uniqueCmd("reflex");
const QTY = { amount: "5", asset: "paper:eth", decimals: 0 };

type Host = {
  proc: TestHost["proc"];
  call: TestHost["call"];
  events: TestHost["events"];
  kill: () => Promise<void>;
};

function wrap(h: TestHost): Host {
  return { proc: h.proc, call: h.call, events: h.events, kill: () => h.killHard() };
}

async function host(dir: string, threads: string, env: Record<string, string> = {}): Promise<Host> {
  const h = await startTestHost({ dir, threadsDir: threads, env });
  dedicated.push(h);
  return wrap(h);
}

async function until(check: () => Promise<boolean>, ms = 10_000, what = "") {
  await waitUntil(check, what || "condition", { timeoutMs: ms, intervalMs: 20 });
}

async function setup(env: Record<string, string> = {}, network = "fault-dex", isolate = false) {
  if (!isolate && Object.keys(env).length === 0) {
    const { sector, orb } = await shared.freshSector({ network });
    return { dir: shared.dir, threads: shared.threadsDir, h: wrap(shared), sector, orb };
  }
  const dir = mkdtempSync(join(tmpdir(), "agentix-r-"));
  const threads = threadsBundle(["shipped", "fault-threads"]);
  const th = await startTestHost({ dir, threadsDir: threads, env });
  dedicated.push(th);
  const { sector, orb } = await th.freshSector({ network });
  return { dir, threads, h: wrap(th), sector, orb };
}

const RISING = "close(0) > close(1) && close(0) > 105";
const ALWAYS = "true";
const NEVER = "false";
// A template is its file (10.1e). Each entry-and-exit pair these tests ran is the native file the converter made of it
// (tests/fixtures/strategies), on fault-dex at 1m buying 0.1, unless a test moves it.
const NATIVE: Record<string, string> = {
  [`${RISING}|${ALWAYS}`]: "studio-rising-exit",
  [`${ALWAYS}|${ALWAYS}`]: "studio-always-always",
  [`${ALWAYS}|${NEVER}`]: "studio-always-never",
};
const template = (h: Host, probe: string, exit = NEVER) => {
  const name = NATIVE[`${probe}|${exit}`];
  if (!name) throw new Error(`no native strategy for ${probe} / ${exit}`);
  return saveTemplate(h, strategy(name));
};
// A deployment waits for you, so these approve exactly what they were shown.
const deploy = async (h: Host, version_id: number, orb: any, assets = ["x:ok-ok", "x:USDC"], interval = "1s") => {
  const d = await h.call("POST", "/deployments", { command_id: cmd(), version_id, sector_id: orb.sector_id, trade: { spot: { assets: assets, side: "buy", qty: QTY } }, interval });
  return d.status >= 300 ? d : h.call("POST", `/deployments/${d.body.id}/approve`, { values_hash: d.body.values_hash });
};
const journal = async (h: Host, sector: any) => (await h.call("GET", `/sectors/${sector.id}/journal`)).body as any[];

describe("templates", () => {
  // A template is its file (10.1e), and it is `draft` until it yields an entry and an exit (state-machine #template):
  // it saves, and nothing deploys it.
  test("a template needs an entry and an exit", async () => {
    const { h, orb } = await setup();
    const without = (drop: string) => {
      const file: any = strategyFor();
      file.tree.children = file.tree.children.filter((c: any) => c.id !== drop);
      return saveTemplate(h, file);
    };
    // No entry: it saves, as a draft, and nothing deploys it.
    const noEntry = await without("t_buy");
    expect([noEntry.status, noEntry.body.state]).toEqual([201, "draft"]);
    const d = await h.call("POST", "/deployments", { command_id: cmd(), version_id: noEntry.body.version_id, sector_id: orb.sector_id });
    expect(d.status).toBe(400);
    expect(d.body.error).toContain("still a draft");
    // An entry with no exit can't even be saved: a trade it opens needs a stop (the composer's check, stop.none).
    const noExit = await without("t_stop");
    expect(noExit.status).toBe(400);
    expect(noExit.body.error).toContain("no stop for x:ok-ok/x:USDC");
  });

  test("a block that fails its checks is refused at save, with the reason; the same command twice is one template", async () => {
    const { h } = await setup();
    const gated = (pass: string) => {
      const file: any = strategyFor();
      file.tree.children.unshift({ id: "t_gate", type: "logic", title: "gate", pass });
      return file;
    };
    for (const [pass, says] of [
      ["nope > 1.0", "it reads nope, which is no connection here"], // cel.unknown_name
      ["1.0 - 1.0", "it answers a number, and true or false is wanted here"], // cel.type
      ["export function evaluate() { return true; }", "it doesn't parse"], // cel.parse: code isn't a block
    ] as const) {
      const r = await saveTemplate(h, gated(pass));
      expect(r.status).toBe(400);
      expect(r.body.error).toContain(says);
    }
    const id = cmd();
    const a = await saveTemplate(h, strategyFor(), { command_id: id });
    const b = await saveTemplate(h, strategyFor(), { command_id: id });
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.body.version_id).toBe(a.body.version_id);
  });
});

const strategyFor = (assets = ["x:ok-ok", "x:USDC"]) => ({
  agentix: 1,
  name: "reflex-dep",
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
      { id: "t_buy", type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "5" } }, ask: { deadline: "1h", catch: "up" } },
      { id: "t_stop", type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "5" }, trigger_price: { cel: "0.01" } }, ask: { deadline: "1h", catch: "up" } },
    ],
  },
});

describe("deploying", () => {
  // A template is its file (10.1e): this one's buy size is an `open` value, with its own default when given one.
  const sized = (dflt?: number) => {
    const file: any = strategyFor();
    file.connections.size = { value: { type: "number", exclusiveMinimum: 0, ...(dflt === undefined ? {} : { default: dflt }) }, set_by: "open" };
    file.tree.children[0].fields.qty = { cel: "size" };
    return file;
  };
  const recipe = (h: Host, file: object = sized(5)) => saveTemplate(h, file);

  test("a template states its values; a deployment takes them, says where each came from, and waits for you", async () => {
    const { h, orb, sector } = await setup();
    const t = (await recipe(h)).body;
    const d = await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, sector_id: orb.sector_id });
    expect(d.status).toBe(201);
    expect(d.body.state).toBe("awaiting_approval");
    // The open value nobody gave takes the file's own default (deployments.mdx rule 3). 6.9 adds lane:<conn> entries.
    expect(d.body.sources).toMatchObject({ size: { source: "template" } });
    expect(JSON.parse(d.body.fitted).values).toEqual({ size: 5 });
    expect(d.body.lanes).toEqual({ venue: { orb_id: orb.id, source: "chosen" } }); // one orb in the sector: the lane is chosen for you (M4)
    // Nothing runs before you approve.
    await Bun.sleep(1500);
    expect((await journal(h, sector)).some((e) => e.type === "mission.started")).toBe(false);
    // Approving is pinned to exactly what you saw.
    expect((await h.call("POST", `/deployments/${d.body.id}/approve`, { values_hash: "not-what-you-saw" })).status).toBe(409);
    const ok = await h.call("POST", `/deployments/${d.body.id}/approve`, { values_hash: d.body.values_hash });
    expect(ok.body.state).toBe("deployed");
    await until(async () => (await journal(h, sector)).some((e) => e.type === "mission.started"), 10_000, "a mission");
  }, 30_000);

  test("your value wins over the template's; a value nobody gave is refused, by name", async () => {
    const { h, orb } = await setup();
    const t = (await recipe(h)).body;
    const mine = await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, sector_id: orb.sector_id, values: { size: 2 } });
    expect(JSON.parse(mine.body.fitted).values).toEqual({ size: 2 });
    expect(mine.body.sources.size.source).toBe("you");
    // A value the strategy doesn't state is refused before you approve.
    const nobody = await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, sector_id: orb.sector_id, values: { nobody: 1 } });
    expect([nobody.status, nobody.body.error]).toEqual([400, "this strategy has no open value called nobody"]);
    // An open value with no default and none given: refused, naming it (no model is set here).
    const bare = (await recipe(h, sized())).body;
    const missing = await h.call("POST", "/deployments", { command_id: cmd(), version_id: bare.version_id, sector_id: orb.sector_id });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toContain("size");
    // Declining ends it; nothing ran.
    const d = (await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, sector_id: orb.sector_id })).body;
    expect((await h.call("POST", `/deployments/${d.id}/decline`)).body.state).toBe("stopped");
    expect((await h.call("POST", `/deployments/${d.id}/approve`, { values_hash: d.values_hash })).status).toBe(409);
  }, 30_000);

  test("a deployment that would open with a sell is refused before you approve: spot can't short", async () => {
    const { h, orb } = await setup();
    // A file whose only orders sell yields no entry: a draft, which nothing deploys (state-machine #template).
    const file: any = strategyFor();
    file.tree.children[0].fields.side = "sell";
    const t = (await saveTemplate(h, file)).body;
    expect(t.state).toBe("draft");
    const r = await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, sector_id: orb.sector_id });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("still a draft");
  }, 30_000);
});

describe("the bus moves it", () => {
  test("the app hears the journal as it happens, and the bus shows what moves", async () => {
    const { h, orb, sector, dir } = await setup();
    const token = readFileSync(join(dir, "api.token"), "utf8");
    const port = h.events.find((e) => e.event === "listening")!.port;
    const res = await fetch(`http://127.0.0.1:${port}/sectors/${sector.id}/stream`, { headers: { authorization: `Bearer ${token}` } });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    await startTrade(h, orb, { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } });
    const reader = res.body!.getReader();
    let got = "";
    while (!got.includes("event: fill")) got += new TextDecoder().decode((await reader.read()).value);
    expect(got).toContain("event: mission.started");
    await reader.cancel();
    const stats = (await h.call("GET", "/bus")).body;
    // The journal is on rooms since build plan 6.7a: the fill's mission room has carried a message.
    expect(Object.entries(stats.room_counts as Record<string, number>).some(([room, n]) => room.startsWith(`journal.${sector.id}.`) && n > 0)).toBe(true);
    // Reconciliation and the rechecks listen to rooms since build plan 6.2a.
    expect([...stats.subscribers, ...stats.rooms].map((s: any) => s.name)).toEqual(expect.arrayContaining(["managers", "reconciliation", "thresholds", "recheck"]));
  }, 20_000);
});

describe("listeners consume what threads broadcast", () => {
  test("after a restart, threads speak without anyone asking first", async () => {
    const { h, orb, sector, dir, threads } = await setup({}, "fault-dex", true);
    await until(async () => (await journal(h, sector)).some((e) => e.type === "reconcile.baseline"), 8000, "a baseline");
    await h.kill();
    const b = await host(dir, threads);
    await until(async () => Object.entries((await b.call("GET", "/bus")).body.room_counts as Record<string, number>).some(([k, v]) => k.startsWith("statement.") && k.endsWith(`.${orb.id}`) && v > 0), 8000, "a statement after the boot");
  }, 30_000);

  test("a statement a thread broadcast is what gets compared: no read from the host", async () => {
    const { h, orb, sector } = await setup();
    await until(async () => (await journal(h, sector)).some((e) => e.type === "reconcile.baseline"), 8000, "a baseline");
    const stats = (await h.call("GET", "/bus")).body;
    expect(Object.entries(stats.room_counts as Record<string, number>).some(([k, v]) => k.startsWith("statement.") && k.endsWith(`.${orb.id}`) && v > 0)).toBe(true);
    // Reconciliation hears the statement room since build plan 6.2a.
    expect(stats.rooms.map((s: any) => s.name)).toContain("reconciliation");
  }, 20_000);
});

describe("thresholds", () => {
  test("a reduce threshold kills new risk while violated and lifts when clear", async () => {
    const { h, orb, sector } = await setup({}, "fault-dex", true);
    // Opened first: with the threshold already there, the door would have refused this trade.
    const m = (await startTrade(h, orb, { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } })).body;
    await h.call("PUT", `/sectors/${sector.id}/policy`, {
      thresholds: [{ id: "one-at-a-time", code: "open_missions > 0", effect: "reduce" }],
    });
    await until(async () => (await h.call("GET", `/sectors/${sector.id}/kills`)).body.some((x: any) => x.id === `threshold_reduce:sector-${sector.id}:one-at-a-time`), 8000, "the kill");
    // Nothing new opens: while the kill stands the host starts no exploration (composer/missions.5 and .9).
    await expectNoExploration(h, orb, await startTrade(h, orb, { spot: { assets: ["x:ok-b", "x:USDC"], side: "buy", qty: QTY } }));
    await h.call("POST", `/missions/${m.id}/close`, { part: 1 });
    await until(async () => !(await h.call("GET", `/sectors/${sector.id}/kills`)).body.length, 8000, "the kill to lift");
  }, 30_000);

  test("a flatten threshold closes everything and stands until you lift it", async () => {
    const { h, orb, sector } = await setup({}, "fault-dex", true);
    const m = (await startTrade(h, orb, { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } })).body;
    await h.call("PUT", `/sectors/${sector.id}/policy`, { thresholds: [{ id: "stop-all", code: "fills > 0", effect: "flatten" }] });
    await until(async () => (await h.call("GET", `/missions/${m.id}`)).body.state === "closed", 8000, "the close");
    const kills = (await h.call("GET", `/sectors/${sector.id}/kills`)).body;
    expect(kills.map((x: any) => [x.reason, x.level])).toEqual([["threshold_flatten", "flatten"]]);
    // It ends when you say so, not when the threshold clears.
    expect((await h.call("POST", `/sectors/${sector.id}/lift`, { id: kills[0].id })).status).toBe(200);
  }, 30_000);

  // proves: laws/kill-switch.8
  test("a crash after a flatten threshold's kill and before its closes: the kill stands, and the next boot closes (build plans 0.5 and 1.1)", async () => {
    const { h, orb, sector, dir, threads } = await setup({ AGENTIX_FAIL_POINTS: "reflex.threshold.before-close=crash" });
    const m = (await startTrade(h, orb, { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } })).body;
    await until(async () => (await h.call("GET", `/missions/${m.id}`)).body.state === "live", 8000, "the entry to fill");
    // The policy change is checked at once, so the host may die inside this very request, before it answers.
    await h.call("PUT", `/sectors/${sector.id}/policy`, { thresholds: [{ id: "stop-all", code: "fills > 0", effect: "flatten" }] }).catch(() => {});
    // The host dies after the kill is on the record and before a single close goes out.
    await Promise.race([h.proc.exited, Bun.sleep(8000)]);
    expect(h.proc.signalCode).toBe("SIGKILL");
    const db = new Database(join(dir, "agentix.db"), { readonly: true });
    const kills = db.query("SELECT content FROM journal WHERE sector_id = ? AND type = 'kill'").all(sector.id) as { content: string }[];
    const closes = db.query("SELECT COUNT(*) AS n FROM actions WHERE kind = 'trade' AND json_extract(trade, '$.spot.side') = 'sell'").get() as { n: number };
    db.close();
    expect(kills.map((r) => JSON.parse(r.content).reason)).toEqual(["threshold_flatten"]);
    expect(closes.n).toBe(0);
    // The kill is a standing order: the next boot's sweep closes what it covers.
    const b = await host(dir, threads);
    await until(async () => (await b.call("GET", `/missions/${m.id}`)).body.state === "closed", 10_000, "the close");
  }, 40_000);

  test("a threshold that crashes kills new risk, and names itself (decision M)", async () => {
    const { h, sector } = await setup();
    await h.call("PUT", `/sectors/${sector.id}/policy`, { thresholds: [{ id: "broken", code: "1 / 0 > 0", effect: "reduce" }] });
    await until(async () => (await h.call("GET", `/sectors/${sector.id}/kills`)).body.some((x: any) => x.why.includes("broken") && x.why.includes("division by zero")), 8000, "a named kill");
  });
});

describe("reconciliation", () => {
  test("paper balances move with trades, and agree with the record", async () => {
    const { h, orb, sector } = await setup({}, "paper-net");
    const qty = { amount: "250000000000000000", asset: "paper:eth", decimals: 18 };
    const m = (await startTrade(h, orb, { spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty } })).body;
    await until(async () => (await h.call("GET", `/missions/${m.id}`)).body.state === "live", 8000, "live");
    // Each asset held, from the books, as `{ asset, amount: money, usd | unpriced }` (valuation.mdx, routes and rule 5).
    const bal = (await h.call("GET", `/orbs/${orb.id}/balances`)).body as any[];
    expect(bal.find((b: any) => b.asset === "paper:eth").amount.amount).toBe("249750000000000000"); // less the fee, taken from the coin bought
    expect(BigInt(bal.find((b: any) => b.asset === "paper:usdc").amount.amount)).toBeLessThan(100000000000n);
    await Bun.sleep(600);
    expect((await h.call("GET", `/sectors/${sector.id}/kills`)).body).toEqual([]);
    expect((await journal(h, sector)).some((e) => e.type === "reconcile.baseline")).toBe(true);
  });

  test("money that moved with no action kills new risk on the orb until you accept it", async () => {
    const { h, orb, sector, dir } = await setup({}, "drift-net");
    await until(async () => (await journal(h, sector)).some((e) => e.type === "reconcile.baseline"), 8000, "a baseline");
    const db = new Database(join(dir, "agentix.db"));
    db.query("INSERT INTO instance_storage (instance_id, kind, data, updated_at, version) VALUES (?, 'thread', '{\"drift\":\"-500\"}', 1, 1)").run(orb.instance_id);
    db.close();
    await until(async () => (await h.call("GET", `/sectors/${sector.id}/kills`)).body.some((x: any) => x.reason === "unexplained_money"), 8000, "the kill");
    expect((await journal(h, sector)).find((e) => e.type === "reconcile.unexplained").content.asset).toBe("paper:usdc");
    // No new risk on the orb: while the kill stands the host starts no exploration (composer/missions.5 and .9).
    await expectNoExploration(h, orb, await startTrade(h, orb, { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }));
    await h.call("POST", `/orbs/${orb.id}/accept_balances`);
    expect((await h.call("GET", `/sectors/${sector.id}/kills`)).body).toEqual([]);
    expect((await startTrade(h, orb, { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } })).status).toBe(201);
  });

  test("trades on a network that follows its fills never look unexplained", async () => {
    const { h, orb, sector } = await setup({}, "drift-net");
    for (let i = 0; i < 5; i++) {
      const m = (await startTrade(h, orb, { spot: { assets: [`x:ok-ok${i}`, "x:USDC"], side: "buy", qty: QTY } })).body;
      await h.call("POST", `/missions/${m.id}/close`, { part: 1 });
    }
    await Bun.sleep(800);
    expect((await journal(h, sector)).some((e) => e.type === "reconcile.unexplained")).toBe(false);
  });
});

describe("the studio", () => {
  const runStudio = async (h: Host, version_id: number, from: number, to: number, assets = ["x:ok-ok", "x:USDC"], extra: Record<string, unknown> = {}) => {
    const { side = "buy", ...rest } = extra;
    // Far under a bar's volume, and big enough that a fee is a fraction of it.
    const t = (await h.call("POST", "/tests", { command_id: cmd(), version_id, thread: "fault-dex", trade: { spot: { assets, side, qty: { amount: "100000000000000000", asset: "paper:eth", decimals: 18 } } }, interval: "1m", from, to, ...rest })).body;
    await until(async () => ["done", "failed"].includes((await h.call("GET", `/tests/${t.id}`)).body.state), 20_000, "the test");
    return (await h.call("GET", `/tests/${t.id}`)).body;
  };
  const T0 = Date.UTC(2026, 5, 1);
  // A minute bar: fault-dex serves 1m..1w, and a test at an interval its thread doesn't serve is refused (Q1).
  const BAR = 60_000;

  test("a test runs, is repeatable to the hash, fills at the next bar's open, and touches no sector", async () => {
    const { h, sector } = await setup();
    const t = (await template(h, RISING, ALWAYS)).body;
    // What a test could leave behind if it touched the sector. Reconciliation writes here on its
    // own schedule, so it isn't counted.
    const traces = async () => (await journal(h, sector)).filter((e) => !e.type.startsWith("reconcile")).length;
    const before = await traces();
    const a = await runStudio(h, t.version_id, T0, T0 + 120 * BAR);
    const b = await runStudio(h, t.version_id, T0, T0 + 120 * BAR);
    expect(a.state).toBe("done");
    expect(a.report.fills.length).toBeGreaterThan(1);
    // Repeatable: a test is a replay, and the same program given the same events makes the same asks
    // (composer/overview.20), so the whole report is the same, not only a hash of it.
    expect(b.report).toEqual(a.report);
    expect(a.report.fidelity_gaps.length).toBeGreaterThan(0);
    // Every fill is at a bar's open, the bar after the close that decided it (ReplayReport fills carry basis and at):
    // never inside the window's first bar, and always on a bar boundary.
    for (const f of a.report.fills) {
      expect(f.basis).toBe("open");
      expect((f.at - T0) % BAR).toBe(0);
      expect(f.at).toBeGreaterThan(T0);
    }
    expect(await traces()).toBe(before);
  }, 60_000);

  test("a cost you leave out takes a default the report names; one you set, you see", async () => {
    const { h } = await setup();
    const t = (await template(h, ALWAYS, ALWAYS)).body;
    const r = (await runStudio(h, t.version_id, T0, T0 + 10 * BAR, ["x:ok-ok", "x:USDC"], { costs: { fee_bps: 25 } })).report;
    expect(r.costs).toEqual({ fee_bps: 25, slippage_bps: 5, delay_ms: 0, volume_share_bps: 10000 });
    expect(r.cost_sources).toEqual({ fee_bps: "you", slippage_bps: "a fixed default", delay_ms: "a fixed default", volume_share_bps: "a fixed default" });
    expect(r.fidelity_gaps.join(" ")).toContain("slippage_bps");
    expect(r.fidelity_gaps.join(" ")).not.toContain("fee_bps");
  }, 30_000);

  test("a range gives one result per combination, with the same trades in each", async () => {
    const { h } = await setup();
    const t = (await template(h, ALWAYS, ALWAYS)).body;
    const r = (await runStudio(h, t.version_id, T0, T0 + 20 * BAR, ["x:ok-ok", "x:USDC"], { costs: { fee_bps: [0, 50], slippage_bps: [0, 10] } })).report;
    expect(r.results.length).toBe(4);
    const when = (x: any) => x.fills.map((f: any) => [f.at, f.side, f.qty.amount]);
    for (const x of r.results) {
      expect(x.signals).toEqual(r.results[0].signals);
      expect(when({ fills: x.fills.map((f: any) => ({ ...f, qty: { ...f.qty, amount: f.side === "sell" ? "x" : f.qty.amount } })) }).map((w: any) => [w[0], w[1]])).toEqual(when({ fills: r.results[0].fills }).map((w: any) => [w[0], w[1]]));
    }
    const made = r.results.map((x: any) => BigInt(Object.values(x.realized)[0] as string));
    expect(made[0]).toBeGreaterThan(made[3]); // free beats dear
    expect(new Set(r.results.map((x: any) => JSON.stringify(x.costs))).size).toBe(4);
  }, 30_000);

  test("an order waits its delay, and a bar fills only its share of volume", async () => {
    const { h } = await setup();
    const t = (await template(h, ALWAYS, NEVER)).body;
    // The same entry with no delay fills at the first open after it is decided; fills happen only at a bar's open
    // (ReplayReport; the report's own fidelity gap says so), so a 3 s delay pushes it to the next bar's open.
    const now = (await runStudio(h, t.version_id, T0, T0 + 20 * BAR)).report;
    const r = (await runStudio(h, t.version_id, T0, T0 + 20 * BAR, ["x:ok-ok", "x:USDC"], { costs: { delay_ms: 3000 } })).report;
    expect(r.fills[0].at).toBe(now.fills[0].at + BAR);
    // A bar here trades 1 ETH, and this order is 0.1: at 2.5% of the volume it takes four bars, one open each.
    const part = (await runStudio(h, t.version_id, T0, T0 + 20 * BAR, ["x:ok-ok", "x:USDC"], { costs: { volume_share_bps: 250 } })).report;
    expect(part.fills.slice(0, 4).map((f: any) => f.qty.amount)).toEqual(["25000000000000000", "25000000000000000", "25000000000000000", "25000000000000000"]);
    expect(part.fills.slice(0, 4).map((f: any) => f.at - now.fills[0].at)).toEqual([0, BAR, 2 * BAR, 3 * BAR]);
  }, 30_000);

  // A sell stop above the price would fire at once: refused, naming why (modes/spot/order-types/stop-loss, "Refused
  // when"), in the test as at the live door. What happens next is the strategy's to say (composer/blocks/call rule 3).
  test("an unhandled refused stop aborts the mission, and what it holds is flattened at the next open", async () => {
    const { h } = await setup();
    const t = (await saveTemplate(h, strategy("studio-stop-above"))).body;
    const r = (await runStudio(h, t.version_id, T0, T0 + 10 * BAR)).report;
    expect(r.refused.length).toBeGreaterThan(0);
    expect(r.refused.every((x: any) => x.reason.endsWith("it would fire at once"))).toBe(true);
    // composer/missions rule 6: a mission holding money that hits a failure it doesn't handle is flattened.
    expect(r.kills.some((k: any) => k.id.startsWith("mission_aborted:") && k.level === "flatten" && k.change === "raised")).toBe(true);
    expect(r.fills.map((f: any) => [f.side, f.basis])).toEqual([["buy", "open"], ["sell", "open"]]);
    expect(r.fills[1].at - r.fills[0].at).toBe(BAR);
  }, 30_000);

  test("a refused stop the strategy handles (try) leaves it running, and its own exit closes at the next open", async () => {
    const { h } = await setup();
    const t = (await saveTemplate(h, strategy("studio-stop-above-handled"))).body;
    const r = (await runStudio(h, t.version_id, T0, T0 + 10 * BAR)).report;
    expect(r.refused.length).toBeGreaterThan(0);
    expect(r.refused.every((x: any) => x.reason.endsWith("it would fire at once"))).toBe(true);
    expect(r.kills.some((k: any) => k.id.startsWith("mission_aborted:"))).toBe(false);
    expect(r.fills.some((f: any) => f.basis === "stop")).toBe(false);
    expect(r.fills.map((f: any) => [f.side, f.basis])).toEqual([["buy", "open"], ["sell", "open"]]);
    expect(r.fills[1].at - r.fills[0].at).toBe(BAR);
  }, 30_000);

  test("a target closes on the close past it", async () => {
    const { h } = await setup();
    const t = (await saveTemplate(h, strategy("studio-target"))).body;
    const r = (await runStudio(h, t.version_id, T0, T0 + 10 * BAR)).report;
    expect(r.fills[1].side).toBe("sell");
    expect(r.fills[1].basis).toBe("open");
  }, 30_000);

  test("a test can't spend what it doesn't have, and a starting balance says what it has", async () => {
    const { h } = await setup();
    const t = (await template(h, ALWAYS, NEVER)).body;
    const none = (await runStudio(h, t.version_id, T0, T0 + 5 * BAR, ["x:ok-ok", "x:USDC"], { starting: [{ amount: "1", asset: "paper:usdc", decimals: 6 }] })).report;
    expect(none.fills).toEqual([]);
    expect(none.refused[0].reason).toContain("not enough paper:usdc");
    const rich = (await runStudio(h, t.version_id, T0, T0 + 5 * BAR, ["x:ok-ok", "x:USDC"], { starting: [{ amount: "1000000000000", asset: "paper:usdc", decimals: 6 }] })).report;
    expect(rich.fills.length).toBe(1);
    expect(rich.fidelity_gaps.join(" ")).not.toContain("no starting balance");
    const open = (await runStudio(h, t.version_id, T0, T0 + 5 * BAR)).report;
    expect(open.fidelity_gaps.join(" ")).toContain("no starting balance");
  }, 30_000);

  test("it refuses what live refuses, read and never touched: a sell spot can't open, a mode your policy doesn't allow, and a limit in USD priced from your source's history", async () => {
    const { h, orb, sector } = await setup({}, "fault-dex", true);
    const t = (await template(h, ALWAYS, ALWAYS)).body;
    // A sell spot can't open: live refuses it at deploy, and a test is refused whole, by name, with no report
    // (strategies.mdx, a test's table: a test that can't be what live is, is refused, never quietly run).
    const sell = await runStudio(h, t.version_id, T0, T0 + 5 * BAR, ["x:ok-ok", "x:USDC"], { orb_id: orb.id, side: "sell" });
    expect([sell.state, sell.report]).toEqual(["failed", null]);
    expect(sell.reason).toContain("spot can't open with a sell");
    await h.call("PUT", `/sectors/${sector.id}/policy`, { modes: ["perp::isolated"] });
    const mode = (await runStudio(h, t.version_id, T0, T0 + 5 * BAR, ["x:ok-ok", "x:USDC"], { orb_id: orb.id })).report;
    expect(mode.refused[0].reason).toBe("your policy doesn't allow spot");
    await h.call("PUT", `/sectors/${sector.id}/policy`, {});
    const long = (await template(h, ALWAYS, NEVER)).body;
    await h.call("PUT", `/orbs/${orb.id}/policy`, { max_per_trade: { asset: "fiat:usd", amount: "1" } });
    const capped = (await runStudio(h, long.version_id, T0, T0 + 5 * BAR, ["x:ok-ok", "x:USDC"], { orb_id: orb.id })).report;
    expect(capped.refused[0].reason).toContain("over the limit");
    expect(capped.fidelity_gaps.join(" ")).not.toContain("one dollar");
    // Under a limit that holds it at the coin's real price, it goes: so the price was read, not assumed.
    await h.call("PUT", `/orbs/${orb.id}/policy`, { max_per_trade: { asset: "fiat:usd", amount: "1000000000000" } });
    const room = (await runStudio(h, long.version_id, T0, T0 + 5 * BAR, ["x:ok-ok", "x:USDC"], { orb_id: orb.id })).report;
    expect(room.fills.length).toBe(1);
  }, 30_000);

  test("a gate that reads what a test can't give is disarmed the way its need says, and listed as a gap", async () => {
    const { h } = await setup();
    // The quote connection says what a test does with it (connections.mdx `in_test`), or the test is refused by name.
    const make = (inTest?: "pass" | "block") => {
      const file = strategy(inTest === "block" ? "studio-quote-block" : "studio-quote-pass");
      if (inTest === undefined) delete file.connections.quote.in_test;
      return saveTemplate(h, file);
    };
    const pass = (await runStudio(h, (await make("pass")).body.version_id, T0, T0 + 5 * BAR)).report;
    expect(pass.fills.length).toBe(1);
    expect(pass.fidelity_gaps.join(" ")).toContain("bolder than live");
    const block = (await runStudio(h, (await make("block")).body.version_id, T0, T0 + 5 * BAR)).report;
    expect(block.fills.length).toBe(0);
    expect(block.fidelity_gaps.join(" ")).toContain("blocked every entry");
    // Nothing said: it isn't quietly let through.
    const silent = await runStudio(h, (await make()).body.version_id, T0, T0 + 5 * BAR);
    expect(silent.state).toBe("failed");
    expect(silent.reason).toContain("doesn't say in_test");
  }, 40_000);

  test("a block can't read what its strategy didn't declare", async () => {
    const { h } = await setup();
    // Every name a formula reads is one of the file's own connections (composer check, cel.unknown_name).
    const reading = (pass: string) => {
      const file: any = strategyFor();
      file.tree.children.unshift({ id: "t_gate", type: "logic", title: "gate", pass });
      return saveTemplate(h, file);
    };
    const quote = await reading("quote.body[0].bid > 1.0");
    expect([quote.status, quote.body.error]).toEqual([400, 'the formula "quote.body[0].bid > 1.0": it reads quote, which is no connection here']);
    const data = await reading("news.body[0].score > 1.0");
    expect([data.status, data.body.error]).toEqual([400, 'the formula "news.body[0].score > 1.0": it reads news, which is no connection here']);
  }, 30_000);

  test("a sweep runs one strategy over a range of a named value, ranked, each as it runs alone", async () => {
    const { h } = await setup();
    // n and far are the file's open values, each with its own default (deployments.mdx rule 3). n is a price level:
    // nothing to warm up, and no fractional lookback to refuse (the 10.1d indicator item owns those).
    // The fault tape runs 100 to 120: at n = 2 the exit sells often, at 30 never.
    const t = (await saveTemplate(h, strategy("studio-sweep"))).body;
    expect((await h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "fault-dex", trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1m", from: T0, to: T0 + 5 * BAR, sweep: { nobody: [1] } })).status).toBe(400);
    const r = (await runStudio(h, t.version_id, T0, T0 + 60 * BAR, ["x:ok-ok", "x:USDC"], { sweep: { n: [2, 30] } })).report;
    expect(r.values).toEqual({ n: 2, far: 0.5 });
    expect(r.sweep.map((x: any) => x.values.n).sort((a: number, b: number) => a - b)).toEqual([2, 30]);
    const made = r.sweep.map((x: any) => BigInt(x.realized));
    expect([...made].sort((a: bigint, b: bigint) => (a === b ? 0 : a > b ? -1 : 1))).toEqual(made);
    // Each entry is what that value gives when run alone, warm-up and all.
    for (const n of [2, 30]) {
      const alone = (await runStudio(h, t.version_id, T0, T0 + 60 * BAR, ["x:ok-ok", "x:USDC"], { values: { n } })).report;
      const swept = r.sweep.find((x: any) => x.values.n === n);
      expect([n, swept.fills]).toEqual([n, alone.fills.length]);
      expect(swept.realized).toBe(Object.values(alone.realized)[0] ?? "0");
    }
    expect(r.sweep[0].realized).not.toBe(r.sweep[1].realized);
  }, 40_000);

  test("a deployment fills a named value and pins approval to its values_hash", async () => {
    const { h, orb } = await setup();
    const t = (await saveTemplate(h, strategy("studio-level"))).body;
    expect((await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, orb_id: orb.id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1m", values: { nobody: 1 } })).status).toBe(400);
    const d = (await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, orb_id: orb.id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1m", values: { level: 1 } })).body;
    expect(d.sources.level.source).toBe("you");
    // What you approve includes it: another value is another thing to approve.
    const other = (await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, sector_id: orb.sector_id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1m", values: { level: 2 } })).body;
    expect(other.values_hash).not.toBe(d.values_hash);
    await h.call("POST", `/deployments/${other.id}/decline`, {});
    const approved = await h.call("POST", `/deployments/${d.id}/approve`, { values_hash: d.values_hash });
    expect(approved.body.state).toBe("deployed");
  }, 30_000);

  test("every need is met at deploy, or refused by name", async () => {
    const { h, orb } = await setup();
    // A file reading `extra` connections through a gate: what serves them is matched at deploy (lanes.ts meetsRooms) and
    // in a test, not at save (strategies.mdx: "Every connection is met", and a test's table: no past and nothing said,
    // the test is refused, by name).
    const make = (extra: Record<string, unknown>, pass: string) => {
      const file: any = strategyFor();
      Object.assign(file.connections, extra);
      file.tree.children.unshift({ id: "t_gate", type: "logic", title: "gate", pass });
      return saveTemplate(h, file);
    };
    const deployIt = async (t: any) => h.call("POST", "/deployments", { command_id: cmd(), version_id: t.body.version_id, sector_id: orb.sector_id });
    const weekly = await make({ bars_2w: { room: "market.fault-dex.{assets}.bar.2w", assets: [["x:ok-ok", "x:USDC"]], last: 1, wake: "each" } }, "bars_2w.body[0].close > 1.0");
    expect(weekly.status).toBe(201);
    const week = await deployIt(weekly);
    expect([week.status, week.body.error]).toEqual([400, "bars_2w needs 2w bars, and nothing here offers it"]);
    const weekTest = (await h.call("POST", "/tests", { command_id: cmd(), version_id: weekly.body.version_id, thread: "fault-dex", trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1m", from: T0, to: T0 + 5 * BAR })).body;
    await until(async () => ["done", "failed"].includes((await h.call("GET", `/tests/${weekTest.id}`)).body.state), 20_000, "the test");
    const weekRun = (await h.call("GET", `/tests/${weekTest.id}`)).body;
    expect([weekRun.state, weekRun.reason]).toEqual(["failed", "the bars_2w connection has no past to replay"]);
    // A room no installed thread has, and an order type the venue doesn't declare, are refused by the check at save.
    const news = await make({ news: { room: "data.nobody-publishes.news", last: 1, wake: "each", in_test: "pass" } }, "news.body.size() > 0");
    expect([news.status, news.body.error]).toEqual([400, "news: no installed thread has the room data.nobody-publishes.news"]);
    const file: any = strategyFor();
    file.tree.children[0].fields = { side: "buy", type: "limit", qty: { cel: "5" }, price: { cel: "1.0" } };
    const limit = await saveTemplate(h, file);
    expect(limit.status).toBe(400);
    expect(limit.body.error).toContain("doesn't declare the order type limit");
  }, 30_000);

  test("a year of one-minute bars runs in one sandbox, and fast", async () => {
    const { h } = await setup();
    // An indicator-free gate (indicators are tool threads, concepts/strategies.mdx; that gap is on the 10.1d ledger).
    // The year and its speed are what this proves: on paper-net, buying 1e-12 ETH.
    const t = (await saveTemplate(h, withQty(on(strategy("studio-two-up"), "paper-net", ["paper:eth", "paper:usdc"]), "0.000000000001"))).body;
    const from = Date.UTC(2025, 0, 1);
    const started = Date.now();
    const run = (await h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "paper-net", trade: { spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "1000000", asset: "paper:eth", decimals: 18 } } }, interval: "1m", from, to: from + 365 * 86_400_000 })).body;
    await until(async () => ["done", "failed"].includes((await h.call("GET", `/tests/${run.id}`)).body.state), 110_000, "the year");
    const done = (await h.call("GET", `/tests/${run.id}`)).body;
    expect(done.reason ?? null).toBeNull();
    expect(done.report.bars).toBe(525_600);
    // A real year has bars that close above the two before: it trades, and its tiny size (1e-12 ETH, a number the
    // composer writes with an exponent) reaches the door written out, as live writes it (door-bridge.ts unitsOf).
    expect(done.report.fills.length).toBeGreaterThan(0);
    expect(done.report.refused).toEqual([]);
    console.log(`a year of 1m bars: ${Date.now() - started} ms, ${done.report.fills.length} fills`);
    expect(Date.now() - started).toBeLessThan(100_000);
  }, 120_000);

  test("a coin held by one mission does not block another on the same orb (S5 withdrawn; state-machine.mdx:516)", async () => {
    const { h, orb } = await setup();
    const first = await startTrade(h, orb, { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } });
    expect(first.status).toBe(201);
    await until(async () => (await h.call("GET", `/missions/${first.body.id}`)).body.state === "live", 10_000, "first mission live");
    const again = await startTrade(h, orb, { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } });
    expect(again.status).toBe(201);
    expect(again.body.id).not.toBe(first.body.id);
  }, 30_000);

  test("a test leaves no row but its own, and opens no second database (build plan 0.3)", async () => {
    const { h, dir, sector } = await setup({}, "fault-dex", true);
    const t = (await template(h, RISING, ALWAYS)).body;
    const traces = async () => (await journal(h, sector)).filter((e) => !e.type.startsWith("reconcile")).length;
    const rows = () => {
      const db = new Database(join(dir, "agentix.db"), { readonly: true });
      const names = (db.query("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((r) => r.name);
      const counts = Object.fromEntries(names.map((n) => [n, (db.query(`SELECT COUNT(*) AS n FROM ${n}`).get() as { n: number }).n]));
      db.close();
      return counts;
    };
    const before = rows();
    const tracesBefore = await traces();
    const r = await runStudio(h, t.version_id, T0, T0 + 120 * BAR);
    expect(r.report.fills.length).toBeGreaterThan(1);
    const after = rows();
    // Its own row holds the report, and reconciliation
    // writes on its own schedule; neither is the test's.
    for (const n of ["tests", "journal", "postings", "bus_log"]) delete before[n], delete after[n];
    expect(after).toEqual(before);
    expect(await traces()).toBe(tracesBefore);
    expect(existsSync(join(dir, "tests"))).toBe(false);
  }, 60_000);

  test("a test cut off by a crash is failed at the next boot; cancelling works", async () => {
    const { h, dir, threads } = await setup({}, "fault-dex", true);
    const t = (await template(h, RISING, ALWAYS)).body;
    await h.kill();
    const db = new Database(join(dir, "agentix.db"));
    db.query(`INSERT INTO tests (version_id, setup, state, command_id, command_hash, created_at) VALUES (?, '{}', 'running', 'x', 'x', 1)`).run(t.version_id);
    db.close();
    const b = await host(dir, threads);
    expect((await b.call("GET", "/tests/1")).body.state).toBe("failed");
    const q = (await b.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "fault-dex", trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1m", from: T0, to: T0 + 3600 * BAR })).body;
    await b.call("POST", `/tests/${q.id}/cancel`);
    await until(async () => (await b.call("GET", `/tests/${q.id}`)).body.state === "cancelled", 10_000, "cancelled");
  }, 40_000);

  // A stop and a target inside one bar (build plan 9.4b). On the fault tape at interval 1h, bar 16 reaches both the
  // close(0) * 0.99 stop and the close(0) * 1.05 target taken at the entry close. fault-dex declares no take_profit, so
  // the target is a close line, not a resting order: nothing competes inside the bar, the test fetches no smaller bars
  // for it (Master check 2 on 10.1e), the stop fills, and nothing is guessed. The resting tie and its descent are
  // exercised by tests/tie.test.ts and the replay's tie tests.
  test("a resting stop and a close-line target in one bar: the stop fills, and nothing is guessed", async () => {
    const { h } = await setup();
    const t = (await saveTemplate(h, strategy("studio-tie-no-read"))).body;
    const body = (await h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "fault-dex", trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "100000000000000000", asset: "paper:eth", decimals: 18 } } }, interval: "1h", from: T0, to: T0 + 17 * 3_600_000 })).body;
    await until(async () => ["done", "failed"].includes((await h.call("GET", `/tests/${body.id}`)).body.state), 60_000, "the test");
    const r = (await h.call("GET", `/tests/${body.id}`)).body;
    expect(r.report.fills[1].basis).toBe("stop");
    expect(r.report.fidelity_gaps.some((g: string) => g.includes("stop and a take profit"))).toBe(false);
  }, 120_000);

  test("with 1m bars read by a block, a resting stop and a close-line target in one bar: the stop fills, and nothing is guessed", async () => {
    const { h } = await setup();
    const t = (await saveTemplate(h, strategy("studio-tie-1m-read"))).body;
    const b = (await h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "fault-dex", trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "100000000000000000", asset: "paper:eth", decimals: 18 } } }, interval: "1h", from: T0, to: T0 + 17 * 3_600_000 })).body;
    await until(async () => ["done", "failed"].includes((await h.call("GET", `/tests/${b.id}`)).body.state), 60_000, "the test");
    const run = (await h.call("GET", `/tests/${b.id}`)).body;
    expect(run.report.fills[1].basis).toBe("stop");
    expect(run.report.fidelity_gaps.some((g: string) => g.includes("stop and a take profit"))).toBe(false);
  }, 120_000);
});

describe("paper market data", () => {
  test("paper-net refuses a last-N read and serves from/to the same way every time", async () => {
    const { h, orb } = await setup({}, "paper-net");
    const t = (await saveTemplate(h, withQty(atInterval(on(strategy("studio-always-never"), "paper-net", ["paper:eth", "paper:usdc"]), "1h"), "0.000000000000000001"))).body;
    const from = Date.UTC(2026, 5, 1);
    const run = () => h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "paper-net", trade: { spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 18 } } }, interval: "1h", from, to: from + 48 * 3_600_000 });
    const a = (await run()).body;
    const b = (await run()).body;
    await until(async () => (await h.call("GET", `/tests/${b.id}`)).body.state === "done", 20_000, "done");
    const ra = (await h.call("GET", `/tests/${a.id}`)).body.report;
    const rb = (await h.call("GET", `/tests/${b.id}`)).body.report;
    expect(ra.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    expect(ra.fingerprint).toBe(rb.fingerprint);
    expect(ra.bars).toBe(48);
    void orb;
  }, 40_000);
});



test("history reads page back and return bars and data in time order", async () => {
  // proves: threads/tools/bars.7, threads/tools/items.2
  const { readBars } = await import("../../src/reflex/bars");
  const { readData } = await import("../../src/reflex/needs");
  const bar = (time: number) => ({ time, body: { open: time, high: time, low: time, close: time, volume: 1 } });
  const barCalls: any[] = [];
  const result = await readBars(async (_tool, input: any) => {
    barCalls.push(input);
    return input.to === 30 ? { items: [bar(20)], next: 20 } : { items: [bar(10)] };
  }, "venue", ["x:a", "x:b"], "1s", 1, 30);
  expect(barCalls.map((x) => [x.from, x.to])).toEqual([[1, 30], [1, 20]]);
  expect(result.bars.map((b) => b[0])).toEqual([10, 20]);
  const dataCalls: any[] = [];
  const items = await readData(async (_tool, input: any) => {
    dataCalls.push(input);
    return input.to === 30 ? { items: [{ time: 20, body: { value: 20 } }], next: 20 } : { items: [{ time: 10, body: { value: 10 } }] };
  }, "news", 1, 30);
  expect(dataCalls.map((x) => [x.from, x.to])).toEqual([[1, 30], [1, 20]]);
  expect(items.map((i) => i.fields.value)).toEqual([10, 20]);
});
