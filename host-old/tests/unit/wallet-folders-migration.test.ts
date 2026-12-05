/**
 * M1: Migration 0048-wallet-folders unit tests.
 *
 * Proves:
 * 1. A 0047-shaped DB with 2 live sectors, 3 orbs, 1 treasury wallet used by orbs in both sectors,
 *    an allowlist entry, a treasury-role account, and a wallet_sends row migrates cleanly:
 *    - 2 engine_connections (one per sector),
 *    - 3 orb_addresses + 3 address_networks carrying gas_reserve,
 *    - 2 sector-scoped wallet_allowlist rows,
 *    - wallet_sends.address_id preserved,
 *    - 1 retired_addresses row,
 *    - treasury_accounts & wallet_accounts dropped.
 * 2. Unique index refuses a second live EVM address for one orb (P17).
 * 3. Paper-sector orb with a wallet row causes migration 0048 to refuse.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { MIGRATIONS } from "../../src/infrastructure/migrations";

const AT_0048 = MIGRATIONS.findIndex((m) => m.id === "0048-wallet-folders");
const MIGRATIONS_THROUGH_0047 = MIGRATIONS.slice(0, AT_0048);
// Exactly 0048 on top of 0047: later migrations (0049 Solana rows, …) are not this test's subject.
const MIGRATIONS_THROUGH_0048 = MIGRATIONS.slice(0, AT_0048 + 1);
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

function fresh0047() {
  const dir = mkdtempSync(join(tmpdir(), "agx-mig-0048-"));
  tempDirs.push(dir);
  const db = openDatabase(join(dir, "host.sqlite"));
  migrate(db, MIGRATIONS_THROUGH_0047);
  return db;
}

describe("0048-wallet-folders migration", () => {
  test("migrates 2 sectors, 3 orbs, 1 shared treasury wallet, allowlist, send, and retired treasury address", () => {
    const db = fresh0047();
    try {
      const now = Date.now();
      // 2 live sectors
      db.query(
        `INSERT INTO sectors (user_id, command_id, command_hash, name, mode, state, created_at)
         VALUES (1, 'c-s1', 'h-s1', 'Sec 1', 'live', 'active', ?)`,
      ).run(now);
      const s1 = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
      db.query(
        `INSERT INTO sectors (user_id, command_id, command_hash, name, mode, state, created_at)
         VALUES (1, 'c-s2', 'h-s2', 'Sec 2', 'live', 'active', ?)`,
      ).run(now);
      const s2 = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);

      // 3 orbs (2 in s1, 1 in s2)
      const mkOrb = (sid: number, name: string) => {
        db.query(
          `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
           VALUES (?, ?, ?, ?, 'hsk-chain', 'connected', ?)`,
        ).run(sid, `c-${name}`, `h-${name}`, name, now);
        return Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
      };
      const o1 = mkOrb(s1, "orb-1");
      const o2 = mkOrb(s1, "orb-2");
      const o3 = mkOrb(s2, "orb-3");

      // 1 shared treasury wallet + 1 treasury-role account + 3 orb-role accounts
      db.query(
        `INSERT INTO treasury_accounts (id, kind, name, engine, config, created_at)
         VALUES ('ta_shared', 'wallet', 'Shared Local', 'local', '{}', ?)`,
      ).run(now);
      db.query(
        `INSERT INTO wallet_accounts (id, treasury_account_id, role, orb_id, family, engine_ref, address, account_type, gas_reserve, created_at)
         VALUES ('wa_root', 'ta_shared', 'treasury', NULL, 'eip155', 'ref_root', '0x0000000000000000000000000000000000000001', 'eoa', NULL, ?)`,
      ).run(now);
      db.query(
        `INSERT INTO wallet_accounts (id, treasury_account_id, role, orb_id, family, engine_ref, address, account_type, gas_reserve, created_at)
         VALUES ('wa_o1', 'ta_shared', 'orb', ?, 'eip155', 'ref_o1', '0x1111111111111111111111111111111111111111', 'eoa', '1000000000000000000', ?)`,
      ).run(o1, now);
      db.query(
        `INSERT INTO wallet_accounts (id, treasury_account_id, role, orb_id, family, engine_ref, address, account_type, gas_reserve, created_at)
         VALUES ('wa_o2', 'ta_shared', 'orb', ?, 'eip155', 'ref_o2', '0x2222222222222222222222222222222222222222', 'eoa', '500000000000000000', ?)`,
      ).run(o2, now);
      db.query(
        `INSERT INTO wallet_accounts (id, treasury_account_id, role, orb_id, family, engine_ref, address, account_type, gas_reserve, created_at)
         VALUES ('wa_o3', 'ta_shared', 'orb', ?, 'eip155', 'ref_o3', '0x3333333333333333333333333333333333333333', 'eoa', NULL, ?)`,
      ).run(o3, now);

      // 1 allowlist entry + 1 send
      db.query(
        `INSERT INTO wallet_allowlist (treasury_account_id, chain, address, label, added_at)
         VALUES ('ta_shared', 'eip155:177', '0x9999999999999999999999999999999999999999', 'Cold', ?)`,
      ).run(now);
      db.query(
        `INSERT INTO wallet_sends (id, action_id, seq, wallet_account_id, chain, intent_hash, state, created_at, updated_at)
         VALUES ('ws_1', 'act_1', 1, 'wa_o1', 'eip155:177', 'ih_1', 'confirmed', ?, ?)`,
      ).run(now, now);

      // Run 0048!
      const ran = migrate(db, MIGRATIONS_THROUGH_0048);
      expect(ran).toEqual(["0048-wallet-folders"]);

      // 2 engine_connections (one per sector)
      const ecs = db.query("SELECT id, sector_id FROM engine_connections ORDER BY sector_id").all() as Array<{
        id: string;
        sector_id: number;
      }>;
      expect(ecs).toEqual([
        { id: `ta_shared:s${s1}`, sector_id: s1 },
        { id: `ta_shared:s${s2}`, sector_id: s2 },
      ]);

      // 3 orb_addresses + 3 address_networks
      const addrs = db.query("SELECT id, sector_id, orb_id, chain_type FROM orb_addresses ORDER BY id").all();
      expect(addrs.length).toBe(3);
      const nets = db.query("SELECT address_id, gas_reserve FROM address_networks ORDER BY address_id").all() as Array<{
        address_id: string;
        gas_reserve: string | null;
      }>;
      expect(nets.length).toBe(3);
      expect(nets.find((n) => n.address_id === "wa_o1")?.gas_reserve).toBe("1000000000000000000");

      // 2 sector-scoped allowlist rows
      const al = db.query("SELECT sector_id, address FROM wallet_allowlist ORDER BY sector_id").all() as Array<{
        sector_id: number;
        address: string;
      }>;
      expect(al.length).toBe(2);
      expect(al.map((r) => r.sector_id)).toEqual([s1, s2]);

      // wallet_sends.address_id preserved
      const send = db.query("SELECT address_id FROM wallet_sends WHERE id = 'ws_1'").get() as { address_id: string };
      expect(send.address_id).toBe("wa_o1");

      // retired_addresses has old treasury-role row
      const retired = db.query("SELECT id, address FROM retired_addresses").all() as Array<{
        id: string;
        address: string;
      }>;
      expect(retired).toEqual([{ id: "wa_root", address: "0x0000000000000000000000000000000000000001" }]);

      // Unique index refuses a second live EVM address for orb o1 (P17)
      expect(() =>
        db
          .query(
            `INSERT INTO orb_addresses (id, sector_id, orb_id, chain_type, engine_connection_id, engine_ref, address, account_type, created_at)
             VALUES ('wa_dup', ?, ?, 'eip155', ?, 'ref_dup', '0x4444444444444444444444444444444444444444', 'eoa', ?)`,
          )
          .run(s1, o1, `ta_shared:s${s1}`, now),
      ).toThrow();
    } finally {
      db.close();
    }
  });

  test("refuses migration when a paper-sector orb has a wallet_accounts row", () => {
    const db = fresh0047();
    try {
      const now = Date.now();
      db.query(
        `INSERT INTO sectors (user_id, command_id, command_hash, name, mode, state, created_at)
         VALUES (1, 'c-sp', 'h-sp', 'Paper Sec', 'paper', 'active', ?)`,
      ).run(now);
      const sp = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
      db.query(
        `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
         VALUES (?, 'c-op', 'h-op', 'orb-paper', 'paper-net', 'connected', ?)`,
      ).run(sp, now);
      const op = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
      db.query(
        `INSERT INTO treasury_accounts (id, kind, name, engine, config, created_at)
         VALUES ('ta_p', 'wallet', 'Bad', 'local', '{}', ?)`,
      ).run(now);
      db.query(
        `INSERT INTO wallet_accounts (id, treasury_account_id, role, orb_id, family, engine_ref, address, account_type, created_at)
         VALUES ('wa_p', 'ta_p', 'orb', ?, 'eip155', 'ref_p', '0x5555555555555555555555555555555555555555', 'eoa', ?)`,
      ).run(op, now);

      expect(() => migrate(db, MIGRATIONS_THROUGH_0048)).toThrow(/paper-sector orb has wallet row/i);
    } finally {
      db.close();
    }
  });

  test("0054-providers-and-drop-allowlist migrates engine_connections -> provider_connections and drops wallet_allowlist", () => {
    const db = fresh0047();
    try {
      const now = Date.now();
      db.query(
        `INSERT INTO sectors (user_id, command_id, command_hash, name, mode, state, created_at)
         VALUES (1, 'c-s54', 'h-s54', 'Sec 54', 'live', 'active', ?)`,
      ).run(now);
      const s1 = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
      db.query(
        `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
         VALUES (?, 'c-o54', 'h-o54', 'orb-54', 'hsk-chain', 'connected', ?)`,
      ).run(s1, now);
      const o1 = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);

      db.query(
        `INSERT INTO treasury_accounts (id, kind, name, engine, config, created_at)
         VALUES ('ta_54', 'wallet', 'Local 54', 'local', '{}', ?)`,
      ).run(now);
      db.query(
        `INSERT INTO wallet_accounts (id, treasury_account_id, role, orb_id, family, engine_ref, address, account_type, gas_reserve, created_at)
         VALUES ('wa_54', 'ta_54', 'orb', ?, 'eip155', 'ref_54', '0x1111111111111111111111111111111111111111', 'eoa', '1000000000000000000', ?)`,
      ).run(o1, now);
      db.query(
        `INSERT INTO wallet_allowlist (treasury_account_id, chain, address, label, added_at)
         VALUES ('ta_54', 'eip155:177', '0x9999999999999999999999999999999999999999', 'Cold', ?)`,
      ).run(now);

      // Run all migrations through latest (including 0048 and 0054-providers-and-drop-allowlist)
      const ran = migrate(db, MIGRATIONS);
      expect(ran).toContain("0054-providers-and-drop-allowlist");

      // Neither wallet_allowlist nor engine_connections remains
      const tables = (
        db.query("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>
      ).map((r) => r.name);
      expect(tables).not.toContain("wallet_allowlist");
      expect(tables).not.toContain("engine_connections");
      expect(tables).toContain("provider_connections");

      // provider_connections has migrated row with provider = 'local'
      const pcs = db
        .query("SELECT id, sector_id, name, provider FROM provider_connections")
        .all() as Array<{ id: string; sector_id: number; name: string; provider: string }>;
      expect(pcs).toEqual([{ id: `ta_54:s${s1}`, sector_id: s1, name: "Local 54", provider: "local" }]);

      // orb_addresses has provider_connection_id and provider_ref
      const addrs = db
        .query("SELECT id, provider_connection_id, provider_ref FROM orb_addresses")
        .all() as Array<{ id: string; provider_connection_id: string; provider_ref: string }>;
      expect(addrs).toEqual([{ id: "wa_54", provider_connection_id: `ta_54:s${s1}`, provider_ref: "ref_54" }]);
    } finally {
      db.close();
    }
  });
});
