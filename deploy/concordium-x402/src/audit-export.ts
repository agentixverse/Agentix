import { Database } from "bun:sqlite";
import { sha256 } from "@noble/hashes/sha2";
import { writeFileSync } from "node:fs";
import { createBadgeGate, type BadgeCheckResult, type FetchLike } from "./badge-gate";

export interface AuditExportOptions {
  dbPath: string;
  badge: string;
  outPath?: string;
  generatedAt?: string;
  fetchImpl?: FetchLike;
}

export interface AuditDossierEvidence {
  schema_version: "eu-ai-act-art12-v1";
  generated_at: string;
  badge: string;
  badge_verification: BadgeCheckResult;
  sectors: Record<string, unknown>[];
  orbs: Record<string, unknown>[];
  orb_addresses: Record<string, unknown>[];
  address_networks: Record<string, unknown>[];
  deployments: Record<string, unknown>[];
  deployment_bindings: Record<string, unknown>[];
  thread_registry: Record<string, unknown>[];
  missions: Record<string, unknown>[];
  actions: Record<string, unknown>[];
  wallet_sends: Record<string, unknown>[];
  journal: Record<string, unknown>[];
  configured_secret_names: Array<{ instance_id: number; name: string }>;
}

export interface AuditDossier {
  dossier_sha256: string;
  evidence: AuditDossierEvidence;
}

function tableExists(db: Database, name: string): boolean {
  const row = db
    .query<{ name: string }, { $name: string }>(
      `SELECT name FROM sqlite_master WHERE type = 'table' AND name = $name`,
    )
    .get({ $name: name });
  return row !== null;
}

function readTableRows(db: Database, sql: string, tableName: string): Record<string, unknown>[] {
  if (!tableExists(db, tableName)) return [];
  return db.query<Record<string, unknown>, []>(sql).all();
}

/**
 * Deterministic JSON serialization (sorted object keys) for reproducible SHA-256 digests.
 */
function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value).sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(",")}}`;
}

export async function exportAuditDossier(opts: AuditExportOptions): Promise<AuditDossier> {
  const gate = createBadgeGate({ fetchImpl: opts.fetchImpl });
  const badgeVerification = await gate.checkBadge(opts.badge);

  const db = new Database(opts.dbPath, { readonly: true });
  try {
    const sectors = readTableRows(
      db,
      `SELECT id, name, mode, state, created_at, policy FROM sectors ORDER BY id ASC`,
      "sectors",
    );
    const orbs = readTableRows(
      db,
      `SELECT id, sector_id, network, name, state, created_at, policy, instance_id FROM orbs ORDER BY id ASC`,
      "orbs",
    );
    const orb_addresses = readTableRows(
      db,
      `SELECT id, sector_id, orb_id, chain_type, provider_connection_id, address, account_type, created_at, released_at FROM orb_addresses ORDER BY created_at ASC`,
      "orb_addresses",
    );
    const address_networks = readTableRows(
      db,
      `SELECT address_id, network, gas_reserve, added_by, added_at FROM address_networks ORDER BY added_at ASC`,
      "address_networks",
    );
    const deployments = readTableRows(
      db,
      `SELECT id, sector_id, version_id, trade, interval, state, sources, fitted, file, surface_hash, created_at, explore, approved_hash FROM deployments ORDER BY id ASC`,
      "deployments",
    );
    const deployment_bindings = readTableRows(
      db,
      `SELECT deployment_id, handle, instance_id, stopped_at FROM deployment_bindings ORDER BY deployment_id ASC, handle ASC`,
      "deployment_bindings",
    );
    const thread_registry = readTableRows(
      db,
      `SELECT name, version, state, manifest FROM thread_registry ORDER BY name ASC, version ASC`,
      "thread_registry",
    );
    const missions = readTableRows(
      db,
      `SELECT id, sector_id, deployment_id, version_id, started_by, state, created_at, approval_hash FROM missions ORDER BY id ASC`,
      "missions",
    );
    const actions = readTableRows(
      db,
      `SELECT id, sector_id, orb_id, mission_id, thread_id, kind, target_id, trade, usd, trade_id, state, started_by, reason, created_at, decided_price FROM actions ORDER BY created_at ASC, id ASC`,
      "actions",
    );
    const wallet_sends = readTableRows(
      db,
      `SELECT id, action_id, seq, address_id, chain, intent_hash, budget_asset, budget_amount, tx_hash, state, sponsor, created_at, updated_at FROM wallet_sends ORDER BY created_at ASC, id ASC`,
      "wallet_sends",
    );
    const journal = readTableRows(
      db,
      `SELECT id, sector_id, seq, type, at, visible_at, by_kind, by_id, cause, content, mission_id, deployment_id FROM journal ORDER BY sector_id ASC, seq ASC`,
      "journal",
    );

    // Explicitly NEVER select `value` BLOBs from `instance_secrets` or `system_secrets`!
    const configured_secret_names = tableExists(db, "instance_secrets")
      ? db
          .query<{ instance_id: number; name: string }, []>(
            `SELECT instance_id, name FROM instance_secrets ORDER BY instance_id ASC, name ASC`,
          )
          .all()
      : [];

    const evidence: AuditDossierEvidence = {
      schema_version: "eu-ai-act-art12-v1",
      generated_at: opts.generatedAt ?? new Date().toISOString(),
      badge: opts.badge,
      badge_verification: badgeVerification,
      sectors,
      orbs,
      orb_addresses,
      address_networks,
      deployments,
      deployment_bindings,
      thread_registry,
      missions,
      actions,
      wallet_sends,
      journal,
      configured_secret_names,
    };

    const digestBytes = sha256(new TextEncoder().encode(canonicalJson(evidence)));
    const dossier_sha256 = Buffer.from(digestBytes).toString("hex");
    const dossier: AuditDossier = { dossier_sha256, evidence };

    if (opts.outPath) {
      writeFileSync(opts.outPath, JSON.stringify(dossier, null, 2), "utf8");
    }
    return dossier;
  } finally {
    db.close();
  }
}

function parseCliArgs(argv: string[]): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith("--")) {
      out[key] = next;
      i++;
    } else {
      out[key] = true;
    }
  }
  return out;
}

if (import.meta.main) {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(
      "Usage: bun run dist/audit-export.js --db <path/to/agentix.db> --badge <base58> [--out <file.json>]",
    );
    process.exit(0);
  }

  const dbPath = typeof args.db === "string" ? args.db : "";
  const badge = typeof args.badge === "string" ? args.badge : "";
  const outPath = typeof args.out === "string" ? args.out : undefined;

  if (!dbPath || !badge) {
    console.error("Missing required flags: --db <path/to/agentix.db> --badge <base58>");
    process.exit(1);
  }

  const dossier = await exportAuditDossier({ dbPath, badge, outPath });
  if (outPath) {
    console.log(
      JSON.stringify({
        ok: true,
        outPath,
        dossier_sha256: dossier.dossier_sha256,
        badge_valid: dossier.evidence.badge_verification.valid,
        journal_entries: dossier.evidence.journal.length,
      }),
    );
  } else {
    console.log(JSON.stringify(dossier, null, 2));
  }
}
