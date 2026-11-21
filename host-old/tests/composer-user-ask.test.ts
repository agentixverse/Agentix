// A block asking you, end to end (agent-channel rule 10): the composer asks, the host
// journals `block.asked` addressed to you, and your answer reaches the block as a `go`.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../src/infrastructure/database";
import { createDoorBridge } from "../src/composer/door-bridge";
import { startProgram, type RunningProgram } from "../src/composer/runtime";
import { deploymentProgram } from "../src/composer/store";
import { createTrading } from "../src/trading/trading";
import { stopHost } from "./fixtures/stop";

const REPO_ROOT = join(import.meta.dir, "../..");
const ASK_CASE = join(REPO_ROOT, "packages/spec/cases/asks-user.json");
const MANIFEST = readFileSync(join(import.meta.dir, "fixtures/fault-threads/fault-dex/agx.json"), "utf8");

const dirs: string[] = [];
const programs: RunningProgram[] = [];
const procs: ReturnType<typeof Bun.spawn>[] = [];

afterEach(async () => {
  for (const p of procs.splice(0)) await stopHost(p);
  for (const p of programs.splice(0)) await p.stop();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function testDb(strategy: unknown) {
  const db = new Database(":memory:");
  migrate(db);
  db.exec("PRAGMA foreign_keys = OFF");
  db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Desk', 'paper', 'active', '{}', 's1', 'h', 1)").run();
  db.query("INSERT INTO orbs (id, sector_id, name, network, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Main', 'paper-net', 'connected', '{}', 'o1', 'h', 1)").run();
  db.query("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h', 'paper-dex', '1.0.0', ?, 'installed', 1)").run(MANIFEST);
  db.query("INSERT INTO threads (id, orb_id, name, release_hash, role, state, created_at) VALUES (1, 1, 'paper-dex', 'h', 'network', 'attached', 1)").run();
  db.query("INSERT INTO deployments (id, sector_id, orb_id, version_id, trade, interval, state, sources, command_id, command_hash, created_at, file, save, surface, surface_hash) VALUES (1, 1, 1, 1, '{}', '1m', 'deployed', '{}', 'd1', 'h', 1, ?, NULL, '{}', 'sh1')").run(JSON.stringify(strategy));
  return db;
}

function trading(db: Database) {
  const sandboxes = {
    gateOf: () => null,
    instrument: async () => ({ assets: ["paper:eth", "paper:usdc"], display: "ETH/USDC", kind: "spot", base: "paper:eth", quote: "paper:usdc", quote_decimals: 6, settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth", qty_decimals: 18, contract_size: "1", contract_asset: "paper:eth", lot_step: "0.0001", min_qty: "0.0001", tick_size: "0.01" }),
    ask: async () => ({}),
    statementOf: async () => ({ as_of: Date.now(), balances: [], positions: [] }),
    call: async () => ({}),
  };
  return createTrading({ db: () => db, sandboxes: sandboxes as never, log: () => {}, drainMs: 100, valuation: {} as never, evaluate: (async () => ({ outcome: "fired" })) as never, dataDir: tmpdir() });
}

// proves: composer/agent-channel.10
describe("a block asking you, end to end", () => {
  test("the ask is journalled as block.asked to you, with its deadline", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-user-ask-"));
    dirs.push(dir);
    const strategy = (JSON.parse(readFileSync(ASK_CASE, "utf8")) as { strategy: unknown }[])[0]!.strategy;
    const db = testDb(strategy);
    const prog = await startProgram({ db, deploymentId: 1, sectorId: 1, orbId: 1, dataDir: dir, sendDoorAsk: createDoorBridge({ db, trading: trading(db), deploymentId: 1 }) });
    programs.push(prog);
    db.query("INSERT INTO missions (id, sector_id, orb_id, thread_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 1, 1, 1, 'composer', 'exploring', 'm1', 'h', 1)").run();
    await prog.deliver({ kind: "connection", id: "m-start-1", connection: "mission", body: { mission: 1 } });
    const asks = db.query("SELECT content FROM journal WHERE mission_id = 1 AND type = 'block.asked'").all() as { content: string }[];
    expect(asks).toHaveLength(1);
    const c = JSON.parse(asks[0]!.content) as Record<string, unknown>;
    expect(c.to).toBe("user");
    expect(c.block).toBe("1.1");
    expect(typeof c.deadline).toBe("number");
    expect(c.title).toBe("ask");
    // Delivering your yes as a fill of go reaches the block: it leaves waiting.
    await prog.deliver({ kind: "connection", id: "a1", connection: "scout", body: { mission: 1, tool: "fill", input: { selector: '[number="1.1"]', name: "go", value: true } } });
    const save = deploymentProgram(db, 1)?.save ?? "";
    expect(save).toContain("passed");
  }, 60_000);
});
