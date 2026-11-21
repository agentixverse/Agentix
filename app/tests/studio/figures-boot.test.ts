// The dashboard's six figures against a booted host (9.2e M3):
// GET /sectors/:id/figures carries six figures, each with a source; the
// inflation figure carries the configured rate (decision 36). A figure the
// books cannot work out (no decided missions yet) says why instead.
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const FIXTURE = join(import.meta.dir, "../../../host-old/tests/fixtures/host.ts");
const THREADS = join(import.meta.dir, "../../../threads");
const FAULT = join(import.meta.dir, "../../../host-old/tests/fixtures/fault-threads");

const hosts: ReturnType<typeof Bun.spawn>[] = [];
afterAll(async () => {
  for (const h of hosts.splice(0)) {
    h.kill("SIGTERM");
    await h.exited;
  }
});

let n = 0;
const cmd = () => `cmd-m3-${Date.now()}-${n++}`;

let port = 0;
let token = "";
async function world() {
  const dir = mkdtempSync(join(tmpdir(), "agentix-92e-m3-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-92e-m3-rt-"));
  cpSync(THREADS, threads, { recursive: true });
  cpSync(FAULT, threads, { recursive: true });
  const proc = Bun.spawn(["bun", "run", FIXTURE], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "2000", SWEEP_MS: "50", REFLEX_MS: "100" },
    stdout: "pipe",
    stderr: "ignore",
  });
  hosts.push(proc);
  port = 0;
  token = "";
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

async function client(method: string, path: string, body?: unknown) {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  return { status: res.status, body: (await res.json()) as any };
}

async function until(pred: () => Promise<boolean>, what: string, millis = 30_000) {
  const deadline = Date.now() + millis;
  while (Date.now() < deadline) {
    if (await pred()) return;
    await Bun.sleep(200);
  }
  throw new Error(`timed out waiting for ${what}`);
}

describe("six figures", () => {
  test("six figures with sources; the inflation figure carries the configured rate", async () => {
    await world();
    const sector = (await client("POST", "/sectors", { command_id: cmd(), name: "Desk", mode: "paper" })).body;
    await client("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", network: "fault-net", extensions: ["fault-dex"] });

    const figs = (await client("GET", `/sectors/${sector.id}/figures`)).body as any;
    expect(Object.keys(figs).sort()).toEqual(["against_inflation", "at_risk", "deepest_loss", "deployed", "results_per_coin", "win_rate"]);
    expect(figs.against_inflation.annual_pct).toBe(3.0);
    expect(figs.against_inflation.source).toContain("3.0% annual");
    expect(figs.win_rate.why).toContain("no decided missions");
    expect(figs.deployed.view?.usd?.asset).toBe("fiat:usd");
    expect(figs.results_per_coin.why).toContain("no per-asset result");
    expect(figs.at_risk.why).toContain("no resting-stop prices");
    expect(figs.deepest_loss.why).toContain("no value history");
  }, 120_000);
});
