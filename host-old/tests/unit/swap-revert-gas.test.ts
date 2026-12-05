/**
 * M5: Reverted swap gas booking (`bookRevertedSend` -> `postGasBurned`).
 *
 * Proves:
 * 1. A reverted swap's `WalletSignedJournalEntry` posts native out by `feeWei` once (`gas:<chain>:<txHash>`),
 *    and a second call posts nothing.
 * 2. A confirmed swap posts nothing (its gas comes through the fill's `fee`).
 * 3. A `failed` swap (never mined) posts nothing.
 * 4. The orb's books balance matches a chain balance down by the fee only (zero gap, zero suspense).
 */
import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Amounts, Money } from "@agentix/kernel";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { MIGRATIONS } from "../../src/infrastructure/migrations";
import { createSector } from "../../src/tradespace/sectors";
import { accounts, balanceOf, balancesOf } from "../../src/trading/books";
import { bookRevertedSend } from "../../src/wallet/sign-handler";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("M5: bookRevertedSend / postGasBurned for reverted swaps", () => {
  test("reverted swap posts fee once; confirmed and failed post nothing; books match chain drop with zero gap", () => {
    const dir = mkdtempSync(join(tmpdir(), "agx-swap-rev-gas-"));
    tempDirs.push(dir);
    const db = openDatabase(join(dir, "host.sqlite"));
    migrate(db, MIGRATIONS);

    try {
      const now = Date.now();
      const { sector } = createSector(db, {
        command_id: "cmd-sec-srg",
        name: "live-srg",
        mode: "live",
      });
      db.query(
        `INSERT INTO thread_registry (hash, name, version, manifest, state, found_at)
         VALUES ('sha256:srg', 'hsk-chain', '0.1.0', '{}', 'installed', ?)`,
      ).run(now);
      db.query(
        `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
         VALUES (?, 'cmd-orb-srg', 'hash-orb-srg', 'orb-srg', 'hsk-chain', 'connected', ?)`,
      ).run(sector.id, now);
      const orbId = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
      db.query(
        `INSERT INTO instances (sector_id, release_hash, thread, state, created_at)
         VALUES (?, 'sha256:srg', 'hsk-chain', 'attached', ?)`,
      ).run(sector.id, now);
      const threadId = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
      db.query("UPDATE orbs SET instance_id = ? WHERE id = ?").run(threadId, orbId);

      const actionId = "act-srg-1";
      db.query(
        `INSERT INTO actions (id, sector_id, orb_id, thread_id, kind, trade_id, state, started_by, created_at)
         VALUES (?, ?, ?, ?, 'entry', ?, 'sent', 'host', ?)`,
      ).run(actionId, sector.id, orbId, threadId, actionId, now);

      const chain = "eip155:177" as const;
      const nativeAsset = "native:eip155:177";
      const txHash = ("0x" + "aa".repeat(32)) as `0x${string}`;
      const feeWei = 120_000_000_000_500n;

      // 1) Confirmed swap posts nothing here (its gas comes through the fill's fee)
      const confirmedSeq = bookRevertedSend(db, {
        actionId,
        accountId: "wa_1",
        chain,
        txHash,
        status: "confirmed",
        feeWei,
        l1FeeWei: 500n,
      });
      expect(confirmedSeq).toBeNull();
      expect(balanceOf(db, accounts.fees, nativeAsset, orbId)).toBe(0n);

      // 2) Failed (never mined) swap posts nothing
      const failedSeq = bookRevertedSend(db, {
        actionId,
        accountId: "wa_1",
        chain,
        txHash,
        status: "failed",
        feeWei,
        l1FeeWei: 500n,
      });
      expect(failedSeq).toBeNull();
      expect(balanceOf(db, accounts.fees, nativeAsset, orbId)).toBe(0n);

      // 3) Reverted swap posts native out by feeWei and fees in by feeWei ONCE
      const seq1 = bookRevertedSend(db, {
        actionId,
        accountId: "wa_1",
        chain,
        txHash,
        status: "reverted",
        feeWei,
        l1FeeWei: 500n,
      });
      expect(seq1).not.toBeNull();
      expect(balanceOf(db, accounts.fees, nativeAsset, orbId)).toBe(feeWei);
      expect(balanceOf(db, accounts.asset(nativeAsset), nativeAsset, orbId)).toBe(-feeWei);

      // Second call with same txHash returns same seq and posts NO second fee
      const seq2 = bookRevertedSend(db, {
        actionId,
        accountId: "wa_1",
        chain,
        txHash,
        status: "reverted",
        feeWei,
        l1FeeWei: 500n,
      });
      expect(seq2).toBe(seq1);
      expect(balanceOf(db, accounts.fees, nativeAsset, orbId)).toBe(feeWei);

      // 4) Reconciling books against a chain balance down by feeWei only -> zero gap!
      const books = balancesOf(db, orbId);
      const chainBalances = new Amounts().addAll([Money.of((-feeWei).toString(), nativeAsset, 18)]);
      expect(books.differences(chainBalances)).toEqual([]);
    } finally {
      db.close();
    }
  });
});
