/**
 * 12.3h Treasury Transfers Tests on local Anvil.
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
  createTreasuryTransferService,
  resolveChainAsset,
} from "../../src/wallet/transfers";
import { encodeErc20BalanceOf, type ProviderSession, type Hex } from "@agentix/wallet";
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

describe("12.3h Treasury Transfers on Anvil", () => {
  test("1) direct external withdraw (and invalid address refusal), 2) orb-to-orb transfer posts `transfer` on both without changing external, 3) archived orb withdraws directly, 4) paper orb refuses transfer", async () => {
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

    // Seed sectors & orbs
    const { liveSectorId, orbA, orbB, archivedOrb, paperOrb } = seedSectorAndOrbs(db);

    // Create local-provider connection in liveSectorId
    const conn = await treasury.createProviderConnection(liveSectorId, {
      name: "Main Treasury",
      provider: "local",
      config: {},
    });

    // Provision orb addresses for orbA, orbB, archivedOrb
    const provA = await treasury.provisionOrbAddress({
      sectorId: liveSectorId,
      providerConnectionId: conn.id,
      orbId: null,
      label: "orb-a",
      chainType: "eip155",
      network: ANVIL_CHAIN,
      provisioningId: "prov-orb-a",
    });
    treasury.bindProvisionedAccount("prov-orb-a", orbA);

    const provB = await treasury.provisionOrbAddress({
      sectorId: liveSectorId,
      providerConnectionId: conn.id,
      orbId: null,
      label: "orb-b",
      chainType: "eip155",
      network: ANVIL_CHAIN,
      provisioningId: "prov-orb-b",
    });
    treasury.bindProvisionedAccount("prov-orb-b", orbB);

    const provArchived = await treasury.provisionOrbAddress({
      sectorId: liveSectorId,
      providerConnectionId: conn.id,
      orbId: null,
      label: "orb-archived",
      chainType: "eip155",
      network: ANVIL_CHAIN,
      provisioningId: "prov-orb-archived",
    });
    treasury.bindProvisionedAccount("prov-orb-archived", archivedOrb);

    // Give orbs ETH on Anvil
    const TEN_ETH = "0x8ac7230489e80000";
    await rpc("anvil_setBalance", [provA.address, TEN_ETH]);
    await rpc("anvil_setBalance", [provArchived.address, TEN_ETH]);

    // --- 1. Direct external withdraw to any valid address (no allowlist) & invalid address refusal ---
    const destAddr = "0x9999999999999999999999999999999999999999";
    const now = Date.now();

    // Invalid destination address is refused
    await expect(
      treasury.withdraw({
        sectorId: liveSectorId,
        orbId: orbA,
        toAddress: "not-a-valid-address",
        asset: "native:eip155:31337",
        amount: "100000000000000000", // 0.1 ETH
        chain: ANVIL_CHAIN,
        now,
      }),
    ).rejects.toThrow();

    // Valid external address succeeds directly on Anvil!
    const wdRes = await treasury.withdraw({
      sectorId: liveSectorId,
      orbId: orbA,
      toAddress: destAddr,
      asset: "native:eip155:31337",
      amount: "100000000000000000", // 0.1 ETH
      chain: ANVIL_CHAIN,
      now,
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

    // --- 3. Withdraw from an ARCHIVED orb lands at external address (P16) ---
    const destBalBefore = BigInt(await rpc<string>("eth_getBalance", [destAddr, "latest"]));
    const archWd = await treasury.withdraw({
      sectorId: liveSectorId,
      orbId: archivedOrb,
      toAddress: destAddr,
      asset: "native:eip155:31337",
      amount: "500000000000000000", // 0.5 ETH
      chain: ANVIL_CHAIN,
      now,
    });
    expect(archWd.txHash).toMatch(/^0x[0-9a-fA-F]{64}$/);
    const destBalAfter = BigInt(await rpc<string>("eth_getBalance", [destAddr, "latest"]));
    expect(destBalAfter - destBalBefore).toBe(500_000_000_000_000_000n);

    // Verify encodeErc20BalanceOf helper produces valid 4-byte selector + 32-byte address
    expect(encodeErc20BalanceOf(provA.address as `0x${string}`)).toMatch(/^0x70a08231[0-9a-f]{64}$/);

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
  });

  test("5) broadcast=provider polls until confirmed and NEVER posts to books on pending/unknown timeout", async () => {
    const now = Date.now();
    const pollSector = createSector(db, { name: "poll-sec", mode: "live", command_id: "cmd-sec-poll" });
    const pollSecId = pollSector.sector.id;
    db.query(
      `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
       VALUES (?, 'cmd-orb-poll', 'hash-orb-poll', 'orb-poll', 'local', 'connected', ?)`,
    ).run(pollSecId, now);
    const orbA = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
    db.query(
      `INSERT INTO provider_connections (id, sector_id, name, provider, config, created_at)
       VALUES ('pc_prov_poll', ?, 'Provider Poll Test', 'zerodev', '{}', ?)`,
    ).run(pollSecId, now);
    db.query(
      `INSERT INTO orb_addresses (id, sector_id, orb_id, chain_type, provider_connection_id, provider_ref, address, account_type, created_at)
       VALUES ('oa_prov_o', ?, ?, 'eip155', 'pc_prov_poll', 'ref_o', '0x2222222222222222222222222222222222222222', 'smart-4337', ?)`,
    ).run(pollSecId, orbA, now);

    const destAddr = "0x7777777777777777777777777777777777777777";

    const makeMockProvider = (states: Array<"pending" | "unknown" | "confirmed" | "reverted">): ProviderSession => {
      let calls = 0;
      const hash: Hex = "0x" + "de".repeat(32) as Hex;
      return {
        descriptor: {
          id: "mock-4337",
          name: "Mock 4337",
          kinds: ["wallet"],
          chainTypes: { eip155: { accounts: ["smart-4337"] } },
          custody: "local",
          export: "none",
          config: [],
          broadcastByChain: () => "provider",
          capabilities: { atomicBatch: true, gasSponsorship: true, sessionKeys: false, signMessage: false, signTypedData: false },
        },
        async health() { return { ok: true, detail: "ok", latencyMs: 1 }; },
        async covers() { return { ok: true }; },
        async createAddress() {
          return { providerRef: "ref", address: "0x1111111111111111111111111111111111111111", family: "eip155", accountType: "smart-4337" };
        },
        async send(req) {
          req.onPrepared?.({ id: hash });
          return { id: hash, userOpHash: hash };
        },
        async status(id) {
          const st = states[Math.min(calls++, states.length - 1)]!;
          return { id, state: st, txHash: hash, gasUsed: 0n, effectiveGasPrice: 0n };
        },
      };
    };

    const fakeFetch = (async () =>
      Response.json({ jsonrpc: "2.0", id: 1, result: "0x1" })) as unknown as typeof fetch;

    // 5a. Stuck in `pending`/`unknown`: MUST throw timeout and NOT post to books!
    const stuckSvc = createTreasuryTransferService({
      db: () => db,
      getProviderForConnection: async () => makeMockProvider(["pending", "unknown"]),
      fetchImpl: fakeFetch,
    });
    const balBefore = balanceOf(db, accounts.asset("native:eip155:31337"), "native:eip155:31337", orbA);
    await expect(
      stuckSvc.withdraw({
        sectorId: pollSecId,
        orbId: orbA,
        toAddress: destAddr,
        asset: "native:eip155:31337",
        amount: "100000000000000000",
        chain: ANVIL_CHAIN,
        receiptTimeoutMs: 40,
        pollIntervalMs: 10,
        now,
      }),
    ).rejects.toThrow(/timed out/i);
    expect(balanceOf(db, accounts.asset("native:eip155:31337"), "native:eip155:31337", orbA)).toBe(balBefore);

    // 5b. Transitions pending -> pending -> confirmed: polls until confirmed and posts once!
    const okSvc = createTreasuryTransferService({
      db: () => db,
      getProviderForConnection: async () => makeMockProvider(["pending", "pending", "confirmed"]),
      fetchImpl: fakeFetch,
    });
    const ok = await okSvc.withdraw({
      sectorId: pollSecId,
      orbId: orbA,
      toAddress: destAddr,
      asset: "native:eip155:31337",
      amount: "100000000000000000",
      chain: ANVIL_CHAIN,
      receiptTimeoutMs: 500,
      pollIntervalMs: 5,
      now,
    });
    expect(ok.amount).toBe("100000000000000000");
    expect(balanceOf(db, accounts.asset("native:eip155:31337"), "native:eip155:31337", orbA)).toBe(
      balBefore - 100_000_000_000_000_000n,
    );

    // 5c. A retry with the same transferId finds the confirmed send and posts nothing more.
    const retrySvc = createTreasuryTransferService({
      db: () => db,
      getProviderForConnection: async () => makeMockProvider(["confirmed", "confirmed", "confirmed"]),
      fetchImpl: fakeFetch,
    });
    const once = { sectorId: pollSecId, orbId: orbA, toAddress: destAddr, asset: "native:eip155:31337", amount: "100000000000000000", chain: ANVIL_CHAIN, transferId: "retry-once", receiptTimeoutMs: 500, pollIntervalMs: 5, now };
    await retrySvc.withdraw(once);
    await retrySvc.withdraw(once);
    expect(balanceOf(db, accounts.asset("native:eip155:31337"), "native:eip155:31337", orbA)).toBe(
      balBefore - 200_000_000_000_000_000n,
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
      getProviderForConnection: async () => makeMockProvider(["reverted"]),
      fetchImpl: fakeFetch,
    });
    const reverted = await refusalOf(revertSvc.withdraw({ ...once, transferId: "reverts", receiptTimeoutMs: 200 }));
    expect(reverted.status).toBe(503);
    expect(reverted.details?.settled).toBe("reverted");
    const timedOut = await refusalOf(stuckSvc.withdraw({ ...once, transferId: "times-out", receiptTimeoutMs: 40, pollIntervalMs: 10 }));
    expect(timedOut.details?.settled).toBeUndefined();
    expect(balanceOf(db, accounts.asset("native:eip155:31337"), "native:eip155:31337", orbA)).toBe(
      balBefore - 200_000_000_000_000_000n,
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

  test("M1 (Bug 1): orb-paid withdraw posts gas as a fee leg in the same entry; retry posts once", async () => {
    const masterKey = randomBytes(32);
    const systemSecrets = createSystemSecrets({ db: () => db, masterKey: async () => masterKey });
    const treasury = createTreasuryService({ db: () => db, systemSecrets });
    treasury.updateChain(ANVIL_CHAIN, { nodes: [ANVIL_RPC], native: "ETH", name: "Anvil Local" });

    const now = Date.now();
    const { sector } = createSector(db, { name: "gas-sec", mode: "live", command_id: "cmd-sec-gas" });
    const conn = await treasury.createProviderConnection(sector.id, { name: "Gas Fee Treasury", provider: "local", config: {} });
    db.query(
      `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
       VALUES (?, 'cmd-orb-gas', 'hash-orb-gas', 'orb-gas', 'local', 'connected', ?)`,
    ).run(sector.id, now);
    const orbId = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);

    const prov = await treasury.provisionOrbAddress({
      sectorId: sector.id,
      providerConnectionId: conn.id,
      orbId: null,
      label: "orb-gas",
      chainType: "eip155",
      network: ANVIL_CHAIN,
      provisioningId: "prov-orb-gas",
    });
    treasury.bindProvisionedAccount("prov-orb-gas", orbId);

    const TEN_ETH = "0x8ac7230489e80000";
    await rpc("anvil_setBalance", [prov.address, TEN_ETH]);

    const destAddr = "0x6666666666666666666666666666666666666666";

    const nativeAsset = "native:eip155:31337";

    // Withdraw (orb -> external): orb pays gas -> fee leg posted in the SAME entry,
    // so books asset balance drops by exact (amount + feeWei) matching on-chain balance drop!
    const chainBalBefore = BigInt(await rpc<string>("eth_getBalance", [prov.address, "latest"]));
    const booksBalBefore = balanceOf(db, accounts.asset(nativeAsset), nativeAsset, orbId);
    const wdRes = await treasury.withdraw({
      sectorId: sector.id,
      orbId,
      toAddress: destAddr,
      asset: nativeAsset,
      amount: "50000000000000000", // 0.05 ETH
      chain: ANVIL_CHAIN,
      transferId: "gas-wd-1",
      now,
    });
    const wdFee = BigInt(wdRes.feeWei ?? "0");
    expect(wdFee).toBeGreaterThan(0n);

    const chainBalAfter = BigInt(await rpc<string>("eth_getBalance", [prov.address, "latest"]));
    const booksBalAfter = balanceOf(db, accounts.asset(nativeAsset), nativeAsset, orbId);
    // On-chain drop === books drop === amount + feeWei (zero gap -> zero suspense!)
    expect(chainBalBefore - chainBalAfter).toBe(50_000_000_000_000_000n + wdFee);
    expect(booksBalBefore - booksBalAfter).toBe(50_000_000_000_000_000n + wdFee);
    expect(balanceOf(db, accounts.fees, nativeAsset, orbId)).toBe(wdFee);

    // Retry with the same transferId posts NO second fee
    await treasury.withdraw({
      sectorId: sector.id,
      orbId,
      toAddress: destAddr,
      asset: nativeAsset,
      amount: "50000000000000000",
      chain: ANVIL_CHAIN,
      transferId: "gas-wd-1",
      now,
    });
    expect(balanceOf(db, accounts.fees, nativeAsset, orbId)).toBe(wdFee);
  });

  test("M2 (Bug 4): orb-to-orb transfer across two live sectors is refused before any provider/chain call", async () => {
    const masterKey = randomBytes(32);
    const systemSecrets = createSystemSecrets({ db: () => db, masterKey: async () => masterKey });
    const treasury = createTreasuryService({ db: () => db, systemSecrets });

    const now = Date.now();
    const sec1 = createSector(db, { name: "xsec-1", mode: "live", command_id: "cmd-xsec-1" }).sector;
    const sec2 = createSector(db, { name: "xsec-2", mode: "live", command_id: "cmd-xsec-2" }).sector;
    const conn1 = await treasury.createProviderConnection(sec1.id, { name: "Cross Sector 1", provider: "local", config: {} });
    const conn2 = await treasury.createProviderConnection(sec2.id, { name: "Cross Sector 2", provider: "local", config: {} });

    db.query(
      `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
       VALUES (?, 'cmd-xorb-1', 'hash-xorb-1', 'xorb-1', 'local', 'connected', ?)`,
    ).run(sec1.id, now);
    const orb1 = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);

    db.query(
      `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
       VALUES (?, 'cmd-xorb-2', 'hash-xorb-2', 'xorb-2', 'local', 'connected', ?)`,
    ).run(sec2.id, now);
    const orb2 = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);

    const p1 = await treasury.provisionOrbAddress({
      sectorId: sec1.id,
      providerConnectionId: conn1.id,
      orbId: null,
      label: "xorb-1",
      chainType: "eip155",
      network: ANVIL_CHAIN,
      provisioningId: "prov-xorb-1",
    });
    treasury.bindProvisionedAccount("prov-xorb-1", orb1);
    const p2 = await treasury.provisionOrbAddress({
      sectorId: sec2.id,
      providerConnectionId: conn2.id,
      orbId: null,
      label: "xorb-2",
      chainType: "eip155",
      network: ANVIL_CHAIN,
      provisioningId: "prov-xorb-2",
    });
    treasury.bindProvisionedAccount("prov-xorb-2", orb2);
    expect(p1.address).not.toBe(p2.address);

    const sendsBefore = (db.query("SELECT COUNT(*) AS n FROM wallet_sends").get() as { n: number }).n;
    await expect(
      treasury.transferBetweenOrbs({
        fromOrbId: orb1,
        toOrbId: orb2,
        asset: "native:eip155:31337",
        amount: "10000000000000000",
        chain: ANVIL_CHAIN,
        transferId: "xsec-refused-1",
      }),
    ).rejects.toThrow(/same sector|one sector/i);

    const sendsAfter = (db.query("SELECT COUNT(*) AS n FROM wallet_sends").get() as { n: number }).n;
    expect(sendsAfter).toBe(sendsBefore);
  });

  test("M4: reverted orb withdraw posts fee-only entry once; retry posts no second fee; failed send posts no fee", async () => {
    const now = Date.now();
    const { sector } = createSector(db, { name: "rev-sec", mode: "live", command_id: "cmd-sec-rev" });
    db.query(
      `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
       VALUES (?, 'cmd-orb-rev', 'hash-orb-rev', 'orb-rev', 'local', 'connected', ?)`,
    ).run(sector.id, now);
    const orbId = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);

    db.query(
      `INSERT INTO provider_connections (id, sector_id, name, provider, config, created_at)
       VALUES ('pc_rev', ?, 'Rev Test', 'zerodev', '{}', ?)`,
    ).run(sector.id, now);
    db.query(
      `INSERT INTO orb_addresses (id, sector_id, orb_id, chain_type, provider_connection_id, provider_ref, address, account_type, created_at)
       VALUES ('oa_rev_o', ?, ?, 'eip155', 'pc_rev', 'ref_rev', '0x3333333333333333333333333333333333333333', 'smart-4337', ?)`,
    ).run(sector.id, orbId, now);

    const destAddr = "0x8888888888888888888888888888888888888888";
    const gasUsed = 50_000n;
    const effectiveGasPrice = 2_000_000_000n;
    const l1Fee = 500n;
    const expectedFee = gasUsed * effectiveGasPrice + l1Fee;

    const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
      if (body.method === "eth_getTransactionCount") return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x0" });
      if (body.method === "eth_gasPrice") return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x3b9aca00" });
      return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: null });
    }) as unknown as typeof fetch;

    const makeProvider = (finalState: "reverted" | "failed"): ProviderSession => {
      const hash = ("0x" + "ef".repeat(32)) as Hex;
      return {
        descriptor: {
          id: "mock-rev",
          name: "Mock Rev",
          kinds: ["wallet"],
          chainTypes: { eip155: { accounts: ["smart-4337"] } },
          custody: "local",
          export: "none",
          config: [],
          broadcastByChain: () => "provider",
          capabilities: { atomicBatch: true, gasSponsorship: false, sessionKeys: false, signMessage: false, signTypedData: false },
        },
        async health() { return { ok: true, detail: "ok", latencyMs: 1 }; },
        async covers() { return { ok: true }; },
        async createAddress() { throw new Error("unused"); },
        async send(req) {
          req.onPrepared?.({ id: hash });
          return { id: hash, userOpHash: hash };
        },
        async status(id) {
          return { id, state: finalState, txHash: hash, gasUsed, effectiveGasPrice, l1Fee };
        },
      };
    };

    const revSvc = createTreasuryTransferService({
      db: () => db,
      getProviderForConnection: async () => makeProvider("reverted"),
      fetchImpl: fakeFetch,
    });

    const nativeAsset = "native:eip155:31337";

    // 1) Reverted orb withdraw throws 503 settled=reverted AND posts fee-only entry
    await expect(
      revSvc.withdraw({
        sectorId: sector.id,
        orbId,
        toAddress: destAddr,
        asset: nativeAsset,
        amount: "100000000000000000",
        chain: ANVIL_CHAIN,
        transferId: "rev-wd-1",
        receiptTimeoutMs: 200,
        pollIntervalMs: 10,
        now,
      }),
    ).rejects.toThrow(/reverted/i);

    expect(balanceOf(db, accounts.fees, nativeAsset, orbId)).toBe(expectedFee);
    expect(balanceOf(db, accounts.asset(nativeAsset), nativeAsset, orbId)).toBe(-expectedFee);

    // 2) Retry with same transferId posts NO second fee
    await expect(
      revSvc.withdraw({
        sectorId: sector.id,
        orbId,
        toAddress: destAddr,
        asset: nativeAsset,
        amount: "100000000000000000",
        chain: ANVIL_CHAIN,
        transferId: "rev-wd-1",
        receiptTimeoutMs: 200,
        pollIntervalMs: 10,
        now,
      }),
    ).rejects.toThrow(/reverted/i);
    expect(balanceOf(db, accounts.fees, nativeAsset, orbId)).toBe(expectedFee);

    // 3) Failed (never mined) send posts NO fee
    const failSvc = createTreasuryTransferService({
      db: () => db,
      getProviderForConnection: async () => makeProvider("failed"),
      fetchImpl: fakeFetch,
    });
    await expect(
      failSvc.withdraw({
        sectorId: sector.id,
        orbId,
        toAddress: destAddr,
        asset: nativeAsset,
        amount: "100000000000000000",
        chain: ANVIL_CHAIN,
        transferId: "fail-wd-1",
        receiptTimeoutMs: 200,
        pollIntervalMs: 10,
        now,
      }),
    ).rejects.toThrow(/failed/i);
    expect(balanceOf(db, accounts.fees, nativeAsset, orbId)).toBe(expectedFee);
  });

  test("M5: host-broadcast transfer that times out then reverts on retry computes and posts its gas fee", async () => {
    const now = Date.now();
    const { sector } = createSector(db, { name: "retry-rev-sec", mode: "live", command_id: "cmd-sec-rrev" });
    db.query(
      `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
       VALUES (?, 'cmd-orb-rrev', 'hash-orb-rrev', 'orb-rrev', 'local', 'connected', ?)`,
    ).run(sector.id, now);
    const orbId = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);

    const masterKey = randomBytes(32);
    const systemSecrets = createSystemSecrets({ db: () => db, masterKey: async () => masterKey });
    let returnReceipt = false;
    const gasUsed = 42_000n;
    const effectiveGasPrice = 2_000_000_000n;
    const l1Fee = 700n;
    const expectedFee = gasUsed * effectiveGasPrice + l1Fee;

    const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string; params?: unknown[] };
      if (body.method === "eth_getTransactionCount") return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x0" });
      if (body.method === "eth_gasPrice") return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x3b9aca00" });
      if (body.method === "eth_sendRawTransaction") {
        return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: "0x" + "cc".repeat(32) });
      }
      if (body.method === "eth_getTransactionReceipt") {
        if (!returnReceipt) return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: null });
        return Response.json({
          jsonrpc: "2.0",
          id: body.id ?? 1,
          result: {
            status: "0x0",
            gasUsed: "0x" + gasUsed.toString(16),
            effectiveGasPrice: "0x" + effectiveGasPrice.toString(16),
            l1Fee: "0x" + l1Fee.toString(16),
            blockNumber: "0x10",
            transactionHash: "0x" + "cc".repeat(32),
          },
        });
      }
      return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result: null });
    }) as unknown as typeof fetch;

    const treasury = createTreasuryService({ db: () => db, systemSecrets, fetchImpl: fakeFetch });
    const conn = await treasury.createProviderConnection(sector.id, { name: "Retry Rev Treasury", provider: "local", config: {} });
    const prov = await treasury.provisionOrbAddress({
      sectorId: sector.id,
      providerConnectionId: conn.id,
      orbId: null,
      label: "orb-rrev",
      chainType: "eip155",
      network: ANVIL_CHAIN,
      provisioningId: "prov-orb-rrev",
    });
    treasury.bindProvisionedAccount("prov-orb-rrev", orbId);
    expect(prov.address).toMatch(/^0x/);

    const destAddr = "0x5555555555555555555555555555555555555555";

    const nativeAsset = "native:eip155:31337";

    // First call times out before receipt arrives
    await expect(
      treasury.withdraw({
        sectorId: sector.id,
        orbId,
        toAddress: destAddr,
        asset: nativeAsset,
        amount: "10000000000000000",
        chain: ANVIL_CHAIN,
        transferId: "retry-rev-1",
        receiptTimeoutMs: 25,
        pollIntervalMs: 10,
        now,
      }),
    ).rejects.toThrow(/timed out/i);
    expect(balanceOf(db, accounts.fees, nativeAsset, orbId)).toBe(0n);

    // Retry with same transferId: receipt now shows reverted -> fee is computed, stored, and posted!
    returnReceipt = true;
    await expect(
      treasury.withdraw({
        sectorId: sector.id,
        orbId,
        toAddress: destAddr,
        asset: nativeAsset,
        amount: "10000000000000000",
        chain: ANVIL_CHAIN,
        transferId: "retry-rev-1",
        receiptTimeoutMs: 200,
        pollIntervalMs: 10,
        now,
      }),
    ).rejects.toThrow(/reverted/i);

    expect(balanceOf(db, accounts.fees, nativeAsset, orbId)).toBe(expectedFee);
    expect(balanceOf(db, accounts.asset(nativeAsset), nativeAsset, orbId)).toBe(-expectedFee);
  });
});
