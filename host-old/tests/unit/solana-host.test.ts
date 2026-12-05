/**
 * 12.3l Host M1 + M2 tests:
 * 1. Migration 0050 seeds Solana mainnet-beta and devnet with Lighthouse guard program id.
 * 2. One orb holds BOTH an EVM address (under engine connection A) and a Solana address (under local engine).
 * 3. `eth_chainId` on the EVM scope and `solana_getAccount` / `getAddress` on the Solana scope each reach
 *    their own provider; a Solana scope not on the orb gets 4100.
 * 4. Door `networkFromAsset` / `orbGasReserveOf` resolves `spl:solana:...` and `native:solana:...`
 *    and holds back the SOL gas reserve for that network.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { MIGRATIONS } from "../../src/infrastructure/migrations";
import { createInvocationRegistry, recover } from "@agentix/wallet";
import { createSystemSecrets } from "../../src/sandbox/secrets";
import { createSector } from "../../src/tradespace/sectors";
import { Refusal } from "../../src/tradespace/errors";
import { createTreasuryService } from "../../src/wallet/treasury-service";
import { createHostSignHandler } from "../../src/wallet/sign-handler";
import { createSqliteWalletStore } from "../../src/wallet/wallet-store";
import { networkFromAsset, networkFromAssets, orbGasReserveOf } from "../../src/trading/chain-limits";

const SOLANA_MAINNET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" as const;
const SOLANA_DEVNET = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1" as const;
const HSK_MAINNET = "eip155:177" as const;
const LIGHTHOUSE_PROGRAM_ID = "L2TExMFKdjpN9kozasaurPirfHy9P8sbXoAN1qA3S95";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe("12.3l Host M1 & M2: Solana networks, multi-address orb, routing & door limits", () => {
  test("migration 0050 seeds Solana mainnet-beta and devnet with Lighthouse guard", () => {
    const dir = mkdtempSync(join(tmpdir(), "agx-sol-host-"));
    tempDirs.push(dir);
    const db = openDatabase(join(dir, "host.sqlite"));
    try {
      migrate(db, MIGRATIONS);
      const rows = db
        .query<{ caip2: string; native: string; check_contract: string | null }, []>(
          "SELECT caip2, native, check_contract FROM chains WHERE caip2 LIKE 'solana:%' ORDER BY caip2",
        )
        .all();
      expect(rows.map((r) => r.caip2)).toEqual([SOLANA_MAINNET, SOLANA_DEVNET]);
      for (const r of rows) {
        expect(r.native).toBe("SOL");
        expect(r.check_contract).toBe(LIGHTHOUSE_PROGRAM_ID);
      }
    } finally {
      db.close();
    }
  });

  test("one orb with EVM + Solana addresses routes eth_chainId to EVM, Solana read to Solana, unapproved Solana scope to 4100, and holds back SOL gas reserve", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agx-sol-dual-"));
    tempDirs.push(dir);
    const db = openDatabase(join(dir, "host.sqlite"));
    try {
      migrate(db, MIGRATIONS);
      const now = Date.now();
      const masterKey = randomBytes(32);
      const systemSecrets = createSystemSecrets({ db: () => db, masterKey: async () => masterKey });
      const treasury = createTreasuryService({ db: () => db, systemSecrets });

      const { sector } = createSector(db, {
        command_id: "cmd-sec-dual",
        name: "Dual Chain Sector",
        mode: "live",
      });

      // Two distinct provider connections in the same sector (A for EVM, B for Solana)
      const pcEvm = await treasury.createProviderConnection(sector.id, {
        name: "EVM Local A",
        provider: "local",
        config: {},
      });
      const pcSol = await treasury.createProviderConnection(sector.id, {
        name: "Solana Local B",
        provider: "local",
        config: {},
      });

      // Trusted release declaring BOTH eip155:177 and solana mainnet
      const releaseHash = "sha256:dual-release-1";
      const manifest = {
        name: "dual-chain",
        version: "0.1.0",
        capabilities: {
          sign: {
            chains: [HSK_MAINNET, SOLANA_MAINNET],
          },
        },
      };
      db.query(
        `INSERT INTO thread_registry (hash, name, version, manifest, state, found_at)
         VALUES (?, 'dual-chain', '0.1.0', ?, 'installed', ?)`,
      ).run(releaseHash, JSON.stringify(manifest), now);

      db.query(
        `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
         VALUES (?, 'cmd-orb-dual', 'hash-orb-dual', 'dual-orb', 'dual-chain', 'connected', ?)`,
      ).run(sector.id, now);
      const orbId = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);

      db.query(
        `INSERT INTO instances (sector_id, release_hash, thread, state, created_at)
         VALUES (?, ?, 'dual-chain', 'attached', ?)`,
      ).run(sector.id, releaseHash, now);
      const instId = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);
      db.query("UPDATE orbs SET instance_id = ? WHERE id = ?").run(instId, orbId);

      // Provision EVM address under pcEvm and Solana address under pcSol for the SAME orb!
      const evmAddr = await treasury.provisionOrbAddress({
        sectorId: sector.id,
        providerConnectionId: pcEvm.id,
        orbId,
        chainType: "eip155",
        network: HSK_MAINNET,
        gasReserve: "1000000000000000000", // 1 HSK
        provisioningId: "prov-dual-evm",
        label: "dual-orb-evm",
      });
      const solAddr = await treasury.provisionOrbAddress({
        sectorId: sector.id,
        providerConnectionId: pcSol.id,
        orbId,
        chainType: "solana",
        network: SOLANA_MAINNET,
        gasReserve: "0.05", // 0.05 SOL (9 decimals -> 50_000_000 lamports)
        provisioningId: "prov-dual-sol",
        label: "dual-orb-sol",
      });

      expect(evmAddr.address).toMatch(/^0x[0-9a-fA-F]{40}$/);
      expect(solAddr.address).toMatch(/^[1-9A-HJ-NP-Za-km-z]{32,44}$/);

      // Build wallet provider via createHostSignHandler
      const invocations = createInvocationRegistry();
      const hostSign = createHostSignHandler({
        db: () => db,
        getProviderForConnection: treasury.getProviderForConnection,
        invocations,
      });
      const provider = hostSign.buildWalletProvider();
      const threadScope = { orb_id: orbId, release_hash: releaseHash, thread: "dual-chain" };

      // 1) eth_chainId on EVM scope reaches EVM provider -> 0xb1 (177)
      const evmRes = await provider.handle(
        threadScope,
        { scope: HSK_MAINNET, request: { method: "eth_chainId" } },
        null,
      );
      expect("result" in evmRes).toBe(true);
      if ("result" in evmRes) expect(evmRes.result).toBe("0xb1");

      // 2) Solana request on approved Solana scope reaches Solana provider (4200 for unsupported solana:signMessage)
      const solRes = await provider.handle(
        threadScope,
        { scope: SOLANA_MAINNET, request: { method: "solana:signMessage" } },
        null,
      );
      expect("error" in solRes).toBe(true);
      if ("error" in solRes) {
        expect(solRes.error.code).toBe(4200);
        expect(solRes.error.message).toContain("solana:signMessage");
      }

      // 3) Solana scope NOT on the orb (devnet) gets 4100 before reaching provider
      const unapprovedRes = await provider.handle(
        threadScope,
        { scope: SOLANA_DEVNET, request: { method: "solana:signMessage" } },
        null,
      );
      expect("error" in unapprovedRes).toBe(true);
      if ("error" in unapprovedRes) expect(unapprovedRes.error.code).toBe(4100);

      // 4) Door networkFromAsset / orbGasReserveOf for spl: and native:solana:
      const splAsset = `spl:${SOLANA_MAINNET}:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v`;
      const nativeSol = `native:${SOLANA_MAINNET}`;
      expect(networkFromAsset(splAsset)).toBe(SOLANA_MAINNET);
      expect(networkFromAssets([splAsset, nativeSol])).toBe(SOLANA_MAINNET);
      expect(orbGasReserveOf(db, orbId, SOLANA_MAINNET)).toBe(50_000_000n);
      expect(orbGasReserveOf(db, orbId, HSK_MAINNET)).toBe(1_000_000_000_000_000_000n);
    } finally {
      db.close();
    }
  });

  test("P14 for both chain types: sector B treasury requests naming sector A's Solana address get 404 (folders, export, withdraw, add-network) and orb A's sandbox cannot reach sector B's network", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agx-sol-p14-"));
    tempDirs.push(dir);
    const db = openDatabase(join(dir, "host.sqlite"));
    try {
      migrate(db, MIGRATIONS);
      const now = Date.now();
      const masterKey = randomBytes(32);
      const systemSecrets = createSystemSecrets({ db: () => db, masterKey: async () => masterKey });
      const treasury = createTreasuryService({ db: () => db, systemSecrets });

      const { sector: secA } = createSector(db, { command_id: "cmd-p14-a", name: "Sector A", mode: "live" });
      const { sector: secB } = createSector(db, { command_id: "cmd-p14-b", name: "Sector B", mode: "live" });

      const pcA = await treasury.createProviderConnection(secA.id, { name: "Local A", provider: "local", config: {} });
      const pcB = await treasury.createProviderConnection(secB.id, { name: "Local B", provider: "local", config: {} });

      // Release declares mainnet + devnet; orb A is approved only on mainnet, orb B on devnet.
      const releaseHash = "sha256:p14-release";
      const manifest = {
        name: "sol-p14",
        version: "0.1.0",
        capabilities: { sign: { chains: [SOLANA_MAINNET, SOLANA_DEVNET] } },
      };
      db.query(
        `INSERT INTO thread_registry (hash, name, version, manifest, state, found_at)
         VALUES (?, 'sol-p14', '0.1.0', ?, 'installed', ?)`,
      ).run(releaseHash, JSON.stringify(manifest), now);

      db.query(
        `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
         VALUES (?, 'cmd-p14-orb-a', 'hash-p14-orb-a', 'orb-a', 'sol-p14', 'connected', ?)`,
      ).run(secA.id, now);
      const orbAId = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);

      db.query(
        `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
         VALUES (?, 'cmd-p14-orb-b', 'hash-p14-orb-b', 'orb-b', 'sol-p14', 'connected', ?)`,
      ).run(secB.id, now);
      const orbBId = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);

      const solAddrA = await treasury.provisionOrbAddress({
        sectorId: secA.id,
        providerConnectionId: pcA.id,
        orbId: orbAId,
        chainType: "solana",
        network: SOLANA_MAINNET,
        gasReserve: "0.05",
        provisioningId: "prov-p14-a",
        label: "orb-a-sol",
      });
      await treasury.provisionOrbAddress({
        sectorId: secB.id,
        providerConnectionId: pcB.id,
        orbId: orbBId,
        chainType: "solana",
        network: SOLANA_DEVNET,
        gasReserve: "0.05",
        provisioningId: "prov-p14-b",
        label: "orb-b-sol",
      });

      // 1) orbs: sector B's orbs do not include sector A's Solana address
      const orbsB = treasury.listOrbs(secB.id);
      const allAddrIdsB = orbsB.orbs.flatMap((o) => o.addresses.map((a) => a.id));
      expect(allAddrIdsB).not.toContain(solAddrA.id);

      // 2) export: sector B naming sector A's Solana addressId -> 404
      let exportErr: unknown;
      try {
        await treasury.exportKey(secB.id, { addressId: solAddrA.id, passphrase: "test-passphrase-123" });
      } catch (e) {
        exportErr = e;
      }
      expect(exportErr).toBeInstanceOf(Refusal);
      expect((exportErr as Refusal).status).toBe(404);

      // 3) add-network: sector B naming sector A's Solana addressId -> 404
      let addNetErr: unknown;
      try {
        await treasury.addAddressNetwork(secB.id, solAddrA.id, { network: SOLANA_DEVNET, gasReserve: "0.05" });
      } catch (e) {
        addNetErr = e;
      }
      expect(addNetErr).toBeInstanceOf(Refusal);
      expect((addNetErr as Refusal).status).toBe(404);

      // 4) withdraw: sector B naming sector A's orb -> 404
      let withdrawErr: unknown;
      try {
        await treasury.withdraw({
          sectorId: secB.id,
          orbId: orbAId,
          chain: SOLANA_MAINNET,
          asset: "SOL",
          amount: "1000000",
          toAddress: solAddrA.address,
        });
      } catch (e) {
        withdrawErr = e;
      }
      expect(withdrawErr).toBeInstanceOf(Refusal);
      expect((withdrawErr as Refusal).status).toBe(404);

      // 5) sandbox isolation: orb A's sandbox cannot reach sector B's approved network (devnet) -> 4100
      const invocations = createInvocationRegistry();
      const hostSign = createHostSignHandler({
        db: () => db,
        getProviderForConnection: treasury.getProviderForConnection,
        invocations,
      });
      const provider = hostSign.buildWalletProvider();
      const res = await provider.handle(
        { orb_id: orbAId, release_hash: releaseHash, thread: "sol-p14" },
        { scope: SOLANA_DEVNET, request: { method: "solana:signMessage" } },
        null,
      );
      expect("error" in res).toBe(true);
      if ("error" in res) expect(res.error.code).toBe(4100);
    } finally {
      db.close();
    }
  });

  test("restart recover() keeps EVM and Solana sends tied to their address and asks each of its own node only once", async () => {
    const dir = mkdtempSync(join(tmpdir(), "agx-sol-recover-"));
    tempDirs.push(dir);
    const db = openDatabase(join(dir, "host.sqlite"));
    try {
      migrate(db, MIGRATIONS);
      const now = Date.now();
      const masterKey = randomBytes(32);
      const systemSecrets = createSystemSecrets({ db: () => db, masterKey: async () => masterKey });
      const treasury = createTreasuryService({ db: () => db, systemSecrets });

      // Point EVM and Solana chains to distinct stub node URLs
      const EVM_NODE = "http://evm-stub.local";
      const SOL_NODE = "http://sol-stub.local";
      db.query("UPDATE chains SET nodes = ? WHERE caip2 = ?").run(JSON.stringify([EVM_NODE]), HSK_MAINNET);
      db.query("UPDATE chains SET nodes = ? WHERE caip2 = ?").run(JSON.stringify([SOL_NODE]), SOLANA_MAINNET);

      const { sector } = createSector(db, { command_id: "cmd-rec-sec", name: "Recover Sector", mode: "live" });
      const pc = await treasury.createProviderConnection(sector.id, { name: "Local Rec", provider: "local", config: {} });

      db.query(
        `INSERT INTO orbs (sector_id, command_id, command_hash, name, network, state, created_at)
         VALUES (?, 'cmd-rec-orb', 'hash-rec-orb', 'rec-orb', 'dual-chain', 'connected', ?)`,
      ).run(sector.id, now);
      const orbId = Number((db.query("SELECT last_insert_rowid() AS id").get() as { id: number }).id);

      const evmAddr = await treasury.provisionOrbAddress({
        sectorId: sector.id,
        providerConnectionId: pc.id,
        orbId,
        chainType: "eip155",
        network: HSK_MAINNET,
        gasReserve: "1000000000000000000",
        provisioningId: "prov-rec-evm",
        label: "rec-evm",
      });
      const solAddr = await treasury.provisionOrbAddress({
        sectorId: sector.id,
        providerConnectionId: pc.id,
        orbId,
        chainType: "solana",
        network: SOLANA_MAINNET,
        gasReserve: "0.05",
        provisioningId: "prov-rec-sol",
        label: "rec-sol",
      });

      // Seed one submitted EVM send and one submitted Solana send for the SAME orb
      const evmTxHash = "0x1111111111111111111111111111111111111111111111111111111111111111";
      const solSig = "5VERv8NMvzbJMEkV8xnrLkEaWRtSz9CosKDYjCJjBRnbJLgp8uirBgmQpjKhoR4tjF3ZpRzrFmBV6UjKdiSZkQUW";

      db.query(
        `INSERT INTO wallet_sends
         (id, action_id, seq, address_id, chain, intent_hash, handle_kind, handle_id, tx_hash, state, created_at, updated_at)
         VALUES (?, 'act-evm', 1, ?, ?, 'hash-evm', 'tx', ?, ?, 'submitted', ?, ?)`,
      ).run("send-evm-1", evmAddr.id, HSK_MAINNET, evmTxHash, evmTxHash, now, now);

      db.query(
        `INSERT INTO wallet_sends
         (id, action_id, seq, address_id, chain, intent_hash, handle_kind, handle_id, tx_hash, state, created_at, updated_at)
         VALUES (?, 'act-sol', 1, ?, ?, 'hash-sol', 'tx', ?, ?, 'submitted', ?, ?)`,
      ).run("send-sol-1", solAddr.id, SOLANA_MAINNET, solSig, solSig, now, now);

      const calls: Array<{ url: string; method: string }> = [];
      const stubFetch = (async (url: unknown, init?: RequestInit) => {
        const u = String(url);
        const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; method?: string };
        const method = body.method ?? "";
        calls.push({ url: u, method });
        if (u === EVM_NODE && method === "eth_getTransactionReceipt") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id ?? 1,
            result: {
              status: "0x1",
              transactionHash: evmTxHash,
              blockNumber: "0x10",
              gasUsed: "0x5208",
              effectiveGasPrice: "0x3b9aca00",
            },
          });
        }
        if (u === SOL_NODE && method === "getSignatureStatuses") {
          return Response.json({
            jsonrpc: "2.0",
            id: body.id ?? 1,
            result: {
              context: { slot: 12345 },
              value: [{ slot: 12345, confirmations: null, err: null, confirmationStatus: "finalized" }],
            },
          });
        }
        throw new Error(`Unexpected RPC call: ${u} ${method}`);
      }) as unknown as typeof fetch;

      const store = createSqliteWalletStore(() => db, stubFetch);
      const result = await recover({
        store,
        getProvider: treasury.getProviderForConnection,
      });

      expect(result.checked).toBe(2);
      expect(result.settled).toBe(2);
      expect(result.stillPending).toBe(0);

      // Each send was asked of its own node ONLY ONCE
      const evmCalls = calls.filter((c) => c.url === EVM_NODE);
      const solCalls = calls.filter((c) => c.url === SOL_NODE);
      expect(evmCalls).toHaveLength(1);
      expect(evmCalls[0]!.method).toBe("eth_getTransactionReceipt");
      expect(solCalls).toHaveLength(1);
      expect(solCalls[0]!.method).toBe("getSignatureStatuses");

      // Both rows are confirmed and remain tied to their own address_id
      const rows = db
        .query<{ id: string; address_id: string; chain: string; state: string }, []>(
          "SELECT id, address_id, chain, state FROM wallet_sends ORDER BY id",
        )
        .all();
      expect(rows).toEqual([
        { id: "send-evm-1", address_id: evmAddr.id, chain: HSK_MAINNET, state: "confirmed" },
        { id: "send-sol-1", address_id: solAddr.id, chain: SOLANA_MAINNET, state: "confirmed" },
      ]);
    } finally {
      db.close();
    }
  });
});
