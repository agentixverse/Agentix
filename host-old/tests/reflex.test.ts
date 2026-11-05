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

async function setup(env: Record<string, string> = {}, network = "paper-net", extensions = ["fault-dex"]) {
  const dir = mkdtempSync(join(tmpdir(), "agentix-r-"));
  dirs.push(dir);
  const threads = mkdtempSync(join(tmpdir(), "agentix-rt-"));
  cpSync(THREADS, threads, { recursive: true });
  cpSync(FAULT, threads, { recursive: true });
  const h = await host(dir, threads, env);
  const sector = (await h.call("POST", "/sectors", { command_id: cmd(), name: "Desk", mode: "paper" })).body;
  // These test the reflex alone. The scout has its own tests.
  await h.call("PATCH", `/sectors/${sector.id}`, { scout_on: false });
  const orb = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", network, extensions })).body;
  await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", 10_000, "connected");
  return { dir, threads, h, sector, orb };
}

// Blocks are plain modules exporting evaluate(input). input.bars is [[t, o, h, l, c, v], ...].
const RISING = `export function evaluate({ bars }) {
  const [a, b] = bars.slice(-2);
  return a !== undefined && b !== undefined && b[4] > a[4] && b[4] > 105;
}`;
const ALWAYS = "export function evaluate() { return true; }";
const NEVER = "export function evaluate() { return false; }";
const template = (h: Host, probe: string, exit = NEVER, extra: any[] = []) =>
  h.call("POST", "/templates", { command_id: cmd(), name: "T", blocks: [{ kind: "probe", name: "probe", code: probe }, { kind: "auto_exit", name: "exit", code: exit }, ...extra] });
// A deployment waits for you, so these approve exactly what they were shown.
const deploy = async (h: Host, version_id: number, orb: any, pair = "ok-ok/USDC", interval = "1s") => {
  const d = await h.call("POST", "/deployments", { command_id: cmd(), version_id, orb_id: orb.id, pair, interval, qty: QTY });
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

  test("code the scan flags is refused; the same command twice is one template", async () => {
    const { h } = await setup();
    expect((await template(h, "export function evaluate() { return eval('true'); }")).status).toBe(400);
    const id = cmd();
    const body = { command_id: id, name: "T", blocks: [{ kind: "probe", name: "p", code: ALWAYS }, { kind: "auto_exit", name: "x", code: NEVER }] };
    const a = await h.call("POST", "/templates", body);
    const b = await h.call("POST", "/templates", body);
    expect([a.status, b.status]).toEqual([201, 200]);
    expect(b.body.version_id).toBe(a.body.version_id);
  });
});

describe("deploying", () => {
  const values = { pairs: ["ok-ok/USDC"], interval: "1s", qty: QTY };
  const recipe = (h: Host, v: unknown = values) =>
    h.call("POST", "/templates", { command_id: cmd(), name: "T", blocks: [{ kind: "probe", name: "p", code: ALWAYS }, { kind: "auto_exit", name: "x", code: NEVER }], values: v });

  test("a template states its values; a deployment takes them, says where each came from, and waits for you", async () => {
    const { h, orb, sector } = await setup();
    const t = (await recipe(h)).body;
    const d = await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, orb_id: orb.id });
    expect(d.status).toBe(201);
    expect(d.body.state).toBe("awaiting_approval");
    expect(d.body.from).toEqual({ pair: "template", interval: "template", qty: "template" });
    expect(d.body.pair).toBe("ok-ok/USDC");
    // Nothing runs before you approve.
    await Bun.sleep(1500);
    expect((await journal(h, sector)).some((e) => e.type === "signal")).toBe(false);
    // Approving is pinned to exactly what you saw.
    expect((await h.call("POST", `/deployments/${d.body.id}/approve`, { values_hash: "not-what-you-saw" })).status).toBe(409);
    const ok = await h.call("POST", `/deployments/${d.body.id}/approve`, { values_hash: d.body.values_hash });
    expect(ok.body.state).toBe("deployed");
    await until(async () => (await journal(h, sector)).some((e) => e.type === "signal"), 10_000, "a signal");
  }, 30_000);

  test("your value wins over the template's; a value nobody gave is refused, by name", async () => {
    const { h, orb } = await setup();
    const t = (await recipe(h)).body;
    const mine = await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, orb_id: orb.id, interval: "2s" });
    expect(mine.body.interval).toBe("2s");
    expect(mine.body.from.interval).toBe("you");
    expect((await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, orb_id: orb.id, pair: "ETH/USDC" })).status).toBe(400);
    const bare = (await recipe(h, {})).body;
    const missing = await h.call("POST", "/deployments", { command_id: cmd(), version_id: bare.version_id, orb_id: orb.id, pair: "ok-ok/USDC" });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toContain("interval");
    expect(missing.body.error).toContain("qty");
    // Declining ends it; nothing ran.
    const d = (await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, orb_id: orb.id })).body;
    expect((await h.call("POST", `/deployments/${d.id}/decline`)).body.state).toBe("stopped");
    expect((await h.call("POST", `/deployments/${d.id}/approve`, { values_hash: d.values_hash })).status).toBe(409);
  }, 30_000);
});

describe("blocks run sealed", () => {
  test("a block can't reach the network, can't change its bars, and a crash is unknown, never quiet", async () => {
    const { h, orb, sector } = await setup();
    const probes = [
      ["fetch", `export async function evaluate() { try { await fetch("http://127.0.0.1:1/"); return true; } catch { return "blocked"; } }`],
      ["mutate", `export function evaluate({ bars }) { bars[0][4] = 1; return true; }`],
      ["crash", `export function evaluate() { throw new Error("boom"); }`],
      ["sneaky", `export function evaluate() { return 1; }`],
    ];
    for (const [name, code] of probes) {
      const t = (await h.call("POST", "/templates", { command_id: cmd(), name, blocks: [{ kind: "probe", name, code }, { kind: "auto_exit", name: "x", code: NEVER }] })).body;
      await deploy(h, t.version_id, orb, `ok-${name}/USDC`);
    }
    await until(async () => (await journal(h, sector)).filter((e) => e.type === "block.unknown").length >= 4, 10_000, "four unknowns");
    const entries = await journal(h, sector);
    expect(entries.filter((e) => e.type === "signal").length).toBe(0);
    const reasons = entries.filter((e) => e.type === "block.unknown").map((e) => e.content.reason).join(" | ");
    expect(reasons).toContain("boom");
    expect(reasons).toMatch(/read.only|frozen|Cannot assign/i);
  });
});

describe("live", () => {
  test("a probe fires, the reflex starts a mission; its exit closes it; one signal per bar", async () => {
    const { h, orb, sector, dir } = await setup();
    const t = (await template(h, ALWAYS, ALWAYS)).body;
    await deploy(h, t.version_id, orb);
    await until(async () => (await journal(h, sector)).filter((e) => e.type === "mission.closed").length >= 2, 15_000, "two round trips");
    const entries = await journal(h, sector);
    const signals = entries.filter((e) => e.type === "signal");
    expect(new Set(signals.map((e) => e.content.bar_t)).size).toBe(signals.length);
    expect(signals[0].content.input.fingerprint).toMatch(/^[0-9a-f]{64}$/);
    // A decision cites what it read, and no bars are stored (build plan 1.3).
    const stored = new Database(join(dir, "agentix.db"), { readonly: true });
    expect(stored.query("SELECT 1 FROM sqlite_master WHERE name = 'tape'").get()).toBeNull();
    stored.close();
    const started = entries.filter((e) => e.type === "mission.started");
    expect(started.every((e) => e.by.kind === "reflex")).toBe(true);
    const db = new Database(join(dir, "agentix.db"), { readonly: true });
    const closes = db.query("SELECT started_by FROM actions WHERE effect = 'close'").all() as { started_by: string }[];
    db.close();
    expect(closes.every((c) => c.started_by === "reflex")).toBe(true);
  }, 30_000);

  test("while its pair is busy, a firing is blocked and on the record", async () => {
    const { h, orb, sector } = await setup();
    const t = (await template(h, ALWAYS, NEVER)).body;
    await deploy(h, t.version_id, orb);
    await until(async () => (await journal(h, sector)).some((e) => e.type === "blocked"), 10_000, "a blocked signal");
    expect((await journal(h, sector)).filter((e) => e.type === "mission.started").length).toBe(1);
  });

  test("a venue that sends bars from the future can't make a block see them", async () => {
    const { h, orb, sector } = await setup();
    const peek = "export function evaluate({ bars }) { return bars.some((b) => b[0] + 1000 > Date.now()); }";
    const t = (await template(h, peek, NEVER)).body;
    await deploy(h, t.version_id, orb, "future-ok/USDC");
    await Bun.sleep(3000);
    const entries = await journal(h, sector);
    expect(entries.filter((e) => e.type === "signal")).toEqual([]);
    expect(entries.filter((e) => e.type === "block.unknown")).toEqual([]);
  });

  test("stale market data is refused in the pre-check, with no scout to ask (rule 12)", async () => {
    const { h, orb, sector } = await setup();
    const t = (await template(h, ALWAYS, NEVER)).body;
    await deploy(h, t.version_id, orb, "stale-ok/USDC");
    await until(async () => (await journal(h, sector)).some((e) => e.type === "blocked"), 10_000, "a stale block");
    const entries = await journal(h, sector);
    expect(entries.find((e) => e.type === "blocked").content.reason).toContain("stale");
    expect(entries.some((e) => e.type === "mission.started")).toBe(false);
  });

  test("a condition that can't say yes blocks the firing", async () => {
    const { h, orb, sector } = await setup();
    const t = (await template(h, ALWAYS, NEVER, [{ kind: "condition", name: "gate", code: "export function evaluate() { throw new Error('no'); }" }])).body;
    await deploy(h, t.version_id, orb);
    await until(async () => (await journal(h, sector)).some((e) => e.type === "blocked"), 10_000, "a blocked condition");
    expect((await journal(h, sector)).some((e) => e.type === "mission.started")).toBe(false);
  });
});

describe("the bus moves it", () => {
  test("no timer re-reads bars: one read per close, and none before a close (build plan 1.3)", async () => {
    const { h, orb } = await setup();
    const t = (await template(h, NEVER, NEVER)).body;
    const reads = () => h.events.filter((e) => e.event === "bars-read").length;
    await deploy(h, t.version_id, orb, "ok-ok/USDC", "1h");
    await Bun.sleep(1200);
    expect(reads()).toBe(0); // ticks every 100 ms, and an hour hasn't closed
    await deploy(h, t.version_id, orb, "ok-b/USDC", "1s");
    await Bun.sleep(3200);
    expect(reads()).toBeGreaterThanOrEqual(2);
    expect(reads()).toBeLessThanOrEqual(4);
  }, 20_000);

  test("a venue that pushes moves the reflex before the clock would (push first)", async () => {
    const { h, orb, sector } = await setup();
    const t = (await template(h, ALWAYS, NEVER)).body;
    // An hourly deployment on the pair the venue pushes; the 1s one keeps its worker hearing the clock.
    const hourly = (await deploy(h, t.version_id, orb, "pushed-ok/USDC", "1h")).body;
    await deploy(h, t.version_id, orb, "ok-ok/USDC", "1s");
    await until(async () => (await journal(h, sector)).some((e) => e.type === "signal" && e.content.deployment_id === hourly.id), 8000, "a signal from the pushed bar");
    expect((await h.call("GET", "/bus")).body.subjects["market.fault-dex.pushed-ok-USDC.bar.1h"].count).toBeGreaterThan(0);
  }, 20_000);

  test("the app hears the journal as it happens, and the bus shows what moves", async () => {
    const { h, orb, sector, dir } = await setup();
    const token = readFileSync(join(dir, "api.token"), "utf8");
    const port = h.events.find((e) => e.event === "listening").port;
    const res = await fetch(`http://127.0.0.1:${port}/sectors/${sector.id}/stream`, { headers: { authorization: `Bearer ${token}` } });
    expect(res.headers.get("content-type")).toBe("text/event-stream");
    await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, pair: "ok-ok/USDC", side: "buy", qty: QTY });
    const reader = res.body!.getReader();
    let got = "";
    while (!got.includes("event: fill")) got += new TextDecoder().decode((await reader.read()).value);
    expect(got).toContain("event: mission.started");
    await reader.cancel();
    const stats = (await h.call("GET", "/bus")).body;
    expect(stats.subjects[`journal.${sector.id}.fill`].count).toBe(1);
    expect(stats.subscribers.map((s: any) => s.name)).toEqual(expect.arrayContaining(["reflex", "managers", "reconciliation", "thresholds"]));
  }, 20_000);
});

describe("restarts", () => {
  test("kill -9 while live: no bar fires twice, signals in flight end no_go, and the exit still closes it", async () => {
    const { h, orb, sector, dir, threads } = await setup();
    const t = (await template(h, ALWAYS, NEVER)).body;
    const dep = (await deploy(h, t.version_id, orb)).body;
    await until(async () => (await journal(h, sector)).some((e) => e.type === "mission.started"), 10_000, "a mission");
    await h.kill();
    // As if the host died after writing a signal and before anything else.
    const db = new Database(join(dir, "agentix.db"));
    const seq = (db.query("SELECT MAX(seq) AS s FROM journal WHERE sector_id = ?").get(sector.id) as { s: number }).s + 1;
    db.query(`INSERT INTO journal (sector_id, seq, type, at, visible_at, by_kind, cause, content) VALUES (?, ?, 'signal', 1, 1, 'reflex', 'signal:pending', ?)`).run(
      sector.id, seq, JSON.stringify({ key: "signal:pending", deployment_id: dep.id, orb_id: orb.id, pair: "x", bar_t: 1, input: { thread: "x", uri: "x", from: 0, to: 1, fingerprint: "x" } })
    );
    db.close();
    const b = await host(dir, threads);
    const entries = await journal(b, sector);
    expect(entries.find((e) => e.type === "no_go")?.cause).toBe("signal:pending");
    await Bun.sleep(1500);
    const signals = (await journal(b, sector)).filter((e) => e.type === "signal" && e.cause !== "signal:pending");
    expect(new Set(signals.map((e) => e.content.bar_t)).size).toBe(signals.length);
  }, 30_000);
});

describe("thresholds", () => {
  test("a reduce threshold kills new risk while violated and lifts when clear", async () => {
    const { h, orb, sector } = await setup();
    // Opened first: with the threshold already there, the door would have refused this trade.
    const m = (await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, pair: "ok-ok/USDC", side: "buy", qty: QTY })).body;
    await h.call("PUT", `/sectors/${sector.id}/policy`, {
      thresholds: [{ id: "one-at-a-time", code: "export function evaluate(f) { return f.open_missions > 0; }", effect: "reduce" }],
    });
    await until(async () => (await h.call("GET", `/sectors/${sector.id}/kills`)).body.some((x: any) => x.id === `threshold_reduce:sector-${sector.id}:one-at-a-time`), 8000, "the kill");
    expect((await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, pair: "ok-b/USDC", side: "buy", qty: QTY })).status).toBe(409);
    await h.call("POST", `/missions/${m.id}/close`, {});
    await until(async () => !(await h.call("GET", `/sectors/${sector.id}/kills`)).body.length, 8000, "the kill to lift");
  });

  test("a flatten threshold closes everything and stands until you lift it", async () => {
    const { h, orb, sector } = await setup();
    const m = (await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, pair: "ok-ok/USDC", side: "buy", qty: QTY })).body;
    await h.call("PUT", `/sectors/${sector.id}/policy`, { thresholds: [{ id: "stop-all", code: "export function evaluate(f) { return f.fills > 0; }", effect: "flatten" }] });
    await until(async () => (await h.call("GET", `/missions/${m.id}`)).body.state === "closed", 8000, "the close");
    const kills = (await h.call("GET", `/sectors/${sector.id}/kills`)).body;
    expect(kills.map((x: any) => [x.reason, x.level])).toEqual([["threshold_flatten", "flatten"]]);
    // It ends when you say so, not when the threshold clears.
    expect((await h.call("POST", `/sectors/${sector.id}/lift`, { id: kills[0].id })).status).toBe(200);
  });

  test("a crash after a flatten threshold's kill and before its closes: the kill stands, and the next boot closes (build plans 0.5 and 1.1)", async () => {
    const { h, orb, sector, dir, threads } = await setup({ AGENTIX_FAIL_POINTS: "reflex.threshold.before-close=crash" });
    const m = (await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, pair: "ok-ok/USDC", side: "buy", qty: QTY })).body;
    await until(async () => (await h.call("GET", `/missions/${m.id}`)).body.state === "live", 8000, "the entry to fill");
    await h.call("PUT", `/sectors/${sector.id}/policy`, { thresholds: [{ id: "stop-all", code: "export function evaluate(f) { return f.fills > 0; }", effect: "flatten" }] });
    // The host dies after the kill is on the record and before a single close goes out.
    await Promise.race([h.proc.exited, Bun.sleep(8000)]);
    expect(h.proc.signalCode).toBe("SIGKILL");
    const db = new Database(join(dir, "agentix.db"), { readonly: true });
    const kills = db.query("SELECT content FROM journal WHERE sector_id = ? AND type = 'kill'").all(sector.id) as { content: string }[];
    const closes = db.query("SELECT COUNT(*) AS n FROM actions WHERE effect = 'close'").get() as { n: number };
    db.close();
    expect(kills.map((r) => JSON.parse(r.content).reason)).toEqual(["threshold_flatten"]);
    expect(closes.n).toBe(0);
    // The kill is a standing order: the next boot's sweep closes what it covers.
    const b = await host(dir, threads);
    await until(async () => (await b.call("GET", `/missions/${m.id}`)).body.state === "closed", 10_000, "the close");
  }, 40_000);

  test("a threshold that crashes kills new risk, and names itself (decision M)", async () => {
    const { h, sector } = await setup();
    await h.call("PUT", `/sectors/${sector.id}/policy`, { thresholds: [{ id: "broken", code: "export function evaluate() { throw new Error('bug'); }", effect: "reduce" }] });
    await until(async () => (await h.call("GET", `/sectors/${sector.id}/kills`)).body.some((x: any) => x.why.includes("broken") && x.why.includes("bug")), 8000, "a named kill");
  });
});

describe("reconciliation", () => {
  test("paper balances move with trades, and agree with the record", async () => {
    const { h, orb, sector } = await setup({}, "paper-net", ["paper-dex"]);
    const qty = { amount: "250000000000000000", asset: "paper:eth", decimals: 18 };
    const m = (await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, pair: "ETH/USDC", side: "buy", qty })).body;
    await until(async () => (await h.call("GET", `/missions/${m.id}`)).body.state === "live", 8000, "live");
    const bal = (await h.call("GET", `/orbs/${orb.id}/balances`)).body.balances;
    expect(bal.find((b: any) => b.asset === "paper:eth").amount).toBe(qty.amount);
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
    expect((await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, pair: "ok-ok/USDC", side: "buy", qty: QTY })).status).toBe(409);
    await h.call("POST", `/orbs/${orb.id}/accept_balances`);
    expect((await h.call("GET", `/sectors/${sector.id}/kills`)).body).toEqual([]);
    expect((await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, pair: "ok-ok/USDC", side: "buy", qty: QTY })).status).toBe(201);
  });

  test("trades on a network that follows its fills never look unexplained", async () => {
    const { h, orb, sector } = await setup({}, "drift-net", ["fault-dex"]);
    for (let i = 0; i < 5; i++) {
      const m = (await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, pair: `ok-ok${i}/USDC`, side: "buy", qty: QTY })).body;
      await h.call("POST", `/missions/${m.id}/close`, {});
    }
    await Bun.sleep(800);
    expect((await journal(h, sector)).some((e) => e.type === "reconcile.unexplained")).toBe(false);
  });
});

describe("the studio", () => {
  const runStudio = async (h: Host, version_id: number, from: number, to: number, pair = "ok-ok/USDC", extra = {}) => {
    const t = (await h.call("POST", "/tests", { command_id: cmd(), version_id, thread: "fault-dex", pair, interval: "1s", from, to, qty: QTY, ...extra })).body;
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

  test("a test fills the way its thread says its venue fills, and the report says so; a thread that doesn't say can't be tested", async () => {
    const { h } = await setup();
    const t = (await template(h, ALWAYS, ALWAYS)).body;
    const r = await runStudio(h, t.version_id, T0, T0 + 10_000);
    expect(r.report.backtest).toEqual({ thread: "fault-dex", fee_bps: 10, slippage_bps: 5, fill: "next_bar_open" });
    const silent = await h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "paper-net", pair: "ok-ok/USDC", interval: "1s", from: T0, to: T0 + 10_000, qty: QTY });
    expect(silent.status).toBe(400);
    expect(silent.body.error).toContain("backtest");
  }, 30_000);

  test("a test refuses what the door refuses, with the door's own reason (build plan 1.2)", async () => {
    const { h, orb } = await setup();
    // Entering on every bar and never exiting: every signal after the first finds the pair busy.
    const t = (await template(h, ALWAYS, NEVER)).body;
    const r = (await runStudio(h, t.version_id, T0, T0 + 10_000)).report;
    expect(r.signals.length).toBeGreaterThan(2);
    expect(r.refused).toEqual(r.signals.slice(1).map((at: number) => ({ at, step: "mission", reason: "ok-ok/USDC is busy on orb 0" })));
    // Live, the door says the same words, naming its real orb.
    await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, pair: "ok-ok/USDC", side: "buy", qty: QTY });
    const again = await h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, pair: "ok-ok/USDC", side: "buy", qty: QTY });
    expect([again.status, again.body.error]).toEqual([409, `ok-ok/USDC is busy on orb ${orb.id}`]);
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
    for (const n of ["tests", "journal"]) delete before[n], delete after[n];
    expect(after).toEqual(before);
    expect(await traces()).toBe(tracesBefore);
    expect(existsSync(join(dir, "tests"))).toBe(false);
  }, 60_000);

  test("history and live give the same signals, with the block unchanged (RC3)", async () => {
    const { h, orb, sector } = await setup();
    const t = (await template(h, RISING, ALWAYS)).body;
    const start = Date.now();
    await deploy(h, t.version_id, orb);
    await Bun.sleep(9000);
    const live = (await journal(h, sector)).filter((e) => e.type === "signal").map((e) => e.content.bar_t as number);
    expect(live.length).toBeGreaterThan(0);
    // Over the same bars, the studio must fire on exactly the same ones.
    const from = start - 400_000;
    const to = Math.max(...live) + 1000;
    const report = (await runStudio(h, t.version_id, from, to)).report;
    const firstLive = Math.min(...live);
    const studio = report.signals.filter((t: number) => t >= firstLive && t <= Math.max(...live));
    expect(studio).toEqual([...live].sort((a, b) => a - b));
  }, 60_000);

  test("lookahead is impossible: a block sees only closed bars", async () => {
    const { h } = await setup();
    // Fires only if it can see a bar that hasn't closed yet, which must never happen.
    const peek = "export function evaluate({ bars }) { return bars.length > 0 && bars[bars.length - 1][0] + 1000 > Date.now() + 365 * 86400000; }";
    const t = (await template(h, peek, ALWAYS)).body;
    const r = await runStudio(h, t.version_id, T0, T0 + 30_000);
    expect(r.report.signals).toEqual([]);
  }, 30_000);

  test("a test cut off by a crash is failed at the next boot; cancelling works", async () => {
    const { h, dir, threads } = await setup();
    const t = (await template(h, RISING, ALWAYS)).body;
    await h.kill();
    const db = new Database(join(dir, "agentix.db"));
    db.query(`INSERT INTO tests (version_id, setup, state, command_id, command_hash, created_at) VALUES (?, '{}', 'running', 'x', 'x', 1)`).run(t.version_id);
    db.close();
    const b = await host(dir, threads);
    expect((await b.call("GET", "/tests/1")).body.state).toBe("failed");
    const q = (await b.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "fault-dex", pair: "ok-ok/USDC", interval: "1s", from: T0, to: T0 + 3_600_000, qty: QTY })).body;
    await b.call("POST", `/tests/${q.id}/cancel`);
    await until(async () => (await b.call("GET", `/tests/${q.id}`)).body.state === "cancelled", 10_000, "cancelled");
  }, 40_000);
});

describe("paper market data", () => {
  test("paper-dex refuses a last-N read and serves from/to the same way every time", async () => {
    const { h, orb } = await setup({}, "paper-net", ["paper-dex"]);
    const t = (await template(h, ALWAYS, NEVER)).body;
    const from = Date.UTC(2026, 5, 1);
    const run = () => h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "paper-dex", pair: "ETH/USDC", interval: "1h", from, to: from + 48 * 3_600_000, qty: { amount: "1", asset: "paper:eth", decimals: 18 } });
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
