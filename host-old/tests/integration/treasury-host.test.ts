import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { MIGRATIONS } from "../../src/infrastructure/migrations";
import { createSystemSecrets } from "../../src/sandbox/secrets";
import { createTreasuryService } from "../../src/wallet/treasury-service";
import { openRetiredAddressIssue } from "../../src/reflex/adjustments";
import { createSector, archiveSector } from "../../src/tradespace/sectors";
import { createOrb, checkCreateOrb, archiveOrb } from "../../src/tradespace/orbs";
import { installSectorThread } from "../../src/tradespace/sector-threads";
import { ProviderRegistry, localProviderPlugin, openfortProviderPlugin } from "@agentix/wallet";
import { createHost } from "../../src/composition/host";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function setupDb() {
  const dir = makeTempDir("agentix-treasury-");
  const db = openDatabase(join(dir, "host.db"));
  migrate(db, MIGRATIONS);
  // Seed a minimal trusted network thread so createOrb succeeds in unit tests.
  const paperManifest = JSON.stringify({
    name: "paper-net",
    version: "1.0.0",
    author: "agentix",
    hosts: [],
    permissions: [],
    capabilities: { simulated: true },
    network: { id: "paper-net", custody: "thread" },
    account: "paper",
  });
  const liveManifest = JSON.stringify({
    name: "hsk-chain",
    version: "1.0.0",
    author: "agentix",
    hosts: [],
    permissions: ["wallet"],
    capabilities: { sign: { chains: ["eip155:133"], standards: ["eip1559"], contracts: [] } },
    network: { id: "hsk-chain", custody: "wallet" },
    account: "live",
  });
  db.query(
    `INSERT INTO thread_registry (hash, name, version, manifest, state, trusted_by, found_at)
     VALUES ('hash-paper-net', 'paper-net', '1.0.0', ?, 'installed', 'bundled', ?),
            ('hash-hsk-chain', 'hsk-chain', '1.0.0', ?, 'installed', 'bundled', ?)`
  ).run(paperManifest, Date.now(), liveManifest, Date.now());

  const masterKey = randomBytes(32);
  const systemSecrets = createSystemSecrets({
    db: () => db,
    masterKey: async () => masterKey,
  });
  return { dir, db, systemSecrets };
}

describe("12.3c/d Host Treasury, Migration 0047 & Orb Wallet Provisioning", () => {
  test("1 & 2. create wallet on local + HTTP-mocked openfort; verify treasury address, health, and zero secret leaks", async () => {
    const { db, systemSecrets } = setupDb();
    try {
      const OPENFORT_SECRET = "sk_test_super_secret_openfort_key_999";
      const ecKey = generateKeyPairSync("ec", { namedCurve: "P-256" });
      const OPENFORT_WALLET_SECRET = ecKey.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64");
      const LOCAL_PASSPHRASE = "ultra_secret_local_passphrase_888";

      let mockCounter = 0;
      const mockServer = Bun.serve({
        port: 0,
        fetch(req) {
          const url = new URL(req.url);
          if (url.pathname.includes("/accounts") && req.method === "POST") {
            mockCounter++;
            const addr = `0x${mockCounter.toString(16).padStart(40, "a")}`;
            return Response.json({ id: `acc_mock_${mockCounter}`, address: addr, chainType: "EVM" });
          }
          return Response.json({ data: [] });
        },
      });

      const registry = new ProviderRegistry();
      registry.register(localProviderPlugin);
      registry.register(openfortProviderPlugin);

      const { sector } = createSector(db, { command_id: "sec-providers-0001", name: "Live", mode: "live" });
      const treasury = createTreasuryService({ db: () => db, systemSecrets, registry });
      try {
      // Create local provider connection
      const localConn = await treasury.createProviderConnection(sector.id, {
        name: "Local Treasury",
        provider: "local",
        config: { passphrase: LOCAL_PASSPHRASE },
      });
      expect(localConn.provider).toBe("local");
      expect(localConn.health.ok).toBe(true);
      expect(localConn.sectorId).toBe(sector.id);

      // Create openfort provider connection
      const openfortConn = await treasury.createProviderConnection(sector.id, {
        name: "Openfort Treasury",
        provider: "openfort",
        config: {
          apiSecretKey: OPENFORT_SECRET,
          walletSecret: OPENFORT_WALLET_SECRET,
          baseUrl: `http://127.0.0.1:${mockServer.port}`,
        },
      });
      expect(openfortConn.provider).toBe("openfort");
      expect(openfortConn.health.ok).toBe(true);
      expect(Object.keys(openfortConn.chainTypes)).toEqual(["eip155"]);

      // Verify zero secret leaks across all serialized API responses and provider_connections.config
      const serialized = JSON.stringify({
        providers: treasury.listProviders(),
        connections: treasury.listProviderConnections(sector.id),
        localDetail: treasury.getProviderConnection(sector.id, localConn.id),
        openfortDetail: treasury.getProviderConnection(sector.id, openfortConn.id),
        dbRows: db.query("SELECT * FROM provider_connections").all(),
      });
      expect(serialized).not.toContain(OPENFORT_SECRET);
      expect(serialized).not.toContain(OPENFORT_WALLET_SECRET);
      expect(serialized).not.toContain(LOCAL_PASSPHRASE);
      expect(serialized).not.toContain("privateKey");

      // Verify secrets are stored encrypted in system_secrets
      const storedKey = await systemSecrets.get(
        { scope: "sys:treasury", owner_id: openfortConn.id },
        "apiSecretKey"
      );
      expect(storedKey).toBe(OPENFORT_SECRET);

      // P14: asking another sector for this provider connection returns 404
      const { sector: otherSector } = createSector(db, { command_id: "sec-other-0001", name: "Other", mode: "live" });
      expect(() => treasury.getProviderConnection(otherSector.id, localConn.id)).toThrow(/not found/i);
      } finally {
        mockServer.stop(true);
      }
    } finally {
      db.close();
    }
  });

  test("3. create 2 wallet orbs from 1 provider connection -> 2 distinct addresses; archive preserves orb_addresses; P16 archived sector orbs readable; P17 second live EVM address refused", async () => {
    const { db, systemSecrets } = setupDb();
    try {
      const treasury = createTreasuryService({ db: () => db, systemSecrets });
      const { sector } = createSector(db, { command_id: "sec-live-0001", name: "Live", mode: "live" });
      const conn = await treasury.createProviderConnection(sector.id, {
        name: "Main Local",
        provider: "local",
        config: {},
      });

      installSectorThread(db, sector.id, "hsk-chain");
      const { orb: orb1 } = createOrb(db, {
        command_id: "orb-live-0001",
        sector_id: sector.id,
        name: "Orb One",
        network: "hsk-chain",
      });
      const { orb: orb2 } = createOrb(db, {
        command_id: "orb-live-0002",
        sector_id: sector.id,
        name: "Orb Two",
        network: "hsk-chain",
      });

      const acct1 = await treasury.provisionOrbAddress({
        sectorId: sector.id,
        providerConnectionId: conn.id,
        orbId: orb1.id,
        chainType: "eip155",
        network: "eip155:177",
        gasReserve: "1000000000000000000",
        provisioningId: "prov-orb-1",
      });
      const acct2 = await treasury.provisionOrbAddress({
        sectorId: sector.id,
        providerConnectionId: conn.id,
        orbId: orb2.id,
        chainType: "eip155",
        network: "eip155:177",
        gasReserve: "1000000000000000000",
        provisioningId: "prov-orb-2",
      });

      expect(acct1.address).not.toBe(acct2.address);
      expect(acct1.orb_id).toBe(orb1.id);
      expect(acct2.orb_id).toBe(orb2.id);

      // P17: a second live EVM address for the same orb is refused by the unique index
      await expect(
        treasury.provisionOrbAddress({
          sectorId: sector.id,
          providerConnectionId: conn.id,
          orbId: orb1.id,
          chainType: "eip155",
          network: "eip155:177",
          provisioningId: "prov-orb-1-dup",
        }),
      ).rejects.toThrow(/UNIQUE/i);

      // Archiving an orb leaves its orb_addresses row intact
      archiveOrb(db, orb1.id);
      const stillThere = db
        .query("SELECT * FROM orb_addresses WHERE id = ?")
        .get(acct1.id) as { id: string; orb_id: number } | null;
      expect(stillThere).not.toBeNull();
      expect(stillThere!.orb_id).toBe(orb1.id);

      // P16: archived sector orbs remain readable
      archiveOrb(db, orb2.id);
      archiveSector(db, sector.id);
      const orbs = treasury.listOrbs(sector.id);
      expect(orbs.orbs.length).toBe(2);
      expect(orbs.orbs[0]!.addresses[0]!.networks[0]!.network).toBe("eip155:177");
      expect(orbs.orbs[0]!.addresses[0]!.networks[0]!.gasReserve).toBe("1000000000000000000");
    } finally {
      db.close();
    }
  });

  test("4. crash injected between provider.createAddress and orb DB insert -> retry with same provisioning_id gives 1 orb + 1 bound account", async () => {
    const { db, systemSecrets } = setupDb();
    try {
      const treasury = createTreasuryService({ db: () => db, systemSecrets });
      const { sector } = createSector(db, { command_id: "sec-crash-0001", name: "Live", mode: "live" });
      const conn = await treasury.createProviderConnection(sector.id, {
        name: "Crash Test Local",
        provider: "local",
        config: {},
      });
      installSectorThread(db, sector.id, "hsk-chain");

      // Step 1: Provider creates address with orb_id = null, then simulated crash before orb insert
      const firstAcct = await treasury.provisionOrbAddress({
        sectorId: sector.id,
        providerConnectionId: conn.id,
        orbId: null,
        chainType: "eip155",
        network: "eip155:177",
        provisioningId: "prov-crash-retry-1",
      });
      expect(firstAcct.orb_id).toBeNull();

      // Step 2: Retry with the same provisioning_id + create orb + bind
      const retriedAcct = await treasury.provisionOrbAddress({
        sectorId: sector.id,
        providerConnectionId: conn.id,
        orbId: null,
        chainType: "eip155",
        network: "eip155:177",
        provisioningId: "prov-crash-retry-1",
      });
      expect(retriedAcct.id).toBe(firstAcct.id);
      expect(retriedAcct.address).toBe(firstAcct.address);

      const { orb } = createOrb(db, {
        command_id: "orb-crash-retry-1",
        sector_id: sector.id,
        name: "Recovered Orb",
        network: "hsk-chain",
      });
      const bound = treasury.bindProvisionedAccount("prov-crash-retry-1", orb.id);
      expect(bound?.id).toBe(firstAcct.id);
      expect(bound?.orb_id).toBe(orb.id);

      // Verify zero orphans: exactly 1 orb address exists
      const orbAccounts = db.query("SELECT * FROM orb_addresses").all();
      expect(orbAccounts.length).toBe(1);
    } finally {
      db.close();
    }
  });

  test("5. paper orb created with no wallet", async () => {
    const { db } = setupDb();
    try {
      const { sector } = createSector(db, { command_id: "sec-paper-0001", name: "Paper", mode: "paper" });
      installSectorThread(db, sector.id, "paper-net");
      const { orb } = createOrb(db, {
        command_id: "orb-paper-0001",
        sector_id: sector.id,
        name: "Paper Orb",
        network: "paper-net",
      });
      const accounts = db
        .query("SELECT * FROM orb_addresses WHERE orb_id = ?")
        .all(orb.id);
      expect(accounts.length).toBe(0);
    } finally {
      db.close();
    }
  });

  test("6. host boots cleanly on fresh temp AGENTIX_DATA_DIR with migration 0047", async () => {
    const dataDir = makeTempDir("agentix-boot-0047-");
    const host = createHost(
      {
        dataDir,
        threadsDir: join(dataDir, "threads"),
        port: 0,
        model: null,
        devMode: true,
        drainMs: 100,
        scoutMs: 60_000,
      },
      {
        threads: null,
        masterKey: async () => randomBytes(32),
      }
    );
    await host.start();
    try {
      expect(host.status().state).toBe("open");
      const token = (await Bun.file(join(dataDir, "api.token")).text()).trim();
      const res = await fetch(`http://127.0.0.1:${host.status().port}/treasury/chains`, {
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { chains: { caip2: string }[] };
      expect(body.chains.map((c) => c.caip2)).toEqual([
        "eip155:133",
        "eip155:177",
        "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp",
        "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1",
      ]);
    } finally {
      await host.stop();
    }
  });

  test("7. M3 (Bug 5): checkCreateOrb refuses archived sector before provider.createAddress; releaseUnboundProvisionedAccount cleans up unbound rows", async () => {
    const { db } = setupDb();
    try {
      const masterKey = randomBytes(32);
      const systemSecrets = createSystemSecrets({ db: () => db, masterKey: async () => masterKey });
      let createAddressCalls = 0;
      const countingLocal = {
        descriptor: localProviderPlugin.descriptor,
        connect(ctx: Parameters<typeof localProviderPlugin.connect>[0]) {
          const inner = localProviderPlugin.connect(ctx);
          return {
            descriptor: inner.descriptor,
            health: () => inner.health(),
            covers: (ct: Parameters<typeof inner.covers>[0], net: Parameters<typeof inner.covers>[1]) => inner.covers(ct, net),
            sign: inner.sign ? (ct: Parameters<NonNullable<typeof inner.sign>>[0], u: Parameters<NonNullable<typeof inner.sign>>[1]) => inner.sign!(ct, u) : undefined,
            status: (id: string, chain: Parameters<typeof inner.status>[1]) => inner.status(id, chain),
            async createAddress(req: Parameters<typeof inner.createAddress>[0]) {
              createAddressCalls++;
              return inner.createAddress(req);
            },
          };
        },
      };
      const registry = new ProviderRegistry().register(countingLocal);
      const treasury = createTreasuryService({ db: () => db, systemSecrets, registry });

      const { sector } = createSector(db, { command_id: "cmd-m3-sec", name: "M3 Archived", mode: "live" });
      installSectorThread(db, sector.id, "hsk-chain");
      archiveSector(db, sector.id);

      // (a) Archived sector is refused by checkCreateOrb BEFORE provisioning -> 0 provider calls, 0 orb_addresses rows
      expect(() =>
        checkCreateOrb(db, {
          command_id: "cmd-m3-orb-archived",
          sector_id: sector.id,
          name: "Should Refuse",
          network: "hsk-chain",
        }),
      ).toThrow(/archived/i);
      expect(createAddressCalls).toBe(0);
      const unboundBefore = db
        .query("SELECT COUNT(*) AS n FROM orb_addresses")
        .get() as { n: number };
      expect(unboundBefore.n).toBe(0);

      // (b) If provisioning succeeded and a later step failed, releaseUnboundProvisionedAccount removes
      //     the unbound row (orb_id IS NULL) so retry with same provisioning_id succeeds cleanly.
      const { sector: liveSec } = createSector(db, { command_id: "cmd-m3-live", name: "M3 Live", mode: "live" });
      const conn = await treasury.createProviderConnection(liveSec.id, { name: "M3 Treasury", provider: "local", config: {} });
      installSectorThread(db, liveSec.id, "hsk-chain");
      const prov1 = await treasury.provisionOrbAddress({
        sectorId: liveSec.id,
        providerConnectionId: conn.id,
        orbId: null,
        chainType: "eip155",
        network: "eip155:177",
        provisioningId: "cmd-m3-retry",
        label: "Retry Orb",
      });
      treasury.releaseUnboundProvisionedAccount("cmd-m3-retry");
      const afterRelease = db
        .query("SELECT COUNT(*) AS n FROM orb_addresses WHERE provisioning_id = 'cmd-m3-retry'")
        .get() as { n: number };
      expect(afterRelease.n).toBe(0);

      // Retry with same provisioning_id gives back the same address from the provider's idempotency key
      const prov2 = await treasury.provisionOrbAddress({
        sectorId: liveSec.id,
        providerConnectionId: conn.id,
        orbId: null,
        chainType: "eip155",
        network: "eip155:177",
        provisioningId: "cmd-m3-retry",
        label: "Retry Orb",
      });
      expect(prov2.address).toBe(prov1.address);
      const { orb } = createOrb(db, {
        command_id: "cmd-m3-retry",
        sector_id: liveSec.id,
        name: "Retry Orb",
        network: "hsk-chain",
      });
      const bound = treasury.bindProvisionedAccount("cmd-m3-retry", orb.id);
      expect(bound?.orb_id).toBe(orb.id);
      expect(bound?.address).toBe(prov1.address);
    } finally {
      db.close();
    }
  });

  test("8. M0: retired-address boot check raises one money_at_retired_address issue, dedupes on second run, and raises none for zero balance", async () => {
    const { db, systemSecrets } = setupDb();
    try {
      const { sector } = createSector(db, { command_id: "cmd-m0-sec", name: "M0 Live", mode: "live" });
      const now = Date.now();
      db.query(
        `INSERT INTO provider_connections (id, sector_id, name, provider, config, created_at)
         VALUES ('pc_m0', ?, 'M0 Local', 'local', '{}', ?)`,
      ).run(sector.id, now);
      db.query(
        `INSERT INTO retired_addresses (id, address, chain_type, provider_connection_id, provider_ref, retired_at)
         VALUES ('ra_funded', '0x1111111111111111111111111111111111111111', 'eip155', 'pc_m0', 'ref_1', ?),
                ('ra_empty',  '0x2222222222222222222222222222222222222222', 'eip155', 'pc_m0', 'ref_2', ?)`,
      ).run(now, now);

      const stubFetch = (async (_url: unknown, init?: RequestInit) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { id?: number; params?: string[] };
        const addr = (body.params?.[0] ?? "").toLowerCase();
        const result = addr === "0x1111111111111111111111111111111111111111" ? "0xde0b6b3a7640000" : "0x0";
        return Response.json({ jsonrpc: "2.0", id: body.id ?? 1, result });
      }) as unknown as typeof fetch;

      const treasury = createTreasuryService({ db: () => db, systemSecrets, fetchImpl: stubFetch });
      await treasury.checkRetiredAddressesBalances((f) => openRetiredAddressIssue(db, f));

      const issues1 = db
        .query<{ key: string; kind: string; summary: string }, []>(
          "SELECT key, kind, summary FROM issues WHERE kind = 'money_at_retired_address' ORDER BY key",
        )
        .all();
      // 2 default chains (eip155:133, eip155:177) x 1 funded retired address = 2 issues; 0 for ra_empty
      expect(issues1.length).toBe(2);
      expect(issues1.every((i) => i.key.startsWith("retired:ra_funded:"))).toBe(true);

      // Second boot: deduped by key, no new issues raised
      await treasury.checkRetiredAddressesBalances((f) => openRetiredAddressIssue(db, f));
      const issues2 = db
        .query<{ key: string }, []>("SELECT key FROM issues WHERE kind = 'money_at_retired_address'")
        .all();
      expect(issues2.length).toBe(2);
    } finally {
      db.close();
    }
  });

  test("9. listOrbs filters out non-treasury orbs while keeping wallet-custody and funded archived orbs", async () => {
    const { db, systemSecrets } = setupDb();
    try {
      const treasury = createTreasuryService({ db: () => db, systemSecrets });
      const { sector } = createSector(db, { command_id: "cmd-f-sec", name: "Treasury Filter", mode: "live" });
      const { sector: paperSector } = createSector(db, { command_id: "cmd-f-paper-sec", name: "Paper Filter", mode: "paper" });
      const now = Date.now();

      // Seed a CEX thread (custody: "thread") in thread_registry; paper-net and hsk-chain are seeded by setupDb().
      db.query(
        `INSERT INTO thread_registry (hash, name, version, manifest, state, found_at)
         VALUES ('hash-cex', 'binance-testnet', '1.0.0', ?, 'installed', ?)`,
      ).run(
        JSON.stringify({
          name: "binance-testnet",
          version: "1.0.0",
          author: "agentix",
          description: "CEX testnet",
          hosts: [],
          permissions: [],
          network: { id: "binance-testnet", custody: "thread" },
        }),
        now,
      );
      const paperHash = (
        db.query("SELECT hash FROM thread_registry WHERE name = 'paper-net' AND state = 'installed'").get() as { hash: string }
      ).hash;
      const walletHash = (
        db.query("SELECT hash FROM thread_registry WHERE name = 'hsk-chain' AND state = 'installed'").get() as { hash: string }
      ).hash;

      // Seed instances for paper, cex, and wallet orbs
      const paperInst = db
        .query("INSERT INTO instances (sector_id, thread, release_hash, state, created_at) VALUES (?, 'paper-net', ?, 'attached', ?) RETURNING id")
        .get(paperSector.id, paperHash, now) as { id: number };
      const cexInst = db
        .query("INSERT INTO instances (sector_id, thread, release_hash, state, created_at) VALUES (?, 'binance-testnet', 'hash-cex', 'attached', ?) RETURNING id")
        .get(sector.id, now) as { id: number };
      const walletInst = db
        .query("INSERT INTO instances (sector_id, thread, release_hash, state, created_at) VALUES (?, 'hsk-chain', ?, 'attached', ?) RETURNING id")
        .get(sector.id, walletHash, now) as { id: number };

      // Install threads in their respective sectors before creating orbs
      installSectorThread(db, paperSector.id, "paper-net");
      installSectorThread(db, sector.id, "binance-testnet");
      installSectorThread(db, sector.id, "hsk-chain");

      // 1. Paper orb (custody: thread, no addresses) -> excluded
      const { orb: paperOrb } = createOrb(db, {
        command_id: "cmd-f-paper",
        sector_id: paperSector.id,
        name: "Paper Orb",
        network: "paper-net",
      });
      db.query("UPDATE orbs SET instance_id = ? WHERE id = ?").run(paperInst.id, paperOrb.id);
      expect(treasury.listOrbs(paperSector.id).orbs).toHaveLength(0);

      // 2. CEX orb (custody: thread, no addresses) -> excluded
      const { orb: cexOrb } = createOrb(db, {
        command_id: "cmd-f-cex",
        sector_id: sector.id,
        name: "Binance Orb",
        network: "binance-testnet",
      });
      db.query("UPDATE orbs SET instance_id = ? WHERE id = ?").run(cexInst.id, cexOrb.id);

      // 3. Active wallet-custody orb with no addresses yet -> included
      const { orb: walletOrb } = createOrb(db, {
        command_id: "cmd-f-wallet",
        sector_id: sector.id,
        name: "Wallet Orb",
        network: "hsk-chain",
      });
      db.query("UPDATE orbs SET instance_id = ? WHERE id = ?").run(walletInst.id, walletOrb.id);

      // 4. Active wallet-custody orb with instance_id NULL (fallback by o.network) -> included
      const { orb: fallbackWalletOrb } = createOrb(db, {
        command_id: "cmd-f-wallet-fb",
        sector_id: sector.id,
        name: "Fallback Wallet Orb",
        network: "hsk-chain",
      });

      // 5. Archived wallet orb WITH an active address -> included (P16)
      const { orb: archivedFundedOrb } = createOrb(db, {
        command_id: "cmd-f-arch-funded",
        sector_id: sector.id,
        name: "Archived Funded Orb",
        network: "hsk-chain",
      });
      db.query("UPDATE orbs SET instance_id = ?, state = 'archived' WHERE id = ?").run(walletInst.id, archivedFundedOrb.id);
      db.query(
        `INSERT INTO provider_connections (id, sector_id, name, provider, config, created_at)
         VALUES ('pc_filter', ?, 'Local', 'local', '{}', ?)`,
      ).run(sector.id, now);
      db.query(
        `INSERT INTO orb_addresses (id, sector_id, orb_id, chain_type, provider_connection_id, provider_ref, address, account_type, created_at)
         VALUES ('oa_arch', ?, ?, 'eip155', 'pc_filter', 'ref_arch', '0x3333333333333333333333333333333333333333', 'eoa', ?)`,
      ).run(sector.id, archivedFundedOrb.id, now);

      // 6. Archived wallet orb with NO addresses -> excluded
      const { orb: archivedEmptyOrb } = createOrb(db, {
        command_id: "cmd-f-arch-empty",
        sector_id: sector.id,
        name: "Archived Empty Orb",
        network: "hsk-chain",
      });
      db.query("UPDATE orbs SET instance_id = ?, state = 'archived' WHERE id = ?").run(walletInst.id, archivedEmptyOrb.id);

      const orbs = treasury.listOrbs(sector.id);
      const ids = orbs.orbs.map((o) => o.orbId);
      expect(ids).toEqual([walletOrb.id, fallbackWalletOrb.id, archivedFundedOrb.id]);
      expect(ids).not.toContain(paperOrb.id);
      expect(ids).not.toContain(cexOrb.id);
      expect(ids).not.toContain(archivedEmptyOrb.id);
    } finally {
      db.close();
    }
  });
});
