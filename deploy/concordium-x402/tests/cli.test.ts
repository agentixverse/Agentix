import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import * as ed25519 from "@noble/ed25519";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { exportAuditDossier } from "../src/audit-export";
import {
  hexToBytes,
  type McpClient,
  runRegistration,
  signEthereumPersonal,
  signSolanaEd25519,
} from "../src/register";

const OWNER = "4EudPR463TiE2yBBJNLFsLHrrhCRB58K4nWjv9Vf6LyphDzYyf";
const BADGE = "JyP9TtQC3HCNrTYR3sc2T";

describe("CIS-8 / CIS-8004 Registration CLI & EU AI Act Art. 12 Audit Exporter (M2)", () => {
  test("signEthereumPersonal produces 65-byte uncompressed pubkey and 65-byte r||s||v (v=27|28)", () => {
    const privHex = "11".repeat(32);
    const canonical = new TextEncoder().encode("CIS-8/v1/canonical:test-evm");
    const { publicKeyUncompressedHex, signatureHex } = signEthereumPersonal(canonical, privHex);

    expect(publicKeyUncompressedHex.startsWith("04")).toBe(true);
    expect(publicKeyUncompressedHex.length).toBe(130); // 65 bytes
    expect(signatureHex.length).toBe(130); // 65 bytes
    const v = Number.parseInt(signatureHex.slice(128, 130), 16);
    expect([27, 28]).toContain(v);
  });

  test("signSolanaEd25519 produces valid Ed25519 signature over CIS-8 canonical bytes", async () => {
    const privHex = "22".repeat(32);
    const canonical = new TextEncoder().encode("CIS-8/v1/canonical:test-sol");
    const { publicKeyHex, signatureHex } = await signSolanaEd25519(canonical, privHex);

    expect(publicKeyHex.length).toBe(64); // 32 bytes
    expect(signatureHex.length).toBe(128); // 64 bytes
    const ok = await ed25519.verifyAsync(
      hexToBytes(signatureHex),
      canonical,
      hexToBytes(publicKeyHex),
    );
    expect(ok).toBe(true);
  });

  test("runRegistration dry-run constructs CIS-8 EVM + Solana binds, CIS-8004 mint, and writes agent-card.json", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "agx-reg-test-"));
    try {
      const outCardPath = join(tmp, "agent-card.json");
      const calledTools: string[] = [];

      const mockMcp: McpClient = {
        async callTool(name) {
          calledTools.push(name);
          if (name === "build_cis8_canonical_bytes") {
            return {
              bytes_hex: Buffer.from("CIS-8/v1/canonical:mock").toString("hex"),
            };
          }
          if (name === "build_cis8_register") {
            return {
              contract_address: { index: 12801, subindex: 0 },
              receive_name: "CIS-8.registerExternalKey",
              parameter_hex: "08000000",
              suggested_energy: 30000,
            };
          }
          if (name === "build_agent_card") {
            return {
              agent_card_json: JSON.stringify({ name: "Agentix Trading Agent", version: "1.0.0" }),
              metadata_hash_hex: "aa".repeat(32),
              token_address: null,
            };
          }
          if (name === "build_register") {
            return {
              contract_address: { index: 12802, subindex: 0 },
              receive_name: "CIS-8004.register",
              parameter_hex: "01000000",
              suggested_energy: 30000,
            };
          }
          return {};
        },
      };

      const res = await runRegistration({
        ownerAddress: OWNER,
        agentUri: "https://agentixverse.tech/.well-known/agent-card.json",
        evmPrivateKeyHex: "11".repeat(32),
        solanaPrivateKeyHex: "22".repeat(32),
        outCardPath,
        dryRun: true,
        mcp: mockMcp,
      });

      expect(res.dryRun).toBe(true);
      expect(res.transactions.map((t) => t.step)).toEqual([
        "cis8_bind_evm",
        "cis8_bind_solana",
        "cis8004_register",
      ]);
      expect(calledTools).toContain("build_cis8_canonical_bytes");
      expect(calledTools).toContain("build_cis8_register");
      expect(calledTools).toContain("build_agent_card");
      expect(calledTools).toContain("build_register");

      const written = JSON.parse(readFileSync(outCardPath, "utf8")) as { name: string };
      expect(written.name).toBe("Agentix Trading Agent");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("exportAuditDossier reads SQLite fixture read-only, leaks ZERO secrets, and produces deterministic SHA-256", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "agx-audit-test-"));
    const dbPath = join(tmp, "agentix.db");
    const outPath = join(tmp, "dossier.json");

    try {
      const db = new Database(dbPath, { create: true });
      db.exec(`
        CREATE TABLE sectors(id INT, name TEXT, mode TEXT, state TEXT, created_at INT, policy TEXT);
        CREATE TABLE orbs(id INT, sector_id INT, network TEXT, name TEXT, state TEXT, created_at INT, policy TEXT, instance_id INT);
        CREATE TABLE orb_addresses(id TEXT, sector_id INT, orb_id INT, chain_type TEXT, provider_connection_id TEXT, address TEXT, account_type TEXT, created_at INT, released_at INT);
        CREATE TABLE address_networks(address_id TEXT, network TEXT, gas_reserve TEXT, added_by TEXT, added_at INT);
        CREATE TABLE deployments(id INT, sector_id INT, version_id INT, trade TEXT, interval TEXT, state TEXT, sources TEXT, fitted TEXT, file TEXT, surface_hash TEXT, created_at INT, explore TEXT, approved_hash TEXT);
        CREATE TABLE deployment_bindings(deployment_id INT, handle TEXT, instance_id INT, stopped_at INT);
        CREATE TABLE thread_registry(name TEXT, version TEXT, state TEXT, manifest TEXT);
        CREATE TABLE missions(id INT, sector_id INT, deployment_id INT, version_id INT, started_by TEXT, state TEXT, created_at INT, approval_hash TEXT);
        CREATE TABLE actions(id TEXT, sector_id INT, orb_id INT, mission_id INT, thread_id INT, kind TEXT, target_id TEXT, trade TEXT, usd REAL, trade_id TEXT, state TEXT, started_by TEXT, reason TEXT, created_at INT, decided_price REAL);
        CREATE TABLE wallet_sends(id TEXT, action_id TEXT, seq INT, address_id TEXT, chain TEXT, intent_hash TEXT, budget_asset TEXT, budget_amount TEXT, tx_hash TEXT, state TEXT, sponsor TEXT, created_at INT, updated_at INT);
        CREATE TABLE journal(id INT, sector_id INT, seq INT, type TEXT, at INT, visible_at INT, by_kind TEXT, by_id TEXT, cause TEXT, content TEXT, mission_id INT, deployment_id INT);
        CREATE TABLE instance_secrets(instance_id INT, name TEXT, value BLOB, size INT, updated_at INT);
        CREATE TABLE system_secrets(scope TEXT, owner_id TEXT, name TEXT, value BLOB, set_at INT);

        INSERT INTO sectors VALUES (1, 'Alpha Live', 'live', 'active', 1700000000, '{"max_usd":100}');
        INSERT INTO orbs VALUES (1, 1, 'uniswap', 'Base Orb', 'connected', 1700000001, '{}', 10);
        INSERT INTO orb_addresses VALUES ('addr-1', 1, 1, 'eip155', 'conn-1', '0x1234567890abcdef1234567890abcdef12345678', 'eoa', 1700000002, NULL);
        INSERT INTO address_networks VALUES ('addr-1', 'eip155:8453', '0.01', 'user', 1700000002);
        INSERT INTO journal VALUES (1, 1, 1, 'mission.started', 1700000010, 1700000010, 'composer', '1', 'signal', '{"bias":"long"}', 1, 1);
        INSERT INTO instance_secrets VALUES (10, 'concordium_private_key', X'deadbeef', 4, 1700000005);
        INSERT INTO system_secrets VALUES ('sys:treasury', 'conn-1', 'private_key', X'cafebabe', 1700000005);
      `);
      db.close();

      const mockFetch = async () =>
        Response.json({
          badge_valid: true,
          token_id: 7,
          agent_uri: "https://agentixverse.tech/.well-known/agent-card.json",
          on_chain: { owner_account: OWNER },
          issues: [],
        });

      const fixedTime = "2026-12-09T15:00:00.000Z";
      const d1 = await exportAuditDossier({
        dbPath,
        badge: BADGE,
        outPath,
        generatedAt: fixedTime,
        fetchImpl: mockFetch,
      });
      const d2 = await exportAuditDossier({
        dbPath,
        badge: BADGE,
        generatedAt: fixedTime,
        fetchImpl: mockFetch,
      });

      // Deterministic SHA-256
      expect(d1.dossier_sha256.length).toBe(64);
      expect(d1.dossier_sha256).toBe(d2.dossier_sha256);

      // Evidence populated
      expect(d1.evidence.badge_verification.valid).toBe(true);
      expect(d1.evidence.sectors).toHaveLength(1);
      expect(d1.evidence.orb_addresses).toHaveLength(1);
      expect(d1.evidence.journal).toHaveLength(1);
      expect(d1.evidence.configured_secret_names).toEqual([
        { instance_id: 10, name: "concordium_private_key" },
      ]);

      // ZERO secret values leaked anywhere in serialized output
      const rawOut = readFileSync(outPath, "utf8");
      expect(rawOut).not.toContain("deadbeef");
      expect(rawOut).not.toContain("cafebabe");
      expect(rawOut).not.toContain("sys:treasury");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
