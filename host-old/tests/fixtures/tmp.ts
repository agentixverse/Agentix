// Tests make real hosts with real databases, and a year's report is hundreds of megabytes. Every
// folder a run makes goes in one folder, removed when the run ends, or they fill the disk.
//
// The run's folder is in /tmp, short enough that each host's socket folder goes inside it (socketFolderPath:
// inside the tmp folder when that is under 30 characters). Each host's workerd names its data folder, which is
// inside the run's folder too. So everything a run leaves is findable by the run's folder: its workers are
// killed, its socket folders reported, and the folder removed.
import { afterAll } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Kills every workerd whose command line names `folder`, returning its pid and command. */
function killWorkers(folder: string): { pid: number; command: string }[] {
  const listed = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
  const workers = listed.split("\n").filter((line) => line.includes(`workerd serve ${folder}/`)).map((line) => {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line)!;
    const command = match[2]!;
    // The host passes only a config path. Never print arbitrary extra arguments, which may contain secrets.
    const suffix = command.slice(command.indexOf(`workerd serve ${folder}/`) + `workerd serve `.length);
    return { pid: Number(match[1]), command: suffix.endsWith("/config.capnp") && !/\s/.test(suffix) ? command : "[command redacted: unexpected arguments]" };
  });
  for (const { pid } of workers) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (error: any) {
      if (error.code !== "ESRCH") throw error;
    }
  }
  return workers;
}

// A run that was stopped never reaches afterAll: its folder, named for its process, goes when the next run
// starts and finds that process gone. Folders from before this layout were in the tmp folder; both are looked at.
const roots = [...new Set(["/tmp", tmpdir()])];
for (const root of roots) {
  for (const name of readdirSync(root)) {
    const pid = /^agx-run-(\d+)-/.exec(name)?.[1];
    if (!pid || Number(pid) === process.pid) continue;
    try {
      process.kill(Number(pid), 0);
    } catch (error: any) {
      if (error.code !== "ESRCH") continue; // alive, and not ours to touch
      killWorkers(join(root, name));
      rmSync(join(root, name), { recursive: true, force: true });
    }
  }
}
const run = mkdtempSync(join("/tmp", `agx-run-${process.pid}-`));
process.env.TMPDIR = run;

// A preload's afterAll runs once, after every file. `process.on("exit")` doesn't fire under bun test.
// Anything a host left behind fails the run, naming it, after the folder is gone.
afterAll(() => {
  const workers = killWorkers(run);
  // A socket folder that outlived its host: named `agx-` and twelve hex digits, as socketFolderPath makes them.
  const sockets = readdirSync(run).filter((name) => /^agx-[0-9a-f]{12}$/.test(name));
  // Test data directories normally sit directly under the run folder. Hash their paths as socketFolderPath does;
  // do not read their contents, which can hold secrets. A missing or nested directory remains unattributed.
  const candidates = readdirSync(run, { withFileTypes: true }).filter((entry) => entry.isDirectory() && !/^agx-[0-9a-f]{12}$/.test(entry.name)).map((entry) => join(run, entry.name));
  const socketDetails = sockets.map((name) => {
    const matches = candidates.filter((dir) => `agx-${createHash("sha256").update(dir).digest("hex").slice(0, 12)}` === name);
    return `${name}: ${matches.length ? matches.join(", ") : "data directory not found among run's direct children"}`;
  });
  rmSync(run, { recursive: true, force: true }); // gigabytes, by the end of a full run
  const problems: string[] = [];
  if (workers.length) problems.push(`workerd outlived its test and was killed:\n${workers.map(({ pid, command }) => `pid ${pid}: ${command}`).join("\n")}`);
  if (sockets.length) problems.push(`socket folders outlived their host:\n${socketDetails.join("\n")}`);
  if (problems.length) throw new Error(problems.join("\n"));
}, 300_000);
