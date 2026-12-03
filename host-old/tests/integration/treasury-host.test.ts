import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { MIGRATIONS } from "../../src/infrastructure/migrations";
import { createSystemSecrets } from "../../src/sandbox/secrets";
import { createTreasuryService } from "../../src/wallet/treasury-service";
import { createSector, archiveSector } from "../../src/tradespace/sectors";
import { createOrb, checkCreateOrb, archiveOrb } from "../../src/tradespace/orbs";
import { installSectorThread } from "../../src/tradespace/sector-threads";
import { EngineRegistry, localEnginePlugin, openfortEnginePlugin } from "@agentix/wallet";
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

      const registry = new EngineRegistry();
      registry.register(localEnginePlugin);
      registry.register(openfortEnginePlugin);

      const treasury = createTreasuryService({ db: () => db, systemSecrets, registry });
      try {
      // Create local wallet
      const localWallet = await treasury.createWallet({
        name: "Local Treasury",
        engine: "local",
        config: { passphrase: LOCAL_PASSPHRASE },
      });
      expect(localWallet.engine).toBe("local");
      expect(localWallet.health.ok).toBe(true);
      expect(localWallet.addresses.length).toBe(1);
      expect(localWallet.addresses[0]!.address).toMatch(/^0x[0-9a-fA-F]{40}$/);

      // Create openfort wallet
      const openfortWallet = await treasury.createWallet({
        name: "Openfort Treasury",
        engine: "openfort",
        config: {
          apiSecretKey: OPENFORT_SECRET,
          walletSecret: OPENFORT_WALLET_SECRET,
          baseUrl: `http://127.0.0.1:${mockServer.port}`,
        },
      });
      expect(openfortWallet.engine).toBe("openfort");
      expect(openfortWallet.health.ok).toBe(true);
      // EVM only: Openfort no longer claims Solana until 12.3l proves it signs Solana (wallet-folders.md section 5, bug 2).
      expect(openfortWallet.addresses.length).toBe(1);
      expect(openfortWallet.addresses[0]!.family).toBe("eip155");
      expect(openfortWallet.addresses[0]!.address).toMatch(/^0x[0-9a-fA-F]{40}$/);

      // Verify zero secret leaks across all serialized API responses and treasury_accounts.config
      const serialized = JSON.stringify({
        engines: treasury.listEngines(),
        wallets: treasury.listWallets(),
        localDetail: treasury.getWallet(localWallet.id),
        openfortDetail: treasury.getWallet(openfortWallet.id),
        dbRows: db.query("SELECT * FROM treasury_accounts").all(),
      });
      expect(serialized).not.toContain(OPENFORT_SECRET);
      expect(serialized).not.toContain(OPENFORT_WALLET_SECRET);
      expect(serialized).not.toContain(LOCAL_PASSPHRASE);
      expect(serialized).not.toContain("privateKey");

      // Verify secrets are stored encrypted in system_secrets
      const storedKey = await systemSecrets.get(
        { scope: "sys:treasury", owner_id: openfortWallet.id },
        "apiSecretKey"
      );
      expect(storedKey).toBe(OPENFORT_SECRET);
      } finally {
        mockServer.stop(true);
      }
    } finally {
      db.close();
    }
  });

  test("3. create 2 wallet orbs from 1 treasury wallet -> 2 distinct addresses; archive preserves wallet_accounts", async () => {
    const { db, systemSecrets } = setupDb();
    try {
      const treasury = createTreasuryService({ db: () => db, systemSecrets });
      const wallet = await treasury.createWallet({
        name: "Main Local",
        engine: "local",
        config: {},
      });

      const { sector } = createSector(db, { command_id: "sec-live-0001", name: "Live", mode: "live" });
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

      const acct1 = await treasury.provisionOrbWallet({
        treasuryAccountId: wallet.id,
        orbId: orb1.id,
        family: "eip155",
        gasReserve: "1000000000000000000",
        provisioningId: "prov-orb-1",
      });
      const acct2 = await treasury.provisionOrbWallet({
        treasuryAccountId: wallet.id,
        orbId: orb2.id,
        family: "eip155",
        gasReserve: "1000000000000000000",
        provisioningId: "prov-orb-2",
      });

      expect(acct1.address).not.toBe(acct2.address);
      expect(acct1.orb_id).toBe(orb1.id);
      expect(acct2.orb_id).toBe(orb2.id);

      // Archiving an orb leaves its wallet_accounts row intact
      archiveOrb(db, orb1.id);
      const stillThere = db
        .query("SELECT * FROM wallet_accounts WHERE id = ?")
        .get(acct1.id) as { id: string; orb_id: number } | null;
      expect(stillThere).not.toBeNull();
      expect(stillThere!.orb_id).toBe(orb1.id);
    } finally {
      db.close();
    }
  });

  test("4. crash injected between engine.createAccount and orb DB insert -> retry with same provisioning_id gives 1 orb + 1 bound account", async () => {
    const { db, systemSecrets } = setupDb();
    try {
      const treasury = createTreasuryService({ db: () => db, systemSecrets });
      const wallet = await treasury.createWallet({
        name: "Crash Test Local",
        engine: "local",
        config: {},
      });
      const { sector } = createSector(db, { command_id: "sec-crash-0001", name: "Live", mode: "live" });
      installSectorThread(db, sector.id, "hsk-chain");

      // Step 1: Engine creates account with orb_id = null, then simulated crash before orb insert
      const firstAcct = await treasury.provisionOrbWallet({
        treasuryAccountId: wallet.id,
        orbId: null,
        family: "eip155",
        provisioningId: "prov-crash-retry-1",
      });
      expect(firstAcct.orb_id).toBeNull();

      // Step 2: Retry with the same provisioning_id + create orb + bind
      const retriedAcct = await treasury.provisionOrbWallet({
        treasuryAccountId: wallet.id,
        orbId: null,
        family: "eip155",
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

      // Verify zero orphans: exactly 1 orb account exists
      const orbAccounts = db
        .query("SELECT * FROM wallet_accounts WHERE role = 'orb'")
        .all();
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
        .query("SELECT * FROM wallet_accounts WHERE orb_id = ?")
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
      expect(body.chains.map((c) => c.caip2)).toEqual(["eip155:133", "eip155:177"]);
    } finally {
      await host.stop();
    }
  });

  test("7. M3 (Bug 5): checkCreateOrb refuses archived sector before engine.createAccount; releaseUnboundProvisionedAccount cleans up unbound rows", async () => {
    const { db } = setupDb();
    try {
      const masterKey = randomBytes(32);
      const systemSecrets = createSystemSecrets({ db: () => db, masterKey: async () => masterKey });
      let createAccountCalls = 0;
      const countingLocal = {
        descriptor: localEnginePlugin.descriptor,
        connect(ctx: Parameters<typeof localEnginePlugin.connect>[0]) {
          const inner = localEnginePlugin.connect(ctx);
          return {
            descriptor: inner.descriptor,
            health: () => inner.health(),
            prepare: (req: Parameters<typeof inner.prepare>[0]) => inner.prepare(req),
            submit: (p: Parameters<typeof inner.submit>[0]) => inner.submit(p),
            status: (id: string, chain: Parameters<typeof inner.status>[1]) => inner.status(id, chain),
            async createAccount(req: Parameters<typeof inner.createAccount>[0]) {
              createAccountCalls++;
              return inner.createAccount(req);
            },
          };
        },
      };
      const registry = new EngineRegistry().register(countingLocal);
      const treasury = createTreasuryService({ db: () => db, systemSecrets, registry });
      const wallet = await treasury.createWallet({ name: "M3 Treasury", engine: "local", config: {} });
      const callsAfterWallet = createAccountCalls;

      const { sector } = createSector(db, { command_id: "cmd-m3-sec", name: "M3 Archived", mode: "live" });
      installSectorThread(db, sector.id, "hsk-chain");
      archiveSector(db, sector.id);

      // (a) Archived sector is refused by checkCreateOrb BEFORE provisioning -> 0 engine calls, 0 orb wallet rows
      expect(() =>
        checkCreateOrb(db, {
          command_id: "cmd-m3-orb-archived",
          sector_id: sector.id,
          name: "Should Refuse",
          network: "hsk-chain",
        }),
      ).toThrow(/archived/i);
      expect(createAccountCalls).toBe(callsAfterWallet);
      const unboundBefore = db
        .query("SELECT COUNT(*) AS n FROM wallet_accounts WHERE role = 'orb'")
        .get() as { n: number };
      expect(unboundBefore.n).toBe(0);

      // (b) If provisioning succeeded and a later step failed, releaseUnboundProvisionedAccount removes
      //     the unbound row (orb_id IS NULL) so retry with same provisioning_id succeeds cleanly.
      const { sector: liveSec } = createSector(db, { command_id: "cmd-m3-live", name: "M3 Live", mode: "live" });
      installSectorThread(db, liveSec.id, "hsk-chain");
      const prov1 = await treasury.provisionOrbWallet({
        treasuryAccountId: wallet.id,
        orbId: null,
        family: "eip155",
        provisioningId: "cmd-m3-retry",
        label: "Retry Orb",
      });
      treasury.releaseUnboundProvisionedAccount("cmd-m3-retry");
      const afterRelease = db
        .query("SELECT COUNT(*) AS n FROM wallet_accounts WHERE provisioning_id = 'cmd-m3-retry'")
        .get() as { n: number };
      expect(afterRelease.n).toBe(0);

      // Retry with same provisioning_id gives back the same address from the engine's idempotency key
      const prov2 = await treasury.provisionOrbWallet({
        treasuryAccountId: wallet.id,
        orbId: null,
        family: "eip155",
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
});
