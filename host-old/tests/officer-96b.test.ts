// Build plan 9.6b: the officer's real review, end to end, against docs/reference/laws/reconciliation.mdx.
// A real host and real workerd, with a venue whose statement the test writes and a model that scripts
// what a clerk might try. Same Bun.serve + boot + world pattern as compliance.test.ts.
import { Database } from "bun:sqlite";
import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTrade } from "./fixtures/start-trade";
import { migrate } from "../src/infrastructure/database";

const FIXTURE = join(import.meta.dir, "fixtures/host.ts");
type Call = { tool: string; args: object };
const script: { calls: Call[]; down: boolean } = { calls: [], down: false };
const asked: any[] = [];
const completion = (message: object, finish = "stop") =>
  Response.json({ id: "c", object: "chat.completion", created: 1, model: "m", choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: finish }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
const text = (m: any) => (typeof m.content === "string" ? m.content : JSON.stringify(m.content ?? ""));
const model = Bun.serve({
  port: 0,
  async fetch(req) {
    const body = (await req.json()) as any;
    // A trade's manager uses the same model, and isn't what these script.
    if (!text(body.messages[0]).includes("You are the compliance officer")) return completion({ content: "noted" });
    asked.push(body);
    // Refused, so the model client doesn't retry by itself and each call here is one try.
    if (script.down) return new Response("down", { status: 400 });
    const next = script.calls.shift();
    if (next) {
      const name = (body.tools ?? []).map((t: any) => t.function.name).find((n: string) => n.includes(next.tool));
      if (name) return completion({ content: null, tool_calls: [{ id: `call_${asked.length}`, type: "function", function: { name, arguments: JSON.stringify(next.args) } }] }, "tool_calls");
      return completion({ content: `no tool called ${next.tool}` });
    }
    const last = body.messages.at(-1);
    return completion({ content: last.role === "tool" ? `I looked: ${text(last).slice(0, 200)}` : "I looked, and here is what I found." });
  },
});
afterAll(() => model.stop(true));

const procs: ReturnType<typeof Bun.spawn>[] = [];
beforeEach(() => {
  script.calls = [];
  script.down = false;
  asked.length = 0;
});
afterEach(async () => {
  for (const p of procs.splice(0)) {
    p.kill("SIGTERM");
    await p.exited;
  }
});
let n = 0;
const cmd = () => `cmd-officer96b-${Date.now()}-${n++}`;
const WITH_MODEL = { AGENTIX_MODEL: "fake/m", AGENTIX_MODEL_URL: `http://127.0.0.1:${model.port}/v1`, AGENTIX_MODEL_KEY: "x" };

async function until(check: () => Promise<boolean>, what: string, ms = 12_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await Bun.sleep(25);
  }
  throw new Error(`never: ${what}`);
}

async function boot(dir: string, threads: string, env: Record<string, string>) {
  const proc = Bun.spawn(["bun", "run", FIXTURE], { env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "2000", SWEEP_MS: "50", REFLEX_MS: "100", ...env }, stdout: "pipe", stderr: "ignore" });
  procs.push(proc);
  let port = 0;
  const reader = proc.stdout.getReader();
  let tail = "";
  while (!(port && tail.includes('"state":"open"'))) {
    const { value, done } = await reader.read();
    if (done) throw new Error("the host died");
    tail += new TextDecoder().decode(value);
    port = Number(/"port":(\d+)/.exec(tail)?.[1] ?? 0);
  }
  void (async () => {
    while (!(await reader.read()).done);
  })();
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json()) as any };
  };
  return { proc, call };
}

async function world(env: Record<string, string> = WITH_MODEL, network = "ledger-net") {
  const dir = mkdtempSync(join(tmpdir(), "agentix-96b-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-96bt-"));
  cpSync(join(import.meta.dir, "../../threads"), threads, { recursive: true });
  cpSync(join(import.meta.dir, "fixtures/fault-threads"), threads, { recursive: true });
  cpSync(join(import.meta.dir, "fixtures/ledger-threads"), threads, { recursive: true });
  cpSync(join(import.meta.dir, "fixtures/parity-threads"), threads, { recursive: true });
  const h = await boot(dir, threads, env);
  const sector = (await h.call("POST", "/sectors", { command_id: cmd(), name: "S", mode: "paper" })).body;
  const orb = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", network, ...(network === "ledger-net" ? { extensions: ["fault-dex"] } : { extensions: [], starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }] }) })).body;
  const journal = async () => (await h.call("GET", `/sectors/${sector.id}/journal`)).body as any[];
  await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", "connected");
  await until(async () => (await journal()).some((e) => e.type === "reconcile.baseline"), "a baseline");
  const db = new Database(join(dir, "agentix.db"));
  db.exec("PRAGMA busy_timeout = 5000");
  const venue = (data: object) => db.query("INSERT INTO thread_storage (thread, orb_id, data, updated_at, version) VALUES ('ledger-net', ?, ?, 1, 1) ON CONFLICT (thread, orb_id) DO UPDATE SET data = excluded.data, version = version + 1").run(orb.id, JSON.stringify(data));
  const openNow = async () => (await h.call("GET", `/sectors/${sector.id}/issues?state=open`)).body as any[];
  const issue = async (id: number) => (await h.call("GET", `/issues/${id}`)).body;
  const opened = async (kind: string) => {
    await until(async () => (await openNow()).some((i) => i.kind === kind), `an open ${kind} issue`);
    return (await openNow()).find((i) => i.kind === kind);
  };
  const said = (id: number, count = 1) => until(async () => (await issue(id)).messages.filter((m: any) => m.type === "issue.said" || m.type === "issue.failed").length >= count, "the officer to answer");
  const kills = async () => (await h.call("GET", `/sectors/${sector.id}/kills`)).body as any[];
  return { ...h, dir, threads, db, sector, orb, journal, venue, openNow, issue, opened, said, kills };
}

// A deposit the host never made, plus drift past it, so 50 is left in suspense.
// Statement balance: 1000 + 250 = 1250. Books: 1000 + 200 (the deposit line) = 1200.
// Difference +50, so in suspense hangs -50: the officer must propose amount "-50".
const DEPOSIT = { id: "dep-1", at: 1, kind: "deposit", moved: [{ amount: "200", asset: "paper:usdc", decimals: 6 }], note: "external testnet deposit" };
const depositCase = { drift: "+250", lines: [DEPOSIT] };
const entry = (over: object = {}) => ({ tool: "propose_adjustment", args: { asset: "paper:usdc", amount: "-50", account: "external", explanation: "external testnet deposit, the rest of the drift", cites: ["dep-1"], ...over } });

describe("9.6b the officer reviews a real difference", () => {
  // proves: laws/reconciliation.4
  test("approve flow: issue.opened, issue.said, adjustment.proposed, adjustment.posted in order, suspense clears", async () => {
    script.calls = [{ tool: "ledger_net_statement", args: {} }, entry()];
    const w = await world();
    w.venue(depositCase);
    const i = await w.opened("unexplained_money");
    await w.said(i.id);
    const view = await w.issue(i.id);
    const a = view.adjustments[0];
    expect([a.state, a.amount, a.account, a.cites]).toEqual(["proposed", "-50", "external", ["dep-1"]]);
    expect(view.held.map((m: any) => m.amount)).toEqual(["-50"]);
    // Until you sign, the block stands.
    expect((await w.kills()).map((k) => k.reason)).toContain("unexplained_money");
    const posted = await w.call("POST", `/adjustments/${a.id}/approve`, {});
    expect([posted.status, posted.body.state, posted.body.approved_by]).toEqual([200, "posted", "you"]);
    await until(async () => !(await w.kills()).length, "the kill to lift");
    await until(async () => !(await w.openNow()).length, "the issue to resolve");
    expect((await w.issue(i.id)).state).toBe("resolved");
    expect((await w.issue(i.id)).held).toEqual([]);
    const types = (await w.journal()).map((e) => e.type);
    const want = ["issue.opened", "issue.said", "adjustment.proposed", "adjustment.posted"];
    for (const t of want) expect(types).toContain(t);
    // issue.opened still opens the story and adjustment.posted still ends it; the proposal itself
    // is journaled by the tool call, before the officer's closing words.
    expect(types.indexOf("issue.opened")).toBeLessThan(types.indexOf("adjustment.posted"));
    expect(types.indexOf("issue.said")).toBeLessThan(types.indexOf("adjustment.posted"));
  }, 40_000);

  // proves: laws/reconciliation.5
  test("reject-then-repropose: officer hears the rejection note and re-proposes with account external", async () => {
    script.calls = [entry({ account: "platform" })];
    const w = await world();
    w.venue(depositCase);
    const i = await w.opened("unexplained_money");
    await w.said(i.id);
    const a = (await w.issue(i.id)).adjustments[0];
    expect(a.account).toBe("platform");
    script.calls = [entry({ account: "external" })];
    expect((await w.call("POST", `/adjustments/${a.id}/reject`, { note: "cite the deposit line as external, not platform" })).body.state).toBe("rejected");
    expect((await w.journal()).some((e) => e.type === "adjustment.rejected")).toBe(true);
    await w.said(i.id, 2);
    expect(JSON.stringify(asked.at(-1).messages)).toContain("cite the deposit line as external, not platform");
    const view = await w.issue(i.id);
    expect(view.adjustments.length).toBe(2);
    expect(view.adjustments[1].account).toBe("external");
    expect(view.adjustments[1].state).toBe("proposed");
    const posted = await w.call("POST", `/adjustments/${view.adjustments[1].id}/approve`, {});
    expect([posted.status, posted.body.state]).toEqual([200, "posted"]);
    await until(async () => !(await w.openNow()).length, "the issue to resolve");
    expect((await w.issue(i.id)).held).toEqual([]);
  }, 40_000);

  // proves: laws/reconciliation.4, laws/reconciliation.5
  test("spike 1 orb isolation: officer sees only its orb's read-only tools, never B's, and chat cannot post", async () => {
    script.calls = [entry()];
    const w = await world();
    // Sector B with its own orb on a different thread, so its tools are name-distinct.
    const sectorB = (await w.call("POST", "/sectors", { command_id: cmd(), name: "B", mode: "paper" })).body;
    const orbB = (await w.call("POST", "/orbs", { command_id: cmd(), sector_id: sectorB.id, name: "Other", network: "parity-net", extensions: [], starting: [{ amount: "100000000000", asset: "paper:usdc", decimals: 6 }] })).body;
    await until(async () => (await w.call("GET", `/orbs/${orbB.id}`)).body.state === "connected", "B connected");
    await until(async () => ((await w.call("GET", `/sectors/${sectorB.id}/journal`)).body as any[]).some((e) => e.type === "reconcile.baseline"), "B baseline");
    w.venue(depositCase);
    const i = await w.opened("unexplained_money");
    await w.said(i.id);
    const names = asked[0].tools.map((t: any) => t.function.name) as string[];
    // Read-only for this orb: never anything that posts, approves, or lifts.
    expect(names.some((n_) => /approve|post|lifts?|accept/.test(n_))).toBe(false);
    // Never Sector B's thread tools.
    expect(names.some((n_) => n_.startsWith("parity_net_"))).toBe(false);
    expect(names.some((n_) => n_.startsWith("ledger_net_"))).toBe(true);
    expect(names).toContain("propose_adjustment");
    // Typing approval in chat posts nothing.
    await w.call("POST", `/issues/${i.id}/chat`, { text: "yes, post it" });
    await w.said(i.id, 2);
    const view = await w.issue(i.id);
    expect(view.adjustments[0].state).toBe("proposed");
    expect(asked.at(-1).tools.map((t: any) => t.function.name).some((n_: string) => /approve|post/.test(n_))).toBe(false);
    // Sector B has nothing of its own open.
    expect((await w.call("GET", `/sectors/${sectorB.id}/issues?state=open`)).body).toEqual([]);
    expect((await w.call("GET", `/sectors/${sectorB.id}/kills`)).body).toEqual([]);
  }, 40_000);
});
