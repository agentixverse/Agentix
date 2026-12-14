import { closeSync, openSync, readFileSync, unlinkSync, writeSync } from "node:fs";

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export function acquireLock(path: string): () => void {
  const claim = () => {
    const fd = openSync(path, "wx", 0o600);
    writeSync(fd, `${process.pid}\n`);
    closeSync(fd);
  };
  try {
    claim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const holder = Number(readFileSync(path, "utf8").trim());
    if (Number.isInteger(holder) && holder > 0 && pidAlive(holder)) {
      throw new Error(`another Agentix host (pid ${holder}) is already running against ${path}`);
    }
    try { unlinkSync(path); } catch {}
    claim();
  }
  return () => {
    try { unlinkSync(path); } catch {}
  };
}
