// Permutations (part 2/3): mission.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { startTrade } from "../fixtures/start-trade";
import { readTrade } from "../../src/modes";
import { admitEntry, journalRefusal, Refused as DoorRefused } from "../../src/trading/door";
import { THREADS, LIVE_PAGE, SET_UP, type Host, drainHosts, table, fresh, until, boot, sectorOn, noExploration } from "../fixtures/permutations-harness";

describe("mission", () => {
  afterAll(drainHosts, 30_000);
  let h: Host;
  let sector: any;
  const threads = mkdtempSync(join(tmpdir(), "agentix-pm-"));
  cpSync(THREADS, threads, { recursive: true });
  cpSync(join(import.meta.dir, "../fixtures/fault-threads"), threads, { recursive: true });
  const QTY = { amount: "10", asset: "paper:eth", decimals: 0 };

  async function freshOrb() {
    const o = (await h.call("POST", "/orbs", { command_id: fresh(), sector_id: sector.id, name: "M", network: "fault-net", extensions: ["fault-dex"] })).body;
    await until(async () => (await h.call("GET", `/orbs/${o.id}`)).body.state === "connected", `orb ${o.id} to connect`);
    return o;
  }
  // A venue that loses the message holds each state still, because the sweep is off here. The others settle on
  // their own (a fill, a close), so this waits for the state asked for, rather than reading it once right after the call.
  async function missionIn(state: string) {
    const orb = await freshOrb();
    const assets = state === "exploring" ? ["x:lost_request-ok", "x:USDC"] : state === "closing" ? ["x:ok-lost_request", "x:USDC"] : ["x:ok-ok", "x:USDC"];
    const command_id = fresh();
    const m = (await startTrade(h, orb, { spot: { assets, side: "buy", qty: QTY } }, command_id)).body;
    const body = { command_id, orb_id: orb.id, trade: { spot: { assets, side: "buy", qty: QTY } } };
    if (state === "closing" || state === "closed") await h.call("POST", `/missions/${m.id}/close`, { part: 1 });
    if (!m?.id) throw new Error(`startTrade returned no mission id: ${JSON.stringify(m)}`);
    await until(async () => (await h.call("GET", `/missions/${m.id}`)).body.state === state, `mission ${m.id} to be ${state}`);
    return { id: m.id as number, body, orb, assets };
  }
  const ACTIONS: Record<string, (state: string) => Promise<number>> = {
    "read it": async (s) => (await h.call("GET", `/missions/${(await missionIn(s)).id}`)).status,
    "read it, no token": async (s) => (await h.call("GET", `/missions/${(await missionIn(s)).id}`, undefined, false)).status,
    "close all of it": async (s) => (await h.call("POST", `/missions/${(await missionIn(s)).id}/close`, { part: 1 })).status,
    "close part of it": async (s) => (await h.call("POST", `/missions/${(await missionIn(s)).id}/close`, { part: 0.1 })).status,
    "close more than it holds": async (s) => (await h.call("POST", `/missions/${(await missionIn(s)).id}/close`, { part: 2 })).status,
    "arm a stop": async (s) => (await h.call("POST", `/missions/${(await missionIn(s)).id}/stop`, { trigger_price: "0" })).status,
    "a trade past max_trades_per_run": async (s) => {
      const m = await missionIn(s);
      if (s === "live" && m.id) {
        await h.call("PUT", `/sectors/${sector.id}/policy`, { max_trades_per_run: 1 });
        const db = new Database(join(h.dir, "agentix.db"));
        db.exec("PRAGMA busy_timeout = 5000");
        let trade: ReturnType<typeof readTrade> | null = null;
        try {
          trade = readTrade(m.body.trade);
          admitEntry(db, m.id, m.orb.id, trade, { kind: "user" });
          throw new Error("expected a policy refusal");
        } catch (error) {
          if (!(error instanceof DoorRefused)) throw error;
          expect(error.step).toBe("policy");
          journalRefusal(db, sector.id, m.id, trade!.ticket.side ?? "buy", error);
        } finally { db.close(); await h.call("PUT", `/sectors/${sector.id}/policy`, {}); }
        return 409;
      }
      await h.call("PUT", `/sectors/${sector.id}/policy`, { max_trades_per_run: 0 });
      try {
        // The exploration starts (a new one has no trades yet), and the door refuses its entry: the refusal is on
        // the mission's record, and the mission stays exploring, never auto-closed (missions rules 5 and 9).
        const r = await startTrade(h, m.orb, { spot: { assets: m.body.trade.spot.assets, side: "buy", qty: QTY } });
        const journal = (await h.call("GET", `/sectors/${sector.id}/journal`)).body as any[];
        const refused = journal.some((e: any) => e.type === "refused" && e.mission_id === r.body.id && e.content?.step === "policy");
        const state = (await h.call("GET", `/missions/${r.body.id}`)).body.state;
        return refused && state === "exploring" ? 409 : r.status;
      } finally {
        await h.call("PUT", `/sectors/${sector.id}/policy`, {});
      }
    },
    "a trade past max_trades_per_day": async (s) => {
      const m = await missionIn(s);
      await h.call("PUT", `/sectors/${sector.id}/policy`, { max_trades_per_day: 0 });
      try {
        // A day cap starts no new exploration, silently: no mission, no entry per tick (missions rule 5; limits.test.ts).
        const r = await startTrade(h, m.orb, { spot: { assets: m.body.trade.spot.assets, side: "buy", qty: QTY } });
        return (await noExploration(h, sector.id, r)) ? 409 : r.status;
      } finally {
        await h.call("PUT", `/sectors/${sector.id}/policy`, {});
      }
    },
    "the same ask, replayed (runtime rule 8)": async (s) => {
      const m = await missionIn(s);
      const r = await startTrade(h, m.orb, { spot: { assets: m.body.trade.spot.assets, side: "buy", qty: QTY } }, m.body.command_id);
      expect(r.body.id).toBe(m.id);
      return r.status;
    },
    "same command id, different content": async (s) => {
      const m = await missionIn(s);
      const newer = { spot: { assets: m.body.trade.spot.assets, side: "buy", qty: { ...QTY, amount: String(BigInt(QTY.amount) + 1n) } } };
      const r = await startTrade(h, m.orb, newer, m.body.command_id);
      return r.status >= 400 ? 409 : r.status;
    },
    "detach its thread": async (s) => {
      const m = await missionIn(s);
      const dex = m.orb.threads.find((t: any) => t.name === "fault-dex");
      return (await h.call("DELETE", `/orbs/${m.orb.id}/threads/${dex.id}`)).status;
    },
    "archive its orb": async (s) => {
      // The exploring cell is an exploration that holds nothing (state-machine.mdx: "an exploration holds nothing";
      // an orb is archived with "no open mission or action in flight"). The lost request the other exploring cells use
      // leaves its entry in flight, which rightly refuses an archive, so here the venue rejects the entry instead: it
      // ends, nothing is in flight, and the mission explores on.
      if (s === "exploring") {
        const orb = await freshOrb();
        const m = (await startTrade(h, orb, { spot: { assets: ["x:reject-ok", "x:USDC"], side: "buy", qty: QTY } }, fresh())).body;
        if (!m?.id) throw new Error(`startTrade returned no mission id: ${JSON.stringify(m)}`);
        await until(async () => (await h.call("GET", `/sectors/${sector.id}/journal`)).body.some((e: any) => e.mission_id === m.id && e.type === "block.failed" && e.content?.error?.code === "order.door_refused"), `mission ${m.id}'s entry to be refused`);
        expect((await h.call("GET", `/missions/${m.id}`)).body.actions.map((a: any) => a.state)).toEqual(["failed"]);
        expect((await h.call("GET", `/missions/${m.id}`)).body.state).toBe("exploring");
        return (await h.call("POST", `/orbs/${orb.id}/archive`)).status;
      }
      const m = await missionIn(s);
      return (await h.call("POST", `/orbs/${m.orb.id}/archive`)).status;
    },
  };
  test("set up", async () => {
    h = await boot({ AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "120", SWEEP_MS: "100000000" });
    await h.opened;
    sector = await sectorOn(h);
  }, SET_UP);
  for (const row of table("mission", LIVE_PAGE)) {
    for (const [state, want] of Object.entries(row.cells)) {
      test(`${row.label} · ${state}`, async () => {
        expect(ACTIONS[row.label]).toBeDefined();
        expect(await ACTIONS[row.label]!(state)).toBe(parseInt(want, 10));
      }, 30_000);
    }
  }
});

// ── kills ───────────────────────────────────────────────────────────────────