#!/usr/bin/env bun
/**
 * Standalone dev demo seeder (`bun run seed:demo`).
 *
 * Talks strictly to a running Agentix host's public HTTP API (never touches SQLite directly):
 *   1. Trusts bundled threads (`paper-net`, `indicators`, `binance-testnet`)
 *   2. Sets `paper-net` as the price source
 *   3. Creates a "Paper Trading" sector with its threads installed, and an empty "True Markets Desk" sector
 *   4. Loads `templates/sol-pullback.json` (on True Markets) as a template. Creates no orb and no deployment.
 *
 * Idempotent: safe to re-run against an already-seeded host.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const HOST_URL = (process.env.AGENTIX_HOST_URL ?? "http://127.0.0.1:4848").replace(/\/+$/, "");
const DATA_DIR = process.env.AGENTIX_DATA_DIR ? resolve(process.env.AGENTIX_DATA_DIR) : resolve(REPO_ROOT, ".data");
const TEMPLATE_PATH = resolve(REPO_ROOT, "templates/sol-pullback.json");
const BUNDLED_THREADS = ["paper-net", "indicators", "binance-testnet"] as const;

function readToken(): string {
  if (process.env.AGENTIX_API_TOKEN) return process.env.AGENTIX_API_TOKEN.trim();
  const tokenPath = resolve(DATA_DIR, "api.token");
  if (!existsSync(tokenPath)) {
    throw new Error(`No API token found at ${tokenPath}. Start the host first (\`bun run dev:host\`) or set AGENTIX_API_TOKEN.`);
  }
  return readFileSync(tokenPath, "utf8").trim();
}

async function api<T = unknown>(
  token: string,
  method: "GET" | "POST" | "PUT" | "PATCH",
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${HOST_URL}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) {
    throw new Error(`${method} ${path} failed (${res.status}): ${data?.error ?? text}`);
  }
  return data as T;
}

async function main() {
  // 1. Verify host is reachable & ready
  let readyRes: Response;
  try {
    readyRes = await fetch(`${HOST_URL}/ready`);
  } catch {
    console.error(`Host is not reachable at ${HOST_URL}. Start it first with \`bun run dev:host\`.`);
    process.exit(1);
  }
  const ready = (await readyRes.json()) as { ready?: boolean };
  if (!ready?.ready) {
    console.error(`Host at ${HOST_URL} is not ready yet:`, ready);
    process.exit(1);
  }

  const token = readToken();

  // 2. Trust bundled threads
  const threads = await api<{ name: string; hash: string; state: string }[]>(token, "GET", "/threads");
  let trustedCount = 0;
  for (const name of BUNDLED_THREADS) {
    const rel = threads.find((t) => t.name === name && t.state === "scanned");
    if (rel) {
      await api(token, "POST", `/threads/${rel.hash}/trust`, {});
      trustedCount++;
    }
  }
  console.log(`Threads: ${trustedCount} newly trusted`);

  // 3. Set price source to paper-net if installed
  const refreshedThreads = await api<{ name: string; state: string }[]>(token, "GET", "/threads");
  const installedNames = new Set(refreshedThreads.filter((t) => t.state === "installed").map((t) => t.name));
  if (installedNames.has("paper-net")) {
    await api(token, "PUT", "/price_source", { thread: "paper-net" });
    console.log("Price source: paper-net");
  }

  // 4. Create or reuse "Paper Trading" sector
  const existingSectors = await api<{ id: number; name: string; mode: string }[]>(token, "GET", "/sectors");
  if (existingSectors.length > 0) {
    console.log(`Host already has ${existingSectors.length} sector(s) — skipping demo seed (idempotent).`);
    return;
  }

  const sector = await api<{ id: number; name: string }>(token, "POST", "/sectors", {
    command_id: "demo:sector:paper",
    name: "Paper Trading",
    mode: "paper",
  });
  console.log(`Sector created: #${sector.id} (${sector.name})`);

  // Threads are installed per sector (docs/concepts/sector.mdx): install what this sector's orb and strategy use.
  const sectorThreads = ["paper-net", "indicators"].filter((n) => installedNames.has(n));
  for (const name of sectorThreads) {
    await api(token, "POST", `/sectors/${sector.id}/threads/${name}/install`);
  }
  console.log(`Sector threads installed: ${sectorThreads.join(", ")}`);

  // The True Markets demo sector starts empty: the demo installs truemarkets-uat on screen (context/design/demo-storyboard.md).
  const tm = await api<{ id: number; name: string }>(token, "POST", "/sectors", {
    command_id: "demo:sector:truemarkets",
    name: "True Markets Desk",
    mode: "paper",
  });
  console.log(`Sector created: #${tm.id} (${tm.name})`);

  // 5. Load the strategy (templates/sol-pullback.json, on True Markets) as a template. No orb and no deployment:
  //    the demo creates the True Markets orb and deploys on screen.
  const file = readFileSync(TEMPLATE_PATH, "utf8");
  const template = await api<{ id: number; version_id: number; name: string }>(token, "POST", "/templates", {
    command_id: "demo:template:sol-pullback",
    name: "ETH Pullback (True Markets)",
    file,
  });
  console.log(`Template created: #${template.id} (version #${template.version_id})`);

}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
