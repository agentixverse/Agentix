/**
 * 12.3h Treasury Transfers & 24h Allowlist Tests on local Anvil.
 *
 * // proves: threads/tools/transfer.1
 * // proves: threads/tools/transfer.2
 * // proves: threads/tools/transfer.3
 * // proves: threads/tools/transfer.4
 * // proves: threads/tools/transfer.5
 * // proves: threads/tools/transfer.6
 * // proves: threads/tools/transfer.7
 * // proves: threads/tools/transfer.8
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Database } from "bun:sqlite";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { MIGRATIONS } from "../../src/infrastructure/migrations";
import { createSector } from "../../src/tradespace/sectors";
import { createSystemSecrets } from "../../src/sandbox/secrets";
import { createTreasuryService } from "../../src/wallet/treasury-service";
import {
  ALLOWLIST_COOLING_OFF_MS,
  createTreasuryTransferService,
  resolveChainAsset,
  encodeErc20BalanceOf,
} from "../../src/wallet/transfers";
import type { EngineSession, Hex } from "@agentix/wallet";
import { accounts, balanceOf } from "../../src/trading/books";

const ANVIL_PORT = 18548;
const ANVIL_RPC = `http://127.0.0.1:${ANVIL_PORT}`;
const ANVIL_CHAIN = "eip155:31337" as const;

let anvilProc: ReturnType<typeof Bun.spawn> | null = null;
let tmpDir = "";
let db: Database;

async function rpc<T>(method: string, params: unknown[] = []): Promise<T> {
  const res = await fetch(ANVIL_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const json = (await res.json()) as { result?: T; error?: { message?: string } };
  if (json.error) throw new Error(`Anvil ${method}: ${json.error.message}`);
  return json.result as T;
}

async function waitForAnvil(): Promise<void> {
  for (let i = 0; i < 40; i++) {
    try {
      await rpc("eth_chainId");
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error("Anvil did not start in time");
}

function seedSectorAndOrbs(d: Database) {
  const now = Date.now();
  const liveSector = createSector(d, { name: "live-sec", mode: "live", command_id: "cmd-sec-live" });
  const paperSector = createSector(d, { name: "paper-sec", mode: "paper", command_id: "cmd-sec-paper" });
  const liveSectorId = liveSector.sector.id;
  const paperSectorId = paperSector.sector.id;

  const mkOrb = (sectorId: number, name: string, state: "connected" | "archived" = "connected") => {
    d.query(
      `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at) VALUES (?, ?, ?, ?, 'local', ?, ?)`,
    ).run(sectorId, `cmd-orb-${name}`, `hash-${name}`, name, state, now);
    return Number((d.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
  };

  const orbA = mkOrb(liveSectorId, "orb-a");
  const orbB = mkOrb(liveSectorId, "orb-b");
  const archivedOrb = mkOrb(liveSectorId, "orb-archived", "archived");
  const paperOrb = mkOrb(paperSectorId, "orb-paper");

  return { liveSectorId, paperSectorId, orbA, orbB, archivedOrb, paperOrb };
}

beforeAll(async () => {
  anvilProc = Bun.spawn(
    ["anvil", "--port", String(ANVIL_PORT), "--chain-id", "31337", "--silent"],
    { stdout: "ignore", stderr: "ignore" },
  );
  await waitForAnvil();

  tmpDir = mkdtempSync(join(tmpdir(), "agx-transfers-"));
  db = openDatabase(join(tmpDir, "host.sqlite"));
  migrate(db, MIGRATIONS);
});

afterAll(() => {
  db?.close();
  if (tmpDir) rmSync(tmpDir, { recursive: true, force: true });
  anvilProc?.kill();
});

describe("12.3h Treasury Transfers & 24h Allowlist on Anvil", () => {
  test("1) 24h allowlist waiting period, 2) orb-to-orb transfer posts `transfer` on both without changing external, 3) archived orb sweeps to treasury, 4) paper orb refuses transfer", async () => {
    const masterKey = randomBytes(32);
    const systemSecrets = createSystemSecrets({
      db: () => db,
      masterKey: async () => masterKey,
    });
    const treasury = createTreasuryService({
      db: () => db,
      systemSecrets,
    });

    // Register local Anvil chain
    treasury.updateChain(ANVIL_CHAIN, {
      nodes: [ANVIL_RPC],
      native: "ETH",
      name: "Anvil Local",
    });

    // Create local-engine treasury wallet
    const wallet = await treasury.createWallet({
      name: "Main Treasury",
      engine: "local",
      config: {},
    });
    const treasuryAddr = wallet.addresses[0]!.address;

    // Seed sectors & orbs
    const { orbA, orbB, archivedOrb, paperOrb } = seedSectorAndOrbs(db);

    // Provision orb wallet accounts for orbA, orbB, archivedOrb
    const provA = await treasury.provisionOrbWallet({
      treasuryAccountId: wallet.id,
      orbId: null,
      label: "orb-a",
      family: "eip155",
      provisioningId: "prov-orb-a",
    });
    treasury.bindProvisionedAccount("prov-orb-a", orbA);

    const provB = await treasury.provisionOrbWallet({
      treasuryAccountId: wallet.id,
      orbId: null,
      label: "orb-b",
      family: "eip155",
      provisioningId: "prov-orb-b",
    });
    treasury.bindProvisionedAccount("prov-orb-b", orbB);

    const provArchived = await treasury.provisionOrbWallet({
      treasuryAccountId: wallet.id,
      orbId: null,
      label: "orb-archived",
      family: "eip155",
      provisioningId: "prov-orb-archived",
    });
    treasury.bindProvisionedAccount("prov-orb-archived", archivedOrb);

    // Give treasury and orbs ETH on Anvil
    const TEN_ETH = "0x8ac7230489e80000";
    await rpc("anvil_setBalance", [treasuryAddr, TEN_ETH]);
    await rpc("anvil_setBalance", [provA.address, TEN_ETH]);
    await rpc("anvil_setBalance", [provArchived.address, TEN_ETH]);

    // --- 1. 24-hour allowlist cooling-off period (proves: threads/tools/transfer.3) ---
    const destAddr = "0x9999999999999999999999999999999999999999";
    const t0 = 1_700_000_000_000;
    const oneHourLater = t0 + 3_600_000;
    const after24h = t0 + ALLOWLIST_COOLING_OFF_MS + 1000;

    treasury.addAllowlist(wallet.id, {
      chain: ANVIL_CHAIN,
      address: destAddr,
      label: "Cold Ledger",
      now: t0,
    });

    // Added 1 hour ago -> refused for 24h waiting period
    await expect(
      treasury.withdraw({
        treasuryAccountId: wallet.id,
        toAddress: destAddr,
        asset: "native:eip155:31337",
        amount: "100000000000000000", // 0.1 ETH
        chain: ANVIL_CHAIN,
        now: oneHourLater,
      }),
    ).rejects.toThrow(/24-hour waiting period/i);

    // Once 24h+ have elapsed -> succeeds on Anvil!
    const wdRes = await treasury.withdraw({
      treasuryAccountId: wallet.id,
      toAddress: destAddr,
      asset: "native:eip155:31337",
      amount: "100000000000000000", // 0.1 ETH
      chain: ANVIL_CHAIN,
      now: after24h,
    });
    expect(wdRes.txHash).toMatch(/^0x[0-9a-fA-F]{64}$/);
    const destBal = BigInt(await rpc<string>("eth_getBalance", [destAddr, "latest"]));
    expect(destBal).toBe(100_000_000_000_000_000n);

    // --- 2. Orb-to-Orb transfer posts `transfer` on BOTH orbs with one shared id; external unchanged ---
    const extABefore = balanceOf(db, accounts.external, "native:eip155:31337", orbA);
    const extBBefore = balanceOf(db, accounts.external, "native:eip155:31337", orbB);

    const o2o = await treasury.transferBetweenOrbs({
      fromOrbId: orbA,
      toOrbId: orbB,
      asset: "native:eip155:31337",
      amount: "250000000000000000", // 0.25 ETH
      chain: ANVIL_CHAIN,
      transferId: "o2o-shared-1",
    });
    expect(o2o.txHash).toMatch(/^0x[0-9a-fA-F]{64}$/);

    // Neither orb's contributed/withdrawn (`external`) changed!
    expect(balanceOf(db, accounts.external, "native:eip155:31337", orbA)).toBe(extABefore);
    expect(balanceOf(db, accounts.external, "native:eip155:31337", orbB)).toBe(extBBefore);

    // Both orbs posted `transfer` with the SAME entry `transfer:o2o-shared-1`
    expect(balanceOf(db, accounts.transfer, "native:eip155:31337", orbA)).toBe(250_000_000_000_000_000n);
    expect(balanceOf(db, accounts.transfer, "native:eip155:31337", orbB)).toBe(-250_000_000_000_000_000n);

    const entries = db
      .query("SELECT DISTINCT orb_id, entry FROM postings WHERE entry = 'transfer:o2o-shared-1' ORDER BY orb_id")
      .all() as Array<{ orb_id: number; entry: string }>;
    expect(entries).toEqual([
      { orb_id: orbA, entry: "transfer:o2o-shared-1" },
      { orb_id: orbB, entry: "transfer:o2o-shared-1" },
    ]);

    // --- 3. Sweep of an ARCHIVED orb lands in treasury wallet ---
    const treasuryBalBefore = BigInt(await rpc<string>("eth_getBalance", [treasuryAddr, "latest"]));
    const sweepRes = await treasury.sweepOrb({
      treasuryAccountId: wallet.id,
      orbId: archivedOrb,
      asset: "native:eip155:31337",
      amount: "500000000000000000", // 0.5 ETH
      chain: ANVIL_CHAIN,
    });
    expect(sweepRes.txHash).toMatch(/^0x[0-9a-fA-F]{64}$/);
    const treasuryBalAfter = BigInt(await rpc<string>("eth_getBalance", [treasuryAddr, "latest"]));
    expect(treasuryBalAfter - treasuryBalBefore).toBe(500_000_000_000_000_000n);

    // Verify encodeErc20BalanceOf helper produces valid 4-byte selector + 32-byte address
    expect(encodeErc20BalanceOf(treasuryAddr as `0x${string}`)).toMatch(/^0x70a08231[0-9a-f]{64}$/);

    // --- 4. Paper orb refuses transfer (proves: threads/tools/transfer.2) ---
    await expect(
      treasury.transferBetweenOrbs({
        fromOrbId: paperOrb,
        toOrbId: orbB,
        asset: "native:eip155:31337",
        amount: "100000000000000000",
        chain: ANVIL_CHAIN,
      }),
    ).rejects.toThrow(/paper orb.*refuses transfer/i);

    await expect(
      treasury.fundOrb({
        treasuryAccountId: wallet.id,
        orbId: paperOrb,
        asset: "native:eip155:31337",
        amount: "100000000000000000",
        chain: ANVIL_CHAIN,
      }),
    ).rejects.toThrow(/paper orb.*refuses transfer/i);
  });

  test("5) broadcast=engine polls until confirmed and NEVER posts to books on pending/unknown timeout", async () => {
    const now = Date.now();
    const pollSector = createSector(db, { name: "poll-sec", mode: "live", command_id: "cmd-sec-poll" });
    db.query(
      `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
       VALUES (?, 'cmd-orb-poll', 'hash-orb-poll', 'orb-poll', 'local', 'connected', ?)`,
    ).run(pollSector.sector.id, now);
    const orbA = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
    db.query(
      `INSERT INTO treasury_accounts (id, kind, name, engine, config, created_at)
       VALUES ('tw_eng_poll', 'wallet', 'Engine Poll Test', 'zerodev', '{}', ?)`,
    ).run(now);
    db.query(
      `INSERT INTO wallet_accounts (id, treasury_account_id, role, orb_id, family, engine_ref, address, account_type, created_at)
       VALUES ('wa_eng_t', 'tw_eng_poll', 'treasury', NULL, 'eip155', 'ref_t', '0x1111111111111111111111111111111111111111', 'smart-4337', ?)`,
    ).run(now);
    db.query(
      `INSERT INTO wallet_accounts (id, treasury_account_id, role, orb_id, family, engine_ref, address, account_type, created_at)
       VALUES ('wa_eng_o', 'tw_eng_poll', 'orb', ?, 'eip155', 'ref_o', '0x2222222222222222222222222222222222222222', 'smart-4337', ?)`,
    ).run(orbA, now);

    const makeMockEngine = (states: Array<"pending" | "unknown" | "confirmed" | "reverted">): EngineSession => {
      let calls = 0;
      const hash: Hex = "0x" + "de".repeat(32) as Hex;
      return {
        descriptor: {
          id: "mock-4337",
          name: "Mock 4337",
          kinds: ["wallet"],
          families: ["eip155"],
          chains: "any",
          custody: "local",
          account: "smart-4337",
          export: "none",
          config: [],
          broadcastByChain: () => "engine",
          capabilities: { atomicBatch: true, gasSponsorship: true, sessionKeys: false, signMessage: false, signTypedData: false },
        },
        async health() { return { ok: true, detail: "ok", latencyMs: 1 }; },
        async createAccount() {
          return { engineRef: "ref", address: "0x1111111111111111111111111111111111111111", family: "eip155", accountType: "smart-4337" };
        },
        async prepare() {
          return { id: hash, broadcast: "engine", payload: {}, userOpHash: hash, txHash: hash };
        },
        async submit(p) { return { id: p.id }; },
        async status(id) {
          const st = states[Math.min(calls++, states.length - 1)]!;
          return { id, state: st, txHash: hash, gasUsed: 50_000n, effectiveGasPrice: 1_000_000_000n };
        },
      };
    };

    const fakeFetch = (async () =>
      Response.json({ jsonrpc: "2.0", id: 1, result: "0x1" })) as unknown as typeof fetch;

    // 5a. Stuck in `pending`/`unknown`: MUST throw timeout and NOT post to books!
    const stuckSvc = createTreasuryTransferService({
      db: () => db,
      getEngineForTreasury: async () => makeMockEngine(["pending", "unknown"]),
      fetchImpl: fakeFetch,
    });
    const balBefore = balanceOf(db, accounts.asset("native:eip155:31337"), "native:eip155:31337", orbA);
    await expect(
      stuckSvc.fundOrb({
        treasuryAccountId: "tw_eng_poll",
        orbId: orbA,
        asset: "native:eip155:31337",
        amount: "100000000000000000",
        chain: ANVIL_CHAIN,
        receiptTimeoutMs: 40,
        pollIntervalMs: 10,
      }),
    ).rejects.toThrow(/timed out/i);
    expect(balanceOf(db, accounts.asset("native:eip155:31337"), "native:eip155:31337", orbA)).toBe(balBefore);

    // 5b. Transitions pending -> pending -> confirmed: polls until confirmed and posts once!
    const okSvc = createTreasuryTransferService({
      db: () => db,
      getEngineForTreasury: async () => makeMockEngine(["pending", "pending", "confirmed"]),
      fetchImpl: fakeFetch,
    });
    const ok = await okSvc.fundOrb({
      treasuryAccountId: "tw_eng_poll",
      orbId: orbA,
      asset: "native:eip155:31337",
      amount: "100000000000000000",
      chain: ANVIL_CHAIN,
      receiptTimeoutMs: 500,
      pollIntervalMs: 5,
    });
    expect(ok.amount).toBe("100000000000000000");
    expect(balanceOf(db, accounts.asset("native:eip155:31337"), "native:eip155:31337", orbA)).toBe(
      balBefore + 100_000_000_000_000_000n,
    );

    // 5c. A retry with the same transferId finds the confirmed send and posts nothing more.
    const retrySvc = createTreasuryTransferService({
      db: () => db,
      getEngineForTreasury: async () => makeMockEngine(["confirmed", "confirmed", "confirmed"]),
      fetchImpl: fakeFetch,
    });
    const once = { treasuryAccountId: "tw_eng_poll", orbId: orbA, asset: "native:eip155:31337", amount: "100000000000000000", chain: ANVIL_CHAIN, transferId: "retry-once", receiptTimeoutMs: 500, pollIntervalMs: 5 };
    await retrySvc.fundOrb(once);
    await retrySvc.fundOrb(once);
    expect(balanceOf(db, accounts.asset("native:eip155:31337"), "native:eip155:31337", orbA)).toBe(
      balBefore + 200_000_000_000_000_000n,
    );

    // 5d. A reverted transfer says it ended (`settled`), so the app starts a new transfer on retry;
    // a timeout says nothing of the kind, so the app keeps the transferId and can't send twice.
    const refusalOf = async (p: Promise<unknown>) => {
      try {
        await p;
      } catch (e) {
        return e as { status?: number; details?: { settled?: string } };
      }
      throw new Error("expected a refusal");
    };
    const revertSvc = createTreasuryTransferService({
      db: () => db,
      getEngineForTreasury: async () => makeMockEngine(["reverted"]),
      fetchImpl: fakeFetch,
    });
    const reverted = await refusalOf(revertSvc.fundOrb({ ...once, transferId: "reverts", receiptTimeoutMs: 200 }));
    expect(reverted.status).toBe(503);
    expect(reverted.details?.settled).toBe("reverted");
    const timedOut = await refusalOf(stuckSvc.fundOrb({ ...once, transferId: "times-out", receiptTimeoutMs: 40, pollIntervalMs: 10 }));
    expect(timedOut.details?.settled).toBeUndefined();
    expect(balanceOf(db, accounts.asset("native:eip155:31337"), "native:eip155:31337", orbA)).toBe(
      balBefore + 200_000_000_000_000_000n,
    );
  });

  test("an asset is booked under the chain thread's name, and a name it can't place is refused", () => {
    expect(resolveChainAsset("eip155:177", "HSK")).toEqual({ id: "native:eip155:177", token: undefined });
    expect(resolveChainAsset("eip155:177", "native:eip155:177").id).toBe("native:eip155:177");
    const usdt = { id: "erc20:eip155:177:0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029", token: "0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029" } as const;
    expect(resolveChainAsset("eip155:177", "erc20:eip155:177:0xf1b50ed67a9e2cc94ad3c477779e2d4cbfff9029")).toEqual(usdt);
    expect(resolveChainAsset("eip155:177", "erc20:0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029")).toEqual(usdt);
    expect(resolveChainAsset("eip155:177", "0xf1b50ed67a9e2cc94ad3c477779e2d4cbfff9029")).toEqual(usdt);
    expect(() => resolveChainAsset("eip155:177", "USDT")).toThrow(/not one this chain can name/);
    // One spelling: the flipped form and another chain's names are refused, never re-filed under this chain.
    expect(() => resolveChainAsset("eip155:177", "eip155:177:erc20:0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029")).toThrow(/not one this chain can name/);
    expect(() => resolveChainAsset("eip155:177", "erc20:eip155:1:0xF1B50eD67A9e2CC94Ad3c477779E2d4cBfFf9029")).toThrow(/not one this chain can name/);
    expect(() => resolveChainAsset("eip155:177", "native:eip155:1")).toThrow(/not one this chain can name/);
  });
});
