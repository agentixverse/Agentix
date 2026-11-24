// Tiered LPT parallel & CI-sharded test runner for host-old (testing rule 4).
// Usage:
//   bun tests/run.ts [--tier=unit|integration|e2e|all] [--jobs=3] [--max-load=8] [--shard=1/4] [--update-timings]
import { Glob } from "bun";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { join } from "node:path";

export type LoadAwarePoolOpts<T> = {
  concurrency: number;
  maxLoad?: number;
  pollMs?: number;
  maxWaitMs?: number;
  loadAvg?: () => number;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  log?: (msg: string) => void;
  runOne: (file: string) => Promise<T>;
};

/**
 * Runs `files` with at most `concurrency` active at once, starting a new file only while the 1-min
 * system load is strictly below `maxLoad` (default 8). Logs each wait with elapsed time and load,
 * and caps total wait per launch at `maxWaitMs` so persistently high load never hangs the runner.
 */
export async function runLoadAwarePool<T>(files: string[], opts: LoadAwarePoolOpts<T>): Promise<T[]> {
  const concurrency = Math.max(1, opts.concurrency);
  const maxLoad = opts.maxLoad ?? 8;
  const pollMs = opts.pollMs ?? 2_000;
  const maxWaitMs = opts.maxWaitMs ?? 120_000;
  const readLoad = opts.loadAvg ?? (() => loadavg()[0] ?? 0);
  const sleep = opts.sleep ?? ((ms: number) => Bun.sleep(ms));
  const log = opts.log ?? ((m: string) => console.log(m));

  const queue = [...files];
  const active = new Set<Promise<void>>();
  const results: T[] = [];
  let waitedMs = 0;

  while (queue.length > 0 || active.size > 0) {
    if (queue.length > 0 && active.size < concurrency) {
      const load = readLoad();
      if (load < maxLoad || (active.size === 0 && waitedMs >= maxWaitMs)) {
        const f = queue.shift()!;
        if (load >= maxLoad) {
          log(`[e2e:wait-cap] waited ${(waitedMs / 1000).toFixed(1)}s, load=${load.toFixed(2)} >= ${maxLoad} (active=0), starting ${f}`);
        }
        waitedMs = 0;
        let p!: Promise<void>;
        p = opts.runOne(f)
          .then((r) => { results.push(r); })
          .finally(() => { active.delete(p); });
        active.add(p);
        continue;
      }
      const step = Math.min(pollMs, maxWaitMs - waitedMs);
      log(`[e2e:wait] load=${load.toFixed(2)} >= ${maxLoad} (active=${active.size}, waited=${(waitedMs / 1000).toFixed(1)}s), waiting ${(step / 1000).toFixed(1)}s`);
      await sleep(step);
      waitedMs += step;
      continue;
    }
    await Promise.race(active);
  }
  return results;
}

if (import.meta.main) {
const ROOT = join(import.meta.dir, "..");
const TIMINGS_PATH = join(import.meta.dir, "timings.json");

const args = new Map<string, string>();
for (const a of process.argv.slice(2)) {
  const m = /^--([^=]+)(?:=(.*))?$/.exec(a);
  if (m) args.set(m[1]!, m[2] ?? "true");
}

const tier = args.get("tier") ?? "all";
const jobs = Math.max(1, Number(args.get("jobs") ?? "3"));
const maxLoad = Number(args.get("max-load") ?? "8");
const timeoutMs = Math.max(10_000, Number(args.get("timeout") ?? "300") * 1000);
const updateTimings = args.has("update-timings");
const shardArg = args.get("shard");
let shardIndex = 1;
let shardTotal = 1;
if (shardArg) {
  const m = /^(\d+)\/(\d+)$/.exec(shardArg);
  if (!m) throw new Error(`invalid --shard=${shardArg}, expected k/n`);
  shardIndex = Number(m[1]);
  shardTotal = Number(m[2]);
}

const timingsData = existsSync(TIMINGS_PATH)
  ? (JSON.parse(readFileSync(TIMINGS_PATH, "utf8")) as { version: number; files: Record<string, number> })
  : { version: 1, files: {} };

const scan = (pattern: string) => [...new Glob(pattern).scanSync(ROOT)].sort();

const unitFiles = tier === "all" || tier === "unit" ? scan("tests/unit/**/*.test.ts") : [];
const integrationFiles = tier === "all" || tier === "integration" ? scan("tests/integration/**/*.test.ts") : [];
const e2eFiles = tier === "all" || tier === "e2e" ? [...scan("tests/e2e/**/*.test.ts"), ...scan("tests/*.test.ts")] : [];

function shardLpt(files: string[]): string[] {
  if (shardTotal <= 1) return files;
  const sorted = [...files].sort((a, b) => (timingsData.files[b] ?? 5000) - (timingsData.files[a] ?? 5000));
  const buckets: { files: string[]; load: number }[] = Array.from({ length: shardTotal }, () => ({ files: [], load: 0 }));
  for (const f of sorted) {
    buckets.sort((a, b) => a.load - b.load);
    buckets[0]!.files.push(f);
    buckets[0]!.load += timingsData.files[f] ?? 5000;
  }
  return buckets[shardIndex - 1]?.files ?? [];
}

async function runOne(file: string): Promise<{ file: string; ok: boolean; ms: number; summary: string; failLines: string[] }> {
  const t0 = Date.now();
  const proc = spawn("bun", ["test", file], { cwd: ROOT, detached: true, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let err = "";
  proc.stdout?.on("data", (c) => { out += String(c); });
  proc.stderr?.on("data", (c) => { err += String(c); });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    // Kill the entire detached process group so no workerd or host child is orphaned.
    if (proc.pid) {
      try { process.kill(-proc.pid, "SIGKILL"); } catch {}
    }
    try { proc.kill("SIGKILL"); } catch {}
  }, timeoutMs);
  const code = await new Promise<number>((resolve) => {
    proc.on("close", (c) => resolve(c ?? 1));
    proc.on("error", () => resolve(1));
  });
  clearTimeout(timer);
  const ms = Date.now() - t0;
  const combined = `${out}\n${err}`;
  const tail = combined.split("\n").slice(-40);
  const summary = timedOut
    ? `TIMEOUT after ${(timeoutMs / 1000).toFixed(0)}s`
    : tail.filter((l) => /^ *\d+ (pass|fail)/.test(l)).map((l) => l.trim()).join("  ") || `exit ${code}`;
  const failLines = code === 0 && !timedOut ? [] : combined.split("\n").filter((l) => /\(fail\)|error:/.test(l)).slice(0, 10);
  return { file, ok: code === 0 && !timedOut, ms, summary, failLines };
}

async function runPool(files: string[], concurrency: number) {
  const queue = [...files].sort((a, b) => (timingsData.files[b] ?? 5000) - (timingsData.files[a] ?? 5000));
  const results: Awaited<ReturnType<typeof runOne>>[] = [];
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (queue.length) {
      const f = queue.shift()!;
      const r = await runOne(f);
      results.push(r);
      console.log(`${r.ok ? "PASS" : "FAIL"} ${r.file} (${(r.ms / 1000).toFixed(1)}s) — ${r.summary}`);
      for (const fl of r.failLines) console.log(`  ${fl}`);
    }
  });
  await Promise.all(workers);
  return results;
}

const startedAt = Date.now();
let failed = 0;

if (unitFiles.length && shardIndex === 1) {
  const t0 = Date.now();
  const proc = Bun.spawn(["bun", "test", ...unitFiles], { cwd: ROOT, stdout: "inherit", stderr: "inherit" });
  const code = await proc.exited;
  console.log(`[tier:unit] ${unitFiles.length} files in ${((Date.now() - t0) / 1000).toFixed(1)}s (exit ${code})`);
  if (code !== 0) failed++;
}

const intResults = await runPool(shardLpt(integrationFiles), Math.min(jobs + 1, 4));
const sortedE2e = shardLpt(e2eFiles).sort((a, b) => (timingsData.files[b] ?? 5000) - (timingsData.files[a] ?? 5000));
const e2eResults = await runLoadAwarePool(sortedE2e, {
  concurrency: jobs,
  maxLoad,
  pollMs: 2_000,
  maxWaitMs: 120_000,
  runOne: async (f) => {
    const r = await runOne(f);
    console.log(`${r.ok ? "PASS" : "FAIL"} ${r.file} (${(r.ms / 1000).toFixed(1)}s) — ${r.summary}`);
    for (const fl of r.failLines) console.log(`  ${fl}`);
    return r;
  },
});

for (const r of [...intResults, ...e2eResults]) {
  if (!r.ok) failed++;
  if (updateTimings && r.ok) timingsData.files[r.file] = r.ms;
}

if (updateTimings && failed === 0) {
  writeFileSync(TIMINGS_PATH, JSON.stringify(timingsData, null, 2) + "\n");
}

console.log(`DONE in ${((Date.now() - startedAt) / 1000).toFixed(1)}s (${failed} failed)`);
process.exit(failed > 0 ? 1 : 0);
}
