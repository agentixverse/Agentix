import { createHost } from "./composition";
import { serveHost } from "./api/server";
import { loadConfig } from "./infrastructure/config";

const config = loadConfig(process.env);
const host = createHost(config);

await host.start();

const server = serveHost({
  host,
  hostname: config.hostname,
  port: config.port,
  appDistDir: config.appDistDir,
});

console.log(`\n  Agentix ready at http://${config.hostname}:${server.port}\n`);

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`\n[agentix] shutting down (${signal})...`);
  try {
    server.stop(true);
  } catch {}
  await host.stop(signal);
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
