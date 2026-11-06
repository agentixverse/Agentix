// Tests make real hosts with real databases, and a year's report is hundreds of megabytes. Every
// folder a run makes goes in one folder, removed when the run ends, or they fill the disk.
import { afterAll } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const run = mkdtempSync(join(tmpdir(), "agx-run-"));
process.env.TMPDIR = run;
// A preload's afterAll runs once, after every file. `process.on("exit")` doesn't fire under bun test.
afterAll(() => rmSync(run, { recursive: true, force: true }), 300_000); // gigabytes, by the end of a full run
