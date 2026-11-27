#!/usr/bin/env bun
/**
 * Standalone dev demo seeder (`bun run seed:demo`).
 *
 * Talks strictly to a running Agentix host's public HTTP API (never touches SQLite directly):
 *   1. Trusts bundled threads (`paper-net`, `paper-dex`, `indicators`, `binance-testnet`)
 *   2. Sets `paper-dex` as the price source
 *   3. Creates a "Paper Trading" sector + "Paper Desk" orb (10,000 USDC + 1,000 USD)
 *   4. Loads `templates/sol-pullback.json`, creates a template, deploys it, and approves it
 *
 * Idempotent: safe to re-run against an already-seeded host.
 */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const REPO_ROOT = resolve(import.meta.dir, "..");
const HOST_URL = (process.env.AGENTIX_HOST_URL ?? "http://127.0.0.1:4848").replace(/\/+$/, "");
const DATA_DIR = process.env.AGENTIX_DATA_DIR ? resolve(process.env.AGENTIX_DATA_DIR) : resolve(REPO_ROOT, ".data");
const TEMPLATE_PATH = resolve(REPO_ROOT, "templates/sol-pullback.json");
const BUNDLED_THREADS = ["paper-net", "paper-dex", "indicators", "binance-testnet"] as const;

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

  // 3. Set price source to paper-dex if installed
  const refreshedThreads = await api<{ name: string; state: string }[]>(token, "GET", "/threads");
  const installedNames = new Set(refreshedThreads.filter((t) => t.state === "installed").map((t) => t.name));
  if (installedNames.has("paper-dex")) {
    await api(token, "PUT", "/price_source", { thread: "paper-dex" });
    console.log("Price source: paper-dex");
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

  // 5. Create "Paper Desk" orb (POST /orbs automatically runs onOrbCreated + initializes starting balances)
  const extensions = ["paper-dex"].filter((n) => installedNames.has(n));
  const orb = await api<{ id: number; name: string; state: string }>(token, "POST", "/orbs", {
    command_id: "demo:orb:paper-main",
    sector_id: sector.id,
    name: "Paper Desk",
    network: "paper-net",
    ...(extensions.length ? { extensions } : {}),
    starting: [
      { asset: "paper:usdc", amount: "10000000000", decimals: 6 },
      { asset: "fiat:usd", amount: "100000000000", decimals: 8 },
    ],
  });
  console.log(`Orb created: #${orb.id} (${orb.name}, state=${orb.state})`);

  // 6. Load strategy JSON from templates/sol-pullback.json and deploy via real API
  const file = readFileSync(TEMPLATE_PATH, "utf8");
  const template = await api<{ id: number; version_id: number; name: string }>(token, "POST", "/templates", {
    command_id: "demo:template:sol-pullback",
    name: "SOL Pullback Starter",
    file,
  });
  console.log(`Template created: #${template.id} (version #${template.version_id})`);

  const deployment = await api<{ id: number; values_hash: string; state: string }>(token, "POST", "/deployments", {
    command_id: "demo:deployment:sol-pullback",
    version_id: template.version_id,
    orb_id: orb.id,
    interval: "1m",
    values: { max_hold_ms: 1_800_000 },
  });
  await api(token, "POST", `/deployments/${deployment.id}/approve`, {
    values_hash: deployment.values_hash,
  });
  console.log(`Deployment #${deployment.id} approved and live.`);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
