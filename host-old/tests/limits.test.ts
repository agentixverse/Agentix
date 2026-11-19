// Build plan 6.7c: mission four states and the three caps (max_trades_per_run, max_trades_per_day, max_out_per_day).
import { afterEach, describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decideEntry, decideStart, NO_KILLS, type MissionView, type OrbView } from "../src/trading/engine";
const SPOT = "spot";

const FIXTURE = join(import.meta.dir, "fixtures/host.ts");
const THREADS = join(import.meta.dir, "../../threads");
const FAULT_THREADS = join(import.meta.dir, "fixtures/fault-threads");
const procs: ReturnType<typeof Bun.spawn>[] = [];

afterEach(async () => {
  const going = procs.splice(0);
  for (const p of going) p.kill("SIGTERM");
  await Promise.allSettled(going.map((p) => p.exited));
});

let n = 0;
const cmd = () => `lim-${Date.now()}-${n++}`;

async function boot(env: Record<string, string> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "agentix-lim-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-lim-t-"));
  cpSync(THREADS, threads, { recursive: true });
  cpSync(FAULT_THREADS, threads, { recursive: true });
  const proc = Bun.spawn(["bun", "run", FIXTURE], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", SWEEP_MS: "50", ...env },
    stdout: "pipe",
    stderr: "ignore",
  });
  procs.push(proc);
  let port = 0;
  let tail = "";
  const reader = proc.stdout.getReader();
  while (!port) {
    const { value, done } = await reader.read();
    if (done) throw new Error("the host died");
    tail += new TextDecoder().decode(value);
    const m = /"port":(\d+)/.exec(tail);
    if (m && tail.includes('"state":"open"')) port = Number(m[1]);
  }
  void (async () => { while (!(await reader.read()).done); })();
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const db = new Database(join(dir, "agentix.db"));
  return { proc, dir, db, call };
}

describe("engine caps (pure)", () => {
  const orb = (over: Partial<OrbView> = {}): OrbView => ({
    id: 1,
    sectorId: 1,
    state: "connected",
    sectorActive: true,
    traders: 1,
    busy: new Set(),
    openMissions: 0,
    rules: { orb: {}, sector: {} },
    kills: NO_KILLS,
    usd: { trade: 100_00000000n, committed: () => 0n },
    ...over,
  });
  const mission = (over: Partial<MissionView> = {}): MissionView => ({
    id: 1,
    assets: ["x:ok-ok", "x:USDC"],
    state: "exploring",
    position: 0n,
    closable: 0n,
    stop: null,
    kills: NO_KILLS,
    ...over,
  });

  test("max_trades_per_run refuses at step policy", () => {
    const o = orb({ rules: { orb: {}, sector: { max_trades_per_run: 1 } } });
    expect(decideEntry(o, mission({ tradesInMission: 1 }), SPOT, "user")?.step).toBe("policy");
    expect(decideStart(orb({ rules: { orb: {}, sector: { max_trades_per_run: 0 } } }), { assets: ["x:ok-ok", "x:USDC"], mode: SPOT })?.step).toBe("policy");
  });

  test("max_trades_per_day refuses at step policy on both orb and sector", () => {
    const oOrb = orb({ rules: { orb: { max_trades_per_day: 2 }, sector: {} }, orbTradesToday: 2 });
    expect(decideStart(oOrb, { assets: ["x:ok-ok", "x:USDC"], mode: SPOT })?.step).toBe("policy");
    const oSec = orb({ rules: { orb: {}, sector: { max_trades_per_day: 2 } }, sectorTradesToday: 2 });
    expect(decideStart(oSec, { assets: ["x:ok-ok", "x:USDC"], mode: SPOT })?.step).toBe("policy");
  });

  test("max_out_per_day refuses when today's out + trade passes the limit", () => {
    const o = orb({ rules: { orb: { max_out_per_day: { asset: "fiat:usd", amount: "15000000000" } }, sector: {} }, orbOutTodayUsd: 100_00000000n });
    expect(decideStart(o, { assets: ["x:ok-ok", "x:USDC"], mode: SPOT })?.step).toBe("policy");
  });
});

describe("host caps and state moves", () => {
  test("a trade past max_trades_per_day is refused at step policy and journaled blocked", async () => {
    const h = await boot();
    const s = (await h.call("POST", "/sectors", { command_id: cmd(), name: "S", mode: "paper" })).body;
    await h.call("PUT", `/sectors/${s.id}/policy`, { max_trades_per_day: 1 });
    const o = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: s.id, name: "O", network: "fault-net", extensions: ["fault-dex"] })).body;
    for (let i = 0; i < 200 && (await h.call("GET", `/orbs/${o.id}`)).body.state !== "connected"; i++) await Bun.sleep(25);

    const m1 = await h.call("POST", "/missions", { command_id: cmd(), orb_id: o.id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "10", asset: "paper:eth", decimals: 0 } } } });
    expect(m1.status).toBe(201);

    const m2 = await h.call("POST", "/missions", { command_id: cmd(), orb_id: o.id, trade: { spot: { assets: ["x:ok-ok-2", "x:USDC"], side: "buy", qty: { amount: "10", asset: "paper:eth", decimals: 0 } } } });
    expect(m2.status).toBe(409);
    expect(m2.body.error).toContain("per day");

    const j = (await h.call("GET", `/sectors/${s.id}/journal`)).body as any[];
    expect(j.some((e) => e.type === "blocked")).toBe(true);
  }, 30_000);

  test("max_open_missions counts only live and closing, not exploring", async () => {
    const h = await boot();
    const s = (await h.call("POST", "/sectors", { command_id: cmd(), name: "S", mode: "paper" })).body;
    await h.call("PUT", `/sectors/${s.id}/policy`, { max_open_missions: 1 });
    const o = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: s.id, name: "O", network: "fault-net", extensions: ["fault-dex"] })).body;
    for (let i = 0; i < 200 && (await h.call("GET", `/orbs/${o.id}`)).body.state !== "connected"; i++) await Bun.sleep(25);

    const m1 = await h.call("POST", "/missions", { command_id: cmd(), orb_id: o.id, trade: { spot: { assets: ["x:lost_request-ok", "x:USDC"], side: "buy", qty: { amount: "10", asset: "paper:eth", decimals: 0 } } } });
    expect(m1.status).toBe(201);
    expect(m1.body.state).toBe("exploring");

    const m2 = await h.call("POST", "/missions", { command_id: cmd(), orb_id: o.id, trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "10", asset: "paper:eth", decimals: 0 } } } });
    expect(m2.status).toBe(201);
  }, 30_000);
});
