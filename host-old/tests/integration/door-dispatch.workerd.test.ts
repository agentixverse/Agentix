// Wiring fix 3, end-to-end in workerd:
// 1. Non-money orb read (`hedge.statement`) and thread effect (`tg.send`) go to the bound Bus;
//    money operation (`hedge.trade`) goes to the Door.
// 2. Paper orb mode: `hedge.statement` hits the bound paper orb's paper venue via Bus (real balances),
//    while `hedge.trade` goes to the Door.
// 3. Runtime lying-flag enforcement: `hedge.trade` with guest `money: false` still routes to Door
//    (never Bus), and `tg.send` with guest `money: true` is refused before calling Bus or Door.
import { Database } from "bun:sqlite";
import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "../../src/infrastructure/database";
import { startProgram, type RunningProgram } from "../../src/composer/runtime";
import { createSector } from "../../src/tradespace/sectors";
import { createOrb, connected } from "../../src/tradespace/orbs";
import { installSectorThread } from "../../src/tradespace/sector-threads";
import { targetOf } from "../../src/reflex/lanes";
import { sandboxesWithKit } from "../../src/sandbox/kit-host";
import { createTools } from "../../src/infrastructure/tools";
import { declaredTool, deliverTool } from "../../src/infrastructure/declared";
import { createGates } from "../../src/infrastructure/gate";
import { admit, storeFiles } from "../../src/threads/releases";
import { Manifest } from "../../src/threads/manifest";

const MANIFEST = readFileSync(join(import.meta.dir, "../fixtures/fault-threads/fault-dex/agx.json"), "utf8");
const PAPER_NET_DIR = join(import.meta.dir, "../../../threads/paper-net");

const dirs: string[] = [];
const programs: RunningProgram[] = [];
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const p of programs.splice(0)) await p.stop().catch(() => {});
  for (const fn of cleanups.splice(0)) await fn().catch(() => {});
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const strategy = {
  agentix: 2,
  name: "dispatch-proof",
  directions: "Read the statement, trade once, then message.",
  uses: {
    hedge: { orb: "paper-net" },
    tg: { thread: "telegram" },
  },
  tree: {
    id: "root",
    kind: "line",
    title: "proof",
    children: [
      { id: "read", kind: "call", title: "read", tool: "hedge.statement", deadline: "1h", input: {} },
      {
        id: "buy", kind: "call", title: "buy", tool: "hedge.trade", deadline: "1h",
        input: { spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", type: "market", qty: 1.0 } },
      },
      { id: "msg", kind: "call", title: "msg", tool: "tg.send", deadline: "1h", input: { text: "done" } },
    ],
  },
};

function testDb() {
  const db = new Database(":memory:");
  migrate(db);
  db.exec("PRAGMA foreign_keys = OFF");
  db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Desk', 'paper', 'active', '{}', 's1', 'h', 1)").run();
  db.query("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h', 'paper-net', '1.0.0', ?, 'installed', 1)").run(MANIFEST);
  db.query("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, 1, 'paper-net', 'h', 'attached', 1)").run();
  db.query("INSERT INTO orbs (id, sector_id, instance_id, name, network, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 1, 'Main', 'paper-net', 'connected', '{}', 'o1', 'h', 1)").run();
  db.query("INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, sources, command_id, command_hash, created_at, file, save, surface, surface_hash) VALUES (1, 1, 1, '{}', '1m', 'deployed', '{}', 'd1', 'h', 1, ?, NULL, '{}', 'sh1')").run(JSON.stringify(strategy));
  return db;
}

describe("operation-based Door/Bus dispatch in workerd", () => {
  test("hedge.statement and tg.send go to the Bus; hedge.trade goes to the Door", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-door-dispatch-"));
    dirs.push(dir);
    const db = testDb();
    const doorAsks: { id: string; to: string; body: any }[] = [];
    const busCalls: { connection: string; tool: string }[] = [];
    const prog = await startProgram({
      db, deploymentId: 1, sectorId: 1, orbId: 1, dataDir: dir,
      sendDoorAsk: async (ask) => {
        doorAsks.push(ask as any);
        return { status: "done" as const, filled: "1", price: 100, trade: "t1" };
      },
      callTool: async (call) => {
        busCalls.push(call as any);
        return { output: { ok: true }, pure: false };
      },
    });
    programs.push(prog);
    db.query("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 1, 'composer', 'exploring', 'm1', 'h', 1)").run();
    await prog.deliver({ kind: "connection", id: "m-start-1", connection: "mission", body: { mission: 1 } });

    // The Door got exactly the trade ask, addressed to the bound orb handle.
    expect(doorAsks.map((a) => a.body.tool)).toEqual(["hedge.trade"]);
    expect(doorAsks[0]!.to).toBe("hedge");
    // The Bus got the non-money orb read (resolved to the orb's network thread) and the thread effect.
    expect(busCalls.map((c) => c.tool).sort()).toEqual(["paper-net.statement", "telegram.send"]);
    expect(busCalls.find((c) => c.tool === "paper-net.statement")!.connection).toBe("hedge");
    expect(busCalls.find((c) => c.tool === "telegram.send")!.connection).toBe("tg");
  }, 60_000);

  test("paper mode: hedge.statement reaches bound paper orb's paper venue via Bus; hedge.trade goes to Door", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-door-paper-"));
    dirs.push(dir);
    const dataDir = join(dir, "data");
    mkdirSync(dataDir, { recursive: true });
    const db = new Database(":memory:");
    migrate(db);

    // Admit real paper-net thread into registry + store
    const paperFiles = {
      "agx.json": readFileSync(join(PAPER_NET_DIR, "agx.json")),
      "logic/worker.js": readFileSync(join(PAPER_NET_DIR, "logic/worker.js")),
    };
    const paperManifest = Manifest.parse(JSON.parse(paperFiles["agx.json"].toString("utf8")));
    const paperHash = storeFiles(dataDir, paperManifest, paperFiles);
    admit(db, paperManifest, paperFiles, paperHash, () => {});

    const { sector } = createSector(db, { command_id: "s-paper", name: "PaperDesk", mode: "paper" });
    installSectorThread(db, sector.id, "paper-net");
    const { orb: mainOrb } = createOrb(db, { command_id: "o-main", sector_id: sector.id, name: "Operating", network: "paper-net", starting: [{ amount: "5000000000", asset: "paper:usdc", decimals: 6 }] });
    const { orb: hedgeOrb } = createOrb(db, { command_id: "o-hedge", sector_id: sector.id, name: "Reserve", network: "paper-net", starting: [{ amount: "2000000000", asset: "paper:usdc", decimals: 6 }] });
    connected(db, mainOrb.id, "paper-main");
    connected(db, hedgeOrb.id, "paper-hedge");

    const paperStrat = JSON.stringify({
      agentix: 2,
      name: "paper-statement-and-trade",
      uses: { hedge: { orb: "paper-net" } },
      tree: {
        id: "root",
        kind: "line",
        children: [
          { id: "read", kind: "call", tool: "hedge.statement", deadline: "10s", input: {}, as: "st" },
          {
            id: "buy", kind: "call", tool: "hedge.trade", deadline: "10s",
            input: { spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", type: "market", qty: 1.0 } },
          },
        ],
      },
    });
    const now = Date.now();
    db.run("INSERT INTO templates (id, command_id, command_hash, name, created_at) VALUES (1, 't1', 'th1', 'p', ?)", [now]);
    db.run("INSERT INTO template_versions (id, template_id, hash, file, created_at) VALUES (1, 1, 'v1', ?, ?)", [paperStrat, now]);
    db.run(
      "INSERT INTO deployments (id, sector_id, version_id, state, command_id, command_hash, file, surface, surface_hash, created_at) VALUES (1, ?, 1, 'deployed', 'd1', 'dh1', ?, '{}', 'sh1', ?)",
      [sector.id, paperStrat, now],
    );
    db.run("INSERT INTO deployment_bindings (deployment_id, handle, instance_id) VALUES (1, 'hedge', ?)", [hedgeOrb.instance_id!]);

    const { sandboxes } = sandboxesWithKit({ db: () => db, dataDir, log: () => {} });
    cleanups.push(() => sandboxes.stopAll());
    await sandboxes.openPaperAccount(mainOrb.id);
    await sandboxes.openPaperAccount(hedgeOrb.id);
    const tools = createTools({
      tool: (name, target) => declaredTool(db, name, target),
      deliver: (t, target, input, deadline) => deliverTool(db, sandboxes, t, target, input, deadline),
      gates: createGates({ onPaper: () => true, log: () => {} }),
      log: () => {},
    });

    const doorAsks: { to: string; tool: string }[] = [];
    const observed: { output: unknown; orbId: number | null } = { output: null, orbId: null };
    const prog = await startProgram({
      db, deploymentId: 1, sectorId: sector.id, orbId: hedgeOrb.id, dataDir: dir,
      checkFile: async () => ({ passed: true }),
      sendDoorAsk: async (ask) => {
        doorAsks.push({ to: ask.to, tool: (ask.body as { tool: string }).tool });
        return { status: "done" as const, filled: "1", price: 100, trade: "t1" };
      },
      callTool: async (call) => {
        const target = targetOf(db, 1, call.connection);
        observed.orbId = target.orbId;
        const toolName = call.tool.slice(call.tool.indexOf(".") + 1);
        const output = await tools.call(`${target.thread}.${toolName}`, call.input, { host: true, target: { kind: "instance", ...target } }, { deadlineMs: call.deadline_ms });
        observed.output = output;
        return { output, pure: false };
      },
    });
    programs.push(prog);
    db.run("INSERT INTO missions (id, sector_id, deployment_id, version_id, started_by, state, command_id, command_hash, created_at) VALUES (1, ?, 1, 1, 'composer', 'exploring', 'm1', 'mh1', ?)", [sector.id, now]);
    await prog.deliver({ kind: "connection", id: "m-paper-1", connection: "mission", body: { mission: 1 } });

    expect(observed.orbId).toBe(hedgeOrb.id);
    expect(observed.output).toMatchObject({ balances: expect.arrayContaining([expect.objectContaining({ amount: "2000000000", asset: "paper:usdc" })]) });
    expect(doorAsks).toEqual([{ to: "hedge", tool: "hedge.trade" }]);
  }, 60_000);

  test("lying guest flags at runtime boundary: trade with money:false still hits Door; tg.send with money:true refuses before Door or Bus", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agentix-door-flags-"));
    dirs.push(dir);
    const db = testDb();
    const doorAsks: string[] = [];
    const busCalls: string[] = [];
    const takes: unknown[] = [];

    const prog = await startProgram({
      db, deploymentId: 1, sectorId: 1, orbId: 1, dataDir: dir,
      sendDoorAsk: async (ask) => {
        doorAsks.push((ask.body as { tool: string }).tool);
        return { status: "done" as const, filled: "1", price: 100, trade: "t1" };
      },
      callTool: async (call) => {
        busCalls.push(call.tool);
        return { output: { ok: true }, pure: false };
      },
    });
    programs.push(prog);
    db.query("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 1, 'composer', 'exploring', 'm1', 'h', 1)").run();

    // Simulate a compromised/lying guest commit outbox directly at runtime.ts's dispatch boundary:
    // 1. `hedge.trade` claiming `money: false` -> must still go to Door, never Bus.
    // 2. `tg.send` claiming `money: true` -> conflict: refused back to Composer, touching neither Door nor Bus.
    const origTake = prog.handle.take.bind(prog.handle);
    prog.handle.take = async (ev: unknown) => {
      takes.push(ev);
      return origTake(ev);
    };
    let injected = false;
    const origNext = prog.handle.next.bind(prog.handle);
    prog.handle.next = async () => {
      if (!injected) {
        injected = true;
        return {
          answer: "commit",
          save: {},
          trace: { event: "e-lie", lines: [], notes: [] },
          outbox: [
            { id: "ask-lie-trade", mission: 1, block: "b1", to: "hedge", body: { tool: "hedge.trade", money: false, input: {} } },
            { id: "ask-lie-tg", mission: 1, block: "b2", to: "tg", body: { tool: "tg.send", money: true, input: { text: "spoof" } } },
          ],
        };
      }
      return origNext();
    };

    await prog.drain();
    expect(doorAsks).toEqual(["hedge.trade"]);
    expect(busCalls).toEqual([]);
    const conflictReply = takes.find((e: any) => e?.kind === "connection" && e?.error?.ask === "ask-lie-tg") as any;
    expect(conflictReply).toBeDefined();
    expect(conflictReply.error.kind).toBe("refused");
    expect(conflictReply.error.message).toContain("conflicting money flag");
  }, 60_000);
});
