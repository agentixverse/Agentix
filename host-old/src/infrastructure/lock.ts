import { readFileSync, rmSync, writeFileSync } from "node:fs";

export class HostAlreadyRunning extends Error {}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** One host per data folder: two would both recover, and both would send. */
export function acquireLock(path: string): () => void {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(path, String(process.pid), { flag: "wx" });
      return () => rmSync(path, { force: true });
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const holder = Number(readFileSync(path, "utf8"));
    if (holder && alive(holder)) {
      throw new HostAlreadyRunning(`another host (pid ${holder}) is using this data folder`);
    }
    rmSync(path, { force: true }); // left behind by a crash
  }
  throw new HostAlreadyRunning(`could not take the lock at ${path}`);
}
