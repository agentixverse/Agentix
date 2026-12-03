/**
 * Host Treasury & Wallet Account Service (12.3c + 12.3d).
 *
 * Manages treasury_accounts, wallet_accounts, chains, and system_secrets
 * backed by @agentix/wallet engines (local, openfort).
 *
 * Secret fields are split into system_secrets (scope "sys:treasury", owner_id = treasuryAccountId)
 * and NEVER echoed in any return value or stored in treasury_accounts.config.
 */
import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
  type EngineDescriptor,
  type EngineDescriptorJson,
  type EnginePlugin,
  type EngineSession,
  type Family,
  type SecretStore,
  EngineRegistry,
  checkChainNodeHealth,
  defaultEngineRegistry,
} from "@agentix/wallet";
import type { SystemSecrets } from "../sandbox/secrets";
import { Refusal } from "../tradespace/errors";
import {
  createTreasuryTransferService,
  type AllowlistCheckResult,
  type AllowlistEntry,
  type TransferResult,
} from "./transfers";

export type { AllowlistCheckResult, AllowlistEntry, TransferResult };

const TREASURY_SECRET_SCOPE = "sys:treasury";

export interface TreasuryWalletHealth {
  ok: boolean;
  detail: string;
  checkedAt?: string;
}

export interface TreasuryWalletSummary {
  id: string;
  kind: "wallet" | "card";
  name: string;
  engine: string;
  custody: "local" | "remote-tee" | "remote-mpc";
  export: "browser-sealed" | "passphrase" | "none";
  health: TreasuryWalletHealth;
  totalUsd: number | null;
  chains: string[];
  addresses: { id: string; family: Family; address: string }[];
  orbCount: number;
  createdAt: string;
}

export interface TreasuryOrbAccount {
  id: string;
  orbId: string;
  orbName?: string;
  sectorId?: string;
  sectorName?: string;
  family: Family;
  address: string;
  accountType: string;
  gasReserve: string;
  balance?: string;
  archived: boolean;
}

export interface TreasuryWalletDetail extends TreasuryWalletSummary {
  orbs: TreasuryOrbAccount[];
  limits?: Record<string, unknown>;
  allowlist?: string[];
}

export interface HostChainEntry {
  caip2: string;
  name: string;
  nodes: string[];
  native: string;
  explorer: string;
  checkedAt?: string;
  healthy: boolean;
  supportsSimulateV1: boolean;
  detail?: string;
}

export interface TreasuryServiceDeps {
  db: () => Database | null;
  systemSecrets: SystemSecrets;
  registry?: EngineRegistry;
  fetchImpl?: typeof fetch;
}

type TreasuryRow = {
  id: string;
  kind: string;
  name: string;
  engine: string;
  config: string;
  created_at: number;
  archived_at: number | null;
};

type WalletAccountRow = {
  id: string;
  treasury_account_id: string;
  role: string;
  orb_id: number | null;
  family: string;
  engine_ref: string;
  address: string;
  account_type: string;
  gas_reserve: string | null;
  provisioning_id: string | null;
  created_at: number;
  released_at: number | null;
};

type ChainRow = {
  caip2: string;
  name: string;
  nodes: string;
  native: string;
  explorer: string;
  check_contract: string | null;
  delegate_contract: string | null;
  checked_at: number | null;
};

function splitConfig(
  descriptor: EngineDescriptor,
  rawConfig: Record<string, unknown>
): { publicConfig: Record<string, unknown>; secretConfig: Record<string, string> } {
  const fieldByKey = new Map(descriptor.config.map((f) => [f.key, f]));
  const publicConfig: Record<string, unknown> = {};
  const secretConfig: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawConfig)) {
    if (v === undefined || v === null) continue;
    const field = fieldByKey.get(k);
    if (!field) continue; // never persist undeclared keys into treasury_accounts.config
    if (field.kind === "secret") {
      if (typeof v === "string" && v.length > 0) secretConfig[k] = v;
    } else {
      publicConfig[k] = v;
    }
  }
  return { publicConfig, secretConfig };
}

export function createTreasuryService(deps: TreasuryServiceDeps) {
  const registry = deps.registry ?? defaultEngineRegistry;
  const healthCache = new Map<string, TreasuryWalletHealth>();
  const chainHealthCache = new Map<string, { healthy: boolean; supportsSimulateV1: boolean; detail?: string }>();
  const instanceCache = new Map<string, EngineSession>();

  const requireDb = (): Database => {
    const d = deps.db();
    if (!d) throw new Refusal(503, "database is not open");
    return d;
  };

  const getFactory = (engineId: string): EnginePlugin => {
    const plugin = registry.get(engineId);
    if (!plugin) {
      throw new Refusal(400, `unknown wallet engine "${engineId}"`);
    }
    return plugin;
  };

  const makeSecretStore = (ownerId: string): SecretStore => ({
    async get(key: string) {
      const v = await deps.systemSecrets.get({ scope: TREASURY_SECRET_SCOPE, owner_id: ownerId }, key);
      return v ?? undefined;
    },
    async set(key: string, value: string) {
      await deps.systemSecrets.put({ scope: TREASURY_SECRET_SCOPE, owner_id: ownerId }, key, value);
    },
    async delete(key: string) {
      deps.systemSecrets.delete({ scope: TREASURY_SECRET_SCOPE, owner_id: ownerId }, key);
    },
  });

  const makeEphemeralSecretStore = (initial: Record<string, string>): SecretStore => {
    const map = new Map<string, string>(Object.entries(initial));
    return {
      async get(key: string) {
        return map.get(key);
      },
      async set(key: string, value: string) {
        map.set(key, value);
      },
      async delete(key: string) {
        map.delete(key);
      },
    };
  };

  const toStringConfig = (obj: Record<string, unknown>): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(obj)) {
      if (v === undefined || v === null) continue;
      out[k] = typeof v === "string" ? v : JSON.stringify(v);
    }
    return out;
  };

  const getEngineInstance = async (row: TreasuryRow): Promise<EngineSession> => {
    const cached = instanceCache.get(row.id);
    if (cached) return cached;
    const factory = getFactory(row.engine);
    const publicConfig = JSON.parse(row.config) as Record<string, unknown>;
    const secretConfig: Record<string, string> = {};
    for (const field of factory.descriptor.config) {
      if (field.kind === "secret") {
        const val = await deps.systemSecrets.get({ scope: TREASURY_SECRET_SCOPE, owner_id: row.id }, field.key);
        if (val !== null) secretConfig[field.key] = val;
      }
    }
    const engine = factory.connect({
      config: { ...toStringConfig(publicConfig), ...secretConfig },
      secrets: makeSecretStore(row.id),
      fetch: deps.fetchImpl,
    });
    instanceCache.set(row.id, engine);
    return engine;
  };

  const getTreasuryRow = (id: string): TreasuryRow => {
    const row = requireDb()
      .query<TreasuryRow, [string]>("SELECT * FROM treasury_accounts WHERE id = ?")
      .get(id);
    if (!row) throw new Refusal(404, `treasury wallet "${id}" not found`);
    return row;
  };

  const transferService = createTreasuryTransferService({
    db: deps.db,
    getEngineForTreasury: async (treasuryAccountId) => getEngineInstance(getTreasuryRow(treasuryAccountId)),
    fetchImpl: deps.fetchImpl,
  });

  const listChainRows = (): ChainRow[] =>
    requireDb().query<ChainRow, []>("SELECT * FROM chains ORDER BY caip2").all();

  const toSummary = (row: TreasuryRow): TreasuryWalletSummary => {
    const d = requireDb();
    const factory = getFactory(row.engine);
    const desc = factory.descriptor;
    const accounts = d
      .query<WalletAccountRow, [string]>(
        "SELECT * FROM wallet_accounts WHERE treasury_account_id = ? ORDER BY created_at",
      )
      .all(row.id);
    const treasuryAddrs = accounts
      .filter((a) => a.role === "treasury")
      .map((a) => ({
        id: a.id,
        family: a.family === "solana" ? ("solana" as const) : ("eip155" as const),
        address: a.address,
      }));
    const orbCount = accounts.filter((a) => a.role === "orb").length;
    const chains =
      desc.chains === "any"
        ? listChainRows().map((c) => c.caip2)
        : [...desc.chains];
    const health = healthCache.get(row.id) ?? {
      ok: true,
      detail: "Configured",
      checkedAt: new Date(row.created_at).toISOString(),
    };
    return {
      id: row.id,
      kind: (row.kind === "card" ? "card" : "wallet"),
      name: row.name,
      engine: row.engine,
      custody: desc.custody,
      export: desc.export,
      health,
      totalUsd: null,
      chains,
      addresses: treasuryAddrs,
      orbCount,
      createdAt: new Date(row.created_at).toISOString(),
    };
  };

  const toDetail = (row: TreasuryRow): TreasuryWalletDetail => {
    const d = requireDb();
    const summary = toSummary(row);
    const orbRows = d
      .query(
        `SELECT wa.*, o.name AS orb_name, o.sector_id AS sector_id, o.state AS orb_state, s.name AS sector_name
         FROM wallet_accounts wa
         LEFT JOIN orbs o ON o.id = wa.orb_id
         LEFT JOIN sectors s ON s.id = o.sector_id
         WHERE wa.treasury_account_id = ? AND wa.role = 'orb'
         ORDER BY wa.created_at`
      )
      .all(row.id) as (WalletAccountRow & {
      orb_name: string | null;
      sector_id: number | null;
      orb_state: string | null;
      sector_name: string | null;
    })[];

    const orbs: TreasuryOrbAccount[] = orbRows.map((r) => ({
      id: r.id,
      orbId: r.orb_id !== null ? String(r.orb_id) : "",
      ...(r.orb_name ? { orbName: r.orb_name } : {}),
      ...(r.sector_id !== null ? { sectorId: String(r.sector_id) } : {}),
      ...(r.sector_name ? { sectorName: r.sector_name } : {}),
      family: r.family as Family,
      address: r.address,
      accountType: r.account_type,
      gasReserve: r.gas_reserve ?? "0",
      archived: r.orb_state === "archived",
    }));

    const allowRows = d
      .query("SELECT address FROM wallet_allowlist WHERE treasury_account_id = ? ORDER BY added_at")
      .all(row.id) as { address: string }[];

    return {
      ...summary,
      orbs,
      allowlist: allowRows.map((a) => a.address),
    };
  };

  const toHostChain = (row: ChainRow): HostChainEntry => {
    const cached = chainHealthCache.get(row.caip2);
    return {
      caip2: row.caip2,
      name: row.name,
      nodes: JSON.parse(row.nodes) as string[],
      native: row.native,
      explorer: row.explorer,
      ...(row.checked_at !== null ? { checkedAt: new Date(row.checked_at).toISOString() } : {}),
      healthy: cached ? cached.healthy : true,
      supportsSimulateV1: cached ? cached.supportsSimulateV1 : false,
      ...(cached?.detail ? { detail: cached.detail } : {}),
    };
  };

  return {
    listEngines(): EngineDescriptorJson[] {
      return registry.listJson();
    },

    listWallets(): TreasuryWalletSummary[] {
      const rows = requireDb()
        .query("SELECT * FROM treasury_accounts WHERE archived_at IS NULL ORDER BY created_at DESC")
        .all() as TreasuryRow[];
      return rows.map(toSummary);
    },

    getWallet(id: string): TreasuryWalletDetail {
      return toDetail(getTreasuryRow(id));
    },

    async testWalletConnection(input: { engine: string; config: Record<string, unknown> }): Promise<{
      ok: boolean;
      detail: string;
      latencyMs: number;
    }> {
      const factory = getFactory(input.engine);
      const { publicConfig, secretConfig } = splitConfig(factory.descriptor, input.config);
      const started = Date.now();
      try {
        const instance = factory.connect({
          config: { ...toStringConfig(publicConfig), ...secretConfig },
          secrets: makeEphemeralSecretStore(secretConfig),
          fetch: deps.fetchImpl,
        });
        const h = await instance.health();
        return {
          ok: h.ok,
          detail: h.detail ?? (h.ok ? "Connected" : "Unhealthy"),
          latencyMs: Date.now() - started,
        };
      } catch (err) {
        return {
          ok: false,
          detail: err instanceof Error ? err.message : String(err),
          latencyMs: Date.now() - started,
        };
      }
    },

    async createWallet(input: {
      name: string;
      engine: string;
      config: Record<string, unknown>;
    }): Promise<TreasuryWalletDetail> {
      const d = requireDb();
      const factory = getFactory(input.engine);
      const desc = factory.descriptor;
      const { publicConfig, secretConfig } = splitConfig(desc, input.config);

      // Validate required fields
      for (const field of desc.config) {
        if (field.required) {
          const val = field.kind === "secret" ? secretConfig[field.key] : publicConfig[field.key];
          if (val === undefined || val === null || val === "") {
            throw new Refusal(400, `missing required field "${field.key}" for engine "${desc.id}"`);
          }
        }
      }

      const id = `tw_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const now = Date.now();

      // Store secrets in system_secrets (never in treasury_accounts.config)
      for (const [k, v] of Object.entries(secretConfig)) {
        await deps.systemSecrets.put({ scope: TREASURY_SECRET_SCOPE, owner_id: id }, k, v);
      }

      // Instantiate & run health check before persisting
      const instance = factory.connect({
        config: { ...toStringConfig(publicConfig), ...secretConfig },
        secrets: makeSecretStore(id),
        fetch: deps.fetchImpl,
      });
      const health = await instance.health();
      if (!health.ok) {
        for (const k of Object.keys(secretConfig)) {
          deps.systemSecrets.delete({ scope: TREASURY_SECRET_SCOPE, owner_id: id }, k);
        }
        throw new Refusal(400, `engine health check failed: ${health.detail ?? "unhealthy"}`);
      }

      // Create treasury-role wallet_accounts for each family supported by the engine
      const createdAccounts: {
        id: string;
        family: Family;
        engineRef: string;
        address: string;
        accountType: string;
      }[] = [];
      for (const family of desc.families) {
        const acct = await instance.createAccount({
          family,
          label: `${input.name} (treasury)`,
          idempotencyKey: `${id}:treasury:${family}`,
        });
        createdAccounts.push({
          id: `wa_${randomUUID().replace(/-/g, "").slice(0, 16)}`,
          family,
          engineRef: acct.engineRef,
          address: acct.address,
          accountType: acct.accountType,
        });
      }

      d.transaction(() => {
        d.query(
          `INSERT INTO treasury_accounts (id, kind, name, engine, config, created_at)
           VALUES (?, 'wallet', ?, ?, ?, ?)`
        ).run(id, input.name, desc.id, JSON.stringify(publicConfig), now);

        for (const a of createdAccounts) {
          d.query(
            `INSERT INTO wallet_accounts
              (id, treasury_account_id, role, orb_id, family, engine_ref, address, account_type, gas_reserve, provisioning_id, created_at)
             VALUES (?, ?, 'treasury', NULL, ?, ?, ?, ?, NULL, ?, ?)`
          ).run(a.id, id, a.family, a.engineRef, a.address, a.accountType, `${id}:treasury:${a.family}`, now);
        }
      }).immediate();

      instanceCache.set(id, instance);
      healthCache.set(id, {
        ok: health.ok,
        detail: health.detail ?? "Connected",
        checkedAt: new Date(now).toISOString(),
      });

      return toDetail(getTreasuryRow(id));
    },

    async checkWalletHealth(id: string): Promise<{ ok: boolean; detail: string; latencyMs: number }> {
      const row = getTreasuryRow(id);
      const started = Date.now();
      try {
        const engine = await getEngineInstance(row);
        const h = await engine.health();
        const result = {
          ok: h.ok,
          detail: h.detail ?? (h.ok ? "Connected" : "Unhealthy"),
          latencyMs: Date.now() - started,
        };
        healthCache.set(id, {
          ok: result.ok,
          detail: result.detail,
          checkedAt: new Date().toISOString(),
        });
        return result;
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        healthCache.set(id, { ok: false, detail, checkedAt: new Date().toISOString() });
        return { ok: false, detail, latencyMs: Date.now() - started };
      }
    },

    async exportWalletKey(
      treasuryAccountId: string,
      input: { accountId: string; browserPublicKeySpki?: string; passphrase?: string }
    ): Promise<{ mode: "browser-sealed" | "passphrase"; sealedPayload: string; algorithm: string }> {
      const row = getTreasuryRow(treasuryAccountId);
      const factory = getFactory(row.engine);
      if (factory.descriptor.export === "none") {
        throw new Refusal(400, `engine "${row.engine}" does not support key export`);
      }
      const acctRow = requireDb()
        .query("SELECT * FROM wallet_accounts WHERE id = ? AND treasury_account_id = ?")
        .get(input.accountId, treasuryAccountId) as WalletAccountRow | null;
      if (!acctRow) throw new Refusal(404, `wallet account "${input.accountId}" not found`);

      const engine = await getEngineInstance(row);
      if (!engine.exportKey) {
        throw new Refusal(400, `engine "${row.engine}" does not implement exportKey`);
      }
      const exported = await engine.exportKey({
        account: {
          engineRef: acctRow.engine_ref,
          address: acctRow.address as `0x${string}`,
          family: acctRow.family as Family,
          accountType: acctRow.account_type as "eoa" | "smart-4337" | "eip7702",
        },
        ...(input.browserPublicKeySpki
          ? { browserPublicKey: input.browserPublicKeySpki }
          : { passphrase: input.passphrase ?? "" }),
      });
      return {
        mode: exported.mode,
        sealedPayload: exported.ciphertext,
        algorithm: exported.algorithm,
      };
    },

    /**
     * Validate that a treasury wallet covers the required CAIP-2 chains.
     */
    validateEngineCoversChains(treasuryAccountId: string, chains: string[]): {
      row: TreasuryRow;
      descriptor: EngineDescriptor;
    } {
      const row = getTreasuryRow(treasuryAccountId);
      const factory = getFactory(row.engine);
      const desc = factory.descriptor;
      if (desc.chains !== "any") {
        const covered = new Set<string>(desc.chains);
        const missing = chains.filter((c) => !covered.has(c));
        if (missing.length > 0) {
          throw new Refusal(
            400,
            `wallet engine "${desc.id}" does not cover required chain(s): ${missing.join(", ")}`
          );
        }
      }
      return { row, descriptor: desc };
    },

    /**
     * Idempotent orb wallet provisioning (12.3d):
     * - Passes provisioningId as idempotencyKey to engine.createAccount.
     * - If a prior row exists for provisioningId unbound (orb_id IS NULL), binds it to orbId.
     * - If already bound to orbId, returns it without creating a duplicate.
     */
    async provisionOrbWallet(input: {
      treasuryAccountId: string;
      orbId: number | null;
      family: Family;
      gasReserve?: string;
      provisioningId: string;
      label?: string;
    }): Promise<WalletAccountRow> {
      const d = requireDb();
      const existing = d
        .query("SELECT * FROM wallet_accounts WHERE provisioning_id = ?")
        .get(input.provisioningId) as WalletAccountRow | null;

      if (existing) {
        if (existing.orb_id === null && input.orbId !== null) {
          d.query("UPDATE wallet_accounts SET orb_id = ?, gas_reserve = COALESCE(?, gas_reserve) WHERE id = ?").run(
            input.orbId,
            input.gasReserve ?? null,
            existing.id
          );
          return d.query("SELECT * FROM wallet_accounts WHERE id = ?").get(existing.id) as WalletAccountRow;
        }
        return existing;
      }

      const row = getTreasuryRow(input.treasuryAccountId);
      const engine = await getEngineInstance(row);
      const created = await engine.createAccount({
        family: input.family,
        label: input.label ?? `orb-${input.orbId ?? "pending"}`,
        idempotencyKey: input.provisioningId,
      });

      const id = `wa_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const now = Date.now();
      d.query(
        `INSERT INTO wallet_accounts
          (id, treasury_account_id, role, orb_id, family, engine_ref, address, account_type, gas_reserve, provisioning_id, created_at)
         VALUES (?, ?, 'orb', ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        id,
        row.id,
        input.orbId,
        created.family,
        created.engineRef,
        created.address,
        created.accountType,
        input.gasReserve ?? null,
        input.provisioningId,
        now
      );

      return d.query("SELECT * FROM wallet_accounts WHERE id = ?").get(id) as WalletAccountRow;
    },

    bindProvisionedAccount(provisioningId: string, orbId: number): WalletAccountRow | null {
      const d = requireDb();
      const existing = d
        .query("SELECT * FROM wallet_accounts WHERE provisioning_id = ?")
        .get(provisioningId) as WalletAccountRow | null;
      if (!existing) return null;
      if (existing.orb_id === null) {
        d.query("UPDATE wallet_accounts SET orb_id = ? WHERE id = ?").run(orbId, existing.id);
      }
      return d.query("SELECT * FROM wallet_accounts WHERE id = ?").get(existing.id) as WalletAccountRow;
    },

    releaseUnboundProvisionedAccount(provisioningId: string): void {
      const d = requireDb();
      d.query("DELETE FROM wallet_accounts WHERE provisioning_id = ? AND orb_id IS NULL").run(
        provisioningId,
      );
    },

    listChains(): HostChainEntry[] {
      return listChainRows().map(toHostChain);
    },

    updateChain(
      caip2: string,
      input: { nodes: string[]; native?: string; explorer?: string; name?: string }
    ): HostChainEntry {
      const d = requireDb();
      const existing = d.query<ChainRow, [string]>("SELECT * FROM chains WHERE caip2 = ?").get(caip2);
      if (existing) {
        d.query(
          `UPDATE chains SET nodes = ?, native = ?, explorer = ?, name = ? WHERE caip2 = ?`
        ).run(
          JSON.stringify(input.nodes),
          input.native ?? existing.native,
          input.explorer ?? existing.explorer,
          input.name ?? existing.name,
          caip2
        );
      } else {
        d.query(
          `INSERT INTO chains (caip2, name, nodes, native, explorer) VALUES (?, ?, ?, ?, ?)`
        ).run(caip2, input.name ?? caip2, JSON.stringify(input.nodes), input.native ?? "ETH", input.explorer ?? "");
      }
      const updated = d.query<ChainRow, [string]>("SELECT * FROM chains WHERE caip2 = ?").get(caip2)!;
      return toHostChain(updated);
    },

    async checkChainHealth(caip2: string): Promise<{
      ok: boolean;
      supportsSimulateV1: boolean;
      latencyMs: number;
      detail: string;
    }> {
      const d = requireDb();
      const row = d.query("SELECT * FROM chains WHERE caip2 = ?").get(caip2) as ChainRow | null;
      if (!row) throw new Refusal(404, `chain "${caip2}" not found`);
      const nodes = JSON.parse(row.nodes) as string[];
      const rpcUrl = nodes[0];
      if (!rpcUrl) {
        throw new Refusal(400, `chain "${caip2}" has no RPC nodes configured`);
      }
      const res = await checkChainNodeHealth(rpcUrl, { fetch: deps.fetchImpl });
      const now = Date.now();
      d.query("UPDATE chains SET checked_at = ? WHERE caip2 = ?").run(now, caip2);
      chainHealthCache.set(caip2, {
        healthy: res.ok,
        supportsSimulateV1: res.supportsSimulateV1,
        detail: res.detail,
      });
      return {
        ok: res.ok,
        supportsSimulateV1: res.supportsSimulateV1,
        latencyMs: res.latencyMs,
        detail: res.detail,
      };
    },

    listAllowlist: transferService.listAllowlist,
    addAllowlist: transferService.addAllowlist,
    removeAllowlist: transferService.removeAllowlist,
    isAllowlistedAndMature: transferService.isAllowlistedAndMature,
    fundOrb: transferService.fundOrb,
    sweepOrb: transferService.sweepOrb,
    sweepAllToAddress: transferService.sweepAllToAddress,
    withdraw: transferService.withdraw,
    transferBetweenOrbs: transferService.transferBetweenOrbs,
    getEngineForTreasury: async (treasuryAccountId: string) =>
      getEngineInstance(getTreasuryRow(treasuryAccountId)),
  };
}

export type TreasuryService = ReturnType<typeof createTreasuryService>;
