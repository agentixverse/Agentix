// F6 (10.1d): admitClose with a "held" exit and no tradeId must pick the holding trade in the group
// instead of skipping the whole group when group[0] (the older trade) is already sold out.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "@agentix/kernel";
import { migrate } from "../../src/infrastructure/database";
import { Manifest } from "../../src/threads/manifest";
import { admit } from "../../src/threads/releases";
import { createOrb } from "../../src/tradespace/orbs";
import { createSector } from "../../src/tradespace/sectors";
import { fillLegs, post } from "../../src/trading/books";
import { admitClose } from "../../src/trading/door";
import { append } from "../../src/trading/journal";
import { installEverything } from "../fixtures/install";

const THREADS = join(import.meta.dir, "../../../threads");
const PAPER_NET = Manifest.parse(JSON.parse(readFileSync(join(THREADS, "paper-net/agx.json"), "utf8")));
const PAPER_DEX = Manifest.parse(JSON.parse(readFileSync(join(THREADS, "paper-dex/agx.json"), "utf8")));

describe("admitClose with 'held' and omitted tradeId (F6)", () => {
  test("picks the newer holding trade when the older trade of the same coin is sold out", () => {
    const db = new Database(":memory:");
    migrate(db);
    admit(db, PAPER_NET, {}, sha256("paper-net"), () => {});
    admit(db, PAPER_DEX, {}, sha256("paper-dex"), () => {});
    const { sector } = createSector(db, { command_id: "s1", name: "S", mode: "paper" });
    installEverything(db, sector.id);
    const { orb } = createOrb(db, { command_id: "o1", sector_id: sector.id, name: "O", network: "paper-net", extensions: ["paper-dex"], starting: [{ amount: "100000000", asset: "paper:usdc", decimals: 6 }] });
    db.query("UPDATE orbs SET state = 'connected' WHERE id = ?").run(orb.id);
    const dexThreadId = (db.query("SELECT id FROM threads WHERE orb_id = ? AND name = 'paper-dex'").get(orb.id) as { id: number }).id;

    const pair = ["paper:eth", "paper:usdc"];
    const buyJson = (amount: string) => JSON.stringify({ spot: { assets: pair, side: "buy", type: "market", qty: { amount, asset: "paper:eth", decimals: 0 } } });
    const sellJson = (amount: string) => JSON.stringify({ spot: { assets: pair, side: "sell", type: "market", qty: { amount, asset: "paper:eth", decimals: 0 } } });

    db.query("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, ?, NULL, 'user', 'live', 'm1', 'hm1', 1)").run(sector.id);
    // Older trade t1 bought 5 and sold 5 (sold out).
    db.query("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('t1', ?, ?, 1, ?, 'trade', ?, 't1', 'done', 'user', 1)").run(sector.id, orb.id, dexThreadId, buyJson("5"));
    db.query("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('s1', ?, ?, 1, ?, 'trade', ?, 't1', 'done', 'user', 2)").run(sector.id, orb.id, dexThreadId, sellJson("5"));
    // Newer trade t2 bought 7 (still held).
    db.query("INSERT INTO actions (id, sector_id, orb_id, mission_id, thread_id, kind, trade, trade_id, state, started_by, created_at) VALUES ('t2', ?, ?, 1, ?, 'trade', ?, 't2', 'done', 'user', 3)").run(sector.id, orb.id, dexThreadId, buyJson("7"));

    const fill = (actionId: string, opens: boolean, amount: string) => {
      const qty = { amount, asset: "paper:eth", decimals: 0 };
      const trade = { spot: { assets: pair, side: opens ? "buy" : "sell", type: "market", qty } };
      const moved = [{ amount: opens ? amount : `-${amount}`, asset: "paper:eth", decimals: 0 }];
      const seq = append(db, { sector_id: sector.id, mission_id: 1, type: "fill", by: { kind: "thread" }, cause: actionId, content: { mission_id: 1, action_id: actionId, assets: pair, trade, qty, moved, price: "100", simulated: true } });
      post(db, { sectorId: sector.id, orbId: orb.id, seq, entry: `fill:${actionId}`, legs: fillLegs({ missionId: 1, opens, qty, moved }) });
    };
    fill("t1", true, "5");
    fill("s1", false, "5");
    fill("t2", true, "7");

    // Direct caller omits tradeId, passes placed.asked = "held".
    const minted = admitClose(db, 1, { kind: "user" }, undefined, undefined, undefined, { exit: { type: "market" }, instrument: null, asked: "held" }, orb.id);
    expect(minted).not.toBeNull();
    expect(minted!.length).toBe(1);
    expect(minted![0]!.trade_id).toBe("t2");
    expect((minted![0]!.trade as any).spot.qty.amount).toBe("7");
  });
});
