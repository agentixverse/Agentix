// F5 (10.1d): a flatten lifted while exitScope is mid-pass must not act on its stale scope:
// no sells for funded missions in later sectors, and no quiet explorations closed.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "@agentix/kernel";
import { migrate } from "../../src/infrastructure/database";
import { Manifest } from "../../src/threads/manifest";
import { admit } from "../../src/threads/releases";
import { createOrb } from "../../src/tradespace/orbs";
import { createSector } from "../../src/tradespace/sectors";
import { liftKill, raiseKill } from "../../src/trading/kills";
import { actionsOf, getMission } from "../../src/trading/positions";
import { createTrading } from "../../src/trading/trading";
import { installEverything } from "../fixtures/install";

const BINANCE = JSON.parse(readFileSync(join(import.meta.dir, "../../../threads/binance-testnet/agx.json"), "utf8"));
const LIVE_MANIFEST = Manifest.parse({ ...BINANCE, capabilities: { ...BINANCE.capabilities, simulated: false } });
const PAIR: [string, string] = ["binance:ETH", "binance:USDT"];
const QTY = { amount: "5000000", asset: "binance:ETH", decimals: 8 };
const INSTRUMENT = {
  assets: PAIR, display: "ETH/USDT", kind: "spot", base: "binance:ETH", quote: "binance:USDT",
  qty_asset: "binance:ETH", qty_decimals: 8, quote_decimals: 8, settle: "binance:USDT",
  price_asset: "binance:USDT", contract_size: "1", contract_asset: "binance:ETH",
  lot_step: "0.0001", min_qty: "0.0001", tick_size: "0.01",
};

describe("exitScope stale flatten guard (F5)", () => {
  test("lifting a tradespace flatten while an earlier sector's exit is paused stops later sectors' sells and exploration closes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agx-f5-"));
    try {
      const db = new Database(join(dir, "agentix.db"));
      migrate(db);
      admit(db, LIVE_MANIFEST, {}, sha256(JSON.stringify(LIVE_MANIFEST)), () => {});

      const { sector: s1 } = createSector(db, { command_id: "s1", name: "S1", mode: "live" });
      installEverything(db, s1.id);
      const { orb: o1 } = createOrb(db, { command_id: "o1", sector_id: s1.id, name: "O1", network: "binance-testnet" });
      db.query("UPDATE orbs SET state = 'connected' WHERE id = ?").run(o1.id);

      const { sector: s2 } = createSector(db, { command_id: "s2", name: "S2", mode: "live" });
      installEverything(db, s2.id);
      const { orb: o2 } = createOrb(db, { command_id: "o2", sector_id: s2.id, name: "O2", network: "binance-testnet" });
      db.query("UPDATE orbs SET state = 'connected' WHERE id = ?").run(o2.id);

      let pauseS1Close = false;
      let s1Paused!: () => void;
      const s1Hit = new Promise<void>((r) => (s1Paused = r));
      let releaseS1!: () => void;
      const s1Wait = new Promise<void>((r) => (releaseS1 = r));
      const sentOrbs: number[] = [];

      const sandboxes: any = {
        gateOf: () => null,
        instrument: async () => INSTRUMENT,
        ask: async () => ({ bid: "2000.00", ask: "2001.00", as_of: Date.now(), simulated: false }),
        call: async (scope: any, tool: string, input: any) => {
          if (tool === "trade") {
            if (pauseS1Close && scope.orb_id === o1.id && input.spot.side === "sell") {
              s1Paused();
              await s1Wait;
            }
            if (input.spot.side === "sell") sentOrbs.push(scope.orb_id);
            const isBuy = input.spot.side === "buy";
            return {
              action_id: input.action_id, state: "filled", filled: input.spot.qty, price: "2000.00",
              moved: [
                { ...input.spot.qty, amount: isBuy ? input.spot.qty.amount : String(-BigInt(input.spot.qty.amount)) },
                { amount: isBuy ? "-10000000000" : "10000000000", asset: "binance:USDT", decimals: 8 },
              ],
              at: Date.now(), simulated: false,
            };
          }
          throw new Error(`unexpected tool ${tool}`);
        },
      };

      const trading = createTrading({
        db: () => db,
        sandboxes,
        valuation: { priced: async () => ({ usd: () => 100n * 10n ** 8n, closed: false }) } as any,
        drainMs: 50,
        evaluate: async () => ({ ok: true, value: false }) as any,
        dataDir: dir,
        log: () => {},
      });

      const mkMission = (sectorId: number, cmd: string) =>
        Number(db.query("INSERT INTO missions (sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (?, NULL, NULL, 'user', 'exploring', ?, ?, ?)").run(sectorId, cmd, sha256(cmd), Date.now()).lastInsertRowid);

      // Funded mission in sector 1 and funded mission in sector 2.
      const m1 = mkMission(s1.id, "m1");
      await trading.enter(m1, o1.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } });
      const m2 = mkMission(s2.id, "m2");
      await trading.enter(m2, o2.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } });
      expect(getMission(db, m1)!.state).toBe("live");
      expect(getMission(db, m2)!.state).toBe("live");

      // Raise a tradespace threshold_flatten kill and start exitScope with its killId.
      const k = db.transaction(() =>
        raiseKill(db, s1.id, { reason: "threshold_flatten", scope: { kind: "tradespace" }, detail: "t1", why: "breach" }, { kind: "host" })
      ).immediate();

      pauseS1Close = true;
      const pass = trading.exitScope(s1.id, { kind: "tradespace" }, { kind: "host" }, false, k.id);
      await s1Hit;
      // Lift the flatten while sector 1's exit is paused mid-pass, and open a fresh exploration in sector 2!
      db.transaction(() => liftKill(db, s1.id, k.id, "lifted mid-pass", { kind: "user" }, "asLifter")).immediate();
      const m3 = mkMission(s2.id, "m3");
      releaseS1();
      await pass;

      // Sector 2's funded mission must NOT have received a sell, and its exploration must NOT have been closed.
      expect(sentOrbs.filter((id) => id === o2.id)).toEqual([]);
      expect(getMission(db, m2)!.state).toBe("live");
      expect(actionsOf(db, m2).length).toBe(1);
      expect(getMission(db, m3)!.state).toBe("exploring");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
