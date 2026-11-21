// Flow 05: the reflex. Blocks run in real workerd, live and over history, with the same code.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FIXTURE = join(import.meta.dir, "fixtures/host.ts");
const THREADS = join(import.meta.dir, "../../threads");
const FAULT = join(import.meta.dir, "fixtures/fault-threads");
const hosts: ReturnType<typeof Bun.spawn>[] = [];
const dirs: string[] = [];
afterEach(async () => {
  for (const h of hosts.splice(0)) {
    h.kill("SIGTERM");
    await h.exited;
  }
  const listed = Bun.spawnSync(["ps", "-axo", "pid=,command="]).stdout.toString();
  for (const dir of dirs.splice(0)) {
    for (const line of listed.split("\n")) {
      if (line.includes(`serve ${dir}/sandboxes/`)) process.kill(Number(line.trim().split(/\s+/)[0]), "SIGKILL");
    }
  }
});
let n = 0;
const cmd = () => `cmd-reflex-${Date.now()}-${n++}`;
const QTY = { amount: "5", asset: "paper:eth", decimals: 0 };

async function host(dir: string, threads: string, env: Record<string, string> = {}) {
  const proc = Bun.spawn(["bun", "run", FIXTURE], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "2000", SWEEP_MS: "50", REFLEX_MS: "100", ...env },
    stdout: "pipe",
    stderr: "ignore",
  });
  hosts.push(proc);
  let port = 0;
  const events: any[] = [];
  let onOpen!: () => void;
  const opened = new Promise<void>((r) => (onOpen = r));
  (async () => {
    let tail = "";
    for await (const c of proc.stdout as ReadableStream<Uint8Array>) {
      tail += new TextDecoder().decode(c);
      const lines = tail.split("\n");
      tail = lines.pop()!;
      for (const l of lines) {
        try {
          const e = JSON.parse(l);
          events.push(e);
          if (e.event === "listening") port = e.port;
          if (e.event === "host" && e.state === "open") onOpen();
        } catch {}
      }
    }
  })();
  await opened;
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { proc, call, events, kill: async () => (proc.kill("SIGKILL"), await proc.exited) };
}
type Host = Awaited<ReturnType<typeof host>>;
async function until(check: () => Promise<boolean>, ms = 10_000, what = "") {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await Bun.sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function setup(env: Record<string, string> = {}, network = "fault-net", extensions = ["fault-dex"]) {
  const dir = mkdtempSync(join(tmpdir(), "agentix-r-"));
  dirs.push(dir);
  const threads = mkdtempSync(join(tmpdir(), "agentix-rt-"));
  cpSync(THREADS, threads, { recursive: true });
  cpSync(FAULT, threads, { recursive: true });
  const h = await host(dir, threads, env);
  const sector = (await h.call("POST", "/sectors", { command_id: cmd(), name: "Desk", mode: "paper" })).body;
  const orb = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", network, ...(network === "paper-net" ? { starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }] } : {}), extensions })).body;
  await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", 10_000, "connected");
  return { dir, threads, h, sector, orb };
}

const RISING = "close(0) > close(1) && close(0) > 105";
const ALWAYS = "true";
const NEVER = "false";
const template = (h: Host, probe: string, exit = NEVER, extra: any[] = []) =>
  h.call("POST", "/templates", { command_id: cmd(), name: "T", blocks: [{ kind: "probe", name: "probe", code: probe }, { kind: "auto_exit", name: "exit", code: exit }, ...extra] });
// A deployment waits for you, so these approve exactly what they were shown.
const deploy = async (h: Host, version_id: number, orb: any, assets = ["x:ok-ok", "x:USDC"], interval = "1s") => {
  const d = await h.call("POST", "/deployments", { command_id: cmd(), version_id, sector_id: orb.sector_id, trade: { spot: { assets: assets, side: "buy", qty: QTY } }, interval });
  return d.status >= 300 ? d : h.call("POST", `/deployments/${d.body.id}/approve`, { values_hash: d.body.values_hash });
};
const journal = async (h: Host, sector: any) => (await h.call("GET", `/sectors/${sector.id}/journal`)).body as any[];

describe("templates", () => {
  test("a template needs an entry and an exit", async () => {
    const { h } = await setup();
    const noExit = await h.call("POST", "/templates", { command_id: cmd(), name: "T", blocks: [{ kind: "probe", name: "p", code: ALWAYS }] });
    expect(noExit.status).toBe(400);
    const noEntry = await h.call("POST", "/templates", { command_id: cmd(), name: "T", blocks: [{ kind: "auto_exit", name: "x", code: NEVER }] });
    expect(noEntry.status).toBe(400);
  });

  test("a block that fails its checks is refused at save, with the reason; the same command twice is one template", async () => {
    const { h } = await setup();
    for (const [code, says] of [
      ["close(-1) > close(0)", "the bars back"], // past the bar that just closed
      ["close(bars_held) > 1", "bars_held"], // an offset that isn't fixed, and a name a probe can't see
      ["close(0) - 1.0", "must return bool"],
      ["export function evaluate() { return true; }", "Syntax"], // code isn't a block
      ["position > 0", "position"], // a probe can't see the trade
    ] as const) {
      const r = await template(h, code);
      expect(r.status).toBe(400);
      expect(r.body.error).toContain(says);
    }
    expect((await template(h, "true", "close(0) > entry_price && bars_held > 2 && position > 0")).status).toBe(201); // an exit can
    expect((await h.call("POST", "/templates", { command_id: cmd(), name: "T", blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "false" }], entry: { stop: "close(0) > 1" } })).status).toBe(400); // a stop must be a price
    const id = cmd();
    const body = { command_id: id, name: "T", blocks: [{ kind: "probe", name: "p", code: ALWAYS }, { kind: "auto_exit", name: "x", code: NEVER }] };
    const a = await h.call("POST", "/templates", body);
    const b = await h.call("POST", "/templates", body);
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
  const TRADE = { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } };
  const values = { assets: [["x:ok-ok", "x:USDC"]], interval: "1s", trade: TRADE };
  const recipe = (h: Host, v: unknown = values) =>
    h.call("POST", "/templates", { command_id: cmd(), name: "T", blocks: [{ kind: "probe", name: "p", code: ALWAYS }, { kind: "auto_exit", name: "x", code: NEVER }], values: v });

  test("a template states its values; a deployment takes them, says where each came from, and waits for you", async () => {
    const { h, orb, sector } = await setup();
    const t = (await recipe(h)).body;
    const d = await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, sector_id: orb.sector_id, file: JSON.stringify(strategyFor()) });
    expect(d.status).toBe(201);
    expect(d.body.state).toBe("awaiting_approval");
    expect(d.body.sources).toMatchObject({ trade: { source: "template" }, interval: { source: "template" } }); // 6.9 adds lane:<conn> entries
    expect(d.body.lanes).toEqual({ venue: { orb_id: orb.id, source: "chosen" } }); // one orb in the sector: the lane is chosen for you (M4)
    expect(d.body.assets).toEqual(["x:ok-ok", "x:USDC"]);
    expect(d.body.trade.spot.qty).toEqual(QTY);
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
    const mine = await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, sector_id: orb.sector_id, interval: "2s" });
    expect(mine.body.interval).toBe("2s");
    expect(mine.body.sources.interval.source).toBe("you");
    // A list the template doesn't trade, and a trade spot can't open with, are refused before you approve.
    expect((await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, sector_id: orb.sector_id, trade: { spot: { ...TRADE.spot, assets: ["paper:eth", "paper:usdc"] } } })).status).toBe(400);
    const sell = await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, sector_id: orb.sector_id, trade: { spot: { ...TRADE.spot, side: "sell" } } });
    expect(sell.status).toBe(400);
    expect(sell.body.error).toContain("spot can't open with a sell");
    const bare = (await recipe(h, {})).body;
    const missing = await h.call("POST", "/deployments", { command_id: cmd(), version_id: bare.version_id, sector_id: orb.sector_id });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toContain("interval");
    expect(missing.body.error).toContain("trade");
    // Declining ends it; nothing ran.
    const d = (await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, sector_id: orb.sector_id })).body;
    expect((await h.call("POST", `/deployments/${d.id}/decline`)).body.state).toBe("stopped");
    expect((await h.call("POST", `/deployments/${d.id}/approve`, { values_hash: d.values_hash })).status).toBe(409);
  }, 30_000);

  test("a deployment that would open with a sell is refused before you approve: spot can't short", async () => {
    const { h, orb } = await setup();
    const t = (await template(h, ALWAYS, NEVER)).body;
    const r = await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, sector_id: orb.sector_id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "sell", qty: QTY } }, interval: "1s" });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("spot can't open with a sell");
  }, 30_000);
});

describe("the bus moves it", () => {
  test("the app hears the journal as it happens, and the bus shows what moves", async () => {
    const { h, orb, sector, dir } = await setup();
    const token = readFileSync(join(dir, "api.token"), "utf8");
    const port = h.events.find((e) => e.event === "listening").port;
    const res = await fetch(`http://127.0.0.1:${port}/sectors/${sector.id}/stream`, { headers: { authorization: `Bearer ${token}` } });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } } });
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
    const { h, orb, sector, dir, threads } = await setup();
    await until(async () => (await journal(h, sector)).some((e) => e.type === "reconcile.baseline"), 8000, "a baseline");
    await h.kill();
    const b = await host(dir, threads);
    await until(async () => ((await b.call("GET", "/bus")).body.room_counts[`statement.${orb.id}`] ?? 0) > 0, 8000, "a statement after the boot");
  }, 30_000);

  test("a statement a thread broadcast is what gets compared: no read from the host", async () => {
    const { h, orb, sector } = await setup();
    await until(async () => (await journal(h, sector)).some((e) => e.type === "reconcile.baseline"), 8000, "a baseline");
    const stats = (await h.call("GET", "/bus")).body;
    expect(stats.room_counts[`statement.${orb.id}`]).toBeGreaterThan(0);
    // Reconciliation hears the statement room since build plan 6.2a.
    expect(stats.rooms.map((s: any) => s.name)).toContain("reconciliation");
  }, 20_000);
});

describe("thresholds", () => {
  test("a reduce threshold kills new risk while violated and lifts when clear", async () => {
    const { h, orb, sector } = await setup();
    // Opened first: with the threshold already there, the door would have refused this trade.
    const m = (await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } } })).body;
    await h.call("PUT", `/sectors/${sector.id}/policy`, {
      thresholds: [{ id: "one-at-a-time", code: "open_missions > 0", effect: "reduce" }],
    });
    await until(async () => (await h.call("GET", `/sectors/${sector.id}/kills`)).body.some((x: any) => x.id === `threshold_reduce:sector-${sector.id}:one-at-a-time`), 8000, "the kill");
    expect((await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, trade: { spot: { assets: ["x:ok-b", "x:USDC"], side: "buy", qty: QTY } } })).status).toBe(409);
    await h.call("POST", `/missions/${m.id}/close`, { part: 1 });
    await until(async () => !(await h.call("GET", `/sectors/${sector.id}/kills`)).body.length, 8000, "the kill to lift");
  });

  test("a flatten threshold closes everything and stands until you lift it", async () => {
    const { h, orb, sector } = await setup();
    const m = (await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } } })).body;
    await h.call("PUT", `/sectors/${sector.id}/policy`, { thresholds: [{ id: "stop-all", code: "fills > 0", effect: "flatten" }] });
    await until(async () => (await h.call("GET", `/missions/${m.id}`)).body.state === "closed", 8000, "the close");
    const kills = (await h.call("GET", `/sectors/${sector.id}/kills`)).body;
    expect(kills.map((x: any) => [x.reason, x.level])).toEqual([["threshold_flatten", "flatten"]]);
    // It ends when you say so, not when the threshold clears.
    expect((await h.call("POST", `/sectors/${sector.id}/lift`, { id: kills[0].id })).status).toBe(200);
  });

  // proves: laws/kill-switch.8
  test("a crash after a flatten threshold's kill and before its closes: the kill stands, and the next boot closes (build plans 0.5 and 1.1)", async () => {
    const { h, orb, sector, dir, threads } = await setup({ AGENTIX_FAIL_POINTS: "reflex.threshold.before-close=crash" });
    const m = (await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } } })).body;
    await until(async () => (await h.call("GET", `/missions/${m.id}`)).body.state === "live", 8000, "the entry to fill");
    await h.call("PUT", `/sectors/${sector.id}/policy`, { thresholds: [{ id: "stop-all", code: "fills > 0", effect: "flatten" }] });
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
    const { h, orb, sector } = await setup({}, "paper-net", ["paper-dex"]);
    const qty = { amount: "250000000000000000", asset: "paper:eth", decimals: 18 };
    const m = (await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, trade: { spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty } } })).body;
    await until(async () => (await h.call("GET", `/missions/${m.id}`)).body.state === "live", 8000, "live");
    const bal = (await h.call("GET", `/orbs/${orb.id}/balances`)).body.balances;
    expect(bal.find((b: any) => b.asset === "paper:eth").amount).toBe("249750000000000000"); // less the fee, taken from the coin bought
    expect(BigInt(bal.find((b: any) => b.asset === "paper:usdc").amount)).toBeLessThan(100000000000n);
    await Bun.sleep(600);
    expect((await h.call("GET", `/sectors/${sector.id}/kills`)).body).toEqual([]);
    expect((await journal(h, sector)).some((e) => e.type === "reconcile.baseline")).toBe(true);
  });

  test("money that moved with no action kills new risk on the orb until you accept it", async () => {
    const { h, orb, sector, dir } = await setup({}, "drift-net", ["fault-dex"]);
    await until(async () => (await journal(h, sector)).some((e) => e.type === "reconcile.baseline"), 8000, "a baseline");
    const db = new Database(join(dir, "agentix.db"));
    db.query("INSERT INTO thread_storage (thread, orb_id, data, updated_at, version) VALUES ('drift-net', ?, '{\"drift\":\"-500\"}', 1, 1)").run(orb.id);
    db.close();
    await until(async () => (await h.call("GET", `/sectors/${sector.id}/kills`)).body.some((x: any) => x.reason === "unexplained_money"), 8000, "the kill");
    expect((await journal(h, sector)).find((e) => e.type === "reconcile.unexplained").content.asset).toBe("paper:usdc");
    expect((await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } } })).status).toBe(409);
    await h.call("POST", `/orbs/${orb.id}/accept_balances`);
    expect((await h.call("GET", `/sectors/${sector.id}/kills`)).body).toEqual([]);
    expect((await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } } })).status).toBe(201);
  });

  test("trades on a network that follows its fills never look unexplained", async () => {
    const { h, orb, sector } = await setup({}, "drift-net", ["fault-dex"]);
    for (let i = 0; i < 5; i++) {
      const m = (await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, pair: `ok-ok${i}/USDC`, side: "buy", qty: QTY })).body;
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
    const t = (await h.call("POST", "/tests", { command_id: cmd(), version_id, thread: "fault-dex", trade: { spot: { assets, side, qty: { amount: "100000000000000000", asset: "paper:eth", decimals: 18 } } }, interval: "1s", from, to, ...rest })).body;
    await until(async () => ["done", "failed"].includes((await h.call("GET", `/tests/${t.id}`)).body.state), 20_000, "the test");
    return (await h.call("GET", `/tests/${t.id}`)).body;
  };
  const T0 = Date.UTC(2026, 5, 1);

  test("a test runs, is repeatable to the hash, fills at the next bar's open, and touches no sector", async () => {
    const { h, sector } = await setup();
    const t = (await template(h, RISING, ALWAYS)).body;
    // What a test could leave behind if it touched the sector. Reconciliation writes here on its
    // own schedule, so it isn't counted.
    const traces = async () => (await journal(h, sector)).filter((e) => !e.type.startsWith("reconcile")).length;
    const before = await traces();
    const a = await runStudio(h, t.version_id, T0, T0 + 120_000);
    const b = await runStudio(h, t.version_id, T0, T0 + 120_000);
    expect(a.state).toBe("done");
    expect(a.report.signals.length).toBeGreaterThan(0);
    expect(a.report.fills.length).toBeGreaterThan(1);
    expect(b.report.report_hash).toBe(a.report.report_hash);
    expect(a.report.fidelity_gaps.length).toBeGreaterThan(0);
    // The first fill happens the bar after the signal, at that bar's open plus slippage.
    const firstSignal = a.report.signals[0];
    expect(a.report.fills[0].at).toBe(firstSignal + 1000);
    expect(await traces()).toBe(before);
  }, 60_000);

  test("a cost you leave out takes a default the report names; one you set, you see", async () => {
    const { h } = await setup();
    const t = (await template(h, ALWAYS, ALWAYS)).body;
    const r = (await runStudio(h, t.version_id, T0, T0 + 10_000, ["x:ok-ok", "x:USDC"], { costs: { fee_bps: 25 } })).report;
    expect(r.costs).toEqual({ fee_bps: 25, slippage_bps: 5, delay_ms: 0, volume_share_bps: 10000 });
    expect(r.cost_sources).toEqual({ fee_bps: "you", slippage_bps: "a fixed default", delay_ms: "a fixed default", volume_share_bps: "a fixed default" });
    expect(r.fidelity_gaps.join(" ")).toContain("slippage_bps");
    expect(r.fidelity_gaps.join(" ")).not.toContain("fee_bps");
  }, 30_000);

  test("a range gives one result per combination, with the same trades in each", async () => {
    const { h } = await setup();
    const t = (await template(h, ALWAYS, ALWAYS)).body;
    const r = (await runStudio(h, t.version_id, T0, T0 + 20_000, ["x:ok-ok", "x:USDC"], { costs: { fee_bps: [0, 50], slippage_bps: [0, 10] } })).report;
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
    const r = (await runStudio(h, t.version_id, T0, T0 + 20_000, ["x:ok-ok", "x:USDC"], { costs: { delay_ms: 3000 } })).report;
    expect(r.fills[0].at).toBe(r.signals[0] + 1000 + 3000);
    // A bar here trades 1 ETH, and this order is 0.1: at 2.5% of the volume it takes four bars.
    const part = (await runStudio(h, t.version_id, T0, T0 + 20_000, ["x:ok-ok", "x:USDC"], { costs: { volume_share_bps: 250 } })).report;
    expect(part.fills.slice(0, 4).map((f: any) => f.qty.amount)).toEqual(["25000000000000000", "25000000000000000", "25000000000000000", "25000000000000000"]);
    expect(part.fills.slice(0, 4).map((f: any) => f.at - r.signals[0])).toEqual([1000, 2000, 3000, 4000]);
  }, 30_000);

  test("a stop rests in the engine and fires inside the bar, ahead of an exit that waits for the close", async () => {
    const { h } = await setup();
    // A stop far above a long fires on the next bar, and the exit says yes on every close too.
    const body = { command_id: cmd(), name: "S", blocks: [{ kind: "probe", name: "p", code: ALWAYS }, { kind: "auto_exit", name: "x", code: ALWAYS }], entry: { stop: "close(0) * 100.0" } };
    const t = (await h.call("POST", "/templates", body)).body;
    const r = (await runStudio(h, t.version_id, T0, T0 + 10_000)).report;
    expect(r.fills[1].basis).toBe("stop");
  }, 30_000);

  test("a target closes on the close past it", async () => {
    const { h } = await setup();
    const body = { command_id: cmd(), name: "T", blocks: [{ kind: "probe", name: "p", code: ALWAYS }, { kind: "auto_exit", name: "x", code: NEVER }], entry: { target: "close(0) * 0.5" } };
    const t = (await h.call("POST", "/templates", body)).body;
    const r = (await runStudio(h, t.version_id, T0, T0 + 10_000)).report;
    expect(r.fills[1].side).toBe("sell");
    expect(r.fills[1].basis).toBe("open");
  }, 30_000);

  test("a test can't spend what it doesn't have, and a starting balance says what it has", async () => {
    const { h } = await setup();
    const t = (await template(h, ALWAYS, NEVER)).body;
    const none = (await runStudio(h, t.version_id, T0, T0 + 5000, ["x:ok-ok", "x:USDC"], { starting: [{ amount: "1", asset: "paper:usdc", decimals: 6 }] })).report;
    expect(none.fills).toEqual([]);
    expect(none.refused[0].reason).toContain("not enough paper:usdc");
    const rich = (await runStudio(h, t.version_id, T0, T0 + 5000, ["x:ok-ok", "x:USDC"], { starting: [{ amount: "1000000000000", asset: "paper:usdc", decimals: 6 }] })).report;
    expect(rich.fills.length).toBe(1);
    expect(rich.fidelity_gaps.join(" ")).not.toContain("no starting balance");
    const open = (await runStudio(h, t.version_id, T0, T0 + 5000)).report;
    expect(open.fidelity_gaps.join(" ")).toContain("no starting balance");
  }, 30_000);

  test("it refuses what live refuses, read and never touched: a sell spot can't open, a mode your policy doesn't allow, and a limit in USD priced from your source's history", async () => {
    const { h, orb, sector } = await setup();
    const t = (await template(h, ALWAYS, ALWAYS)).body;
    const sell = (await runStudio(h, t.version_id, T0, T0 + 5000, ["x:ok-ok", "x:USDC"], { orb_id: orb.id, side: "sell" })).report;
    expect(sell.fills).toEqual([]);
    expect(sell.refused[0]).toMatchObject({ step: "kind", reason: expect.stringContaining("spot can't open with a sell") });
    await h.call("PUT", `/sectors/${sector.id}/policy`, { modes: ["perp::isolated"] });
    const mode = (await runStudio(h, t.version_id, T0, T0 + 5000, ["x:ok-ok", "x:USDC"], { orb_id: orb.id })).report;
    expect(mode.refused[0].reason).toBe("your policy doesn't allow spot");
    await h.call("PUT", `/sectors/${sector.id}/policy`, {});
    const long = (await template(h, ALWAYS, NEVER)).body;
    await h.call("PUT", `/orbs/${orb.id}/policy`, { max_per_trade: { asset: "fiat:usd", amount: "1" } });
    const capped = (await runStudio(h, long.version_id, T0, T0 + 5000, ["x:ok-ok", "x:USDC"], { orb_id: orb.id })).report;
    expect(capped.refused[0].reason).toContain("over the limit");
    expect(capped.fidelity_gaps.join(" ")).not.toContain("one dollar");
    // Under a limit that holds it at the coin's real price, it goes: so the price was read, not assumed.
    await h.call("PUT", `/orbs/${orb.id}/policy`, { max_per_trade: { asset: "fiat:usd", amount: "1000000000000" } });
    const room = (await runStudio(h, long.version_id, T0, T0 + 5000, ["x:ok-ok", "x:USDC"], { orb_id: orb.id })).report;
    expect(room.fills.length).toBe(1);
  }, 30_000);

  test("a gate that reads what a test can't give is disarmed the way its need says, and listed as a gap", async () => {
    const { h } = await setup();
    const make = (needs: any) => h.call("POST", "/templates", { command_id: cmd(), name: "Q", needs, blocks: [{ kind: "probe", name: "p", code: ALWAYS }, { kind: "auto_exit", name: "x", code: NEVER }, { kind: "condition", name: "spread", code: 'quote("bid") > 1.0' }] });
    const pass = (await runStudio(h, (await make({ book: { quotes: true, in_test: "pass" } })).body.version_id, T0, T0 + 5000)).report;
    expect(pass.fills.length).toBe(1);
    expect(pass.fidelity_gaps.join(" ")).toContain("bolder than live");
    const block = (await runStudio(h, (await make({ book: { quotes: true, in_test: "block" } })).body.version_id, T0, T0 + 5000)).report;
    expect(block.fills.length).toBe(0);
    expect(block.fidelity_gaps.join(" ")).toContain("blocked every entry");
    // Nothing said: it isn't quietly let through.
    const silent = await runStudio(h, (await make({ book: { quotes: true } })).body.version_id, T0, T0 + 5000);
    expect(silent.state).toBe("failed");
    expect(silent.reason).toContain("doesn't say in_test");
  }, 40_000);

  test("a block can't read what its strategy didn't declare", async () => {
    const { h } = await setup();
    const quote = await h.call("POST", "/templates", { command_id: cmd(), name: "Q", blocks: [{ kind: "probe", name: "p", code: 'quote("bid") > 1.0' }, { kind: "auto_exit", name: "x", code: NEVER }] });
    expect([quote.status, quote.body.error]).toEqual([400, "p reads a quote, and needs has nothing with quotes: true"]);
    const data = await h.call("POST", "/templates", { command_id: cmd(), name: "Q", blocks: [{ kind: "probe", name: "p", code: 'data("news", "score") > 1.0' }, { kind: "auto_exit", name: "x", code: NEVER }] });
    expect(data.status).toBe(400);
    expect(data.body.error).toContain("no news with a data topic");
    expect((await h.call("POST", "/templates", { command_id: cmd(), name: "Q", blocks: [{ kind: "probe", name: "p", code: ALWAYS, live_only: true }, { kind: "auto_exit", name: "x", code: NEVER }] })).status).toBe(400);
  }, 30_000);

  test("a sweep runs one strategy over a range of a named value, ranked, with its warm-up right for each", async () => {
    const { h } = await setup();
    const body = { command_id: cmd(), name: "W", values: { n: 2, far: 0.5 }, blocks: [{ kind: "probe", name: "p", code: "close(0) > sma(close, n, 0)" }, { kind: "auto_exit", name: "x", code: "bars_held > n" }], entry: { stop: "close(0) * far" } };
    const t = (await h.call("POST", "/templates", body)).body;
    expect((await h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "fault-dex", trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1s", from: T0, to: T0 + 5000, sweep: { nobody: [1] } })).status).toBe(400);
    expect((await h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "fault-dex", trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1s", from: T0, to: T0 + 5000, sweep: { n: [1.5] } })).status).toBe(400);
    const r = (await runStudio(h, t.version_id, T0, T0 + 60_000, ["x:ok-ok", "x:USDC"], { sweep: { n: [2, 30] } })).report;
    expect(r.values).toEqual({ n: 2, far: 0.5 });
    expect(r.sweep.map((x: any) => x.values.n).sort((a: number, b: number) => a - b)).toEqual([2, 30]);
    const made = r.sweep.map((x: any) => BigInt(x.realized));
    expect([...made].sort((a: bigint, b: bigint) => (a === b ? 0 : a > b ? -1 : 1))).toEqual(made);
    // A value is a lookback, so the longest one had its warm-up read: it can say from the first bar.
    expect(r.fidelity_gaps.join(" ")).not.toContain("couldn't say");
    expect(r.sweep.find((x: any) => x.values.n === 30).fills).toBeGreaterThan(0);
    // Each entry is what that value gives when run alone, warm-up and all.
    for (const n of [2, 30]) {
      const alone = (await runStudio(h, t.version_id, T0, T0 + 60_000, ["x:ok-ok", "x:USDC"], { values: { n } })).report;
      const swept = r.sweep.find((x: any) => x.values.n === n);
      expect([n, swept.fills]).toEqual([n, alone.fills.length]);
      expect(swept.realized).toBe(Object.values(alone.realized)[0] ?? "0");
    }
    expect(r.sweep[0].realized).not.toBe(r.sweep[1].realized);
  }, 40_000);

  test("a deployment fills a named value and pins approval to its values_hash", async () => {
    const { h, orb } = await setup();
    const t = (await h.call("POST", "/templates", { command_id: cmd(), name: "V", values: { level: 1000000 }, blocks: [{ kind: "probe", name: "p", code: "close(0) > level" }, { kind: "auto_exit", name: "x", code: NEVER }] })).body;
    expect((await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, orb_id: orb.id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1s", values: { nobody: 1 } })).status).toBe(400);
    const d = (await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, orb_id: orb.id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1s", values: { level: 1 } })).body;
    expect(d.sources.level.source).toBe("you");
    // What you approve includes it: another value is another thing to approve.
    const other = (await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, sector_id: orb.sector_id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1s", values: { level: 2 } })).body;
    expect(other.values_hash).not.toBe(d.values_hash);
    await h.call("POST", `/deployments/${other.id}/decline`, {});
    const approved = await h.call("POST", `/deployments/${d.id}/approve`, { values_hash: d.values_hash });
    expect(approved.body.state).toBe("deployed");
  }, 30_000);

  test("every need is met at deploy, or refused by name", async () => {
    const { h, orb } = await setup();
    const make = (extra: any) => h.call("POST", "/templates", { command_id: cmd(), name: "N", blocks: [{ kind: "probe", name: "p", code: ALWAYS }, { kind: "auto_exit", name: "x", code: NEVER }], ...extra });
    const deployIt = async (t: any) => h.call("POST", "/deployments", { command_id: cmd(), version_id: t.body.version_id, sector_id: orb.sector_id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1s" });
    const week = await deployIt(await make({ blocks: [{ kind: "probe", name: "p", code: 'close("2w", 0) > 1.0' }, { kind: "auto_exit", name: "x", code: NEVER }] }));
    expect([week.status, week.body.error]).toEqual([400, "p needs 2w bars, and nothing here offers it"]);
    const news = await deployIt(await make({ needs: { news: { data: "nobody-publishes", in_test: "pass" } }, blocks: [{ kind: "probe", name: "p", code: 'data("news", "score") > 1.0' }, { kind: "auto_exit", name: "x", code: NEVER }] }));
    expect([news.status, news.body.error]).toEqual([400, "p needs the nobody-publishes topic, and nothing here offers it"]);
    const limit = await deployIt(await make({ needs: { spot: { trade: { order_types: ["limit"] } } } }));
    expect([limit.status, limit.body.error]).toEqual([400, "spot needs limit orders, and the orb's thread doesn't declare them"]);
  }, 30_000);

  test("a year of one-minute bars runs in one sandbox, and fast", async () => {
    const { h } = await setup();
    const t = (await template(h, "close(0) > highest(high, 20, 1)", "close(0) < sma(close, 20, 1)")).body;
    const from = Date.UTC(2025, 0, 1);
    const started = Date.now();
    const run = (await h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "paper-dex", trade: { spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "1000000", asset: "paper:eth", decimals: 18 } } }, interval: "1m", from, to: from + 365 * 86_400_000 })).body;
    await until(async () => ["done", "failed"].includes((await h.call("GET", `/tests/${run.id}`)).body.state), 110_000, "the year");
    const done = (await h.call("GET", `/tests/${run.id}`)).body;
    expect(done.reason ?? null).toBeNull();
    expect(done.report.bars).toBe(525_600);
    console.log(`a year of 1m bars: ${Date.now() - started} ms, ${done.report.fills.length} fills`);
    expect(Date.now() - started).toBeLessThan(100_000);
  }, 120_000);

  test("a coin held by one mission does not block another on the same orb (S5 withdrawn; state-machine.mdx:516)", async () => {
    const { h, orb } = await setup();
    const first = await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } } });
    expect(first.status).toBe(201);
    await until(async () => (await h.call("GET", `/missions/${first.body.id}`)).body.state === "live", 10_000, "first mission live");
    const again = await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } } });
    expect(again.status).toBe(201);
    expect(again.body.id).not.toBe(first.body.id);
  }, 30_000);

  test("a test leaves no row but its own, and opens no second database (build plan 0.3)", async () => {
    const { h, dir, sector } = await setup();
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
    const r = await runStudio(h, t.version_id, T0, T0 + 120_000);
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
    const { h, dir, threads } = await setup();
    const t = (await template(h, RISING, ALWAYS)).body;
    await h.kill();
    const db = new Database(join(dir, "agentix.db"));
    db.query(`INSERT INTO tests (version_id, setup, state, command_id, command_hash, created_at) VALUES (?, '{}', 'running', 'x', 'x', 1)`).run(t.version_id);
    db.close();
    const b = await host(dir, threads);
    expect((await b.call("GET", "/tests/1")).body.state).toBe("failed");
    const q = (await b.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "fault-dex", trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1s", from: T0, to: T0 + 3_600_000 })).body;
    await b.call("POST", `/tests/${q.id}/cancel`);
    await until(async () => (await b.call("GET", `/tests/${q.id}`)).body.state === "cancelled", 10_000, "cancelled");
  }, 40_000);

  // A stop and a take profit inside one bar (build plan 9.4b): the tie. On the fault tape at
  // interval 1h, bar 16 is the tie bar for close(0) * 0.99 / close(0) * 1.05 levels taken at the
  // entry close. A test with both levels reads the smaller bars of its own, even when no block reads
  // them, settling from the smaller bars, whose first touching is the low side, so the stop still
  // fills and nothing is guessed. (The guess path with no smaller bars at all is exercised directly
  // by runBatch in tests/tie.test.ts.)
  test("with no block reading smaller bars, the test fetches them itself and settles from them: the stop fills and nothing is guessed", async () => {
    const { h } = await setup();
    const tpl = { command_id: cmd(), name: "T", blocks: [{ kind: "probe", name: "probe", code: ALWAYS }, { kind: "auto_exit", name: "exit", code: NEVER }], entry: { stop: "close(0) * 0.99", target: "close(0) * 1.05" } };
    const t = (await h.call("POST", "/templates", tpl)).body;
    const body = (await h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "fault-dex", trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "100000000000000000", asset: "paper:eth", decimals: 18 } } }, interval: "1h", from: T0, to: T0 + 17 * 3_600_000 })).body;
    await until(async () => ["done", "failed"].includes((await h.call("GET", `/tests/${body.id}`)).body.state), 60_000, "the test");
    const r = (await h.call("GET", `/tests/${body.id}`)).body;
    expect(r.report.fills[1].basis).toBe("stop");
    expect(r.report.fidelity_gaps.some((g: string) => g.includes("stop and a take profit"))).toBe(false);
  }, 120_000);

  test("with 1m bars read by a block, the tie settles from the smaller bars: the low side touched first, so the stop still fills and nothing is guessed", async () => {
    const { h } = await setup();
    const body = { command_id: cmd(), name: "S", blocks: [{ kind: "probe", name: "p", code: "close(0) > 0 ? close(\"1m\", 0) > 0 : false" }, { kind: "auto_exit", name: "x", code: NEVER }], entry: { stop: "close(0) * 0.99", target: "close(0) * 1.05" } };
    const t = (await h.call("POST", "/templates", body)).body;
    const b = (await h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "fault-dex", trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "100000000000000000", asset: "paper:eth", decimals: 18 } } }, interval: "1h", from: T0, to: T0 + 17 * 3_600_000 })).body;
    await until(async () => ["done", "failed"].includes((await h.call("GET", `/tests/${b.id}`)).body.state), 60_000, "the test");
    const run = (await h.call("GET", `/tests/${b.id}`)).body;
    expect(run.report.fills[1].basis).toBe("stop");
    expect(run.report.fidelity_gaps.some((g: string) => g.includes("stop and a take profit"))).toBe(false);
  }, 120_000);
});

describe("paper market data", () => {
  test("paper-dex refuses a last-N read and serves from/to the same way every time", async () => {
    const { h, orb } = await setup({}, "paper-net", ["paper-dex"]);
    const t = (await template(h, ALWAYS, NEVER)).body;
    const from = Date.UTC(2026, 5, 1);
    const run = () => h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "paper-dex", trade: { spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 18 } } }, interval: "1h", from, to: from + 48 * 3_600_000 });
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

describe("the old blocks and their expressions", () => {
  test("fire on the same bars", async () => {
    const { load, wasmFile } = await import("../../packages/tradespace/src/strategy/reflex/cel_wasm/load");
    const cel = await load(await Bun.file(wasmFile).arrayBuffer());
    // The seeded walk paper-dex serves, shaped so these cross often.
    let seed = 7;
    const r = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    let price = 130;
    const bars: [number, number, number, number, number, number][] = Array.from({ length: 400 }, (_, i) => {
      const open = price;
      price = open * (1 + (r() - 0.5) * 0.04);
      return [i * 60_000, open, Math.max(open, price) * 1.001, Math.min(open, price) * 0.999, price, 100 + r() * r() * 1000];
    });
    const pairs: [string, (b: typeof bars) => boolean][] = [
      ["close(0) > close(1) && close(0) > 105", (b) => b.at(-1)![4] > b.at(-2)![4] && b.at(-1)![4] > 105],
      ["close(0) > highest(high, 20, 1)", (b) => b.at(-1)![4] > Math.max(...b.slice(-21, -1).map((x) => x[2]))],
      ["close(0) < sma(close, 20, 0)", (b) => b.at(-1)![4] < b.slice(-20).reduce((n, x) => n + x[4], 0) / 20],
      ["volume(0) > 1.5 * sma(volume, 20, 1)", (b) => b.at(-1)![5] > 1.5 * (b.slice(-21, -1).reduce((n, x) => n + x[5], 0) / 20)],
    ];
    for (const [code, old] of pairs) {
      const warm = cel.check("probe", code).warm_up;
      const inCel: number[] = [];
      const inJs: number[] = [];
      for (let i = warm; i <= bars.length; i++) {
        const seen = bars.slice(i - warm, i);
        if (cel.evaluate("probe", code, seen).value === true) inCel.push(i);
        if (old(seen)) inJs.push(i);
      }
      expect(inCel.length).toBeGreaterThan(5);
      expect(inCel).toEqual(inJs);
    }
  });
});

test("history reads page back and return bars and data in time order", async () => {
  // proves: threads/tools/bars.7, threads/tools/items.2
  const { readBars } = await import("../src/reflex/bars");
  const { readData } = await import("../src/reflex/needs");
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
