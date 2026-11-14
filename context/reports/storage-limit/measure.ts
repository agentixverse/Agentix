// One storage write through the real `agentix:storage` binding, then one read back, for one size. Each size runs in
// its own process (run.sh), so one run's memory cannot show up in another's numbers.
//
//   HOST_ROOT=<a host-old tree> RUNS_DIR=<scratch folder> bun measure.ts <MiB> [exact bytes]
//
// The tree is host-old itself (the shipped cap) or a scratch copy whose only change is MAX_STORAGE, as the report
// says. The value is one JSON object, {"pad":"xxx..."}, sized so its UTF-8 bytes are exactly the size asked for: the
// body on the wire is that size too, since the binding JSON-encodes the object and sends nothing else.
//
//   worker_ms  the thread's own clock around env.storage.write or read: workerd, the binding, the link and the host
//   call_ms    the host's clock around the whole sandbox call that did it
//   host_rss_peak_mb, workerd_rss_peak_mb  peak resident memory of this process and of the workerd, sampled every 20 ms
//
// Prints one JSON line. Stops its own workerd and removes its own folders.
import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const HOST = process.env.HOST_ROOT ?? "";
if (!HOST) throw new Error("HOST_ROOT names the host-old tree to measure");
const mib = Number(process.argv[2]);
const bytes = process.argv[3] !== undefined ? Number(process.argv[3]) : Math.round(mib * 1024 * 1024);
if (!Number.isInteger(bytes) || bytes < 16) throw new Error(`no size in bytes from: ${process.argv.slice(2).join(" ")}`);
const CALL_TIMEOUT_MS = 600_000;
const SAMPLE_MS = 20;
const mb = (n: number) => Math.round((n / 1024 / 1024) * 10) / 10;
const ms = (n: number) => Math.round(n * 10) / 10;
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

const { openDatabase, migrate } = await import(`${HOST}/src/infrastructure/database.ts`);
const { createSandboxes, socketFolderPath } = await import(`${HOST}/src/sandbox/sandboxes.ts`);
const { discoverReleases, installedRelease } = await import(`${HOST}/src/threads/releases.ts`);
const { createOrb } = await import(`${HOST}/src/tradespace/orbs.ts`);
const { createSector } = await import(`${HOST}/src/tradespace/sectors.ts`);
const { createRooms } = await import(`${HOST}/src/infrastructure/rooms.ts`);
const { createTools } = await import(`${HOST}/src/infrastructure/tools.ts`);
const { createGates } = await import(`${HOST}/src/infrastructure/gate.ts`);
const { declaredRooms, declaredTool, deliverTool } = await import(`${HOST}/src/infrastructure/declared.ts`);

// The thread: two tools, which use the real binding (BINDINGS.storage, through env.storage) and nothing else.
const THREAD = `import { thread } from "agentix:thread";
export default thread({
  tools: {
    write_bytes: async ({ bytes }, env) => {
      const current = await env.storage.read();
      const t0 = Date.now();
      try {
        const wrote = await env.storage.write({ pad: "x".repeat(bytes - 10) }, current.version);
        return { wrote, worker_ms: Date.now() - t0 };
      } catch (error) {
        return { error: error.message, worker_ms: Date.now() - t0 };
      }
    },
    read_bytes: async ({ bytes }, env) => {
      const t0 = Date.now();
      const r = await env.storage.read();
      return { worker_ms: Date.now() - t0, intact: r.data.pad?.length === bytes - 10, version: r.version };
    },
  },
});
`;

// The same three threads the sandbox test's world writes, so the orb is made the way the tests make it.
function writeThread(threads: string, name: string, manifest: Record<string, unknown>) {
  mkdirSync(join(threads, name, "logic"), { recursive: true });
  writeFileSync(join(threads, name, "logic/worker.js"), THREAD);
  writeFileSync(
    join(threads, name, "agx.json"),
    JSON.stringify({ name, version: "1.0.0", author: "test", hosts: [], permissions: [], account: "A measurement thread.", capabilities: { simulated: true, ...("network" in manifest ? { statement: {} } : {}) }, listens: [], ...manifest })
  );
}

const logs: Record<string, unknown>[] = [];
const report: Record<string, unknown> = { host_root: HOST, mib, bytes };
const root = mkdtempSync(join(process.env.RUNS_DIR ?? tmpdir(), `storage-${mib}-`));
const dataDir = join(root, "data");
const threads = join(root, "threads");
mkdirSync(dataDir);
writeThread(threads, "probe-net", { network: { id: "paper", custody: "thread" }, permissions: ["storage::isolated"] });
writeThread(threads, "bare-net", { requires: { network: "paper@^1" } });
writeThread(threads, "probe-ext", { requires: { network: "paper@^1" }, permissions: ["storage::isolated"] });
const db = openDatabase(join(dataDir, "agentix.db"));
let sandboxes: any = null;
let hostTimer: ReturnType<typeof setInterval> | undefined;
let sampler: ReturnType<typeof Bun.spawn> | null = null;
let pid = 0;

async function measure(): Promise<Record<string, unknown>> {
  migrate(db);
  const log = (event: string, detail: Record<string, unknown> = {}) => void logs.push({ event, ...detail });
  discoverReleases(db, threads, dataDir, log);
  // The router and `call`, as the host wires them (build plan 6.2a and 6.2b), exactly as the sandbox test's world does.
  const rooms = createRooms({ declared: () => declaredRooms(db), log, onWanted: (thread: string) => sandboxes.roomsChanged(thread) });
  const gates = createGates({ onPaper: () => false, log });
  const tools = createTools({ tool: (name: string, orb: number) => declaredTool(db, name, orb), deliver: (t: any, orb: number, input: unknown, deadline: number) => deliverTool(db, sandboxes, t, orb, input, deadline), gates, log });
  sandboxes = createSandboxes({ dataDir, db: () => db, log, gates, kit: { rooms, tools: () => tools, declared: () => declaredRooms(db) } });
  const { sector } = createSector(db, { command_id: "sector-cmd-1", name: "S", mode: "paper" });
  const orbId: number = createOrb(db, { command_id: "orb-cmd-a", sector_id: sector.id, name: "a", network: "probe-net", extensions: ["probe-ext"] }).orb.id;
  const scope = { thread: "probe-net", orb_id: orbId, sector_id: sector.id, release_hash: installedRelease(db, "probe-net")!.hash };

  const hostBase = process.memoryUsage.rss();
  let hostPeak = hostBase;
  hostTimer = setInterval(() => {
    hostPeak = Math.max(hostPeak, process.memoryUsage.rss());
  }, SAMPLE_MS);
  await sandboxes.get(scope);
  pid = sandboxes.list().find((s: any) => s.thread === "probe-net" && s.orb_id === orbId).pid;
  sampler = Bun.spawn(["sh", "-c", `while :; do ps -o rss= -p ${pid} || break; sleep 0.02; done`], { stdout: "pipe", stderr: "ignore" });

  const timed = async (tool: string, input: Record<string, unknown>): Promise<Record<string, any>> => {
    const t0 = performance.now();
    try {
      const out = (await sandboxes.call(scope, tool, input, CALL_TIMEOUT_MS)) as Record<string, any>;
      return { ...out, call_ms: performance.now() - t0 };
    } catch (error) {
      return { call_error: (error as Error).message, call_ms: performance.now() - t0 };
    }
  };
  const write = await timed("write_bytes", { bytes });
  const read = await timed("read_bytes", { bytes });

  clearInterval(hostTimer);
  hostTimer = undefined;
  const hostPeakMb = mb(Math.max(hostPeak, process.memoryUsage.rss()));
  sampler.kill();
  const rss = (await new Response(sampler.stdout as ReadableStream).text()).split("\n").map((line) => Number(line.trim())).filter((n) => n > 0);

  const dbFile = join(dataDir, "agentix.db");
  const stored = db.query("SELECT length(data) AS chars, version FROM thread_storage WHERE thread = ? AND orb_id = ?").get("probe-net", orbId) as { chars: number; version: number } | null;
  return {
    write: write.call_error ? { call_error: write.call_error, call_ms: ms(write.call_ms) } : { wrote: write.wrote ?? null, error: write.error ?? null, worker_ms: write.worker_ms ?? null, call_ms: ms(write.call_ms) },
    read: read.call_error ? { call_error: read.call_error, call_ms: ms(read.call_ms) } : { intact: read.intact ?? null, error: read.error ?? null, worker_ms: read.worker_ms ?? null, call_ms: ms(read.call_ms) },
    stored_chars: stored?.chars ?? null,
    stored_version: stored?.version ?? null,
    host_rss_base_mb: mb(hostBase),
    host_rss_peak_mb: hostPeakMb,
    workerd_rss_peak_mb: rss.length ? mb(Math.max(...rss) * 1024) : null,
    workerd_samples: rss.length,
    db_file_mb: mb(statSync(dbFile).size),
    wal_file_mb: existsSync(`${dbFile}-wal`) ? mb(statSync(`${dbFile}-wal`).size) : 0,
  };
}

try {
  Object.assign(report, await measure());
} catch (error) {
  report.script_error = (error as Error).message;
} finally {
  clearInterval(hostTimer);
  sampler?.kill();
  if (sandboxes) await sandboxes.stopAll().catch((error: Error) => void (report.stop_error = error.message));
  db.close();
  report.cleanup = { workerd_gone: pid ? !alive(pid) : true, socket_folder_gone: !existsSync(socketFolderPath(dataDir)) };
  report.sandbox_stderr_tail = logs.filter((l) => l.event === "sandbox-stderr").slice(-3).map((l) => String(l.text ?? "").slice(0, 300));
  rmSync(root, { recursive: true, force: true });
}
console.log(JSON.stringify(report));
process.exit(0);
