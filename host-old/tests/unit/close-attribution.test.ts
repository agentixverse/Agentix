// F9 (10.1d): a thread report must not settle a mission with `by: venue_order` when no closing fill
// made it flat; attribute the close to what made the mission flat (D3, trading.ts record).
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
import { readMissionJournal } from "../../src/trading/journal";
import { actionsOf, getMission } from "../../src/trading/positions";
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

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "agx-f9-"));
  const db = new Database(join(dir, "agentix.db"));
  migrate(db);
  admit(db, BINANCE, {}, sha256(JSON.stringify(BINANCE)), () => {});
  const { sector } = createSector(db, { command_id: "s1", name: "S", mode: "paper" });
  installEverything(db, sector.id);
  const { orb } = createOrb(db, { command_id: "o1", sector_id: sector.id, name: "O", network: "binance-testnet" });
  db.query("UPDATE orbs SET state = 'connected' WHERE id = ?").run(orb.id);

  const sandboxes: any = {
    gateOf: () => null,
    instrument: async () => INSTRUMENT,
    ask: async () => ({ bid: "2000.00", ask: "2001.00", as_of: Date.now(), simulated: true }),
    call: async (_scope: any, tool: string, input: any) => {
      if (tool === "trade") {
        const s = input.spot;
        if (s.type === "stop_loss") {
          return { action_id: input.action_id, state: "resting", filled: { ...s.qty, amount: "0" }, at: Date.now(), simulated: true };
        }
        const isBuy = s.side === "buy";
        return {
          action_id: input.action_id, state: "filled", filled: s.qty, price: "2000.00",
          moved: [
            { ...s.qty, amount: isBuy ? s.qty.amount : String(-BigInt(s.qty.amount)) },
            { amount: isBuy ? "-10000000000" : "10000000000", asset: "binance:USDT", decimals: 8 },
          ],
          at: Date.now(), simulated: true,
        };
      }
      if (tool === "cancel") return { action_id: input.action_id, state: "filled", at: Date.now(), simulated: true };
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

  const mkMission = (cmd: string) =>
    Number(db.query("INSERT INTO missions (sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (?, NULL, NULL, 'user', 'exploring', ?, ?, 1)").run(sector.id, cmd, sha256(cmd)).lastInsertRowid);

  return { dir, db, sector, orb, trading, mkMission, close: () => rmSync(dir, { recursive: true, force: true }) };
}

describe("mission.closed attribution in trading.ts record (F9)", () => {
  test("a 0-fill cancel report finishing an already-flat mission attributes close to what closed it, not venue_order", async () => {
    const w = setup();
    try {
      const mId = w.mkMission("m-cancel-settle");
      await w.trading.enter(mId, w.orb.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } });
      const entry = actionsOf(w.db, mId)[0]!;
      // Insert a lingering in-flight cancel action so the mission stays in `closing` after the user's sell fills.
      const cancelId = "act_lingering_cancel";
      w.db.query(
        `INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, usd, trade_id, state, started_by, created_at)
         VALUES (?, ?, ?, ?, ?, 'cancel', ?, NULL, 0, ?, 'sent', 'user', ?)`
      ).run(cancelId, w.sector.id, w.orb.id, mId, entry.thread_id, entry.id, entry.id, Date.now());

      // User closes the mission -> sell fills, mission is flat in `closing` waiting on cancelId.
      await w.trading.close(mId, undefined, { kind: "user" });
      expect(getMission(w.db, mId)!.state).toBe("closing");

      // Now the thread reports the cancel as filled (no closing fill).
      w.trading.reported(w.orb.id, { action_id: cancelId, state: "filled", at: Date.now() });
      expect(getMission(w.db, mId)!.state).toBe("closed");

      const closed = readMissionJournal(w.db, mId).find((e) => e.type === "mission.closed")!;
      expect((closed.content as { by?: string }).by).toBe("user");
    } finally {
      w.close();
    }
  });

  test("a resting stop filling on its own still closes with by: venue_order, while a direct user close closes with by: user", async () => {
    const w = setup();
    try {
      // 1. Resting stop fills on its own -> venue_order.
      const mStop = w.mkMission("m-stop");
      await w.trading.enter(mStop, w.orb.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } });
      await w.trading.armStop(mStop, "1900.00");
      const stopAct = actionsOf(w.db, mStop).find((a) => a.state === "resting")!;
      w.trading.reported(w.orb.id, {
        action_id: stopAct.id, state: "filled", filled: QTY, price: "1900.00",
        moved: [{ ...QTY, amount: String(-BigInt(QTY.amount)) }, { amount: "9500000000", asset: "binance:USDT", decimals: 8 }],
        at: Date.now(), simulated: true,
      });
      expect(getMission(w.db, mStop)!.state).toBe("closed");
      const closedStop = readMissionJournal(w.db, mStop).find((e) => e.type === "mission.closed")!;
      expect((closedStop.content as { by?: string }).by).toBe("venue_order");

      // 2. Direct user close -> user.
      const mUser = w.mkMission("m-user");
      await w.trading.enter(mUser, w.orb.id, { spot: { assets: PAIR, side: "buy", type: "market", qty: QTY } });
      await w.trading.close(mUser, undefined, { kind: "user" });
      expect(getMission(w.db, mUser)!.state).toBe("closed");
      const closedUser = readMissionJournal(w.db, mUser).find((e) => e.type === "mission.closed")!;
      expect((closedUser.content as { by?: string }).by).toBe("user");
    } finally {
      w.close();
    }
  });
});
