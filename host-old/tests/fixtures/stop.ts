// How a test stops a host it started, and finds what the host left behind. The tests that run real hosts
// share this, so a leftover is judged the same way in each.

/** The workerd processes running from a data folder's sandboxes: only this test's own, by their folder. */
export function sandboxPids(dir: string): number[] {
  const ps = Bun.spawnSync(["ps", "-axo", "pid=,command="]);
  if (ps.exitCode !== 0) throw new Error("could not inspect test sandbox processes");
  return ps.stdout.toString().split("\n").filter((line) => line.includes(`workerd serve ${dir}/sandboxes/`)).map((line) => Number(line.trim().split(/\s+/)[0]));
}

/**
 * Stops a host the way the app does: SIGTERM, then its exit. A graceful stop waits for the host's drain (up to
 * two drain windows, 10 s each by default) and for its sandboxes (2 s each): 25 s is past that, so a host that
 * misses it really did not stop, and is killed. Resolves false then.
 */
export async function stopHost(p: ReturnType<typeof Bun.spawn>): Promise<boolean> {
  if (p.exitCode !== null || p.signalCode !== null) return true;
  p.kill("SIGTERM");
  const exited = await Promise.race([p.exited.then(() => true), Bun.sleep(25_000).then(() => false)]);
  if (!exited) {
    p.kill("SIGKILL");
    await p.exited;
  }
  return exited;
}
