// Permutations (part 3/3): kills, host.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTrade } from "../fixtures/start-trade";
import { THREADS, SET_UP, type Host, drainHosts, table, fresh, until, boot, stop, sectorOn, orbBody, noExploration } from "../fixtures/permutations-harness";

describe("kills", () => {
  afterAll(drainHosts, 30_000);
  let h: Host;
  const threads = mkdtempSync(join(tmpdir(), "agentix-ph-"));
  cpSync(THREADS, threads, { recursive: true });
  cpSync(join(import.meta.dir, "../fixtures/fault-threads"), threads, { recursive: true });
  const QTY = { amount: "10", asset: "paper:eth", decimals: 0 };
  test("set up", async () => {
    h = await boot({ AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "2000", SWEEP_MS: "100000000" });
    await h.opened;
  }, SET_UP);
  // A fresh sector with a live mission, then the kill under test.
  async function under(state: string) {
    const sector = await sectorOn(h);
    const o = (await h.call("POST", "/orbs", { command_id: fresh(), sector_id: sector.id, name: "M", network: "fault-net", extensions: ["fault-dex"] })).body;
    await until(async () => (await h.call("GET", `/orbs/${o.id}`)).body.state === "connected", `orb ${o.id} to connect`);
    const m = (await startTrade(h, o, { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } })).body;
    await until(async () => (await h.call("GET", `/missions/${m.id}`)).body.state === "live", `mission ${m.id} to be live`);
    const press = (scope: unknown, level: string) => h.call("POST", `/sectors/${sector.id}/kill`, { scope, level, why: "r" });
    if (state === "orb reduce") await press({ kind: "orb", id: o.id }, "reduce");
    if (state === "sector reduce") await press({ kind: "sector", id: sector.id }, "reduce");
    if (state === "flatten") await press({ kind: "sector", id: sector.id }, "flatten");
    if (state === "freeze") await press({ kind: "orb", id: o.id }, "freeze");
    return { o, m, sector };
  }
  const ACTIONS: Record<string, (state: string) => Promise<number>> = {
    "start a mission": async (s) => {
      const { o, sector } = await under(s);
      // A deployment under a standing kill starts no exploration (missions rule 9).
      const r = await startTrade(h, o, { spot: { assets: ["x:ok-b", "x:USDC"], side: "buy", qty: QTY } });
      return (await noExploration(h, sector.id, r)) ? 409 : r.status;
    },
    "close a mission": async (s) => {
      const { m } = await under(s);
      return s === "flatten" ? (await h.call("GET", `/missions/${m.id}`)).status : (await h.call("POST", `/missions/${m.id}/close`, { part: 1 })).status;
    },
    "arm a stop": async (s) => {
      const { m } = await under(s);
      // startTrade rests a 0.5 stop on fault-dex ($1 quote), so 0.75 is valid both as a first arm (stop-loss.mdx)
      // and as a move up (laws/door.28) without racing the initial stop.
      return (await h.call("POST", `/missions/${m.id}/stop`, { trigger_price: "0.75" })).status;
    },
    "read a mission": async (s) => {
      const { m } = await under(s);
      return (await h.call("GET", `/missions/${m.id}`)).status;
    },
  };
  for (const row of table("kills")) {
    for (const [state, want] of Object.entries(row.cells)) {
      test(`${row.label} · ${state}`, async () => {
        expect(ACTIONS[row.label]).toBeDefined();
        expect(await ACTIONS[row.label]!(state)).toBe(Number(want));
      }, 30_000);
    }
  }
});

// ── host ────────────────────────────────────────────────────────────────────
describe("host", () => {
  afterAll(drainHosts, 30_000);
  const ACTIONS: Record<string, (h: Host) => Promise<number>> = {
    "GET /health": async (h) => (await h.call("GET", "/health", undefined, false)).status,
    "GET /ready": async (h) => (await h.call("GET", "/ready", undefined, false)).status,
    "GET /sectors": async (h) => (await h.call("GET", "/sectors")).status,
    "GET /sectors, no token": async (h) => (await h.call("GET", "/sectors", undefined, false)).status,
    "POST /sectors": async (h) => (await h.call("POST", "/sectors", { command_id: fresh(), name: "S", mode: "paper" })).status,
    "read balances": async (h) => (await h.call("GET", "/orbs/1/balances")).status,
  };

  // An orb to read, made while open, then the host is restarted into the state under test.
  async function inState(state: string) {
    const dir = mkdtempSync(join(tmpdir(), "agentix-p-"));
    const first = await boot({}, dir);
    await first.opened;
    await first.call("POST", "/orbs", orbBody((await sectorOn(first)).id));
    await stop(first);
    // Asks the host its state; false while it isn't listening yet, so a wait can poll through the boot.
    const stateIs = (h: Host, want: string) => async () => {
      try {
        return (await h.call("GET", "/health", undefined, false)).body.state === want;
      } catch {
        return false;
      }
    };
    if (state === "recovering") {
      const h = await boot({ RECOVER_MS: "4000" }, dir);
      await until(stateIs(h, "recovering"), "the host to be recovering");
      return h;
    }
    if (state === "open") {
      const h = await boot({}, dir);
      await h.opened;
      return h;
    }
    const h = await boot({ ENQUEUE: "slow", JOB_MS: "4000" }, dir);
    await h.opened;
    await Bun.sleep(150);
    h.proc.kill("SIGTERM");
    await until(stateIs(h, "draining"), "the host to be draining");
    return h;
  }
  for (const row of table("host")) {
    for (const [state, want] of Object.entries(row.cells)) {
      test(`${row.label} · ${state}`, async () => {
        const h = await inState(state);
        expect(ACTIONS[row.label]).toBeDefined();
        const got = await ACTIONS[row.label]!(h);
        // A draining host's stop is under way already. A second SIGTERM more than a second later means "leave
        // now" (wireShutdown exits 130), which cut the drain short, so wait for the exit instead.
        if (state !== "draining") h.proc.kill("SIGTERM");
        await h.proc.exited;
        expect(got).toBe(Number(want));
      }, 20_000);
    }
  }
});
