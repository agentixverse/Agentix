import { createHost, StoppedDuringBoot } from "./composition/host";
import { loadConfig } from "./infrastructure/config";

// The only file with side effects, and the only signal handler in the host.
const config = loadConfig(process.env);
const host = createHost(config);

let firstSignalAt = 0;
function onSignal(signal: string) {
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
  }, config.drainMs + 5_000).unref();
  host.stop(signal).then(
    () => process.exit(0),
    (error) => {
      console.error(error);
      process.exit(1);
    }
  );
}
process.on("SIGINT", () => onSignal("SIGINT"));
process.on("SIGTERM", () => onSignal("SIGTERM"));

try {
  await host.start();
} catch (error) {
  if (!(error instanceof StoppedDuringBoot)) {
    console.error(`boot failed: ${(error as Error).message}`);
    process.exit(1);
  }
}
