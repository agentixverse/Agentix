// F7 (10.1d): stampClosePrices' quote read must be urgent so a shut rate-limit gate
// does not leave a composer-bridge close's decided_price null (threads/errors.mdx gate table).
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "@agentix/kernel";
import { migrate } from "../../src/infrastructure/database";
import { ThreadUnavailable } from "../../src/sandbox/sandboxes";
import { Manifest } from "../../src/threads/manifest";
import { admit } from "../../src/threads/releases";
import { createOrb } from "../../src/tradespace/orbs";
import { createSector } from "../../src/tradespace/sectors";
import { actionsOf } from "../../src/trading/positions";
import { createTrading } from "../../src/trading/trading";
import { installEverything } from "../fixtures/install";

const BINANCE = Manifest.parse(JSON.parse(readFileSync(join(import.meta.dir, "../../../threads/binance-testnet/agx.json"), "utf8")));
const PAIR: [string, string] = ["binance:ETH", "binance:USDT"];
const QTY = { amount: "5000000", asset: "binance:ETH", decimals: 8 };
const INSTRUMENT = {
  assets: PAIR, display: "ETH/USDT", kind: "spot" as const, base: "binance:ETH", quote: "binance:USDT",
  qty_asset: "binance:ETH", qty_decimals: 8, quote_decimals: 8, settle: "binance:USDT",
  price_asset: "binance:USDT", contract_size: "1", contract_asset: "binance:ETH",
  lot_step: "0.0001", min_qty: "0.0001", tick_size: "0.01",
};

describe("stampClosePrices urgent quote read (F7)", () => {
  test("reads the close quote urgently under a shut gate so decided_price is stamped", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agx-f7-"));
    try {
      const db = new Database(join(dir, "agentix.db"));
      migrate(db);
      admit(db, BINANCE, {}, sha256(JSON.stringify(BINANCE)), () => {});
      const { sector } = createSector(db, { command_id: "s1", name: "S", mode: "paper" });
      installEverything(db, sector.id);
      const { orb } = createOrb(db, { command_id: "o1", sector_id: sector.id, name: "O", network: "binance-testnet" });
      db.query("UPDATE orbs SET state = 'connected' WHERE id = ?").run(orb.id);

      let gateShut = false;
      const quoteUrgent: Array<boolean | undefined> = [];
      const sandboxes: any = {
        gateOf: () => null,
        instrument: async () => INSTRUMENT,
        ask: async (_scope: any, tool: string, _input: any, o?: { urgent?: boolean }) => {
          if (tool === "quote") {
            quoteUrgent.push(o?.urgent);
            if (gateShut && !o?.urgent) throw new ThreadUnavailable("rate_limited: gate shut");
            return { bid: "2000.00", ask: "2002.00", as_of: Date.now(), simulated: true };
          }
          throw new Error(`unexpected ask ${tool}`);
        },
        call: async (_scope: any, tool: string, input: any) => {
          if (tool === "trade") {
            const isBuy = input.spot.side === "buy";
            return {
              action_id: input.action_id, state: "filled", filled: input.spot.qty, price: "2001.00",
              moved: [
                { ...input.spot.qty, amount: isBuy ? input.spot.qty.amount : String(-BigInt(input.spot.qty.amount)) },
                { amount: isBuy ? "-10005000000" : "10005000000", asset: "binance:USDT", decimals: 8 },
              ],
              at: Date.now(), simulated: true,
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

      const mId = Number(db.query("INSERT INTO missions (sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (?, NULL, NULL, 'composer', 'exploring', 'm1', 'hm1', 1)").run(sector.id).lastInsertRowid);
      await trading.enter(mId, orb.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } });

      // Shut the gate before the composer-bridge close.
      gateShut = true;
      quoteUrgent.length = 0;
      await trading.close(mId, undefined, { kind: "composer" }, { ask: { id: "ask-close-1", to: "venue", block: "1" }, orbId: orb.id, instrument: INSTRUMENT });

      expect(quoteUrgent).toEqual([true]);
      const closeAction = actionsOf(db, mId).find((a) => a.id !== actionsOf(db, mId)[0]!.id)!;
      const row = db.query("SELECT decided_price FROM actions WHERE id = ?").get(closeAction.id) as { decided_price: string | null };
      expect(row.decided_price).toBe("2001");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
