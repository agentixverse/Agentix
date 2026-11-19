// Flow 06: the scout and managers, through real Mastra, against a model that misbehaves on purpose.
// The model is an OpenAI-compatible server in this process, so every request is seen and scripted.
import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FIXTURE = join(import.meta.dir, "fixtures/host.ts");
const THREADS = join(import.meta.dir, "../../threads");
const FAULT = join(import.meta.dir, "fixtures/fault-threads");

// ── the model ────────────────────────────────────────────────────────────────
type ScoutMode = "go" | "no" | "slow" | "junk" | "error" | "reads" | "reads-bad";
type ManagerMode = "talk" | "error" | "hang";
const script: { scout: ScoutMode; manager: ManagerMode } = { scout: "go", manager: "talk" };
const asked: { who: "scout" | "manager"; body: any }[] = [];
const completion = (message: object, finish = "stop") =>
  Response.json({ id: "c", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
const text = (m: any) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""));
const model = Bun.serve({
  port: 0,
  async fetch(req) {
    const body = (await req.json()) as any;
    const who = text(body.messages[0]).includes("You are the scout") ? "scout" : "manager";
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
    const close = (body.tools ?? []).map((t: any) => t.function.name).find((n: string) => n.includes("close"));
    if (text(last).includes("close it") && close) {
      return completion({ content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: close, arguments: "{}" } }] }, "tool_calls");
    }
    return completion({ content: `noted: ${text(last).split("\n").at(-1)!.slice(0, 120)}` });
  },
});
afterAll(() => model.stop(true));

// ── the host ─────────────────────────────────────────────────────────────────
const hosts: ReturnType<typeof Bun.spawn>[] = [];
const dirs: string[] = [];
beforeEach(() => {
  script.scout = "go";
  script.manager = "talk";
  asked.length = 0;
});
afterEach(async () => {
  for (const h of hosts.splice(0)) {
    h.kill("SIGTERM");
    await h.exited;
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
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "2000", SWEEP_MS: "50", REFLEX_MS: "100", ...env },
    stdout: "pipe",
    stderr: "ignore",
  });
  hosts.push(proc);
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
  const orb = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", network: "fault-net", extensions: ["fault-dex"] })).body;
  await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", 10_000, "connected");
  return { dir, threads, h, sector, orb };
}

const ALWAYS = "true";
const NEVER = "false";
async function deploy(h: Host, orb: any, probe = ALWAYS, assets = ["x:ok-ok", "x:USDC"]) {
  const t = (await h.call("POST", "/templates", { command_id: cmd(), name: "T", blocks: [{ kind: "probe", name: "probe", code: probe }, { kind: "auto_exit", name: "exit", code: NEVER }] })).body;
  const d = (await h.call("POST", "/deployments", { command_id: cmd(), version_id: t.version_id, orb_id: orb.id, trade: { spot: { assets: assets, side: "buy", qty: QTY } }, interval: "1s" })).body;
  return (await h.call("POST", `/deployments/${d.id}/approve`, { values_hash: d.values_hash })).body;
}
const journal = async (h: Host, sector: any) => (await h.call("GET", `/sectors/${sector.id}/journal`)).body as any[];
const of = (entries: any[], type: string) => entries.filter((e) => e.type === type);
const scoutAsks = () => asked.filter((a) => a.who === "scout").length;

describe("the scout", () => {
  test("with no model set, a scout that is on says no, and says why", async () => {
    const { h, sector, orb } = await setup({});
    expect((await h.call("GET", "/ready")).body.parts.agents.status).toBe("absent");
    await deploy(h, orb);
    await until(async () => of(await journal(h, sector), "no_go").length > 0, 8000, "a no_go");
    const e = await journal(h, sector);
    expect(of(e, "no_go")[0].content.reason).toContain("no model is set");
    expect(of(e, "mission.started")).toEqual([]);
  });

  test("a go starts the mission as the scout, citing a stored brief that cites what it read", async () => {
    const { h, dir, sector, orb } = await setup();
    await deploy(h, orb);
    await until(async () => of(await journal(h, sector), "mission.started").length > 0, 8000, "a mission");
    const e = await journal(h, sector);
    const decided = of(e, "scout.decided")[0];
    expect(decided.content.go).toBe(true);
    expect(of(e, "mission.started")[0].by.kind).toBe("scout");
    const db = new Database(join(dir, "agentix.db"), { readonly: true });
    const brief = JSON.parse((db.query("SELECT content FROM briefs WHERE hash = ?").get(decided.content.brief_hash) as { content: string }).content);
    db.close();
    expect(brief.signal.fingerprint).toBe(of(e, "signal")[0].content.input.fingerprint);
    expect(brief.bars.length).toBeGreaterThan(0);
    expect(asked.find((a) => a.who === "scout")!.body.response_format.type).toBe("json_schema");
  });

  test("it can read within its deadline, and its reads go under its brief's hash", async () => {
    script.scout = "reads";
    const { h, dir, sector, orb } = await setup();
    await deploy(h, orb);
    await until(async () => of(await journal(h, sector), "mission.started").length > 0, 8000, "a mission");
    const e = await journal(h, sector);
    const decided = of(e, "scout.decided")[0];
    expect(decided.content.go).toBe(true);
    const asks = asked.filter((a) => a.who === "scout");
    expect(asks[0]!.body.tools.map((t: any) => t.function.name)).toContain("fault_dex_status");
    expect(asks[0]!.body.tools.map((t: any) => t.function.name).some((n: string) => /trade|cancel/.test(n))).toBe(false);
    const db = new Database(join(dir, "agentix.db"), { readonly: true });
    const brief = JSON.parse((db.query("SELECT content FROM briefs WHERE hash = ?").get(decided.content.brief_hash) as { content: string }).content);
    db.close();
    expect(brief.reads[0]).toMatchObject({ thread: "fault-dex", tool: "status", input: { action_id: "act_nothing" } });
    expect(brief.reads[0].hash).toBeTruthy();
    expect(of(e, "agent.read")[0].by.kind).toBe("scout");
  }, 20_000);

  for (const [mode, says] of [["no", "the bars look thin"], ["slow", "deadline"], ["junk", "scout"], ["error", "scout"]] as const) {
    test(`a scout that is ${mode} is a no_go, and nothing starts`, async () => {
      script.scout = mode;
      const { h, sector, orb } = await setup();
      await deploy(h, orb);
      await until(async () => of(await journal(h, sector), "no_go").length > 0, 8000, "a no_go");
      const e = await journal(h, sector);
      expect(of(e, "no_go")[0].content.reason).toContain(says);
      expect(of(e, "mission.started")).toEqual([]);
    }, 20_000);
  }

  test("a signal the door would refuse is blocked before anyone asks the scout", async () => {
    const { h, sector, orb } = await setup();
    await h.call("POST", `/sectors/${sector.id}/kill`, { scope: { kind: "orb", id: orb.id }, level: "reduce", why: "hands off" });
    await deploy(h, orb);
    await until(async () => of(await journal(h, sector), "blocked").length > 0, 8000, "a block");
    await Bun.sleep(500);
    expect(scoutAsks()).toBe(0);
  });

  test("with the scout off, the reflex starts the mission and no model is asked", async () => {
    const { h, sector, orb } = await setup();
    await h.call("PATCH", `/sectors/${sector.id}`, { scout_on: false });
    await deploy(h, orb);
    await until(async () => of(await journal(h, sector), "mission.started").length > 0, 8000, "a mission");
    expect(of(await journal(h, sector), "mission.started")[0].by.kind).toBe("host");
    expect(scoutAsks()).toBe(0);
  });

  test("a go the host died before acting on is dropped at the next boot (rule 11)", async () => {
    script.scout = "slow";
    const { h, dir, threads, sector, orb } = await setup({ ...WITH_MODEL, AGENTIX_SCOUT_MS: "5000" });
    await deploy(h, orb);
    await until(async () => of(await journal(h, sector), "signal").length > 0, 8000, "a signal");
    await h.kill();
    script.scout = "no";
    const b = await host(dir, threads, WITH_MODEL);
    const first = of(await journal(b, sector), "signal")[0];
    expect(of(await journal(b, sector), "no_go").find((e) => e.cause === first.cause).content.reason).toContain("restarted");
    expect(of(await journal(b, sector), "mission.started")).toEqual([]);
  }, 30_000);
});

describe("managers", () => {
  const start = (h: Host, orb: any, assets = ["x:ok-ok", "x:USDC"]) => h.call("POST", "/missions", { command_id: cmd(), orb_id: orb.id, trade: { spot: { assets, side: "buy", qty: QTY } } });
  // The chat and the manager's answers are the mission's journal now (build plan 6.7a: the route that held them is gone).
  // The manager's state is its row, read as the other reads of this file read the database.
  const said = async (h: Host, id: number) => {
    const journal = (await h.call("GET", `/missions/${id}/journal`)).body as { seq: number; type: string; at: number; content: Record<string, unknown> }[];
    const messages = journal
      .filter((e) => ["chat", "manager.said", "manager.failed"].includes(e.type))
      .map((e) => ({ seq: e.seq, type: e.type, at: e.at, ...e.content }));
    const db = new Database(join(h.dir, "agentix.db"), { readonly: true });
    try {
      return { manager: db.query("SELECT state, seen_seq FROM managers WHERE id = ?").get(id) as any, messages };
    } finally {
      db.close();
    }
  };

  test("a mission's fill wakes its manager, which says so, once", async () => {
    const { h, orb } = await setup();
    const m = (await start(h, orb)).body;
    await until(async () => (await said(h, m.id)).messages.some((x: any) => x.type === "manager.said"), 8000, "the manager");
    await Bun.sleep(600);
    const c = await said(h, m.id);
    expect(c.messages.filter((x: any) => x.type === "manager.said").length).toBe(1);
    expect(c.manager.state).toBe("asleep");
    const prompt = text(asked.find((a) => a.who === "manager")!.body.messages.at(-1));
    expect(prompt).toContain("Fill: 5 paper:eth at");
  });

  test("a kill over its mission wakes it, and one elsewhere doesn't", async () => {
    const { h, orb, sector } = await setup();
    const m = (await start(h, orb)).body;
    const answers = async () => (await said(h, m.id)).messages.filter((x: any) => x.type === "manager.said").length;
    await until(async () => (await answers()) === 1, 8000, "the fill's answer");
    const other = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Other", network: "fault-net", extensions: ["fault-dex"] })).body;
    expect((await h.call("POST", `/sectors/${sector.id}/kill`, { scope: { kind: "orb", id: other.id }, level: "reduce", why: "another orb" })).status).toBe(201);
    await Bun.sleep(600);
    expect(await answers()).toBe(1);
    await h.call("POST", `/sectors/${sector.id}/kill`, { scope: { kind: "orb", id: orb.id }, level: "reduce", why: "this orb" });
    await until(async () => (await answers()) === 2, 8000, "the kill's answer");
    expect(text(asked.filter((a) => a.who === "manager").at(-1)!.body.messages.at(-1))).toContain("A reduce kill now covers this mission: this orb");
  });

  test("you ask it to close, it closes through the door as the manager, and then it has ended", async () => {
    const { h, dir, orb } = await setup();
    const m = (await start(h, orb)).body;
    await until(async () => (await said(h, m.id)).messages.length > 0, 8000, "the first word");
    expect((await h.call("POST", `/missions/${m.id}/chat`, { text: "close it please" })).status).toBe(202);
    await until(async () => (await h.call("GET", `/missions/${m.id}`)).body.state === "closed", 8000, "the close");
    await until(async () => (await said(h, m.id)).manager.state === "ended", 8000, "ended");
    const db = new Database(join(dir, "agentix.db"), { readonly: true });
    expect((db.query("SELECT started_by FROM actions WHERE effect = 'close'").get() as { started_by: string }).started_by).toBe("scout");
    db.close();
  });

  test("after its mission ends it still answers you, and is offered nothing to act with", async () => {
    const { h, orb } = await setup();
    const m = (await start(h, orb)).body;
    await h.call("POST", `/missions/${m.id}/close`, {});
    await until(async () => (await said(h, m.id)).manager?.state === "ended", 8000, "ended");
    asked.length = 0;
    await h.call("POST", `/missions/${m.id}/chat`, { text: "how did it go?" });
    await until(async () => (await said(h, m.id)).messages.some((x: any) => x.type === "manager.said" && x.text.includes("how did it go")), 8000, "an answer");
    const offered = asked.filter((a) => a.who === "manager").flatMap((a) => (a.body.tools ?? []).map((t: any) => t.function.name));
    expect(offered.some((n: string) => /close|arm_stop/.test(n))).toBe(false);
    expect(offered).toContain("agentix_journal"); // it can still read what happened
  });

  test("its memory is its own conversation: the second wake carries the first", async () => {
    const { h, orb } = await setup();
    const m = (await start(h, orb)).body;
    await until(async () => (await said(h, m.id)).messages.length > 0, 8000, "the first word");
    await h.call("POST", `/missions/${m.id}/chat`, { text: "remember me" });
    await until(async () => (await said(h, m.id)).messages.filter((x: any) => x.type === "manager.said").length >= 2, 8000, "a second answer");
    const last = asked.filter((a) => a.who === "manager").at(-1)!.body.messages.map(text).join("\n");
    expect(last).toContain("Fill: 5 paper:eth at");
    expect(last).toContain("remember me");
  });

  test("a model that fails is on the record and changes nothing else", async () => {
    script.manager = "error";
    const { h, orb } = await setup();
    const m = (await start(h, orb)).body;
    await until(async () => (await said(h, m.id)).messages.some((x: any) => x.type === "manager.failed"), 10_000, "the failure");
    expect((await h.call("GET", `/missions/${m.id}`)).body.state).toBe("live");
  }, 20_000);

  test("a manager cut off by a crash reads the same events again at the next boot", async () => {
    script.manager = "hang";
    const { h, dir, threads, orb } = await setup();
    const m = (await start(h, orb)).body;
    await until(async () => (await said(h, m.id)).manager?.state === "thinking", 8000, "thinking");
    await h.kill();
    script.manager = "talk";
    const b = await host(dir, threads, WITH_MODEL);
    await until(async () => (await said(b, m.id)).messages.some((x: any) => x.type === "manager.said"), 10_000, "the answer after the boot");
    expect(text(asked.filter((a) => a.who === "manager").at(-1)!.body.messages.at(-1))).toContain("Fill: 5 paper:eth");
  }, 30_000);

  test("a manager that was thinking when the host died isn't shown thinking after it", async () => {
    script.manager = "hang";
    const { h, dir, threads, orb } = await setup();
    const m = (await start(h, orb)).body;
    await until(async () => (await said(h, m.id)).manager?.state === "thinking", 8000, "thinking");
    await h.kill();
    // No model this time, so nothing can wake it: what it shows is only what recovery left.
    const b = await host(dir, threads, {});
    expect((await said(b, m.id)).manager.state).toBe("asleep");
  }, 30_000);

  test("with no model set, chat is refused rather than left unanswered", async () => {
    const { h, orb } = await setup({});
    const m = (await start(h, orb)).body;
    expect((await h.call("POST", `/missions/${m.id}/chat`, { text: "hello" })).status).toBe(409);
  });
});
