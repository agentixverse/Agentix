// Build plan 8.2b: what the scout's gates were worth over a period a deployment ran live, as a test
// you ask for. `POST /deployments/:id/compare` replays the deployment's version twice over the period
// — once with the scout's recorded answers, once with every block that asks the scout disarmed as
// `pass` — saving both reports, with the difference in USD (composer/expectations.12); the comparison
// changes nothing (composer/expectations.13).
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { append } from "../../src/trading/journal";
import { journalForDeployment } from "../../src/reflex/studio";
import { installEverythingOver } from "../fixtures/install";

// A realistic default for a file that boots a host (testing rule 2); a test that needs longer says why.
setDefaultTimeout(30_000);

const FIXTURE = join(import.meta.dir, "../fixtures/host.ts");
const THREADS = join(import.meta.dir, "../../../threads");
const FAULT = join(import.meta.dir, "../fixtures/fault-threads");
const PAPER = join(import.meta.dir, "../fixtures/paper-threads");
// fault-dex's statement, storage-driven like kinds-net's: the test sets fail against a connected
// orb, so the orb can connect healthy and only later refuse its own data. Patched into the temp copy.
const breakStatement = (dir: string) => {
  const fs = require("node:fs") as typeof import("node:fs");
  const mf = join(dir, "fault-dex", "agx.json");
  const manifest = JSON.parse(fs.readFileSync(mf, "utf8")) as { permissions: string[] };
  if (!manifest.permissions.includes("storage::isolated")) manifest.permissions.push("storage::isolated");
  if (!manifest.permissions.includes("store")) manifest.permissions.push("store");
  fs.writeFileSync(mf, JSON.stringify(manifest, null, 2));
  const f = join(dir, "fault-dex", "logic", "worker.js");
  const source = fs.readFileSync(f, "utf8");
  const start = source.indexOf("async function statement");
  if (start < 0) throw new Error("fault-dex statement shape changed");
  const end = source.indexOf("\n}\n", start) + 3;
  const broken = `async function statement(input, env) {
  const { data } = await env.storage.read();
  const fail = data.fail?.statement;
  // Fails only the gated asks (after === null): the room publish calls with no fields and stays honest,
  // so no ambient kill can come from the publish path while the test is running.
  if (fail && input?.after === null) throw new Says(fail.kind === "unauthorized" ? "401: this venue's data needs a login" : "venue down", fail);
  return { address: null, as_of: Date.now(), next: "", balances: [] };
}
`;
  fs.writeFileSync(f, source.slice(0, start) + broken + source.slice(end));
};

// fault-dex's instrument, storage-driven like its quote: a saved rerun can later find no instrument.
const breakInstrument = (dir: string) => {
  const fs = require("node:fs") as typeof import("node:fs");
  const f = join(dir, "fault-dex", "logic", "worker.js");
  const source = fs.readFileSync(f, "utf8");
  const needle = "    instruments: () => INSTRUMENTS,";
  if (!source.includes(needle)) throw new Error("fault-dex instrument shape changed");
  const broken = `    instruments: async (_i, env) => {
      const data = env.storage ? (await env.storage.read()).data : JSON.parse((await env.store?.get("fault")) ?? "{}");
      if (data.fail?.instrument) throw new Says("venue down", data.fail.instrument);
      return INSTRUMENTS;
    },`;
  fs.writeFileSync(f, source.replace(needle, broken));
};

// fault-dex's quote, storage-driven like its statement: the test sets fail against a connected
// orb, so the orb can connect healthy and only later refuse its price.
const breakQuote = (dir: string) => {
  const fs = require("node:fs") as typeof import("node:fs");
  const f = join(dir, "fault-dex", "logic", "worker.js");
  const source = fs.readFileSync(f, "utf8");
  const needle = 'quote: () => ({ bid: "1", ask: "1", as_of: Date.now(), simulated: true }),';
  if (!source.includes(needle)) throw new Error("fault-dex quote shape changed");
  const broken = `quote: async (_i, env) => {
  const data = env.storage ? (await env.storage.read()).data : JSON.parse((await env.store?.get("fault")) ?? "{}");
  const fail = data.fail?.quote;
  if (fail) throw new Says(fail.kind === "unauthorized" ? "401: this venue's data needs a login" : "venue down", fail);
  return { bid: "1", ask: "1", as_of: Date.now(), simulated: true };
},`;
  fs.writeFileSync(f, source.replace(needle, broken));
};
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
const cmd = () => `cmd-compare-${Date.now()}-${n++}`;
const T0 = Date.UTC(2026, 5, 1);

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

async function setup(network = "fault-dex") {
  const dir = mkdtempSync(join(tmpdir(), "agentix-cmp-"));
  dirs.push(dir);
  const threads = mkdtempSync(join(tmpdir(), "agentix-cmpt-"));
  cpSync(THREADS, threads, { recursive: true });
  cpSync(FAULT, threads, { recursive: true });
  cpSync(PAPER, threads, { recursive: true });
  breakStatement(threads);
  breakQuote(threads);
  breakInstrument(threads);
  const h = await host(dir, threads);
  const sector = (await h.call("POST", "/sectors", { command_id: cmd(), name: "Desk", mode: "paper" })).body;
  await installEverythingOver(h.call, sector.id);
  const orb = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", network })).body;
  await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", 10_000, "connected");
  return { dir, h, sector, orb };
}

// A strategy whose gate asks the scout (`asks_scout: "go"`), then buys once with a bracket stop that ends the position.
// The stop rests below the price and fires later (stop-loss.mdx, Refused when: "it would fire at once"): fault-dex's
// tape from T0 closes at 103.82, 104.70 and 116.06, then dips to 100.20 in the fourth minute, so 101.0 rests, then fires.
const LINE = {
  id: "t_root",
  type: "line",
  title: "top",
  children: [
    { id: "t_gate", type: "logic", title: "gate", asks_scout: "go", directions: "Is this entry wise?", ask: { deadline: "1h", catch: "up" } },
    { id: "t_buy", type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" } },
    { id: "t_stop", type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "0.999" }, trigger_price: { cel: "101.0" } }, ask: { deadline: "1h", catch: "up" } },
  ],
};
const CONNECTIONS = {
  bars: { room: "market.fault-dex.x:ok%2Dok-x:USDC.bar.1m", last: 1, wake: "each" },
  venue: { trade: "fault-dex", mode: "spot", assets: ["x:ok-ok", "x:USDC"] },
};
const TRADE = { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 } } };

// One deployment, deployed and run live over [T0, T0+300s], with the scout's one recorded answer of
// "no" inside that period. The seeded mission is history, so the live host finishing the deployment
// (a live mission at present) never enters the compared window.
async function deployedWithOneNo(network = "fault-dex", seedNo = true) {
  const { dir, h, sector, orb } = await setup(network);
  // The composer requires every entry to have a stop, so the stop strategy stands in every world.
  const line: typeof LINE = LINE;
  const name = "gated";
  const tv = await h.call("POST", "/templates/save-group", { command_id: cmd(), name, group: line, connections: CONNECTIONS });
  expect(tv.status).toBe(201);
  const d = await h.call("POST", "/deployments", { command_id: cmd(), version_id: tv.body.template.version_id, orb_id: orb.id, file: JSON.stringify({ agentix: 1, name, explore: { every: "1h" }, directions: "Test.", connections: CONNECTIONS, tree: line }), trade: TRADE, interval: "1m" });
  expect(d.status).toBe(201);
  const ok = await h.call("POST", `/deployments/${d.body.id}/approve`, { values_hash: d.body.values_hash });
  expect(ok.body.state).toBe("deployed");
  // The one recorded "no" (fill Go=false) — written the way the campaign's scout writes it.
  const db = openDb(dir);
  db.exec("PRAGMA foreign_keys = OFF");
  const MISSION = 888;
  db.query("INSERT INTO missions (id, sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (?, ?, ?, ?, 'composer', 'live', 'm-cmp', 'h', ?)").run(MISSION, sector.id, d.body.id, tv.body.template.version_id, T0);
  const appendOne = (body: { type: "mission.started" | "scout.answered"; kind: "host" | "scout"; content: unknown; at: number }) => {
    for (let attempt = 0; ; attempt++) {
      try {
        // The production composer (schedule.ts) writes the deployment id only into the mission row
        // and the entry's content — the journal's deployment_id stays NULL; the fixture matches.
        append(db, { sector_id: sector.id, mission_id: MISSION, type: body.type, by: { kind: body.kind }, ...(body.type === "scout.answered" ? { cause: "scout-1" } : {}), content: body.content, at: body.at });
        return;
      } catch (e) {
        // The host's own journal writes race this process's seq for a sector; retry (its seq is recomputed each try).
        if ((e as Error).message.includes("UNIQUE constraint") && attempt < 20) { Bun.sleepSync(10); continue; }
        throw e;
      }
    }
  };
  appendOne({ type: "mission.started", kind: "host", content: { deployment_id: d.body.id, version: "1", lane: {} }, at: T0 });
  // The gate is the root line's first child: block 1.1 (composer block numbering).
  if (seedNo) appendOne({ type: "scout.answered", kind: "scout", content: { tool: "fill", input: { selector: '[number="1.1"]', name: "go", value: false }, changed: [], refused: [] }, at: T0 + 60_000 });
  db.close();
  return { dir, h, sector, orb, deployment_id: d.body.id };
}

/** A second handle on the host's database; the host is writing too, so it waits rather than failing busy. */
function openDb(dir: string): Database {
  const db = new Database(join(dir, "agentix.db"), { readonly: false, create: true });
  db.exec("PRAGMA busy_timeout = 5000");
  return db;
}

describe("8.2b: the scout's gates, as a test you ask for", () => {
  // proves: composer/expectations.12
  test("where the scout answered no once, the two reports differ by that trade, both saved, with the difference in USD", async () => {
    const { h, deployment_id } = await deployedWithOneNo();
    const r = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    expect(r.status).toBe(200);
    const withScout = r.body.with_scout;
    const withoutScout = r.body.without_scout;
    expect(withScout.test_id).toBeGreaterThan(0);
    expect(withoutScout.test_id).toBeGreaterThan(withScout.test_id);
    // The scout answered no, so the gate never passed and nothing traded.
    expect(withScout.report.fills).toEqual([]);
    expect(withScout.report.realized).toEqual({});
    expect(withScout.report.still_open).toBe(0);
    // Disarmed as pass, the very same version opens, and the sell leg ends the position.
    expect(withoutScout.report.fills.length).toBe(2);
    expect(BigInt(withoutScout.report.realized["paper:usdc"])).not.toBe(0n);
    expect(withoutScout.report.still_open).toBe(0);
    // The difference in USD is (with-scout) minus (without): the scout's gates cost the trade.
    const withRealized = BigInt(withScout.report.realized["paper:usdc"] ?? "0");
    const withoutRealized = BigInt(withoutScout.report.realized["paper:usdc"] ?? "0");
    // AS a conversion, through the price source, in USD — not the venue's USDC quote asset.
    expect(r.body.difference_usd.asset).toBe("fiat:usd");
    expect(Number(r.body.difference_usd.amount) / 1e8).toBeCloseTo(Number(withRealized - withoutRealized) / 1e6, 4);
    expect(r.body.difference_usd.coverage.priced).toContain("paper:usdc");
    expect(r.body.difference_usd.coverage.unpriced).toEqual([]);
    // Both reports are saved, and the saved reports are the ones returned.
    const savedWith = await h.call("GET", `/tests/${withScout.test_id}`);
    const savedWithout = await h.call("GET", `/tests/${withoutScout.test_id}`);
    expect(savedWith.body.state).toBe("done");
    expect(savedWith.body.report).toEqual(withScout.report);
    expect(savedWithout.body.state).toBe("done");
    expect(savedWithout.body.report).toEqual(withoutScout.report);
  }, 60_000);

  // proves: composer/expectations.13
  test("the comparison changes nothing; it is a report you read", async () => {
    const { h, sector, deployment_id } = await deployedWithOneNo();
    const before = (await h.call("GET", `/deployments/${deployment_id}`)).body;
    const journalBefore = (await h.call("GET", `/sectors/${sector.id}/journal?limit=5000`)).body;
    const windowBefore = journalBefore.filter((e: any) => e.at >= T0 && e.at <= T0 + 300_000);
    const r = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    expect(r.status).toBe(200);
    const after = (await h.call("GET", `/deployments/${deployment_id}`)).body;
    for (const k of ["state", "values_hash", "trade", "interval", "version_id", "lanes"]) {
      expect(after[k]).toEqual(before[k]);
    }
    const journalAfter = (await h.call("GET", `/sectors/${sector.id}/journal?limit=5000`)).body;
    const windowAfter = journalAfter.filter((e: any) => e.at >= T0 && e.at <= T0 + 300_000);
    expect(windowAfter).toEqual(windowBefore);
  }, 60_000);

  test("an impossible period names why: before the from, in the future, or on no deployment", async () => {
    const { h, deployment_id } = await deployedWithOneNo();
    expect((await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0 + 300_000, to: T0 })).status).toBe(400);
    expect((await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: Date.now() + 60_000 })).status).toBe(400);
    expect((await h.call("POST", "/deployments/999999/compare", { from: T0, to: T0 + 300_000 })).status).toBe(404);
    // A window the deployment never ran in: nothing started there, so nothing to compare.
    const gone = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0 + 3_600_000, to: T0 + 3_900_000 });
    expect(gone.status).toBe(400);
    expect(gone.body.error).toContain("ran nothing");
  }, 60_000);

  test("a deployment that was never approved refuses the comparison by name", async () => {
    const { h, dir, deployment_id } = await deployedWithOneNo();
    const db = openDb(dir);
    db.query("UPDATE deployments SET state = 'awaiting_approval' WHERE id = ?").run(deployment_id);
    db.close();
    const r = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("never approved");
  }, 60_000);

  test("a lane that was stopped within the window refuses the comparison, naming the lane and its orb", async () => {
    const { h, dir, sector, orb, deployment_id } = await deployedWithOneNo();
    const db = openDb(dir);
    db.query("UPDATE deployment_bindings SET stopped_at = ? WHERE deployment_id = ? ORDER BY handle LIMIT 1").run(T0 + 120_000, deployment_id);
    db.close();
    const r = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("lane");
    expect(r.body.error).toContain(String(orb.id));
  }, 60_000);

  // proves: composer/expectations.12
  test("a scout answer stamped at the excluded endpoint `to` is not replayed: the window is [from, to)", async () => {
    // Admission is [from, to), and journalForDeployment reads the same window. The world's
    // only recorded answer says "yes" and is stamped at `to` — outside. The with-scout half
    // must see no answer (its gate never opens) exactly like an answer never delivered.
    const { h, dir, deployment_id } = await deployedWithOneNo(undefined, false);
    const db = openDb(dir);
    db.exec("PRAGMA foreign_keys = OFF");
    const mission = db.query("SELECT id FROM missions WHERE deployment_id = ? AND state = 'live' ORDER BY id").get(deployment_id) as { id: number };
    const sector_id = (db.query("SELECT sector_id FROM deployments WHERE id = ?").get(deployment_id) as { sector_id: number }).sector_id;
    let inserted = false;
    for (let attempt = 0; attempt < 20 && !inserted; attempt++) {
      try {
        append(db, { sector_id, mission_id: mission.id, type: "scout.answered", by: { kind: "scout" }, cause: "scout-2", content: { tool: "fill", input: { selector: '[number="1.1"]', name: "go", value: true }, changed: [], refused: [] }, at: T0 + 300_000 });
        inserted = true;
      } catch (err) { if ((err as Error).message.includes("UNIQUE constraint")) { Bun.sleepSync(10); continue; } throw err; }
    }
    expect(inserted).toBe(true); // the endpoint row itself is written
    // The journal read that feeds the replay excludes it: window [from, to).
    const journal = journalForDeployment(db, deployment_id, T0, T0 + 300_000);
    expect(journal.scoutAnswered["scout-2"] ?? []).toEqual([]);
    db.close();
    const r = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    expect(r.status).toBe(200);
    expect(r.body.with_scout.report.fills.length).toBe(0); // the “yes” at `to` never reached it
  }, 60_000);

  test("a window with no bars the venue can serve is a 400 with the reason, not a 500", async () => {
    const { h, dir, deployment_id } = await deployedWithOneNo();
    const db = openDb(dir);
    // A trade asset the venue has no bar tape for.
    const trade = JSON.parse((db.query("SELECT trade FROM deployments WHERE id = ?").get(deployment_id) as { trade: string }).trade);
    trade.spot.assets = ["x:nope-nope", "x:USDC"];
    db.query("UPDATE deployments SET trade = ? WHERE id = ?").run(JSON.stringify(trade), deployment_id);
    db.close();
    const r = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    expect(r.status).toBe(400);
    expect(r.body.error).toContain("nope");
  }, 60_000);

  test("the comparison reads no live statement: while the orb's venue would refuse its own login, it raises no kill and writes nothing outside the test rows", async () => {
    // fault-dex's statement (patched) follows its storage: fail it as unauthorized now that the orb
    // has connected on a healthy statement. The stop-free strategy keeps the live host from asking
    // statements of its own resting stops, so any statement ask must be the comparison's.
    const { h, dir, sector, orb, deployment_id } = await deployedWithOneNo();
    const db = openDb(dir);
    db.query("INSERT INTO instance_storage (instance_id, kind, data, updated_at, version) VALUES (?, 'thread', ?, 1, 1) ON CONFLICT (instance_id, kind) DO UPDATE SET data = json_patch(instance_storage.data, excluded.data)").run(orb.instance_id, JSON.stringify({ fail: { statement: { kind: "unauthorized" } } }));
    db.close();
    const journalBefore = await h.call("GET", `/sectors/${sector.id}/journal?limit=5000`);
    const windowBefore = journalBefore.body.filter((e: any) => e.at >= T0 && e.at <= T0 + 300_000);
    const r = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    expect(r.status).toBe(200);
    // The venue refuses its own login in this world; one live statement ask would have
    // failed the comparison here (502) and raised a kill. The comparison asked nothing.
    const journalAfter = await h.call("GET", `/sectors/${sector.id}/journal?limit=5000`);
    expect(journalAfter.body.filter((e: any) => e.at >= T0 && e.at <= T0 + 300_000)).toEqual(windowBefore);
  }, 60_000);

  test("an ask the disarmed pass cannot answer (a scout asked for a named value) leaves a fidelity gap naming the block", async () => {
    const LINE_SIZE = { ...LINE, children: [{ id: "t_gate", type: "logic", title: "gate", asks_scout: "size", directions: "How big?", ask: { deadline: "1h", catch: "up" } }, LINE.children[1]!, LINE.children[2]!] } as typeof LINE;
    const CONNECTIONS_SIZE = { ...CONNECTIONS, size: { set_by: "scout", value: { type: "number", minimum: 0 } } };
    const { h, sector, orb, dir } = await setup();
    const tv = await h.call("POST", "/templates/save-group", { command_id: cmd(), name: "gated-size", group: LINE_SIZE, connections: CONNECTIONS_SIZE });
    expect(tv.status).toBe(201);
    const d = await h.call("POST", "/deployments", { command_id: cmd(), version_id: tv.body.template.version_id, orb_id: orb.id, file: JSON.stringify({ agentix: 1, name: "gated-size", explore: { every: "1h" }, directions: "Test.", connections: CONNECTIONS_SIZE, tree: LINE_SIZE }), trade: TRADE, interval: "1m" });
    expect(d.status).toBe(201);
    const ok = await h.call("POST", `/deployments/${d.body.id}/approve`, { values_hash: d.body.values_hash });
    expect(ok.body.state).toBe("deployed");
    const db = openDb(dir);
    db.exec("PRAGMA foreign_keys = OFF");
    db.query("INSERT INTO missions (id, sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (?, ?, ?, ?, 'composer', 'live', 'm-cmp-size', 'h', ?)").run(889, sector.id, d.body.id, tv.body.template.version_id, T0);
    append(db, { sector_id: sector.id, mission_id: 889, type: "mission.started", by: { kind: "host" }, content: { deployment_id: d.body.id, version: "1", lane: {} }, at: T0 });
    db.close();
    const r = await h.call("POST", `/deployments/${d.body.id}/compare`, { from: T0, to: T0 + 300_000 });
    expect(r.status).toBe(200);
    const gaps = r.body.without_scout.report.fidelity_gaps ?? [];
    expect(gaps.some((g: string) => g.includes("1.1"))).toBe(true);
  }, 60_000);

  test("a same-version rerun reuses the saved reports exactly", async () => {
    const { h, deployment_id } = await deployedWithOneNo();
    const first = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    expect(first.status).toBe(200);
    const second = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    expect(second.status).toBe(200);
    expect(second.body.with_scout.test_id).toBe(first.body.with_scout.test_id);
    expect(second.body.without_scout.test_id).toBe(first.body.without_scout.test_id);
    expect(second.body.with_scout).toEqual(first.body.with_scout);
    expect(second.body.without_scout).toEqual(first.body.without_scout);
  }, 60_000);

  test("a test the caller asks for can't occupy a comparison half's row", async () => {
    const { h, dir, deployment_id } = await deployedWithOneNo();
    const db = new Database(join(dir, "agentix.db"), { readonly: true });
    const versionId = (db.query("SELECT version_id FROM deployments WHERE id = ?").get(deployment_id) as { version_id: number }).version_id;
    db.close();
    // A caller with the old predictable id says it made a "scout" test of the same version.
    const foreign = await h.call("POST", "/tests", { command_id: `cmp-${deployment_id}-${T0}-${T0 + 300_000}-scout`, version_id: versionId, thread: "fault-dex", trade: TRADE, interval: "1m", from: T0, to: T0 + 300_000 });
    expect(foreign.status).toBe(201);
    const r = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    expect(r.status).toBe(200);
    // The comparison writes its own rows; the foreign row is never its half.
    expect(r.body.with_scout.test_id).not.toBe(foreign.body.id);
    expect(r.body.with_scout.report).toEqual((await h.call("GET", `/tests/${r.body.with_scout.test_id}`)).body.report);
  }, 60_000);

  test("an asset with no price makes difference_usd null with a reason, never a zero amount", async () => {
    // The venue refuses its own price, so no realized asset has a price.
    const { h, dir, orb, deployment_id } = await deployedWithOneNo();
    const db = openDb(dir);
    db.exec("PRAGMA busy_timeout = 5000"); // the host is writing too
    db.exec("PRAGMA foreign_keys = OFF");
    const quoteFault = JSON.stringify({ fail: { quote: { kind: "venue_down" } } });
    db.query("INSERT INTO thread_store (thread, key, value, size, updated_at, version) VALUES ('fault-dex', 'fault', ?, ?, 1, 1) ON CONFLICT (thread, key) DO UPDATE SET value = excluded.value, size = excluded.size, version = version + 1").run(quoteFault, quoteFault.length);
    db.query("INSERT INTO instance_storage (instance_id, kind, data, updated_at, version) VALUES (?, 'thread', ?, 1, 1) ON CONFLICT (instance_id, kind) DO UPDATE SET data = excluded.data").run(orb.instance_id, quoteFault);
    db.close();
        const r = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    expect(r.status).toBe(200);
    expect(r.body.without_scout.report.fills.length).toBe(2);
    expect(r.body.difference_usd).toBeNull();
    expect(String(r.body.difference_reason)).toContain("paper:usdc");
  }, 60_000);

  test("a cancelled comparison stops its worker and never blocks that window again", async () => {
    const { h, dir, deployment_id } = await deployedWithOneNo();
    const dbPath = join(dir, "agentix.db");
    const inFlight = h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    // Wait until one of the comparison's tests is running, then cancel it.
    let runningId = -1;
    await until(async () => {
      const db = new Database(dbPath, { readonly: true });
      const row = db.query("SELECT id FROM tests WHERE state = 'running' ORDER BY id LIMIT 1").get() as { id: number } | null;
      db.close();
      if (row) runningId = row.id;
      return row !== null;
    }, 10_000, "a running compare test");
    const cancel = await h.call("POST", `/tests/${runningId}/cancel`, {});
    expect(cancel.status).toBe(200);
    // A retry fired while the first run is still going: the old run's worker must be stopped and
    // awaited before the retry's rows are written, and its row is never deleted mid-flight.
    const fresh = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    const aborted = await inFlight;
    expect(aborted.status).not.toBe(200);
    const old = await h.call("GET", `/tests/${runningId}`);
    expect(old.status).toBe(200);
    expect(["cancelled", "failed"], "the aborted comparison's row settled").toContain(old.body.state);
    expect(old.body.state).not.toBe("running");
    expect(fresh.status).toBe(200);
    expect(fresh.body.with_scout.report.fills.length).toBe(0);
    expect(fresh.body.without_scout.report.fills.length).toBe(2);
    const firstRow = (await h.call("GET", `/tests/${fresh.body.with_scout.test_id}`)).body;
    expect(firstRow.state).toBe("done");
    expect(firstRow.report).toEqual(fresh.body.with_scout.report);
  }, 60_000);

  test("a saved rerun whose instrument is gone refuses instead of mispricing the saved difference", async () => {
    // A fresh compare prices fine; then the venue stops serving its instrument, so a saved rerun
    // must refuse: the saved P&L cannot be priced with a guessed scale.
    const { h, dir, orb, deployment_id } = await deployedWithOneNo();
    const first = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    const firstDifference = Number(first.body.difference_usd.amount) / 1e8;
    expect(first.status).toBe(200);
    expect(first.body.difference_usd).not.toBeNull();
    const db = openDb(dir);
    db.exec("PRAGMA foreign_keys = OFF");
    const instFault = JSON.stringify({ fail: { instrument: { kind: "venue_down" } } });
    db.query("INSERT INTO thread_store (thread, key, value, size, updated_at, version) VALUES ('fault-dex', 'fault', ?, ?, 1, 1) ON CONFLICT (thread, key) DO UPDATE SET value = excluded.value, size = excluded.size, version = version + 1").run(instFault, instFault.length);
    db.query("INSERT INTO instance_storage (instance_id, kind, data, updated_at, version) VALUES (?, 'thread', ?, 1, 1) ON CONFLICT (instance_id, kind) DO UPDATE SET data = excluded.data").run(orb.instance_id, instFault);
    db.close();
    const second = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    expect(second.status).toBe(400);
    expect(String(second.body.error)).toMatch(/can't price|no instrument/);
  }, 60_000);

  /** Upgrades the deployment to a copy of its version, as an approved upgrade leaves it. Returns both ids. */
  // V2 has no scout gate, so it behaves differently from V1: replaying V2 by mistake fills where V1's "no" stops it.
  const upgrade = (dir: string, deployment_id: number) => {
    const db = openDb(dir);
    const v = db.query("SELECT version_id, file FROM deployments WHERE id = ?").get(deployment_id) as { version_id: number; file: string };
    const ungated = v.file.replace('"asks_scout":"go"', '"title":"gate"');
    expect(ungated).not.toBe(v.file);
    db.query("INSERT INTO template_versions (template_id, hash, created_at, file) SELECT template_id, 'newer-hash', 1, ? FROM template_versions WHERE id = ?").run(ungated, v.version_id);
    const newer = db.query("SELECT MAX(id) AS id FROM template_versions").get() as { id: number };
    // As an approved upgrade leaves it (commands.ts): the deployment's file is the new version's.
    db.query("UPDATE deployments SET version_id = ?, file = ? WHERE id = ?").run(newer.id, ungated, deployment_id);
    db.close();
    return { older: v.version_id, newer: newer.id };
  };

  // proves: composer/expectations.12
  test("a window wholly inside V1, compared after an upgrade to V2, replays V1", async () => {
    // The comparison is of what ran live in the window: the version its missions started on, never the current one.
    const { h, dir, deployment_id } = await deployedWithOneNo();
    const { older } = upgrade(dir, deployment_id);
    const r = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    expect(r.status).toBe(200);
    expect((await h.call("GET", `/tests/${r.body.with_scout.test_id}`)).body.version_id).toBe(older);
    expect((await h.call("GET", `/tests/${r.body.without_scout.test_id}`)).body.version_id).toBe(older);
    // V1's program ran, not V2's: the scout's recorded "no" still stops the gated half.
    expect(r.body.with_scout.report.fills.length).toBe(0);
    expect(r.body.without_scout.report.fills.length).toBe(2);
    // D8 (F18): comparing an older version names a fidelity gap for the current surface and fitted values.
    expect(r.body.fidelity_gaps?.some((g: string) => g.includes("current surface") && g.includes("fitted values"))).toBe(true);
  }, 60_000);

  // proves: composer/expectations.12
  test("a duplicate request while a compare is live joins it, and cancels nothing", async () => {
    const { h, dir, deployment_id } = await deployedWithOneNo();
    const body = { from: T0, to: T0 + 300_000 };
    const [a, b] = await Promise.all([h.call("POST", `/deployments/${deployment_id}/compare`, body), h.call("POST", `/deployments/${deployment_id}/compare`, body)]);
    expect(a.status).toBe(200);
    expect(b.body).toEqual(a.body);
    const db = openDb(dir);
    const rows = db.query("SELECT state FROM tests WHERE json_extract(setup, '$.deployment_id') = ?").all(deployment_id) as { state: string }[];
    db.close();
    expect(rows.map((r) => r.state)).toEqual(["done", "done"]);
  }, 60_000);

  // proves: composer/expectations.12
  test("a duplicate joined to a compare whose half is then cancelled runs once on its own, and answers", async () => {
    const { h, dir, deployment_id } = await deployedWithOneNo();
    const body = { from: T0, to: T0 + 300_000 };
    const first = h.call("POST", `/deployments/${deployment_id}/compare`, body);
    let runningId = -1;
    await until(async () => {
      const db = new Database(join(dir, "agentix.db"), { readonly: true });
      const row = db.query("SELECT id FROM tests WHERE state = 'running' ORDER BY id LIMIT 1").get() as { id: number } | null;
      db.close();
      if (row) runningId = row.id;
      return row !== null;
    }, 10_000, "a running compare test");
    const duplicate = h.call("POST", `/deployments/${deployment_id}/compare`, body);
    expect((await h.call("POST", `/tests/${runningId}/cancel`, {})).status).toBe(200);
    expect((await first).status).not.toBe(200);
    const r = await duplicate;
    expect(r.status).toBe(200);
    expect([r.body.with_scout.test_id, r.body.without_scout.test_id]).not.toContain(runningId);
  }, 60_000);

  // proves: composer/expectations.12
  test("a window that spans a version change is refused, naming where the change happened", async () => {
    const { h, dir, sector, deployment_id } = await deployedWithOneNo();
    const { older, newer } = upgrade(dir, deployment_id);
    const db = openDb(dir);
    db.exec("PRAGMA foreign_keys = OFF");
    db.query("INSERT INTO missions (id, sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (?, ?, ?, ?, 'composer', 'live', 'm-cmp-v2', 'h', ?)").run(890, sector.id, deployment_id, newer, T0 + 120_000);
    append(db, { sector_id: sector.id, mission_id: 890, type: "mission.started", by: { kind: "host" }, content: { deployment_id, version: "2", lane: {} }, at: T0 + 120_000 });
    db.close();
    const r = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe(`deployment ${deployment_id} ran version ${older} and then version ${newer} from ${T0 + 120_000}, inside that window: split the window there`);
    // Nothing was written: no test row for either half.
    const check = openDb(dir);
    expect((check.query("SELECT COUNT(*) AS n FROM tests WHERE json_extract(setup, '$.deployment_id') = ?").get(deployment_id) as { n: number }).n).toBe(0);
    check.close();
  }, 60_000);


  test("a realized base asset scales by qty_decimals, never by quote_decimals", async () => {
    // A saved realized map can hold the base asset (1e18 of paper:eth). At quote_decimals (6)
    // that would mis-price by 10^12; at the instrument's qty_decimals (18) it is exactly 1 USD.
    const { h, dir, deployment_id } = await deployedWithOneNo();
    const first = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    const firstDifference = Number(first.body.difference_usd.amount) / 1e8;
    expect(first.status).toBe(200);
    const db = openDb(dir);
    db.exec("PRAGMA foreign_keys = OFF");
    // Replace the scout half's realized map with a base-asset leftover of 1e18 (sweep fee dust).
    const row = db.query("SELECT report FROM tests WHERE id = ?").get(first.body.with_scout.test_id) as { report: string };
    const report = JSON.parse(row.report) as { realized: Record<string, string> };
    report.realized = { "paper:eth": "1000000000000000000" };
    db.query("UPDATE tests SET report = ? WHERE id = ?").run(JSON.stringify(report), first.body.with_scout.test_id);
    db.close();
    const second = await h.call("POST", `/deployments/${deployment_id}/compare`, { from: T0, to: T0 + 300_000 });
    expect(second.status).toBe(200);
    // The injected 1e18 of paper:eth contributes exactly 1 USD more than it did with no base at all.
    const delta = Number(second.body.difference_usd.amount) / 1e8 - firstDifference;
    expect(delta).toBeCloseTo(1, 4);
  }, 60_000);

});
