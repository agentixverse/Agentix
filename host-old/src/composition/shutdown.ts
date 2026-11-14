// How a host's process shuts down, in one place. The app's entry (main.ts) and the test fixture both call it,
// so the two can't drift: a stop that fails exits 1, the grace timer bounds a slow one, and every exit kills
// the workers still running.

export type Stoppable = { stop(reason: string): Promise<void>; killWorkers(): void };

export function wireShutdown(host: Stoppable, drainMs: number): void {
  let firstSignalAt = 0;
  const onSignal = (signal: string) => {
    if (firstSignalAt) {
      // A terminal's Ctrl-C reaches us twice under `bun run`: once from the terminal and once
      // forwarded by bun. Only a later one is a person asking to leave now.
      if (Date.now() - firstSignalAt > 1000) process.exit(130);
      return;
    }
    firstSignalAt = Date.now();
    // Past this the next boot treats us as a crash and recovers, so nothing is lost by leaving.
    setTimeout(() => {
      console.error("shutdown took too long; leaving");
      process.exit(1);
    }, drainMs + 5_000).unref();
    host.stop(signal).then(
      () => process.exit(0),
      (error) => {
        console.error(error);
        process.exit(1);
      }
    );
  };
  process.on("SIGINT", () => onSignal("SIGINT"));
  process.on("SIGTERM", () => onSignal("SIGTERM"));
  // Every way out ends here, the grace timer's included: no worker outlives the host.
  process.on("exit", () => host.killWorkers());
}
