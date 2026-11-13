// Tests make real hosts with real databases, and a year's report is hundreds of megabytes. Every
// folder a run makes goes in one folder, removed when the run ends, or they fill the disk.
import { afterAll } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const base = tmpdir();
// A run that was stopped never reaches afterAll: its folder, named for its process, goes when the next run
// starts and finds that process gone. Under --parallel each worker is a process of its own.
for (const name of readdirSync(base)) {
  const pid = /^agx-run-(\d+)-/.exec(name)?.[1];
  if (!pid || Number(pid) === process.pid) continue;
  try {
    process.kill(Number(pid), 0);
  } catch {
    rmSync(join(base, name), { recursive: true, force: true });
  }
}
const run = mkdtempSync(join(base, `agx-run-${process.pid}-`));
process.env.TMPDIR = run;
// A preload's afterAll runs once, after every file. `process.on("exit")` doesn't fire under bun test.
afterAll(() => rmSync(run, { recursive: true, force: true }), 300_000); // gigabytes, by the end of a full run
