// The live builder checks, saves, and lists v2 strategy files through the host.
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
  agentix: 2,
  name,
  directions: "Test strategy.",
  explore: "once",
  uses: { main: { orb: "paper-net" } },
  tree: { id: "t_root", kind: "wait", title: "ready", if: "true" },
});

describe("the live builder's host round trip", () => {
  test("checks and saves a v2 strategy, then returns the same file in the templates list", async () => {
    await boot();
    const file = fileFor("studio-file");
    const checked = await client("POST", "/templates/check", { file: JSON.stringify(file) });
    expect(checked.status).toBe(200);
    expect(checked.body.passed).toBe(true);

    const saved = await client("POST", "/templates", { command_id: cmd(), name: file.name, file: JSON.stringify(file) });
    expect(saved.status).toBe(201);
    expect(saved.body.version_id).toBeGreaterThan(0);
    const list = await client("GET", "/templates");
    expect(list.status).toBe(200);
    expect(list.body).toEqual([expect.objectContaining({ name: file.name, file, template_id: saved.body.id })]);
  }, 60_000);

  test("a malformed strategy is refused with diagnostics", async () => {
    await boot();
    const checked = await client("POST", "/templates/check", { file: "{nope" });
    expect(checked.status).toBe(200);
    expect(checked.body.passed).toBe(false);
    expect(checked.body.refusals.length).toBeGreaterThan(0);
  }, 60_000);
});
