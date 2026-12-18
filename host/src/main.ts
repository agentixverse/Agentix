import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHost } from "./composition";
import { serveHost } from "./api/server";
import { loadConfig } from "./infrastructure/config";

function loadOrCreateApiToken(dataDir: string, override?: string): string {
  mkdirSync(dataDir, { recursive: true });
  const tokenPath = join(dataDir, "api.token");
  if (override) {
    writeFileSync(tokenPath, `${override}\n`, { mode: 0o600 });
    try { chmodSync(tokenPath, 0o600); } catch {}
    return override;
  }
  if (existsSync(tokenPath)) {
    const existing = readFileSync(tokenPath, "utf8").trim();
    if (existing.length >= 16) return existing;
  }
  const fresh = randomBytes(32).toString("hex");
  writeFileSync(tokenPath, `${fresh}\n`, { mode: 0o600 });
  try { chmodSync(tokenPath, 0o600); } catch {}
  return fresh;
}

const config = loadConfig(process.env);
const apiToken = config.requireToken || config.apiToken ? loadOrCreateApiToken(config.dataDir, config.apiToken) : undefined;
const host = createHost(config);

await host.start();

const server = serveHost({
  host,
  hostname: config.hostname,
  port: config.port,
  appDistDir: config.appDistDir,
  ...(apiToken ? { apiToken } : {}),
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
