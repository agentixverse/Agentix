// Flow 06: the scout and managers, through real Mastra, against a model that misbehaves on purpose.
// The model is an OpenAI-compatible server in this process, so every request is seen and scripted.
import { Database } from "bun:sqlite";
import { deploymentProgram } from "../../src/composer/store";
import { afterAll, afterEach, beforeEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { startTrade } from "../fixtures/start-trade";
import { installEverythingOver } from "../fixtures/install";

// A realistic default for a file that boots a host (testing rule 2); a test that needs longer says why.
setDefaultTimeout(30_000);

const FIXTURE = join(import.meta.dir, "../fixtures/host.ts");
const THREADS = join(import.meta.dir, "../../../threads");
const FAULT = join(import.meta.dir, "../fixtures/fault-threads");

// ── the model ────────────────────────────────────────────────────────────────
type ScoutMode = "go" | "no" | "slow" | "junk" | "error" | "reads" | "reads-bad";
type ManagerMode = "talk" | "error" | "hang" | "tool";
const script: { scout: ScoutMode; manager: ManagerMode } = { scout: "go", manager: "talk" };
const asked: { who: "scout" | "manager"; body: any }[] = [];
const completion = (message: object, finish = "stop") =>
  Response.json({ id: "c", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
const text = (m: any) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""));
const model = Bun.serve({
  port: 0,
  async fetch(req) {
    const body = (await req.json()) as any;
    const who = text(body.messages[0]).includes("You are the scout for one trading sector") ? "scout" : "manager";
    asked.push({ who, body });
    if (who === "scout") {
      if (script.scout === "error") return new Response("down", { status: 500 });
      if (script.scout === "slow") await Bun.sleep(1500);
      if (script.scout === "junk") return completion({ content: "sure, why not" });
      if ((script.scout === "reads" || script.scout === "reads-bad") && body.messages.at(-1).role !== "tool") {
        const args = script.scout === "reads" ? { action_id: "act_nothing" } : { assets: ["x:ok-ok", "x:USDC"] };
        const name = script.scout === "reads" ? "fault_dex_status" : "fault_dex_quote";
        return completion({ content: null, tool_calls: [{ id: "call_s", type: "function", function: { name, arguments: JSON.stringify(args) } }] }, "tool_calls");
      }
      return completion({ content: JSON.stringify({ go: script.scout !== "no", reason: script.scout === "no" ? "the bars look thin" : "fine" }) });
    }
    if (script.manager === "error") return new Response("down", { status: 500 });
    if (script.manager === "hang") await Bun.sleep(60_000);
    const last = body.messages.at(-1);
    if (last.role === "tool") return completion({ content: `done: ${text(last).slice(0, 80)}` });
    if (script.manager === "tool") {
      const readTool = (body.tools ?? []).map((t: any) => t.function.name).find((n: string) => n === "journal" || n === "positions" || n === "subscribe") ?? body.tools?.[0]?.function?.name;
      if (readTool) {
        return completion({ content: null, tool_calls: [{ id: "call_t", type: "function", function: { name: readTool, arguments: "{}" } }] }, "tool_calls");
      }
    }
    const close = (body.tools ?? []).map((t: any) => t.function.name).find((n: string) => n.includes("close"));
    if (text(last).includes("close it") && close) {
      return completion({ content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: close, arguments: "{}" } }] }, "tool_calls");
    }
    return completion({ content: `noted: ${text(last).split("\n").at(-1)!.slice(0, 120)}` });
  },
});
afterAll(() => model.stop(true));

// ── the host ─────────────────────────────────────────────────────────────────
const hosts: { proc: ReturnType<typeof Bun.spawn>; events: any[] }[] = [];
const dirs: string[] = [];
beforeEach(() => {
  script.scout = "go";
  script.manager = "talk";
  asked.length = 0;
});
afterEach(async () => {
  for (const { proc, events } of hosts.splice(0)) {
    if (proc.signalCode !== null) {
      // Killed by the test (SIGKILL): its composers never ran stop, so clean their logged socket dirs (as door.test.ts does).
      for (const e of events) if (e.event === "composer.started" && typeof e.sockets === "string" && /^agx-c-[0-9a-f]{10}$/.test(basename(e.sockets))) rmSync(e.sockets, { recursive: true, force: true });
      continue;
    }
    proc.kill("SIGTERM");
    await proc.exited;
  }
  const listed = Bun.spawnSync(["ps", "-axo", "pid=,command="]).stdout.toString();
  for (const dir of dirs.splice(0)) {
    for (const line of listed.split("\n")) {
      if (line.includes(`serve ${dir}/sandboxes/`)) process.kill(Number(line.trim().split(/\s+/)[0]), "SIGKILL");
    }
  }
});
let n = 0;
const cmd = () => `cmd-agents-${Date.now()}-${n++}`;
const QTY = { amount: "5", asset: "paper:eth", decimals: 0 };
const WITH_MODEL = { AGENTIX_MODEL: "fake/m", AGENTIX_MODEL_URL: `http://127.0.0.1:${model.port}/v1`, AGENTIX_MODEL_KEY: "x", AGENTIX_SCOUT_MS: "800" };

async function host(dir: string, threads: string, env: Record<string, string>) {
  const proc = Bun.spawn(["bun", "run", FIXTURE], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_DRAIN_MS: "1500", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "2000", SWEEP_MS: "50", REFLEX_MS: "100", ...env },
    stdout: "pipe",
    stderr: "ignore",
  });
  const events: any[] = [];
  hosts.push({ proc, events });
  let port = 0;
  let onOpen!: () => void;
  const opened = new Promise<void>((r) => (onOpen = r));
  (async () => {
    let tail = "";
    for await (const c of proc.stdout as ReadableStream<Uint8Array>) {
      tail += new TextDecoder().decode(c);
      const lines = tail.split("\n");
      tail = lines.pop()!;
      for (const l of lines) {
        try {
          const e = JSON.parse(l);
          events.push(e);
          if (process.env.DUMP && /fail|error/i.test(e.event)) console.log("HOST", JSON.stringify(e).slice(0, 400));
          if (e.event === "listening") port = e.port;
          if (e.event === "host" && e.state === "open") onOpen();
        } catch {}
      }
    }
  })();
  await opened;
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { proc, call, dir, kill: async () => (proc.kill("SIGKILL"), await proc.exited) };
}
type Host = Awaited<ReturnType<typeof host>>;
async function until(check: () => Promise<boolean>, ms = 10_000, what = "") {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await Bun.sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

async function setup(env: Record<string, string> = WITH_MODEL) {
  const dir = mkdtempSync(join(tmpdir(), "agentix-a-"));
  dirs.push(dir);
  const threads = mkdtempSync(join(tmpdir(), "agentix-at-"));
  cpSync(THREADS, threads, { recursive: true });
  cpSync(FAULT, threads, { recursive: true });
  const h = await host(dir, threads, env);
  const sector = (await h.call("POST", "/sectors", { command_id: cmd(), name: "Desk", mode: "paper" })).body;
  await installEverythingOver(h.call, sector.id);
  const orb = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", network: "fault-dex" })).body;
  await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", 10_000, "connected");
  return { dir, threads, h, sector, orb };
}

describe("mission scouts (6.7b)", () => {
  const start = (h: Host, orb: any, assets = ["x:ok-ok", "x:USDC"]) => startTrade(h, orb, { spot: { assets, side: "buy", qty: QTY } });
  const said = async (h: Host, id: number) => {
    const journal = (await h.call("GET", `/missions/${id}/journal`)).body as { seq: number; type: string; at: number; content: Record<string, unknown> }[];
    return {
      messages: journal
        .filter((e) => ["chat", "scout.said", "scout.failed", "scout.answered"].includes(e.type))
        .map((e) => ({ seq: e.seq, type: e.type, at: e.at, ...e.content })),
    };
  };

  test("a mission's fill wakes its scout, which says so, once, with no direct door tools", async () => {
    const { h, dir, orb } = await setup();
    const m = (await start(h, orb)).body;
    await until(async () => (await said(h, m.id)).messages.some((x: any) => x.type === "scout.said"), 8000, "the scout");
    await Bun.sleep(600);
    const c = await said(h, m.id);
    expect(c.messages.filter((x: any) => x.type === "scout.said").length).toBe(1);
    const req = asked.find((a) => a.who === "manager")!;
    const prompt = text(req.body.messages.at(-1));
    expect(prompt).toContain("Fill:");
    expect(prompt).toContain("paper:eth");
    const toolNames = (req.body.tools ?? []).map((t: any) => t.function.name);
    expect(toolNames.some((n: string) => /close_mission|arm_stop/.test(n))).toBe(false);
    const { existsSync } = await import("node:fs");
    expect(existsSync(join(dir, "memory.db"))).toBe(false);
  });

  test("a kill over its mission wakes it, and one elsewhere doesn't", async () => {
    const { h, orb, sector } = await setup();
    const m = (await start(h, orb)).body;
    const answers = async () => (await said(h, m.id)).messages.filter((x: any) => x.type === "scout.said").length;
    await until(async () => (await answers()) === 1, 8000, "the fill's answer");
    const other = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Other", network: "fault-dex" })).body;
    expect((await h.call("POST", `/sectors/${sector.id}/kill`, { scope: { kind: "orb", id: other.id }, level: "reduce", why: "another orb" })).status).toBe(201);
    await Bun.sleep(600);
    expect(await answers()).toBe(1);
    await h.call("POST", `/sectors/${sector.id}/kill`, { scope: { kind: "orb", id: orb.id }, level: "reduce", why: "this orb" });
    await until(async () => (await answers()) === 2, 8000, "the kill's answer");
    expect(text(asked.filter((a) => a.who === "manager").at(-1)!.body.messages.at(-1))).toContain("A reduce kill now covers this mission: this orb");
  });

  test("when its mission closes it writes one reflection, and after close it still answers chat", async () => {
    const { h, orb } = await setup();
    const m = (await start(h, orb)).body;
    await until(async () => (await said(h, m.id)).messages.some((x: any) => x.type === "scout.said"), 8000, "the fill's answer");
    await h.call("POST", `/missions/${m.id}/close`, { part: 1 });
    await until(async () => (await said(h, m.id)).messages.some((x: any) => x.type === "scout.said" && x.kind === "reflection"), 8000, "reflection");
    const afterClose = (await said(h, m.id)).messages.filter((x: any) => x.type === "scout.said");
    // Exactly one scout.said on close (the first fill answer, then the
    // reflection), and no second reflection as the close settles fully.
    expect(afterClose).toHaveLength(2);
    expect(afterClose.filter((x: any) => x.kind === "reflection")).toHaveLength(1);
    asked.length = 0;
    await h.call("POST", `/missions/${m.id}/chat`, { text: "how did it go?" });
    await until(async () => (await said(h, m.id)).messages.some((x: any) => x.type === "scout.said" && x.text.includes("how did it go")), 8000, "an answer");
    const final = (await said(h, m.id)).messages.filter((x: any) => x.type === "scout.said");
    // The second answer isn't double-counted: exactly the fill answer, the
    // reflection, and the chat reply — one of each, no more.
    expect(final).toHaveLength(3);
    expect(final.filter((x: any) => x.kind === "reflection")).toHaveLength(1);
    const offered = asked.filter((a) => a.who === "manager").flatMap((a) => (a.body.tools ?? []).map((t: any) => t.function.name));
    expect(offered.some((n: string) => /close|arm_stop/.test(n))).toBe(false);
  });

  test("its memory is its journal: across a restart the next wake carries prior turns", async () => {
    const { h, dir, threads, orb } = await setup();
    const m = (await start(h, orb)).body;
    await until(async () => (await said(h, m.id)).messages.some((x: any) => x.type === "scout.said"), 8000, "the first word");
    await h.kill();
    const b = await host(dir, threads, WITH_MODEL);
    await b.call("POST", `/missions/${m.id}/chat`, { text: "remember me" });
    await until(async () => (await said(b, m.id)).messages.filter((x: any) => x.type === "scout.said").length >= 2, 8000, "a second answer");
    const last = asked.filter((a) => a.who === "manager").at(-1)!.body.messages.map(text).join("\n");
    expect(last).toContain("Fill:");
    expect(last).toContain("remember me");
  }, 30_000);

  test("a model that fails is on the record and changes nothing else", async () => {
    script.manager = "error";
    const { h, orb } = await setup();
    const m = (await start(h, orb)).body;
    await until(async () => (await said(h, m.id)).messages.some((x: any) => x.type === "scout.failed"), 10_000, "the failure");
    expect((await h.call("GET", `/missions/${m.id}`)).body.state).toBe("live");
  }, 20_000);

  test("a scout cut off by a crash reads the same events again at the next boot", async () => {
    script.manager = "hang";
    const { h, dir, threads, orb } = await setup();
    const m = (await start(h, orb)).body;
    await until(async () => asked.some((a) => a.who === "manager"), 8000, "model called");
    await h.kill();
    script.manager = "talk";
    const b = await host(dir, threads, WITH_MODEL);
    await until(async () => (await said(b, m.id)).messages.some((x: any) => x.type === "scout.said"), 10_000, "the answer after the boot");
    expect(text(asked.filter((a) => a.who === "manager").at(-1)!.body.messages.at(-1))).toContain("Fill:");
  }, 30_000);

  test("with no model set, chat is refused rather than left unanswered", async () => {
    const { h, orb } = await setup({});
    const m = (await start(h, orb)).body;
    expect((await h.call("POST", `/missions/${m.id}/chat`, { text: "hello" })).status).toBe(409);
  });
});

describe("6.7b: the scout remembers through its journal", () => {
  test("a closed mission's journal takes no entry but chat, scout.said and user.feedback, refused by append", async () => {
    // proves: threads/rooms/journal.7
    const { Database } = await import("bun:sqlite");
    const { migrate } = await import("../../src/infrastructure/database");
    const { append } = await import("../../src/trading/journal");
    const db = new Database(":memory:");
    migrate(db);
    db.exec("PRAGMA foreign_keys = OFF");
    db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'x', 'live', 'active', '{}', 's', 'h', 1)").run();
    db.query("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 'user', 'closed', 'm', 'h', 1)").run();
    expect(() => append(db, { sector_id: 1, mission_id: 1, type: "agent.read", by: { kind: "scout" }, content: { thread: "t", tool: "quote" } })).toThrow(/closed/);
    expect(() => append(db, { sector_id: 1, mission_id: 1, type: "chat", by: { kind: "user" }, content: { text: "hi" } })).not.toThrow();
    expect(() => append(db, { sector_id: 1, mission_id: 1, type: "scout.said", by: { kind: "scout" }, content: { text: "done", kind: "reflection" } })).not.toThrow();
    expect(() => append(db, { sector_id: 1, mission_id: 1, type: "user.feedback", by: { kind: "user" }, content: { about: 1, rating: "up", comment: null } })).not.toThrow();
  });

  test("journalWindow returns latest entries oldest-first and readJournal pages newest-first capped at 200", async () => {
    // proves: threads/rooms/journal.10, threads/rooms/journal.13
    const { Database } = await import("bun:sqlite");
    const { migrate } = await import("../../src/infrastructure/database");
    const { append, journalWindow, queryJournal } = await import("../../src/trading/journal");
    const db = new Database(":memory:");
    migrate(db);
    db.exec("PRAGMA foreign_keys = OFF");
    db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'x', 'live', 'active', '{}', 's', 'h', 1)").run();
    db.query("INSERT INTO missions (id, sector_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 'user', 'live', 'm', 'h', 1)").run();
    for (let i = 1; i <= 5; i++) {
      append(db, { sector_id: 1, mission_id: 1, type: "chat", by: { kind: "user" }, content: { text: `m${i}` } });
    }
    append(db, { sector_id: 1, mission_id: null, type: "chat", by: { kind: "user" }, content: { text: "sector-only" } });
    const win = journalWindow(db, { sector_id: 1, mission_id: 1, limit: 3 });
    expect(win.map((e: any) => e.content.text)).toEqual(["m3", "m4", "m5"]);
    const page1 = queryJournal(db, { sector_id: 1, mission_id: 1, limit: 2 });
    expect(page1.entries.map((e: any) => e.content.text)).toEqual(["m5", "m4"]);
    const page2 = queryJournal(db, { sector_id: 1, mission_id: 1, before_seq: page1.entries.at(-1)!.seq, limit: 2 });
    expect(page2.entries.map((e: any) => e.content.text)).toEqual(["m3", "m2"]);
    const sectorOnly = queryJournal(db, { sector_id: 1 });
    expect(sectorOnly.entries.map((e: any) => e.content.text)).toEqual(["sector-only"]);
  });

  test("subscribe refuses another sector's journal room, naming the room", async () => {
    // proves: threads/rooms/journal.8
    const { readTools } = await import("../../src/agents/reads");
    const tools = readTools(
      {
        db: () => ({ query: () => ({ all: () => [], get: () => null }) }) as any,
        tools: () => null,
        rooms: () => ({ newest: () => ({ time: 1, body: [{ secret: true }] }) as any }),
      },
      { by: { kind: "scout" }, sectorId: 1, orbId: 1, missionId: 1 }
    );
    const out = await (tools.subscribe as any).execute({ room: "journal.2.99", last: 1 });
    expect(out.refused).toContain("journal.2.99");
  });

  test("a model that always fails is called once per new event, not once per tick", async () => {
    script.manager = "error";
    const { h, orb } = await setup();
    const start = (o: any) => startTrade(h, o, { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } });
    const m = (await start(orb)).body;
    await until(async () => ((await h.call("GET", `/missions/${m.id}/journal`)).body as any[]).some((e) => e.type === "scout.failed"), 8000, "scout.failed");
    const callsAfterFirst = asked.filter((a) => a.who === "manager").length;
    await Bun.sleep(1500);
    expect(asked.filter((a) => a.who === "manager").length).toBe(callsAfterFirst);
  }, 20_000);

  test("a scout.answered entry is written for a tool call the model makes", async () => {
    // proves: threads/rooms/journal.12
    script.manager = "tool";
    const { h, orb } = await setup();
    const start = (o: any) => startTrade(h, o, { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } });
    const m = (await start(orb)).body;
    await until(async () => ((await h.call("GET", `/missions/${m.id}/journal`)).body as any[]).some((e) => e.type === "scout.answered"), 8000, "scout.answered");
    const entries = (await h.call("GET", `/missions/${m.id}/journal`)).body as any[];
    const answered = entries.find((e) => e.type === "scout.answered");
    expect(answered).toBeTruthy();
    expect(typeof answered.content.tool).toBe("string");
    expect(answered.content.tool.length).toBeGreaterThan(0);
  });

  test("6.8b: a strategy's close block, asked by the scout, closes half, with started_by composer and the scout's ask journaled", async () => {
    const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { migrate } = await import("../../src/infrastructure/database");
    const { append } = await import("../../src/trading/journal");
    const { actionsOf, positionOf } = await import("../../src/trading/positions");
    const { createTrading } = await import("../../src/trading/trading");
    const { createDoorBridge } = await import("../../src/composer/door-bridge");
    const { startProgram } = await import("../../src/composer/runtime");
    const { createMissionScouts } = await import("../../src/agents/scout");

    const MANIFEST = readFileSync(join(import.meta.dir, "../fixtures/fault-threads/fault-dex/agx.json"), "utf8");
    const dir = mkdtempSync(join(tmpdir(), "agentix-scout-68b-"));
    const db = new Database(":memory:");
    migrate(db);
    db.exec("PRAGMA foreign_keys = OFF;");
    db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Desk', 'paper', 'active', '{}', 's1', 'h', 1)").run();
    db.query("INSERT INTO orbs (id, sector_id, name, network, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Main', 'paper-net', 'connected', '{}', 'o1', 'h', 1)").run();
    db.query("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h', 'paper-net', '1.0.0', ?, 'installed', 1)").run(MANIFEST);
    db.query("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, 1, 'paper-net', 'h', 'attached', 1)").run();
    db.query("UPDATE orbs SET instance_id = 1 WHERE id = 1").run();

    // Strategy: buys 2 ETH, then a close block whose qty is filled by the scout (`fill` tool) to close half (1 ETH).
    const strat = {
      agentix: 1,
      name: "scout-close-half",
      directions: "Buy 2 ETH, then close half when the scout fills the close block.",
      explore: { every: "1h" },
      connections: {
        bars: { room: "market.x.bar", last: 1, wake: "each" },
        venue: { trade: "binance", mode: "spot", assets: ["paper:eth", "paper:usdc"] },
      },
      tree: {
        id: "t_root",
        type: "line",
        title: "top",
        children: [
          { id: "t_buy", type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "2.0" } }, ask: { deadline: "1h", catch: "up" } },
          { id: "t_ask", type: "logic", title: "pick size", asks_scout: "go", directions: "Close half (1.0 ETH)?", ask: { deadline: "1h", catch: "end_group" } },
          { id: "t_sell", type: "order", title: "close half", via: "venue", bound: "once", fields: { side: "sell", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" } },
          { id: "t_stop", type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "2.0" }, trigger_price: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" } },
        ],
      },
    };
    db.query("INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, sources, command_id, command_hash, created_at, file, save, surface, surface_hash) VALUES (1, 1, 1, '{}', '1m', 'deployed', '{}', 'd1', 'h', 1, ?, NULL, '{}', 'sh1')").run(JSON.stringify(strat));
    db.query("INSERT INTO deployment_bindings (deployment_id, handle, instance_id, stopped_at) VALUES (1, 'venue', 1, NULL)").run();

    const sandboxes: any = {
      gateOf: () => null,
      instrument: async () => ({
        assets: ["paper:eth", "paper:usdc"],
        display: "ETH/USDC",
        kind: "spot",
        base: "paper:eth",
        quote: "paper:usdc", quote_decimals: 6,
        settle: "paper:usdc",
        price_asset: "paper:usdc",
        qty_asset: "paper:eth", qty_decimals: 18,
        contract_size: "1",
        contract_asset: "paper:eth",
        lot_step: "0.0001",
        min_qty: "0.0001",
        tick_size: "0.01",
      }),
      ask: async (_scope: unknown, kind: string) => (kind === "quote" ? { bid: "100", ask: "100", as_of: Date.now() } : {}),
      statementOf: async () => ({
        as_of: Date.now(),
        balances: [],
        positions: [{ assets: ["paper:eth", "paper:usdc"], side: "long", qty: { amount: "2000000000000000000", asset: "paper:eth", decimals: 18 } }],
      }),
      call: async (_scope: unknown, kind: string, input: any) => {
        if (kind === "trade") {
          if (input.spot.type === "stop_loss") {
            return { action_id: input.action_id, state: "resting", side: input.spot.side, simulated: true, at: Date.now() };
          }
          return { action_id: input.action_id, state: "filled", filled: input.spot.qty, price: "100", side: input.spot.side, simulated: true, at: Date.now() };
        }
        return {};
      },
    };
    const trading = createTrading({
      db: () => db,
      sandboxes,
      log: () => {},
      drainMs: 100,
      valuation: {} as any,
      evaluate: (async () => ({ outcome: "fired" })) as any,
      dataDir: dir,
    });

    const prog = await startProgram({
      db,
      deploymentId: 1,
      sectorId: 1,
      orbId: 1,
      dataDir: dir,
      sendDoorAsk: createDoorBridge({ db, trading, deploymentId: 1 }),
    });

    // Mission 1 starts and opens 2 ETH through the composer + real door.
    db.query("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 1, 'composer', 'exploring', 'm1', 'h', 1)").run();
    await prog.deliver({ kind: "connection", id: "m-1", connection: "mission", body: { mission: 1 } });
    await prog.deliver({ kind: "data", id: "b-1", room: "market.x.bar", time: 60_000, body: [{ close: 100.0 }] });
    expect(positionOf(db, 1, "paper:eth")).toBe(2_000_000_000_000_000_000n);

    // Wire the scout's `blockTool` directly to the composer program (no `admitClose` in the test).
    const scouts = createMissionScouts({
      db: () => db,
      tools: () => null,
      log: () => {},
      blockTool: async (missionId, toolName, input) => {
        await prog.deliver({ kind: "connection", id: `scout-${Date.now()}`, connection: "scout", body: { mission: missionId, tool: toolName, input } });
        return { ok: true };
      },
      runner: {
        available: () => true,
        judge: async () => null,
        async run(req) {
          const fillTool = (req.tools as any)?.fill;
          expect(fillTool).toBeDefined();
          await fillTool.execute({ selector: "#pick-size", name: "go", value: true });
          return { text: "Approved close half.", toolCalls: [{ toolName: "fill", input: { selector: "#pick-size", name: "go", value: true } }] };
        },
      },
    });

    scouts.tick();
    await scouts.drain();

    const actions = actionsOf(db, 1);
    expect(actions.length).toBeGreaterThanOrEqual(2);
    const closeAction = actions.find((a) => (a.trade as any)?.spot?.side === "sell")!;
    expect(closeAction).toBeTruthy();
    expect(closeAction.started_by).toBe("composer");
    expect((closeAction.trade as any).spot.qty.amount).toBe("1000000000000000000");
    expect(positionOf(db, 1, "paper:eth")).toBe(1_000_000_000_000_000_000n);
    const scoutAnswered = db.query("SELECT content FROM journal WHERE mission_id = 1 AND type = 'scout.answered'").get() as { content: string } | null;
    expect(scoutAnswered).toBeTruthy();
    expect(JSON.parse(scoutAnswered!.content).tool).toBe("fill");

    await prog.stop();
    rmSync(dir, { recursive: true, force: true });
  }, 30_000);

  test("fault 10: with no model, a block that asks the scout gets a no at once, and the journal says why (agents.mdx:44)", async () => {
    const { mkdtempSync, readFileSync, rmSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { migrate } = await import("../../src/infrastructure/database");
    const { actionsOf, positionOf } = await import("../../src/trading/positions");
    const { createTrading } = await import("../../src/trading/trading");
    const { createDoorBridge } = await import("../../src/composer/door-bridge");
    const { startProgram } = await import("../../src/composer/runtime");
    const { createMissionScouts } = await import("../../src/agents/scout");

    const MANIFEST = readFileSync(join(import.meta.dir, "../fixtures/fault-threads/fault-dex/agx.json"), "utf8");
    const dir = mkdtempSync(join(tmpdir(), "agentix-scout-nomodel-"));
    const db = new Database(":memory:");
    migrate(db);
    db.exec("PRAGMA foreign_keys = OFF;");
    db.query("INSERT INTO sectors (id, user_id, name, mode, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Desk', 'paper', 'active', '{}', 's1', 'h', 1)").run();
    db.query("INSERT INTO orbs (id, sector_id, name, network, state, policy, command_id, command_hash, created_at) VALUES (1, 1, 'Main', 'paper-net', 'connected', '{}', 'o1', 'h', 1)").run();
    db.query("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h', 'paper-net', '1.0.0', ?, 'installed', 1)").run(MANIFEST);
    db.query("INSERT INTO instances (id, sector_id, thread, release_hash, state, created_at) VALUES (1, 1, 'paper-net', 'h', 'attached', 1)").run();
    db.query("UPDATE orbs SET instance_id = 1 WHERE id = 1").run();

    // Strategy: buys 2 ETH, then asks the scout for a go/no-go to close half (1 ETH).
    const strat = {
      agentix: 1,
      name: "scout-close-half",
      directions: "Buy 2 ETH, then close half when the scout fills the close block.",
      explore: { every: "1h" },
      connections: {
        bars: { room: "market.x.bar", last: 1, wake: "each" },
        venue: { trade: "binance", mode: "spot", assets: ["paper:eth", "paper:usdc"] },
      },
      tree: {
        id: "t_root",
        type: "line",
        title: "top",
        children: [
          { id: "t_buy", type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "2.0" } }, ask: { deadline: "1h", catch: "up" } },
          { id: "t_ask", type: "logic", title: "pick size", asks_scout: "go", directions: "Close half (1.0 ETH)?", ask: { deadline: "1h", catch: "end_group" } },
          { id: "t_sell", type: "order", title: "close half", via: "venue", bound: "once", fields: { side: "sell", type: "market", qty: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" } },
          { id: "t_stop", type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "2.0" }, trigger_price: { cel: "1.0" } }, ask: { deadline: "1h", catch: "up" } },
        ],
      },
    };
    db.query("INSERT INTO deployments (id, sector_id, version_id, trade, interval, state, sources, command_id, command_hash, created_at, file, save, surface, surface_hash) VALUES (1, 1, 1, '{}', '1m', 'deployed', '{}', 'd1', 'h', 1, ?, NULL, '{}', 'sh1')").run(JSON.stringify(strat));
    db.query("INSERT INTO deployment_bindings (deployment_id, handle, instance_id, stopped_at) VALUES (1, 'venue', 1, NULL)").run();

    const sandboxes: any = {
      gateOf: () => null,
      instrument: async () => ({
        assets: ["paper:eth", "paper:usdc"],
        display: "ETH/USDC",
        kind: "spot",
        base: "paper:eth",
        quote: "paper:usdc", quote_decimals: 6,
        settle: "paper:usdc",
        price_asset: "paper:usdc",
        qty_asset: "paper:eth", qty_decimals: 18,
        contract_size: "1",
        contract_asset: "paper:eth",
        lot_step: "0.0001",
        min_qty: "0.0001",
        tick_size: "0.01",
      }),
      ask: async (_scope: unknown, kind: string) => (kind === "quote" ? { bid: "100", ask: "100", as_of: Date.now() } : {}),
      statementOf: async () => ({
        as_of: Date.now(),
        balances: [],
        positions: [{ assets: ["paper:eth", "paper:usdc"], side: "long", qty: { amount: "2000000000000000000", asset: "paper:eth", decimals: 18 } }],
      }),
      call: async (_scope: unknown, kind: string, input: any) => {
        if (kind === "trade") {
          if (input.spot.type === "stop_loss") {
            return { action_id: input.action_id, state: "resting", side: input.spot.side, simulated: true, at: Date.now() };
          }
          return { action_id: input.action_id, state: "filled", filled: input.spot.qty, price: "100", side: input.spot.side, simulated: true, at: Date.now() };
        }
        return {};
      },
    };
    const trading = createTrading({
      db: () => db,
      sandboxes,
      log: () => {},
      drainMs: 100,
      valuation: {} as any,
      evaluate: (async () => ({ outcome: "fired" })) as any,
      dataDir: dir,
    });

    const prog = await startProgram({
      db,
      deploymentId: 1,
      sectorId: 1,
      orbId: 1,
      dataDir: dir,
      sendDoorAsk: createDoorBridge({ db, trading, deploymentId: 1 }),
    });

    // Mission 1 starts and opens 2 ETH through the composer + real door.
    db.query("INSERT INTO missions (id, sector_id, deployment_id, started_by, state, command_id, command_hash, created_at) VALUES (1, 1, 1, 'composer', 'exploring', 'm1', 'h', 1)").run();
    await prog.deliver({ kind: "connection", id: "m-1", connection: "mission", body: { mission: 1 } });
    await prog.deliver({ kind: "data", id: "b-1", room: "market.x.bar", time: 60_000, body: [{ close: 100.0 }] });
    expect(positionOf(db, 1, "paper:eth")).toBe(2_000_000_000_000_000_000n);

    const asked = db.query("SELECT content FROM journal WHERE mission_id = 1 AND type = 'block.asked'").get() as { content: string } | null;
    expect(asked).toBeTruthy();
    const deadline = JSON.parse(asked!.content).deadline as number;
    // A deployment's save is kept per version (deployments.6); this is the current version's, as the runtime reads it.
    const stateOf = (id: string) => JSON.parse(deploymentProgram(db, 1)!.save!).missions["1"].mission.blocks[id].state;
    expect(stateOf("t_ask")).toBe("waiting");

    // No model: the scout can't think, so the host answers the ask itself, as a no.
    const scouts = createMissionScouts({
      db: () => db,
      tools: () => null,
      log: () => {},
      blockTool: async (missionId, toolName, input) => {
        await prog.deliver({ kind: "connection", id: `scout-${Date.now()}`, connection: "scout", body: { mission: missionId, tool: toolName, input } });
        return { ok: true };
      },
      runner: { available: () => false, judge: async () => null, run: async () => { throw new Error("no model"); } },
    });
    scouts.tick();
    await scouts.drain();

    // Long before the hour's deadline, the block is back to listening (logic rule 4: a no isn't a failure, so no catch).
    expect(Date.now()).toBeLessThan(deadline);
    expect(stateOf("t_ask")).toBe("listening");
    expect(actionsOf(db, 1).some((a) => (a.trade as any)?.spot?.side === "sell" && (a.trade as any)?.spot?.type === "market")).toBe(false);
    const answered = db.query("SELECT content FROM journal WHERE mission_id = 1 AND type = 'scout.answered'").get() as { content: string } | null;
    expect(JSON.parse(answered!.content)).toMatchObject({ tool: "fill", input: { name: "go", value: false } });
    const why = db.query("SELECT content FROM journal WHERE mission_id = 1 AND type = 'scout.failed'").get() as { content: string } | null;
    expect(JSON.parse(why!.content).reason).toContain("no model is set");
    // Answered once: another pass sends nothing more.
    scouts.tick();
    await scouts.drain();
    expect((db.query("SELECT COUNT(*) AS n FROM journal WHERE mission_id = 1 AND type = 'scout.answered'").get() as { n: number }).n).toBe(1);

    await prog.stop();
    rmSync(dir, { recursive: true, force: true });
  }, 30_000);
});
