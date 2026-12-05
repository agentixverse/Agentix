// Step 9.4a (Q5 / Master A1): resting take-profit, OCO, and entry attachment gate.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "@agentix/kernel";
import { migrate } from "../../src/infrastructure/database";
import { Manifest } from "../../src/threads/manifest";
import { admit } from "../../src/threads/releases";
import { createOrb } from "../../src/tradespace/orbs";
import { installSectorThread } from "../../src/tradespace/sector-threads";
import { createSector } from "../../src/tradespace/sectors";
import { Refused } from "../../src/trading/door";
import { actionsOf, getMission, tradeOf } from "../../src/trading/positions";
import { createTrading } from "../../src/trading/trading";

const BINANCE_MANIFEST = JSON.parse(readFileSync(join(import.meta.dir, "../../../threads/binance-testnet/agx.json"), "utf8"));

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function setup(opts: { orderTypes: string[]; brackets?: boolean }) {
  const dir = mkdtempSync(join(tmpdir(), "agx-tp-"));
  dirs.push(dir);
  const db = new Database(join(dir, "agentix.db"));
  migrate(db);
  const binance = structuredClone(BINANCE_MANIFEST);
  binance.capabilities.trade.spot = {
    order_types: opts.orderTypes,
    ...(opts.brackets !== undefined ? { brackets: opts.brackets } : {}),
  };
  const binanceRaw = JSON.stringify(binance);
  admit(db, Manifest.parse(binance), {}, sha256(binanceRaw), () => {});
  // Paper sector with binance-testnet (declares statement -> onPaper is false, uses venue's own order_types).
  const { sector } = createSector(db, { command_id: "s1", name: "sim", mode: "paper" });
  installSectorThread(db, sector.id, "binance-testnet");
  const { orb } = createOrb(db, { command_id: "o1", sector_id: sector.id, name: "orb", network: "binance-testnet" });
  db.query("UPDATE orbs SET state = 'connected' WHERE id = ?").run(orb.id);

  const sent: Array<{ tool: string; input: any }> = [];
  const resting = new Map<string, any>();
  const instrument = {
    assets: ["paper:eth", "paper:usdc"],
    display: "ETH/USDC",
    kind: "spot",
    base: "paper:eth",
    quote: "paper:usdc",
    qty_asset: "paper:eth",
    qty_decimals: 8,
    quote_decimals: 8,
    settle: "paper:usdc",
    price_asset: "paper:usdc",
    contract_size: "1",
    contract_asset: "paper:eth",
    lot_step: "0.0001",
    min_qty: "0.0001",
    tick_size: "0.01",
  };
  const sandboxes: any = {
    gateOf: () => null,
    instrument: async () => instrument,
    ask: async (_scope: unknown, tool: string) => {
      if (tool === "quote") return { bid: "2000.00", ask: "2001.00", as_of: Date.now(), simulated: false };
      throw new Error(`unexpected ask ${tool}`);
    },
    call: async (_scope: unknown, tool: string, input: any) => {
      sent.push({ tool, input });
      const at = Date.now();
      if (tool === "trade") {
        const s = input.spot;
        if (s.type === "market") {
          return {
            action_id: input.action_id,
            state: "filled",
            filled: s.qty,
            price: "2000.00",
            moved: [s.qty, { amount: "-200000000000", asset: "paper:usdc", decimals: 8 }],
            at,
            simulated: false,
          };
        }
        resting.set(input.action_id, s);
        return {
          action_id: input.action_id,
          state: "resting",
          filled: { ...s.qty, amount: "0" },
          at,
          simulated: false,
        };
      }
      throw new Error(`unexpected call ${tool}`);
    },
  };

  const trading = createTrading({
    db: () => db,
    sandboxes,
    valuation: { priced: async () => ({ usd: () => 2000n * 10n ** 8n, closed: false }) } as any,
    drainMs: 1000,
    evaluate: async () => ({ ok: true, value: false }) as any,
    dataDir: dir,
    log: () => {},
  });

  const missionId = Number(
    db.query("INSERT INTO missions (sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (?, NULL, NULL, 'user', 'exploring', 'm1', 'hm1', ?)")
      .run(sector.id, Date.now()).lastInsertRowid
  );
  return { db, orb, missionId, trading, sent, resting };
}

const QTY = { amount: "100000000", asset: "paper:eth", decimals: 8 };

describe("resting take-profit & entry attachments (9.4a Q5)", () => {
  // proves: composer/blocks/order.6
  test("an entry with take_profit on a thread without brackets is refused", async () => {
    const { orb, missionId, trading, sent } = setup({ orderTypes: ["market", "stop_loss", "take_profit"] });
    await expect(
      trading.enter(missionId, orb.id, {
        spot: {
          assets: ["paper:eth", "paper:usdc"],
          side: "buy",
          type: "market",
          qty: QTY,
          take_profit: { trigger_price: "2500.00" },
        },
      })
    ).rejects.toThrow(/doesn't declare brackets/);
    expect(sent.length).toBe(0);
  });

  // proves: modes/spot/overview.7

  test("a standalone take_profit order rests after the entry fills and closes the mission when filled", async () => {
    const { db, orb, missionId, trading, sent } = setup({ orderTypes: ["market", "stop_loss", "take_profit", "take_profit_limit"] });
    await trading.enter(missionId, orb.id, {
      spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", type: "market", qty: QTY },
    });
    expect(getMission(db, missionId)?.state).toBe("live");

    await trading.close(missionId, undefined, { kind: "user" }, {
      exit: { type: "take_profit", trigger_price: "2500.00" },
      orbId: orb.id,
    });

    const tp = actionsOf(db, missionId).find((a) => a.kind === "trade" && a.trade && tradeOf(a).ticket.type === "take_profit");
    expect(tp).toBeDefined();
    expect(tp!.state).toBe("resting");
    expect(sent[1]!.input.spot.type).toBe("take_profit");
    expect(sent[1]!.input.spot.trigger_price).toBe("2500.00");

    // Venue fills the resting take_profit -> mission closes cleanly.
    trading.reported(orb.id, {
      action_id: tp!.id,
      state: "filled",
      filled: QTY,
      price: "2500.00",
      moved: [{ ...QTY, amount: "-100000000" }, { amount: "250000000000", asset: "paper:usdc", decimals: 8 }],
      at: Date.now(),
      simulated: false,
    });
    expect(getMission(db, missionId)?.state).toBe("closed");
  });

  // proves: modes/spot/order-types/oco.1

  test("a standalone OCO exit rests with both legs and closes the mission when a leg fills", async () => {
    const { db, orb, missionId, trading, sent } = setup({ orderTypes: ["market", "oco"] });
    await trading.enter(missionId, orb.id, {
      spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", type: "market", qty: QTY },
    });
    expect(getMission(db, missionId)?.state).toBe("live");

    await trading.close(missionId, undefined, { kind: "user" }, {
      exit: { type: "oco", stop_loss: { trigger_price: "1800.00" }, take_profit: { trigger_price: "2500.00" } },
      orbId: orb.id,
    });

    const oco = actionsOf(db, missionId).find((a) => a.kind === "trade" && a.trade && tradeOf(a).ticket.type === "oco");
    expect(oco).toBeDefined();
    expect(oco!.state).toBe("resting");
    expect(sent[1]!.input.spot.stop_loss).toEqual({ trigger_price: "1800.00" });
    expect(sent[1]!.input.spot.take_profit).toEqual({ trigger_price: "2500.00" });

    trading.reported(orb.id, {
      action_id: oco!.id,
      state: "filled",
      filled: QTY,
      price: "2500.00",
      moved: [{ ...QTY, amount: "-100000000" }, { amount: "250000000000", asset: "paper:usdc", decimals: 8 }],
      at: Date.now(),
      simulated: false,
    });
    expect(getMission(db, missionId)?.state).toBe("closed");
  });

  // proves: modes/spot/overview.7

  test("an entry carrying take_profit IS admitted when the thread declares brackets: true", async () => {
    const { orb, missionId, trading, sent } = setup({ orderTypes: ["market", "stop_loss", "take_profit"], brackets: true });
    await trading.enter(missionId, orb.id, {
      spot: {
        assets: ["paper:eth", "paper:usdc"],
        side: "buy",
        type: "market",
        qty: QTY,
        take_profit: { trigger_price: "2500.00" },
      },
    });
    expect(sent.length).toBe(1);
    expect(sent[0]!.input.spot.take_profit).toEqual({ trigger_price: "2500.00" });
  });
});
