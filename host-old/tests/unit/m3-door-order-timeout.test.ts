// M3 (host-issues-threads), at the door: a timed-out order (Binance 408 / -1007) leaves the action `unknown`
// and is asked about by its id, never recorded `failed` (threads/errors.mdx rules 2 and 3).
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, mock, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "@agentix/kernel";
import { THREAD_KIT_URL } from "../../src/threads/kit/build";

const realKit = await import(THREAD_KIT_URL);

class MockSays extends Error {
  kind: string | undefined;
  constructor(message: string, opts?: { kind?: string }) { super(message); this.kind = opts?.kind; }
}
mock.module("agentix:thread", () => ({ ...realKit, thread: (cfg: unknown) => cfg, publish: () => {}, publishError: () => {}, Says: MockSays }));

import { instrumentOf, reportFrom, statementFrom } from "../../../threads/binance-testnet/logic/binance.js";
import { migrate } from "../../src/infrastructure/database";
import { ThreadSaysNo, ThreadUnavailable } from "../../src/sandbox/sandboxes";
import { Manifest } from "../../src/threads/manifest";
import { admit } from "../../src/threads/releases";
import { createOrb } from "../../src/tradespace/orbs";
import { createSector } from "../../src/tradespace/sectors";
import { standingKills } from "../../src/trading/kills";
import { actionsOf, getAction } from "../../src/trading/positions";
import { createTrading } from "../../src/trading/trading";
import { installEverything } from "../fixtures/install";

const BINANCE_MANIFEST = JSON.parse(readFileSync(join(import.meta.dir, "../../../threads/binance-testnet/agx.json"), "utf8"));
const PAIR: [string, string] = ["binance:ETH", "binance:USDT"];
const QTY = { amount: "5000000", asset: "binance:ETH", decimals: 8 }; // 0.05 ETH

const ETHUSDT_TRADING = {
  symbol: "ETHUSDT",
  status: "TRADING",
  baseAsset: "ETH",
  quoteAsset: "USDT",
  isSpotTradingAllowed: true,
  filters: [
    { filterType: "PRICE_FILTER", minPrice: "0.01000000", maxPrice: "1000000.00000000", tickSize: "0.01000000" },
    { filterType: "LOT_SIZE", minQty: "0.00010000", maxQty: "9000.00000000", stepSize: "0.00010000" },
    { filterType: "NOTIONAL", minNotional: "5.00000000", applyMinToMarket: true, maxNotional: "9000000.00000000", applyMaxToMarket: false, avgPriceMins: 5 },
  ],
};

const ETHUSDT_BREAK = { ...ETHUSDT_TRADING, status: "BREAK" };
const LIST = (symbol: string) => (symbol === "ETHUSDT" ? PAIR : [`binance:${symbol}`]);

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function makeDb() {
  const dir = mkdtempSync(join(tmpdir(), "agx-96a-"));
  dirs.push(dir);
  const db = new Database(join(dir, "agentix.db"));
  migrate(db);
  return { db, dir };
}

function setupBinanceWorld(opts: {
  mode?: "paper" | "live";
  closedMarket?: boolean;
  onTrade?: (input: any) => Promise<any>;
  onStatus?: (input: any) => Promise<any>;
  onCancel?: (input: any) => Promise<any>;
  /** A venue whose statement says what each position holds (capabilities.statement.positions). */
  positions?: boolean;
} = {}) {
  const { db, dir } = makeDb();
  const manifest = opts.positions ? { ...BINANCE_MANIFEST, capabilities: { ...BINANCE_MANIFEST.capabilities, statement: { ...BINANCE_MANIFEST.capabilities.statement, positions: true } } } : BINANCE_MANIFEST;
  const raw = JSON.stringify(manifest);
  const releaseHash = sha256(raw);
  admit(db, Manifest.parse(manifest), {}, releaseHash, () => {});
  const { sector } = createSector(db, { command_id: "s-96a", name: "Testnet", mode: opts.mode ?? "paper" });
  installEverything(db, sector.id);
  const { orb } = createOrb(db, { command_id: "o-96a", sector_id: sector.id, name: "Binance", network: "binance-testnet" });
  db.query("UPDATE orbs SET state = 'connected' WHERE id = ?").run(orb.id);

  const calls: Array<{ tool: string; input: any }> = [];
  const parsedInstrument = instrumentOf(ETHUSDT_TRADING);
  const sandboxes: any = {
    gateOf: () => null,
    instrument: async () => {
      if (opts.closedMarket) {
        const closed = instrumentOf(ETHUSDT_BREAK);
        if (!closed) throw new Error("ETHUSDT is not TRADING (status: BREAK)");
        return closed;
      }
      return parsedInstrument;
    },
    ask: async (_scope: unknown, tool: string, input?: any) => {
      calls.push({ tool, input });
      if (tool === "quote") {
        if (opts.closedMarket) throw new Error("market closed: no quote");
        return { bid: "2000.00", ask: "2001.00", as_of: Date.now(), simulated: true };
      }
      if (tool === "status") {
        if (opts.onStatus) return opts.onStatus(input);
        return { action_id: input.action_id, state: "not_found" };
      }
      throw new Error(`unexpected ask ${tool}`);
    },
    call: async (_scope: unknown, tool: string, input: any) => {
      calls.push({ tool, input });
      if (tool === "trade") {
        if (opts.onTrade) return opts.onTrade(input);
        const s = input.spot;
        if (s.type === "market") {
          const order = {
            symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", orderId: 100 + calls.length,
            clientOrderId: input.action_id, executedQty: "0.05000000", status: "FILLED",
            side: s.side.toUpperCase(), transactTime: Date.now(),
          };
          const trade = { qty: "0.05000000", quoteQty: "100.05000000", price: "2001.00000000", commission: "0.00000000", commissionAsset: "ETH" };
          return reportFrom(input.action_id, order, [trade], s.qty);
        }
        return reportFrom(
          input.action_id,
          { symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", orderId: 200 + calls.length, clientOrderId: input.action_id, executedQty: "0.00000000", status: "NEW", side: s.side.toUpperCase(), transactTime: Date.now() },
          [],
          s.qty,
        );
      }
      if (tool === "status") {
        if (opts.onStatus) return opts.onStatus(input);
        return { action_id: input.action_id, state: "not_found" };
      }
      if (tool === "cancel") {
        if (opts.onCancel) return opts.onCancel(input);
        return { action_id: input.action_id, state: "filled", at: Date.now(), simulated: true };
      }
      throw new Error(`unexpected tool ${tool}`);
    },
    stop: async () => {},
    stopFor: async () => {},
    stopRelease: async () => {},
    statementSaid: () => {},
    statementOf: async () => statementFrom({ balances: [{ asset: "USDT", free: "10000.00000000", locked: "0.00000000" }], commissionRates: { taker: "0.001" } }, [], Date.now(), LIST),
  };

  const trading = createTrading({
    db: () => db,
    sandboxes,
    valuation: { priced: async () => ({ usd: () => 2000n * 10n ** 8n, closed: false }) } as any,
    log: () => {},
    drainMs: 50,
    callTimeoutMs: 500,
    sweepMs: 60_000,
    evaluate: async () => ({ ok: true, value: false }) as any,
    dataDir: dir,
  });

  let mSeq = 0;
  const newMission = (cmdId = `m-${++mSeq}`) =>
    Number(
      db
        .query("INSERT INTO missions (sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (?, NULL, NULL, 'user', 'exploring', ?, ?, ?)")
        .run(sector.id, cmdId, sha256(cmdId), Date.now()).lastInsertRowid,
    );

  return { db, sector, orb, releaseHash, trading, calls, sandboxes, newMission };
}


// What the kit link does with a thread's thrown error (sandboxes.ts, call): a kind it may say is
// ThreadSaysNo, anything else is ThreadUnavailable.
const KINDS = new Set(["rate_limited", "unauthorized", "venue_down", "refused"]);
const throughKit = (e: unknown): never => {
  const kind = (e as { kind?: string }).kind;
  if (kind && KINDS.has(kind)) throw new ThreadSaysNo(`binance-testnet: ${(e as Error).message}`, kind as never, undefined, null as never);
  throw new ThreadUnavailable(`binance-testnet: ${(e as Error).message}`);
};

describe("M3 at the door: an order the venue timed out on", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => { globalThis.fetch = originalFetch; });

  for (const [label, status, body] of [["408", 408, { msg: "Request Timeout" }], ["-1007", 400, { code: -1007, msg: "execution status unknown" }]] as const) {
    test(`${label}: the action ends unknown, is asked about by its id, and raises no kill`, async () => {
      const worker = ((await import(("../../../threads/binance-testnet/logic/worker.js?door") as string)) as { default: { serves: { trade: (a: unknown, env: unknown) => Promise<unknown> } } }).default.serves;
      globalThis.fetch = (async (url: string) =>
        String(url).includes("/exchangeInfo") ? Response.json({ symbols: [ETHUSDT_TRADING] }) : Response.json(body, { status })) as unknown as typeof fetch;
      let state = { data: {} as Record<string, unknown>, version: 0 };
      const env = { secrets: { get: async () => "x" }, storage: { read: async () => state, write: async (next: Record<string, unknown>, v: number) => (v === state.version ? ((state = { data: next, version: v + 1 }), true) : false) } };
      const w = setupBinanceWorld({
        onTrade: (input) => worker.trade(input, env).catch(throughKit),
        onStatus: async ({ action_id }) =>
          reportFrom(action_id, { symbol: "ETHUSDT", baseAsset: "ETH", quoteAsset: "USDT", orderId: 401, clientOrderId: action_id, executedQty: "0.05000000", status: "FILLED", side: "BUY", updateTime: Date.now() }, [{ qty: "0.05000000", quoteQty: "100.05000000", price: "2001.00000000", commission: "0.00000000", commissionAsset: "ETH" }], QTY),
      });
      const missionId = w.newMission(`m-timeout-${label}`);
      await w.trading.enter(missionId, w.orb.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } });
      const act = actionsOf(w.db, missionId)[0]!;
      expect(act.state).toBe("unknown");
      // The worker kept the order on its record, under this id, and didn't burn it.
      expect((state.data as { orders: Record<string, unknown> }).orders[act.id]).toBeDefined();
      expect((state.data as { burned?: Record<string, boolean> }).burned?.[act.id]).toBeUndefined();
      // No kind was said, so no reduce kill (sandboxes.ts onThreadSaid runs only for a said kind).
      expect(standingKills(w.db, w.sector.id)).toHaveLength(0);
      const trades = w.calls.filter((c) => c.tool === "trade").length;
      await w.trading.recover();
      expect(w.calls.filter((c) => c.tool === "trade").length).toBe(trades);
      expect(w.calls.some((c) => c.tool === "status" && c.input.action_id === act.id)).toBe(true);
      expect(getAction(w.db, act.id)!.state).toBe("done");
    });
  }
});
