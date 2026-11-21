// Build plan 9.2e M1: the templates list and the check route, on a real host.
// GET /templates returns deployments' strategy files, grouped by file hash, the current sector's
// files first; POST /templates/check runs the composer's check(file, surface) and answers its refusals.
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { canonicalHash } from "@agentix/kernel";
import { socketFolderPath } from "../src/sandbox/sandboxes";
import { sandboxPids, stopHost } from "./fixtures/stop";

const FIXTURE = join(import.meta.dir, "fixtures/host.ts");
const FIXTURES = join(import.meta.dir, "fixtures");
const QTY = { amount: "5", asset: "paper:eth", decimals: 0 };
const procs: ReturnType<typeof Bun.spawn>[] = [];
const dirs: string[] = [];
let n = 0;
const cmd = () => `cmd-tpl-${Date.now()}-${n++}`;

afterEach(async () => {
  const failures: string[] = [];
  for (const p of procs.splice(0)) {
    try {
      if (!(await stopHost(p))) failures.push(`host ${p.pid} did not stop on SIGTERM`);
    } catch (error) {
      failures.push(`host ${p.pid}: ${String(error)}`);
    }
  }
  for (const dir of dirs.splice(0)) {
    try {
      const pids = sandboxPids(dir);
      if (pids.length) failures.push(`sandbox processes survived in ${dir}: ${pids.join(", ")}`);
      for (const pid of pids) {
        try { process.kill(pid, "SIGKILL"); } catch (error: any) { if (error.code !== "ESRCH") throw error; }
      }
    } catch (error) {
      failures.push(`sandbox cleanup for ${dir}: ${String(error)}`);
    }
    const socket = socketFolderPath(dir);
    try {
      if (existsSync(socket)) {
        failures.push(`socket folder survived in ${dir}: ${socket}`);
        rmSync(socket, { recursive: true, force: true });
      }
    } catch (error) {
      failures.push(`could not remove ${socket}: ${String(error)}`);
    }
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      failures.push(`could not remove ${dir}: ${String(error)}`);
    }
  }
  if (failures.length) throw new Error(failures.join("\n"));
}, 90_000);

async function until(check: () => Promise<boolean>, what: string, ms = 15_000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await check()) return;
    await Bun.sleep(25);
  }
  throw new Error(`never: ${what}`);
}

async function boot(dir: string, threads: string) {
  const proc = Bun.spawn(["bun", "run", FIXTURE], { env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "2000", SWEEP_MS: "50", REFLEX_MS: "100" }, stdout: "pipe", stderr: "ignore" });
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

async function world() {
  const dir = mkdtempSync(join(tmpdir(), "agentix-tpl-"));
  dirs.push(dir);
  const threads = mkdtempSync(join(tmpdir(), "agentix-tplt-"));
  dirs.push(threads);
  cpSync(join(import.meta.dir, "../../threads"), threads, { recursive: true });
  cpSync(join(FIXTURES, "fault-threads"), threads, { recursive: true });
  const h = await boot(dir, threads);
  const makeSector = async (name: string) => {
    const sector = (await h.call("POST", "/sectors", { command_id: cmd(), name, mode: "paper" })).body;
    const orb = (await h.call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", network: "fault-net", extensions: ["fault-dex"] })).body;
    await until(async () => (await h.call("GET", `/orbs/${orb.id}`)).body.state === "connected", "connected");
    return { sector, orb };
  };
  const template = async () => {
    return (await h.call("POST", "/templates", { command_id: cmd(), name: "T", blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "false" }] })).body;
  };
  const deployWithFile = async (t: any, file: object, orbId: number) => {
    const d = await h.call("POST", "/deployments", {
      command_id: cmd(),
      version_id: t.version_id,
      orb_id: orbId,
      trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } },
      interval: "1s",
      file: JSON.stringify(file),
    });
    expect(d.status).toBeLessThan(300);
    expect(d.body.id).toBeNumber();
    return d.body.id as number;
  };
  return { h, makeSector, template, deployWithFile };
}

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

describe("GET /templates", () => {
  test("lists a deployment's file, grouped by its hash", async () => {
    const { h, makeSector, template, deployWithFile } = await world();
    expect((await h.call("GET", "/templates")).body).toEqual([]);

    const { sector, orb } = await makeSector("Desk");
    const file = fileFor("first-file");
    await deployWithFile(await template(), file, orb.id);

    const list = (await h.call("GET", "/templates")).body as any[];
    expect(list).toHaveLength(1);
    expect(list[0].name).toBe("first-file");
    expect(list[0].hash).toBe(canonicalHash(JSON.parse(JSON.stringify(file))));
    expect(list[0].file).toEqual(file);
    expect(list[0].sectors).toEqual([sector.id]);
    expect(list[0].instruments).toEqual([
      { via: "venue", tick_size: "0.000001", lot_step: "0.000000000000000001", min_qty: "0.000000000000000001" },
    ]);
  }, 60_000);

  test("list entries carry the template_id the chat/copy routes address", async () => {
    const { h, makeSector, template, deployWithFile } = await world();
    const { orb } = await makeSector("Desk");
    const t = await template();
    await deployWithFile(t, fileFor("identified-file"), orb.id);
    const list = (await h.call("GET", "/templates")).body as any[];
    expect(list).toHaveLength(1);
    expect(list[0].template_id).toBe(t.id);
  }, 60_000);

  test("the current sector's files come first", async () => {
    const { h, makeSector, template, deployWithFile } = await world();
    const s1 = await makeSector("One");
    const f1 = fileFor("alpha");
    await deployWithFile(await template(), f1, s1.orb.id);
    const s2 = await makeSector("Two");
    const f2 = fileFor("beta");
    await deployWithFile(await template(), f2, s2.orb.id);

    const names = async (sectorId?: number) => (((await h.call("GET", `/templates${sectorId === undefined ? "" : `?sector_id=${sectorId}`}`)).body) as any[]).map((e) => e.name);
    expect(await names(s1.sector.id)).toEqual(["alpha", "beta"]);
    expect(await names(s2.sector.id)).toEqual(["beta", "alpha"]);
    expect(await names()).toEqual(["alpha", "beta"]);
  }, 60_000);

  test("the same file deployed in two sectors is one entry listing both", async () => {
    const { h, makeSector, template, deployWithFile } = await world();
    const s1 = await makeSector("One");
    const f = fileFor("same");
    await deployWithFile(await template(), f, s1.orb.id);
    const s2 = await makeSector("Two");
    await deployWithFile(await template(), f, s2.orb.id);
    const list = (await h.call("GET", "/templates")).body as any[];
    expect(list).toHaveLength(1);
    expect(list[0].sectors).toEqual([s1.sector.id, s2.sector.id]);
  }, 60_000);
  test("two templates sharing (orb, assets, mode) each keep their own via (the cache must not carry via)", async () => {
    const { h, makeSector, template, deployWithFile } = await world();
    const { orb } = await makeSector("Desk");
    await deployWithFile(await template(), fileFor("first-file"), orb.id);
    const other = fileFor("second-file") as any;
    other.connections = { venue2: { trade: "fault-dex", mode: "spot", assets: ["x:ok-ok", "x:USDC"] } };
    for (const child of other.tree.children) child.via = "venue2";
    await deployWithFile(await template(), other, orb.id);

    const list = (await h.call("GET", "/templates")).body as any[];
    expect(list).toHaveLength(2);
    const byName = new Map(list.map((e) => [e.name, e]));
    expect(byName.get("first-file").instruments).toEqual([
      { via: "venue", tick_size: "0.000001", lot_step: "0.000000000000000001", min_qty: "0.000000000000000001" },
    ]);
    expect(byName.get("second-file").instruments).toEqual([
      { via: "venue2", tick_size: "0.000001", lot_step: "0.000000000000000001", min_qty: "0.000000000000000001" },
    ]);
  }, 60_000);
});

describe("POST /templates/check", () => {
  test("answers the check's answer for a file that passes", async () => {
    const { h } = await world();
    const ok = await h.call("POST", "/templates/check", { file: JSON.stringify(fileFor("ok-file")) });
    expect(ok.status).toBe(200);
    expect(ok.body.passed).toBe(true);
  }, 60_000);

  test("answers the refusals, with block numbers, for a file that does not pass", async () => {
    const { h } = await world();
    const file = fileFor("dup");
    (file.tree.children[1] as any).title = "buy";
    const r = await h.call("POST", "/templates/check", { file: JSON.stringify(file) });
    expect(r.status).toBe(200);
    expect(r.body.passed).toBe(false);
    expect(r.body.refusals).toEqual([
      expect.objectContaining({ block: "1.2", code: "tree.duplicate_title" }),
    ]);
  }, 60_000);

  test("a malformed file is a refusal, not a 500", async () => {
    const { h } = await world();
    const r = await h.call("POST", "/templates/check", { file: "{not json" });
    expect(r.status).toBe(200);
    expect(r.body.passed).toBe(false);
    expect(r.body.refusals.length).toBeGreaterThan(0);
  }, 60_000);
});
