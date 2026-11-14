// Tests make real hosts with real databases, and a year's report is hundreds of megabytes. Every
// folder a run makes goes in one folder, removed when the run ends, or they fill the disk.
//
// The run's folder is in /tmp, short enough that each host's socket folder goes inside it (socketFolderPath:
// inside the tmp folder when that is under 30 characters). Each host's workerd names its data folder, which is
// inside the run's folder too. So everything a run leaves is findable by the run's folder: its workers are
// killed, its socket folders reported, and the folder removed.
import { afterAll } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** Kills every workerd whose command line names `folder`, and returns the pids it killed. */
function killWorkers(folder: string): number[] {
  const listed = execFileSync("ps", ["-axo", "pid=,command="], { encoding: "utf8" });
  const pids = listed.split("\n").filter((line) => line.includes(`workerd serve ${folder}/`)).map((line) => Number(line.trim().split(/\s+/)[0]));
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGKILL");
    } catch (error: any) {
      if (error.code !== "ESRCH") throw error;
    }
  }
  return pids;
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
  rmSync(run, { recursive: true, force: true }); // gigabytes, by the end of a full run
  const problems: string[] = [];
  if (workers.length) problems.push(`workerd outlived its test and was killed: pids ${workers.join(", ")}`);
  if (sockets.length) problems.push(`socket folders outlived their host: ${sockets.join(", ")}`);
  if (problems.length) throw new Error(problems.join("\n"));
}, 300_000);
