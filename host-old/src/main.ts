import { createHost, StoppedDuringBoot } from "./composition/host";
import { wireShutdown } from "./composition/shutdown";
import { loadConfig } from "./infrastructure/config";

// The only file with side effects. Its shutdown is shared with the test fixture (composition/shutdown.ts).
const config = loadConfig(process.env);
const host = createHost(config);
wireShutdown(host, config.drainMs);

try {
  await host.start();
} catch (error) {
  if (!(error instanceof StoppedDuringBoot)) {
    console.error(`boot failed: ${(error as Error).message}`);
    process.exit(1);
  }
}
