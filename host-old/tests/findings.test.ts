// What permuting flows 01–05 found. Each test failed on the code as it stood, and each names the
// rule it proves. docs/reference/laws/permutations.mdx has the tables they came from.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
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
const cmd = () => `cmd-find-${Date.now()}-${n++}`;
const QTY = { amount: "5", asset: "paper:eth", decimals: 0 };

async function host(dir: string, threads: string, env: Record<string, string> = {}) {
  const proc = Bun.spawn(["bun", "run", FIXTURE], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "2000", SWEEP_MS: "50", REFLEX_MS: "100", ...env },
    stdout: "pipe",
    stderr: "ignore",
  });
  hosts.push(proc);
  let port = 0;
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
          if (e.event === "listening") port = e.port;
          if (e.event === "host" && e.state === "open") onOpen();
        } catch {}
      }
    }
  })();
  const ended = proc.exited.then(() => "exited" as const);
  if ((await Promise.race([opened.then(() => "open" as const), ended])) === "exited") throw new Error("the host never opened");
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { proc, call, kill: async () => (proc.kill("SIGKILL"), await proc.exited) };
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
  const dir = mkdtempSync(join(tmpdir(), "agentix-f-"));
  dirs.push(dir);
  const threads = mkdtempSync(join(tmpdir(), "agentix-ft-"));
  cpSync(THREADS, threads, { recursive: true });
  cpSync(FAULT, threads, { recursive: true });
  const h = await host(dir, threads, env);
  const { sector, orb } = await desk(h, network, extensions);
  return { dir, threads, h, sector, orb };
}
async function desk(h: Host, network = "fault-net", extensions = ["fault-dex"]) {
  const sector = (await h.call("POST", "/sectors", { command_id: cmd(), name: "Desk", mode: "paper" })).body;
  // These test the reflex alone. The scout has its own tests.
  await h.call("PATCH", `/sectors/${sector.id}`, { scout_on: false });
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
const template = (h: Host, probe: string, exit = NEVER, extra: any[] = []) =>
  h.call("POST", "/templates", { command_id: cmd(), name: "T", blocks: [{ kind: "probe", name: "probe", code: probe }, { kind: "auto_exit", name: "exit", code: exit }, ...extra] });
// A deployment waits for you, so these approve exactly what they were shown.
const deploy = async (h: Host, version_id: number, orb: any, assets = ["x:ok-ok", "x:USDC"]) => {
  const d = await h.call("POST", "/deployments", { command_id: cmd(), version_id, orb_id: orb.id, trade: { spot: { assets: assets, side: "buy", qty: QTY } }, interval: "1s" });
  return d.status >= 300 ? d : h.call("POST", `/deployments/${d.body.id}/approve`, { values_hash: d.body.values_hash });
};
const journal = async (h: Host, sector: any) => (await h.call("GET", `/sectors/${sector.id}/journal`)).body as any[];
const start = (h: Host, orb: any, assets: readonly string[], qty = QTY) => h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, trade: { spot: { assets, side: "buy", qty } } });
const kills = async (h: Host, sector: any) => (await h.call("GET", `/sectors/${sector.id}/kills`)).body as any[];

describe("a promise the host made survives a crash", () => {
  test("a flatten whose closes never went out still closes everything at the next boot", async () => {
    const { h, dir, threads, sector, orb } = await setup();
    const m = (await start(h, orb, ["x:ok-ok", "x:USDC"])).body;
    expect(m.state).toBe("live");
    await h.kill();
    // The kill committed, and the host died before sending a single close.
    inject(dir, sector.id, "kill", { id: `pressed:sector-${sector.id}:x`, reason: "pressed", scope: { kind: "sector", id: sector.id }, level: "flatten", why: "you pressed it" });
    const b = await host(dir, threads);
    await until(async () => (await b.call("GET", `/missions/${m.id}`)).body.state === "closed", 8000, "the close");
  }, 30_000);

  test("a flatten over a frozen orb waits, and goes ahead once the freeze lifts", async () => {
    const { h, dir, threads, sector, orb } = await setup();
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

  test("a threshold that can't even be stored kills new risk in its own sector, and the reflex goes on everywhere else", async () => {
    const { h, dir, sector, orb } = await setup();
    const other = await desk(h);
    const t = (await template(h, ALWAYS)).body;
    await deploy(h, t.version_id, other.orb);
    // As if it got in before the check existed.
    const db = new Database(join(dir, "agentix.db"));
    db.run("PRAGMA busy_timeout = 5000"); // the host is writing too
    db.query("UPDATE sectors SET policy = ? WHERE id = ?").run(JSON.stringify({ thresholds: [{ id: "linked", code: "export const evaluate = () => eval('false');", effect: "reduce" }] }), sector.id);
    db.close();
    await until(async () => (await kills(h, sector)).some((x) => x.reason === "threshold_reduce" && x.why.includes("linked")), 8000, "a named kill");
    const before = (await journal(h, other.sector)).filter((e) => e.type === "signal").length;
    await Bun.sleep(2500);
    expect((await journal(h, other.sector)).filter((e) => e.type === "signal").length).toBeGreaterThan(before);
    void orb;
  }, 30_000);

  test("a report the journal can't hold leaves the action unknown, not stuck, and the host still boots", async () => {
    const { h, dir, threads, orb } = await setup();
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

  test("a venue whose market data hangs doesn't make another sector's reflex skip bars", async () => {
    const { h, orb } = await setup();
    const other = await desk(h);
    const t = (await template(h, ALWAYS)).body;
    await deploy(h, t.version_id, orb, ["x:hang-ok", "x:USDC"]);
    await deploy(h, t.version_id, other.orb, ["x:ok-ok", "x:USDC"]);
    await until(async () => (await journal(h, other.sector)).filter((e) => e.type === "signal").length >= 7, 15_000, "seven signals");
    const bars = (await journal(h, other.sector)).filter((e) => e.type === "signal").map((e) => e.content.bar_t as number);
    const gaps = bars.slice(1).map((t, i) => t - bars[i]!);
    expect(Math.max(...gaps)).toBe(1000);
  }, 30_000);
});

describe("draining admits nothing new", () => {
  test("a signal still being checked when you stop the host doesn't open a mission", async () => {
    const { h, dir, sector, orb } = await setup({ AGENTIX_FAIL_POINTS: "reflex.entry.checking=delay(1200)" });
    const t = (await template(h, ALWAYS, NEVER)).body;
    await deploy(h, t.version_id, orb);
    await until(async () => (await journal(h, sector)).some((e) => e.type === "signal"), 10_000, "a signal");
    h.proc.kill("SIGTERM");
    await h.proc.exited;
    const db = new Database(join(dir, "agentix.db"), { readonly: true });
    const started = db.query("SELECT COUNT(*) AS n FROM missions").get() as { n: number };
    const said = db.query("SELECT content FROM journal WHERE type = 'no_go'").all() as { content: string }[];
    db.close();
    expect(started.n).toBe(0);
    expect(said.map((r) => JSON.parse(r.content).reason)).toContain("the host is stopping");
  }, 30_000);
});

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
    expect((await h.call("GET", `/missions/${m.id}`)).body.position).toBe("5");
  });
});

describe("every kill can end", () => {
  test("an unanswering kill from before a crash is gone at boot, since its worker is gone", async () => {
    const { h, dir, threads, sector, orb } = await setup();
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
    expect((await start(h, orb, ["x:ok-c", "x:USDC"], { amount: "6", asset: "paper:eth", decimals: 0 })).status).toBe(409);
  });

  test("a limit in a coin is refused when it is set, so no trade is ever measured against one", async () => {
    const { h, orb } = await setup();
    const r = await h.call("PUT", `/orbs/${orb.id}/policy`, { max_per_trade: { asset: "paper:usdc", amount: "100000000" } });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("fiat:usd");
  });
});

describe("a dedupe key holds every coordinate of what it dedupes", () => {
  test("the same broken probe in two sectors is on both their records", async () => {
    const { h, sector, orb } = await setup();
    const other = await desk(h);
    const t = (await template(h, CRASH)).body;
    await deploy(h, t.version_id, orb);
    await deploy(h, t.version_id, other.orb);
    const bars = async (s: any) => new Set((await journal(h, s)).filter((e) => e.type === "block.unknown").map((e) => e.cause.split(":").at(-1)));
    await until(async () => (await bars(sector)).size >= 4 && (await bars(other.sector)).size >= 4, 10_000, "unknowns in both");
    // Both stepped every bar, so every bar but the newest is on both records, not one or the other.
    const a = [...(await bars(sector))].sort().slice(0, 3);
    const b = await bars(other.sector);
    expect(a.every((t) => b.has(t))).toBe(true);
  }, 30_000);
});

describe("the studio", () => {
  const T0 = Date.UTC(2026, 5, 1);
  test("its workers end when it does", async () => {
    const { h } = await setup({ BLOCK_IDLE_MS: "300" });
    const t = (await template(h, ALWAYS, ALWAYS)).body;
    const run = (await h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "fault-dex", trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1s", from: T0, to: T0 + 20_000 })).body;
    await until(async () => (await h.call("GET", `/tests/${run.id}`)).body.state === "done", 20_000, "done");
    await until(async () => !(await h.call("GET", "/sandboxes")).body.some((s: any) => s.orb_id === 0), 5000, "no workers for no orb");
  }, 30_000);

  test("a fill is stamped at the open it filled at", async () => {
    const { h } = await setup();
    const t = (await template(h, ALWAYS, ALWAYS)).body;
    const run = (await h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "fault-dex", trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1s", from: T0, to: T0 + 10_000 })).body;
    await until(async () => (await h.call("GET", `/tests/${run.id}`)).body.state === "done", 20_000, "done");
    const r = (await h.call("GET", `/tests/${run.id}`)).body.report;
    // A signal on bar t is placed when t closes, and fills at the next bar's open: t + 1s.
    expect(r.fills[0].at).toBe(r.signals[0] + 1000);
  }, 30_000);

  test("a test can't run over bars that haven't closed", async () => {
    const { h } = await setup();
    const t = (await template(h, ALWAYS, ALWAYS)).body;
    const r = await h.call("POST", "/tests", { command_id: cmd(), version_id: t.version_id, thread: "fault-dex", trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } }, interval: "1s", from: Date.now() - 10_000, to: Date.now() + 60_000 });
    expect(r.status).toBe(400);
  });
});
