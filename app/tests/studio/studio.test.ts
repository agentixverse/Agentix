// The studio round trip against the host (9.2e M1): list → open → check →
// snap. Boots a host with the fault threads, deploys a file, then drives
// the same request functions the pages call. The full page renders in the
// browser; what is testable here is what every page must hold: a deployment's
// file appears, the check answers its refusals with block numbers, and the
// snap modifier the helper writes passes check().
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FIXTURE = join(import.meta.dir, "../../../host-old/tests/fixtures/host.ts");
const FAULT_THREADS = join(import.meta.dir, "../../../host-old/tests/fixtures/fault-threads");
const THREADS = join(import.meta.dir, "../../../threads");
let proc: ReturnType<typeof Bun.spawn> | null = null;
let port = 0;
let token = "";
let dir = "";
let n = 0;
const cmd = () => `cmd-studio-${Date.now()}-${n++}`;

const until = async (check: () => Promise<boolean>, what: string, ms = 15_000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await Bun.sleep(25);
  }
  throw new Error(`never: ${what}`);
};

async function boot() {
  dir = mkdtempSync(join(tmpdir(), "agentix-studio-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-studiot-"));
  cpSync(THREADS, threads, { recursive: true });
  cpSync(FAULT_THREADS, threads, { recursive: true });
  proc = Bun.spawn(["bun", "run", FIXTURE], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "2000", SWEEP_MS: "50", REFLEX_MS: "100" },
    stdout: "pipe",
    stderr: "ignore",
  });
  const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader();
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
  token = readFileSync(join(dir, "api.token"), "utf8");
}

afterEach(async () => {
  if (proc) {
    proc.kill("SIGKILL");
    proc = null;
  }
  port = 0;
});

const client = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, body: (await res.json()) as any };
};

const fileFor = (name: string) => ({
  agentix: 1,
  name,
  directions: "Test deployment.",
  explore: { every: "1s" },
  connections: {
    venue: { trade: "fault-dex", mode: "spot", assets: ["x:ok-ok", "x:USDC"] },
  },
  tree: {
    id: "t_root",
    type: "line",
    title: "top",
    children: [
      { id: "t_buy", type: "order", title: "buy", via: "venue", bound: "once", fields: { side: "buy", type: "market", qty: { cel: "5" } }, ask: { deadline: "1h", catch: "up" } },
      { id: "t_stop", type: "order", title: "stop", via: "venue", bound: "once", fields: { side: "sell", type: "stop_loss", qty: { cel: "5" }, trigger_price: { cel: "0.01" } }, ask: { deadline: "1h", catch: "up" } },
    ],
  },
});

async function deploy(name: string) {
  const sector = (await client("POST", "/sectors", { command_id: cmd(), name: "Desk", mode: "paper" })).body;
  const orb = (await client("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", network: "fault-net", extensions: ["fault-dex"] })).body;
  await until(async () => (await client("GET", `/orbs/${orb.id}`)).body.state === "connected", "connected");
  const template = (await client("POST", "/templates", { command_id: cmd(), name: "T", blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "false" }] })).body;
  const file = JSON.stringify(fileFor(name));
  const d = await client("POST", "/deployments", {
    command_id: cmd(),
    version_id: template.version_id,
    orb_id: orb.id,
    trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "5", asset: "paper:eth", decimals: 0 } } },
    interval: "1s",
    file,
  });
  expect(d.status).toBeLessThan(300);
  return { sector, orb, file };
}

describe("the studio's host round trip", () => {
  test("the list shows the file with its instruments, ordered current sector first", async () => {
    await boot();
    const { sector } = await deploy("studio-file");
    const list = (await client("GET", `/templates?sector_id=${sector.id}`)).body as any[];
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe("studio-file");
    expect(list[0].file).toEqual(fileFor("studio-file"));
    expect(list[0].sectors).toEqual([sector.id]);
    expect(list[0].instruments[0].tick_size).toBe("0.000001");
  }, 60_000);

  test("check answers refusals with block numbers, and passes as-is", async () => {
    await boot();
    const ok = await client("POST", "/templates/check", { file: JSON.stringify(fileFor("x")) });
    expect(ok.body.passed).toBe(true);
  }, 60_000);
  test("a duplicate title refuses with the block's number", async () => {
    await boot();
    const r = await client("POST", "/templates/check", { file: JSON.stringify((() => { const f = fileFor("x"); (f.tree.children[1] as any).title = "buy"; return f; })()) });
    expect(r.body.passed).toBe(false);
    expect(r.body.refusals[0].block).toBe("1.2");
    expect(r.body.refusals[0].code).toBe("tree.duplicate_title");
  }, 60_000);
  test("a malformed file refuses, never 500s", async () => {
    await boot();
    const r = await client("POST", "/templates/check", { file: "{nope" });
    expect(r.body.passed).toBe(false);
    expect(r.body.refusals.length).toBeGreaterThan(0);
  }, 60_000);

  test("the snap modifier the helper writes passes check()", async () => {
    await boot();
    await deploy("studio-file");
    const { snapPriceFormula, withSnapModifier, tradeConnectionsOf } = await import("../../src/components/studio/fns");
    // The helper's output is a legal modifier: the editor checks its draft against the same route.
    const list = (await client("GET", "/templates")).body as any[];
    const file = list[0].file;
    expect(tradeConnectionsOf(file)[0].hasSnap).toBe(false);
    const tick = list[0].instruments[0].tick_size as string;
    const snapped = withSnapModifier(JSON.stringify(file), "venue", snapPriceFormula(tick));
    const answer = (await client("POST", "/templates/check", { file: snapped })).body;
    expect(answer.passed).toBe(true);
    expect(tradeConnectionsOf(JSON.parse(snapped))[0].hasSnap).toBe(true);
  }, 60_000);
});
