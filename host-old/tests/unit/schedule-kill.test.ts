// F4 (10.1d): a strategy-scoped kill must stop tickExplorations from starting a new exploration
// (composer/missions.mdx rule 9; laws/kill-switch.mdx).
import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "@agentix/kernel";
import { tickExplorations } from "../../src/composer/schedule";
import { migrate } from "../../src/infrastructure/database";
import { Manifest } from "../../src/threads/manifest";
import { admit } from "../../src/threads/releases";
import { createOrb } from "../../src/tradespace/orbs";
import { createSector } from "../../src/tradespace/sectors";
import { raiseKill } from "../../src/trading/kills";
import { installEverything } from "../fixtures/install";

const THREADS = join(import.meta.dir, "../../../threads");
const PAPER_NET = Manifest.parse(JSON.parse(readFileSync(join(THREADS, "paper-net/agx.json"), "utf8")));
const PAPER_DEX = Manifest.parse(JSON.parse(readFileSync(join(THREADS, "paper-dex/agx.json"), "utf8")));

const STRATEGY = JSON.stringify({
  agentix: 2,
  name: "f4-test",
  directions: "Test",
  explore: { every: "1s" },
  uses: { main: { orb: "paper-dex" } },
  inputs: {
    pair: { schema: { type: "assets", mode: "spot" }, by: "fixed", default: ["paper:eth", "paper:usdc"] },
  },
  tree: {
    id: "t0",
    kind: "line",
    title: "top",
    children: [
      { id: "t1", kind: "call", title: "buy", tags: ["entry"], tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "buy", type: "market", qty: { cel: "1" } } }, as: "entry" },
      { id: "t2", kind: "call", title: "stop", tags: ["stop"], tool: "main.trade", deadline: "1h", input: { spot: { assets: { cel: "pair" }, side: "sell", type: "stop_loss", qty: { cel: "1" }, trigger_price: { cel: "0.5" } } }, as: "stop_ord" },
      { id: "t3", kind: "wait", if: "stop_ord.state == 'filled'" },
    ],
  },
});

describe("tickExplorations with strategy-scoped kill (F4)", () => {
  test("a strategy-scoped kill stops that deployment from starting a new exploration while another deployment on the same orb still starts", () => {
    const db = new Database(":memory:");
    migrate(db);
    admit(db, PAPER_NET, {}, sha256("paper-net"), () => {});
    admit(db, PAPER_DEX, {}, sha256("paper-dex"), () => {});
    const { sector } = createSector(db, { command_id: "s1", name: "S", mode: "paper" });
    installEverything(db, sector.id);
    const { orb } = createOrb(db, { command_id: "o1", sector_id: sector.id, name: "O", network: "paper-net", extensions: ["paper-dex"], starting: [{ amount: "100000000", asset: "paper:usdc", decimals: 6 }] });
    db.query("UPDATE orbs SET state = 'connected' WHERE id = ?").run(orb.id);

    // Seed two deployed strategies on the same orb.
    db.exec("PRAGMA foreign_keys = OFF");
    const trade = JSON.stringify({ spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", type: "market", qty: { amount: "1", asset: "paper:eth", decimals: 0 } } });
    for (const id of [1, 2]) {
      db.query(
        "INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, sources, file, surface, surface_hash, command_id, command_hash, created_at) VALUES (?, ?, 1, ?, '1m', 'deployed', '{}', ?, '{}', 'sh', ?, ?, 1)"
      ).run(id, sector.id, trade, STRATEGY, `d${id}`, `dh${id}`);
      db.query("INSERT INTO deployment_lanes (deployment_id, connection, orb_id) VALUES (?, 'main', ?)").run(id, orb.id);
    }

    // Raise a strategy-scoped reduce kill on deployment 1 only.
    raiseKill(db, sector.id, { reason: "pressed", scope: { kind: "strategy", id: 1 }, level: "reduce", detail: "k1", why: "pause strategy 1" }, { kind: "user" });

    const begun = tickExplorations(db, 1_000_000);
    expect(begun).toEqual([2]);
  });
});
