// F19 (D5): mode shape rules (openProblem: buying oco, sell opening spot) are checked before
// thread declarations and paper simulation (requireDeclared, simulatesOrder) in both door.ts and commands.ts.
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "@agentix/kernel";
import { migrate } from "../../src/infrastructure/database";
import { readTrade } from "../../src/modes";
import { createDeployment, createTemplateFile } from "../../src/reflex/commands";
import { Manifest } from "../../src/threads/manifest";
import { admit } from "../../src/threads/releases";
import { createOrb } from "../../src/tradespace/orbs";
import { createSector } from "../../src/tradespace/sectors";
import { admitEntry } from "../../src/trading/door";
import { installEverything } from "../fixtures/install";

const THREADS = join(import.meta.dir, "../../../threads");
const PAPER_NET = Manifest.parse(JSON.parse(readFileSync(join(THREADS, "paper-net/agx.json"), "utf8")));
const PAPER_DEX = Manifest.parse(JSON.parse(readFileSync(join(THREADS, "paper-dex/agx.json"), "utf8")));

function setupPaperWorld() {
  const db = new Database(":memory:");
  migrate(db);
  admit(db, PAPER_NET, {}, sha256("paper-net"), () => {});
  admit(db, PAPER_DEX, {}, sha256("paper-dex"), () => {});
  const { sector } = createSector(db, { command_id: "s1", name: "S", mode: "paper" });
  installEverything(db, sector.id);
  const { orb } = createOrb(db, {
    command_id: "o1",
    sector_id: sector.id,
    name: "O",
    network: "paper-net",
    extensions: ["paper-dex"],
    starting: [{ amount: "100000000", asset: "paper:usdc", decimals: 6 }],
  });
  db.query("UPDATE orbs SET state = 'connected' WHERE id = ?").run(orb.id);
  db.query("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, ?, NULL, 'user', 'exploring', 'm1', 'hm1', 1)").run(sector.id);
  return { db, sector, orb };
}

describe("F19 (D5): mode shape rules run before thread declarations and paper simulation", () => {
  test("door.ts admitEntry refuses a buying oco with the mode refusal, not paper simulation", () => {
    const { db, orb } = setupPaperWorld();
    const trade = readTrade({
      spot: {
        assets: ["paper:eth", "paper:usdc"],
        side: "buy",
        type: "oco",
        qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 },
        stop_loss: { trigger_price: "2500" },
        take_profit: { trigger_price: "3500" },
      },
    });
    expect(() => admitEntry(db, 1, orb.id, trade, { kind: "user" })).toThrow(/an oco that buys can't open/);
  });

  test("door.ts admitEntry refuses a sell opening on spot with the mode refusal, not paper simulation", () => {
    const { db, orb } = setupPaperWorld();
    const trade = readTrade({
      spot: {
        assets: ["paper:eth", "paper:usdc"],
        side: "sell",
        type: "take_profit",
        qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 },
        trigger_price: "3500",
      },
    });
    expect(() => admitEntry(db, 1, orb.id, trade, { kind: "user" })).toThrow(/spot can't open with a sell/);
  });

  test("commands.ts createDeployment refuses a file-only buying oco with the mode refusal before lane/paper checks", () => {
    const { db, orb } = setupPaperWorld();
    const validFile = JSON.stringify({
      agentix: 2,
      name: "valid-spot",
      directions: "valid-spot",
      explore: "once",
      uses: { main: { orb: "paper-dex" } },
      inputs: {
        pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["paper:eth", "paper:usdc"] },
      },
      tree: {
        id: "n_1",
        kind: "line",
        title: "t",
        children: [
          {
            id: "n_1_1",
            kind: "call",
            title: "buy",
            tags: ["entry"],
            tool: "main.trade",
            deadline: "1h",
            input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "1" } } },
            as: "entry",
          },
          {
            id: "n_1_2",
            kind: "call",
            title: "stop",
            tags: ["stop"],
            tool: "main.trade",
            deadline: "1h",
            input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "1" }, trigger_price: { cel: "2000" } } },
            as: "stop_ord",
          },
          { id: "n_1_3", kind: "wait", if: "stop_ord.state == 'filled'" },
        ],
      },
    });
    const { template } = createTemplateFile(db, { command_id: "t1", name: "T", file: validFile });
    const file = JSON.stringify({
      agentix: 2,
      name: "bad-oco",
      directions: "bad-oco",
      explore: "once",
      uses: { main: { orb: "paper-dex" } },
      inputs: {
        pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["paper:eth", "paper:usdc"] },
      },
      tree: {
        id: "n_1",
        kind: "line",
        title: "t",
        children: [
          {
            id: "n_1_1",
            kind: "call",
            title: "buy-oco",
            tags: ["entry"],
            tool: "main.trade",
            deadline: "1h",
            input: {
              spot: {
                assets: { cel: "pair" },
                side: "buy",
                type: "oco",
                qty: { cel: "1" },
                stop_loss: { trigger_price: { cel: "2500" } },
                take_profit: { trigger_price: { cel: "3500" } },
              },
            },
          },
        ],
      },
    });
    expect(() =>
      createDeployment(db, {
        command_id: "d1",
        version_id: template.version_id,
        orb_id: orb.id,
        file,
        explore: "once",
      }),
    ).toThrow(/an oco that buys can't open/);
  });
});
