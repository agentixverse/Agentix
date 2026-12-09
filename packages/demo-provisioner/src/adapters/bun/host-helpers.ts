import { chmodSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { isRecord, randomHex } from "../../core/crypto";

export interface LocalRuntimeState {
  port: number;
  dataDir: string;
  masterKeyPath: string;
}

export function encodeLocalRuntimeState(state: LocalRuntimeState): string {
  return JSON.stringify(state);
}

export function parseLocalRuntimeState(raw: string): LocalRuntimeState | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!isRecord(parsed)) return null;
    if (
      typeof parsed.port !== "number" ||
      typeof parsed.dataDir !== "string" ||
      typeof parsed.masterKeyPath !== "string"
    ) {
      return null;
    }
    return {
      port: parsed.port,
      dataDir: parsed.dataDir,
      masterKeyPath: parsed.masterKeyPath,
    };
  } catch {
    return null;
  }
}

/**
 * Load an existing master key from disk if present and non-empty, or generate
 * a new 32-byte hex key (mode 0600). Never overwrites an existing key so
 * encrypted wallets and venue keys survive restarts.
 */
export function ensureMasterKey(masterKeyPath: string): string {
  if (existsSync(masterKeyPath)) {
    const existing = readFileSync(masterKeyPath, "utf8").trim();
    if (existing.length > 0) return existing;
  }
  const masterKey = randomHex(32);
  writeFileSync(masterKeyPath, masterKey, { mode: 0o600 });
  try {
    chmodSync(masterKeyPath, 0o600);
  } catch {
    // Ignore on filesystems that don't support chmod.
  }
  return masterKey;
}

/**
 * Probe `http://127.0.0.1:<port>/health` to confirm a host process is live and open.
 */
export async function isHostReady(port: number): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/health`, {
      signal: AbortSignal.timeout(1000),
    });
    if (!res.ok) return false;
    const body: unknown = await res.json().catch(() => null);
    if (!isRecord(body)) return true;
    return body.state === "open";
  } catch {
    return false;
  }
}

const SAFE_BASE_ENV_KEYS = new Set([
  "PATH",
  "HOME",
  "USER",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "LC_ALL",
  "SSL_CERT_FILE",
  "NODE_EXTRA_CA_CERTS",
]);

const OPERATOR_FORWARD_KEYS = new Set([
  "AGENTIX_MODEL",
  "AGENTIX_MODEL_URL",
  "AGENTIX_MODEL_KEY",
  "OPENAI_API_KEY",
  "AGENTIX_DEMO_MAX_TRADES",
]);

/**
 * Build a sanitized environment for spawned `host-old` processes.
 * Forwards safe OS vars, explicitly allowed operator vars, and `AGENTIX_THREAD_*`.
 * Never leaks `PROVISIONER_*` secrets.
 */
export function buildHostEnv(
  sourceEnv: Record<string, string | undefined>,
  overrides: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, val] of Object.entries(sourceEnv)) {
    if (val === undefined) continue;
    if (key.startsWith("PROVISIONER_")) continue;
    if (
      SAFE_BASE_ENV_KEYS.has(key) ||
      OPERATOR_FORWARD_KEYS.has(key) ||
      key.startsWith("AGENTIX_THREAD_")
    ) {
      out[key] = val;
    }
  }
  return { ...out, ...overrides };
}
