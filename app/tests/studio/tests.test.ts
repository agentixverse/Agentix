// The studio's test-runner and journal reads (9.2e M2), against a booted
// host — the reflex suite's setup, mirrored: the probe/exit template pair,
// a run to a report, and the sector journal rows the editor draws a block's
// tick from (sidePaneData turns them into the pane's last trace lines).
import { afterAll, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { sidePaneData } from "@/components/studio/side-pane";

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
const cmd = () => `cmd-m2-${Date.now()}-${n++}`;

let port = 0;
let token = "";
async function world() {
  const dir = mkdtempSync(join(tmpdir(), "agentix-92e-m2-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-92e-m2-rt-"));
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

describe("test runs", () => {
  test("boot: a test runs to a report and the journal rows read", async () => {
    await world();
    const sector = (await client("POST", "/sectors", { command_id: cmd(), name: "Desk", mode: "paper" })).body;
    const orb = (await client("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", network: "fault-net", extensions: ["fault-dex"] })).body;
    await until(async () => (await client("GET", `/orbs/${orb.id}`)).body.state === "connected", "connected");

    const t = (
      await client("POST", "/templates", {
        command_id: cmd(),
        name: "T",
        blocks: [
          { kind: "probe", name: "probe", code: "close(0) > close(1) && close(0) > 105" },
          { kind: "auto_exit", name: "exit", code: "true" },
        ],
      })
    ).body;
    expect(t.version_id).toBeGreaterThan(0);

    const T0 = Date.UTC(2026, 5, 1);
    const created = (
      await client("POST", "/tests", {
        command_id: cmd(),
        version_id: t.version_id,
        thread: "fault-dex",
        trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "100000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } },
        interval: "1s",
        from: T0,
        to: T0 + 120_000,
      })
    ).body;
    expect(created.state).toBe("queued");

    let view = created;
    await until(async () => ["done", "failed"].includes((view = (await client("GET", `/tests/${view.id}`)).body).state), "the test", 60_000);
    expect(view.state).toBe("done");
    const report = view.report as any;
    expect(report).not.toBeNull();
    expect(typeof report.report_hash).toBe("string");
    expect(report.signals.length).toBeGreaterThan(0);
    expect(report.fills.length).toBeGreaterThan(1);
    expect(report.fidelity_gaps.length).toBeGreaterThan(0);
    expect(Object.keys(report.cost_sources)).toContain("fee_bps");

    const journal = (await client("GET", `/sectors/${sector.id}/journal`)).body as any[];
    expect(Array.isArray(journal)).toBe(true);
    expect(journal.length).toBeGreaterThan(0);
    for (const row of journal) {
      expect(typeof row.seq).toBe("number");
      expect(typeof row.at).toBe("number");
      expect(typeof row.type).toBe("string");
    }
    // No block.* entries here (these blocks run in a stack, not a mission):
    // a block's last trace lines read empty, never invented.
    const data = sidePaneData({ id: "t_probe" }, "1.1", [], journal);
    expect(data.trace).toEqual([]);
  }, 120_000);

  test("a version that does not exist is refused, never a bare 500", async () => {
    await world();
    const T0 = Date.UTC(2026, 5, 1);
    const res = await client("POST", "/tests", {
      command_id: cmd(),
      version_id: 99999999,
      thread: "fault-dex",
      trade: { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: { amount: "100000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } },
      interval: "1s",
      from: T0,
      to: T0 + 10_000,
    });
    expect(res.status).toBe(404);
    expect(String(res.body.error ?? res.body.detail ?? res.body.reason ?? ""))
      .toMatch(/99999999|no template/);
  }, 60_000);
});
