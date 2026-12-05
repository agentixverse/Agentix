/**
 * Host Treasury & Wallet Account Service.
 *
 * Manages per-sector provider_connections, orb_addresses, address_networks,
 * retired_addresses, chains, and system_secrets backed by @agentix/wallet providers.
 *
 * Secret fields are split into system_secrets (scope "sys:treasury", owner_id = providerConnectionId)
 * and NEVER echoed in any return value or stored in provider_connections.config.
 */
import type { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import {
  type AccountType,
  type Caip2,
  type Family,
  type ProviderCapabilities,
  type ProviderDescriptor,
  type ProviderDescriptorJson,
  type ProviderPlugin,
  type ProviderSession,
  type SecretStore,
  ProviderRegistry,
  WalletCallRefused,
  addNetwork,
  balances,
  chainTypeOf,
  checkChainNodeHealth,
  defaultProviderRegistry,
  depositAddress,
  recover,
} from "@agentix/wallet";
import { readNetworkProposedIssue, resolveIssueById } from "../reflex/adjustments";
import { createSqliteWalletStore } from "./wallet-store";
import type { SystemSecrets } from "../sandbox/secrets";
import { Refusal } from "../tradespace/errors";
import {
  createTreasuryTransferService,
  type TransferResult,
} from "./transfers";

export type { TransferResult };

const TREASURY_SECRET_SCOPE = "sys:treasury";

export interface ProviderConnectionHealth {
  ok: boolean;
  detail: string;
  checkedAt?: string;
}

export interface ProviderConnectionSummary {
  id: string;
  sectorId: number;
  name: string;
  provider: string;
  custody: "local" | "remote-tee" | "remote-mpc";
  export: "browser-sealed" | "passphrase" | "none";
  chainTypes: ProviderDescriptor["chainTypes"];
  capabilities: ProviderCapabilities;
  health: ProviderConnectionHealth;
  addressCount: number;
  createdAt: string;
}

export interface AddressNetworkEntry {
  network: string;
  gasReserve: string | null;
  addedBy: "agentix" | "owner" | "thread";
  addedAt: string;
  depositAddress?: string;
  depositQrPayload?: string;
}

export interface OrbAddressEntry {
  id: string;
  sectorId: number;
  orbId: number | null;
  chainType: Family;
  providerConnectionId: string;
  address: string;
  accountType: string;
  networks: AddressNetworkEntry[];
  createdAt: string;
}

export interface OrbWalletEntry {
  orbId: number;
  orbName: string;
  sectorId: number;
  archived: boolean;
  addresses: OrbAddressEntry[];
}

export interface RetiredAddressEntry {
  id: string;
  address: string;
  chainType: Family;
  providerConnectionId: string | null;
  retiredAt: string;
}

export interface SectorOrbsResponse {
  sectorId: number;
  orbs: OrbWalletEntry[];
  retiredAddresses: RetiredAddressEntry[];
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
  registry?: ProviderRegistry;
  fetchImpl?: typeof fetch;
}

export type ProviderConnectionRow = {
  id: string;
  sector_id: number;
  name: string;
  provider: string;
  config: string;
  created_at: number;
  archived_at: number | null;
};

export type OrbAddressRow = {
  id: string;
  sector_id: number;
  orb_id: number | null;
  chain_type: string;
  provider_connection_id: string;
  provider_ref: string;
  address: string;
  account_type: string;
  provisioning_id: string | null;
  created_at: number;
  released_at: number | null;
};

type AddressNetworkRow = {
  address_id: string;
  network: string;
  gas_reserve: string | null;
  added_by: string;
  added_at: number;
};

type RetiredAddressRow = {
  id: string;
  address: string;
  chain_type: string;
  provider_connection_id: string | null;
  provider_ref: string;
  retired_at: number;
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

type SectorRow = {
  id: number;
  name: string;
  mode: string;
  state: string;
};

function splitConfig(
  descriptor: ProviderDescriptor,
  rawConfig: Record<string, unknown>,
): { publicConfig: Record<string, unknown>; secretConfig: Record<string, string> } {
  const fieldByKey = new Map(descriptor.config.map((f) => [f.key, f]));
  const publicConfig: Record<string, unknown> = {};
  const secretConfig: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawConfig)) {
    if (v === undefined || v === null) continue;
    const field = fieldByKey.get(k);
    if (!field) continue; // never persist undeclared keys into provider_connections.config
    if (field.kind === "secret") {
      if (typeof v === "string" && v.length > 0) secretConfig[k] = v;
    } else {
      publicConfig[k] = v;
    }
  }
  return { publicConfig, secretConfig };
}

function isCaip2(s: string): s is Caip2 {
  return /^(eip155|solana):.+/.test(s);
}

function chainTypeOfCaip2(chain: string): Family {
  return isCaip2(chain) ? chainTypeOf(chain).namespace : "eip155";
}

export interface RetiredBalanceFinding {
  retiredId: string;
  sectorId: number | null;
  address: string;
  network: string;
  balanceWei: bigint;
  key: string;
  summary: string;
}

/**
 * Boot-time check for retired addresses (wallet-folders.md section 8):
 * Checks each retired_addresses row's native balance on every chain in `chains`
 * for its chain type, and invokes `onFinding` (to raise `money_at_retired_address`)
 * whenever the balance is above zero.
 */
export async function checkRetiredAddressesBalances(
  db: Database,
  fetchImpl: typeof fetch = globalThis.fetch,
  onFinding?: (finding: RetiredBalanceFinding) => void,
): Promise<{ checked: number; findings: RetiredBalanceFinding[] }> {
  const retired = db
    .query<RetiredAddressRow & { sector_id: number | null }, []>(
      `SELECT ra.*, pc.sector_id AS sector_id
       FROM retired_addresses ra
       LEFT JOIN provider_connections pc ON pc.id = ra.provider_connection_id
       ORDER BY ra.id`,
    )
    .all();
  if (retired.length === 0) return { checked: 0, findings: [] };

  const chains = db
    .query<ChainRow, []>("SELECT * FROM chains ORDER BY caip2")
    .all();

  let checked = 0;
  const findings: RetiredBalanceFinding[] = [];

  for (const r of retired) {
    if (r.chain_type !== "eip155") continue;
    const matchingChains = chains.filter((c) => chainTypeOfCaip2(c.caip2) === r.chain_type);
    for (const c of matchingChains) {
      const nodes = JSON.parse(c.nodes) as string[];
      const rpcUrl = nodes[0];
      if (!rpcUrl) continue;
      checked++;
      try {
        const ct = chainTypeOf(c.caip2 as Caip2);
        const bal = await ct.balanceOf({
          node: { url: rpcUrl, fetch: fetchImpl },
          asset: { kind: "native", network: c.caip2 as Caip2 },
          owner: r.address as `0x${string}`,
        });
        if (bal > 0n) {
          const key = `retired:${r.id}:${c.caip2}`;
          const summary = `Retired address ${r.address} holds native balance (${bal.toString()} wei) on ${c.caip2}. Export its key to recover funds.`;
          const finding: RetiredBalanceFinding = {
            retiredId: r.id,
            sectorId: r.sector_id,
            address: r.address,
            network: c.caip2,
            balanceWei: bal,
            key,
            summary,
          };
          findings.push(finding);
          onFinding?.(finding);
        }
      } catch {
        // Best-effort at boot; unreachable node does not crash startup.
      }
    }
  }

  return { checked, findings };
}

export function createTreasuryService(deps: TreasuryServiceDeps) {
  const registry = deps.registry ?? defaultProviderRegistry;
  const healthCache = new Map<string, ProviderConnectionHealth>();
  const chainHealthCache = new Map<string, { healthy: boolean; supportsSimulateV1: boolean; detail?: string }>();
  const instanceCache = new Map<string, ProviderSession>();

  const requireDb = (): Database => {
    const d = deps.db();
    if (!d) throw new Refusal(503, "database is not open");
    return d;
  };

  const requireSector = (sectorId: number): SectorRow => {
    const row = requireDb()
      .query<SectorRow, [number]>("SELECT id, name, mode, state FROM sectors WHERE id = ?")
      .get(sectorId);
    if (!row) throw new Refusal(404, `sector ${sectorId} not found`);
    return row;
  };

  const getFactory = (providerId: string): ProviderPlugin => {
    const plugin = registry.get(providerId);
    if (!plugin) {
      throw new Refusal(400, `unknown wallet provider "${providerId}"`);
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

  const getProviderInstance = async (row: ProviderConnectionRow): Promise<ProviderSession> => {
    const cached = instanceCache.get(row.id);
    if (cached) return cached;
    const factory = getFactory(row.provider);
    const publicConfig = JSON.parse(row.config) as Record<string, unknown>;
    const secretConfig: Record<string, string> = {};
    for (const field of factory.descriptor.config) {
      if (field.kind === "secret") {
        const val = await deps.systemSecrets.get({ scope: TREASURY_SECRET_SCOPE, owner_id: row.id }, field.key);
        if (val !== null) secretConfig[field.key] = val;
      }
    }
    const provider = factory.connect({
      config: { ...toStringConfig(publicConfig), ...secretConfig },
      secrets: makeSecretStore(row.id),
      fetch: deps.fetchImpl,
    });
    instanceCache.set(row.id, provider);
    return provider;
  };

  const getConnectionRow = (id: string): ProviderConnectionRow => {
    const row = requireDb()
      .query<ProviderConnectionRow, [string]>("SELECT * FROM provider_connections WHERE id = ?")
      .get(id);
    if (!row) throw new Refusal(404, `provider connection "${id}" not found`);
    return row;
  };

  /** Single owner for P14 sector-scoping of provider connections. */
  const requireConnectionInSector = (sectorId: number, connectionId: string): ProviderConnectionRow => {
    requireSector(sectorId);
    const row = requireDb()
      .query<ProviderConnectionRow, [string, number]>(
        "SELECT * FROM provider_connections WHERE id = ? AND sector_id = ?",
      )
      .get(connectionId, sectorId);
    if (!row) {
      throw new Refusal(404, `provider connection "${connectionId}" not found in sector ${sectorId}`);
    }
    return row;
  };

  const transferService = createTreasuryTransferService({
    db: deps.db,
    getProviderForConnection: async (connectionId) => getProviderInstance(getConnectionRow(connectionId)),
    fetchImpl: deps.fetchImpl,
  });

  const listChainRows = (): ChainRow[] =>
    requireDb().query<ChainRow, []>("SELECT * FROM chains ORDER BY caip2").all();

  const toConnectionSummary = (row: ProviderConnectionRow): ProviderConnectionSummary => {
    const d = requireDb();
    const factory = getFactory(row.provider);
    const desc = factory.descriptor;
    const countRow = d
      .query<{ cnt: number }, [string]>(
        "SELECT COUNT(*) AS cnt FROM orb_addresses WHERE provider_connection_id = ? AND released_at IS NULL",
      )
      .get(row.id);
    const health = healthCache.get(row.id) ?? {
      ok: true,
      detail: "Configured",
      checkedAt: new Date(row.created_at).toISOString(),
    };
    return {
      id: row.id,
      sectorId: row.sector_id,
      name: row.name,
      provider: row.provider,
      custody: desc.custody,
      export: desc.export,
      chainTypes: desc.chainTypes,
      capabilities: desc.capabilities,
      health,
      addressCount: countRow?.cnt ?? 0,
      createdAt: new Date(row.created_at).toISOString(),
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
    listProviders(): ProviderDescriptorJson[] {
      return registry.listJson();
    },

    listProviderConnections(sectorId: number): ProviderConnectionSummary[] {
      requireSector(sectorId);
      const rows = requireDb()
        .query<ProviderConnectionRow, [number]>(
          "SELECT * FROM provider_connections WHERE sector_id = ? AND archived_at IS NULL ORDER BY created_at DESC",
        )
        .all(sectorId);
      return rows.map(toConnectionSummary);
    },

    getProviderConnection(sectorId: number, connectionId: string): ProviderConnectionSummary {
      return toConnectionSummary(requireConnectionInSector(sectorId, connectionId));
    },

    async testProviderConnection(input: { provider: string; config: Record<string, unknown> }): Promise<{
      ok: boolean;
      detail: string;
      latencyMs: number;
    }> {
      const factory = getFactory(input.provider);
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

    async createProviderConnection(
      sectorId: number,
      input: { name: string; provider: string; config: Record<string, unknown> },
    ): Promise<ProviderConnectionSummary> {
      const d = requireDb();
      const sector = requireSector(sectorId);
      if (sector.mode === "paper") {
        throw new Refusal(400, `paper sector ${sectorId} cannot have wallet provider connections`);
      }

      const factory = getFactory(input.provider);
      const desc = factory.descriptor;
      const { publicConfig, secretConfig } = splitConfig(desc, input.config);

      for (const field of desc.config) {
        if (field.required) {
          const val = field.kind === "secret" ? secretConfig[field.key] : publicConfig[field.key];
          if (val === undefined || val === null || val === "") {
            throw new Refusal(400, `missing required field "${field.key}" for provider "${desc.id}"`);
          }
        }
      }

      const id = `pc_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const now = Date.now();

      for (const [k, v] of Object.entries(secretConfig)) {
        await deps.systemSecrets.put({ scope: TREASURY_SECRET_SCOPE, owner_id: id }, k, v);
      }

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
        throw new Refusal(400, `provider health check failed: ${health.detail ?? "unhealthy"}`);
      }

      d.query(
        `INSERT INTO provider_connections (id, sector_id, name, provider, config, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(id, sectorId, input.name, desc.id, JSON.stringify(publicConfig), now);

      instanceCache.set(id, instance);
      healthCache.set(id, {
        ok: health.ok,
        detail: health.detail ?? "Connected",
        checkedAt: new Date(now).toISOString(),
      });

      return toConnectionSummary(getConnectionRow(id));
    },

    async checkProviderConnectionHealth(
      sectorId: number,
      connectionId: string,
    ): Promise<{ ok: boolean; detail: string; latencyMs: number }> {
      const row = requireConnectionInSector(sectorId, connectionId);
      const started = Date.now();
      try {
        const provider = await getProviderInstance(row);
        const h = await provider.health();
        const result = {
          ok: h.ok,
          detail: h.detail ?? (h.ok ? "Connected" : "Unhealthy"),
          latencyMs: Date.now() - started,
        };
        healthCache.set(connectionId, {
          ok: result.ok,
          detail: result.detail,
          checkedAt: new Date().toISOString(),
        });
        return result;
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        healthCache.set(connectionId, { ok: false, detail, checkedAt: new Date().toISOString() });
        return { ok: false, detail, latencyMs: Date.now() - started };
      }
    },

    /**
     * Orbs wallet view for a sector (P14 + P16: archived sectors remain readable).
     */
    listOrbs(sectorId: number): SectorOrbsResponse {
      requireSector(sectorId);
      const d = requireDb();

      const orbRows = d
        .query<{ id: number; name: string; sector_id: number; state: string; custody: string | null }, [number]>(
          `SELECT
             o.id,
             o.name,
             o.sector_id,
             o.state,
             CASE
               WHEN o.instance_id IS NOT NULL THEN json_extract(tr.manifest, '$.network.custody')
               ELSE (
                 SELECT json_extract(tr2.manifest, '$.network.custody')
                 FROM thread_registry tr2
                 WHERE tr2.state = 'installed'
                   AND json_extract(tr2.manifest, '$.network.id') = o.network
                 LIMIT 1
               )
             END AS custody
           FROM orbs o
           LEFT JOIN instances i ON i.id = o.instance_id
           LEFT JOIN thread_registry tr ON tr.hash = i.release_hash
           WHERE o.sector_id = ?
           ORDER BY o.id`,
        )
        .all(sectorId);

      const addrRows = d
        .query<OrbAddressRow, [number]>(
          "SELECT * FROM orb_addresses WHERE sector_id = ? AND released_at IS NULL ORDER BY created_at",
        )
        .all(sectorId);

      const netRows = d
        .query<AddressNetworkRow, [number]>(
          `SELECT an.* FROM address_networks an
           JOIN orb_addresses oa ON oa.id = an.address_id
           WHERE oa.sector_id = ? AND oa.released_at IS NULL
           ORDER BY an.added_at`,
        )
        .all(sectorId);

      const walletStore = createSqliteWalletStore(deps.db, deps.fetchImpl);
      const netsByAddr = new Map<string, AddressNetworkEntry[]>();
      for (const n of netRows) {
        let dep: { address: string; qrPayload: string } | null = null;
        try {
          dep = depositAddress({ store: walletStore }, { addressId: n.address_id, network: n.network as Caip2 });
        } catch {
          // Non-fatal if network metadata is missing
        }
        const list = netsByAddr.get(n.address_id) ?? [];
        list.push({
          network: n.network,
          gasReserve: n.gas_reserve,
          addedBy: n.added_by as "agentix" | "owner" | "thread",
          addedAt: new Date(n.added_at).toISOString(),
          ...(dep ? { depositAddress: dep.address, depositQrPayload: dep.qrPayload } : {}),
        });
        netsByAddr.set(n.address_id, list);
      }

      const addrsByOrb = new Map<number, OrbAddressEntry[]>();
      for (const a of addrRows) {
        if (a.orb_id === null) continue;
        const list = addrsByOrb.get(a.orb_id) ?? [];
        list.push({
          id: a.id,
          sectorId: a.sector_id,
          orbId: a.orb_id,
          chainType: a.chain_type as Family,
          providerConnectionId: a.provider_connection_id,
          address: a.address,
          accountType: a.account_type,
          networks: netsByAddr.get(a.id) ?? [],
          createdAt: new Date(a.created_at).toISOString(),
        });
        addrsByOrb.set(a.orb_id, list);
      }

      const orbs: OrbWalletEntry[] = orbRows
        .filter((o) => addrsByOrb.has(o.id) || (o.state !== "archived" && o.custody === "wallet"))
        .map((o) => ({
          orbId: o.id,
          orbName: o.name,
          sectorId: o.sector_id,
          archived: o.state === "archived",
          addresses: addrsByOrb.get(o.id) ?? [],
        }));

      const retiredRows = d
        .query<RetiredAddressRow, [number]>(
          `SELECT ra.* FROM retired_addresses ra
           JOIN provider_connections pc ON pc.id = ra.provider_connection_id
           WHERE pc.sector_id = ?
           ORDER BY ra.retired_at`,
        )
        .all(sectorId);

      const retiredAddresses: RetiredAddressEntry[] = retiredRows.map((r) => ({
        id: r.id,
        address: r.address,
        chainType: r.chain_type as Family,
        providerConnectionId: r.provider_connection_id,
        retiredAt: new Date(r.retired_at).toISOString(),
      }));

      return { sectorId, orbs, retiredAddresses };
    },

    async exportKey(
      sectorId: number,
      input: { addressId: string; browserPublicKeySpki?: string; passphrase?: string },
    ): Promise<{ mode: "browser-sealed" | "passphrase"; sealedPayload: string; algorithm: string }> {
      requireSector(sectorId);
      const d = requireDb();

      // Check orb_addresses first (scoped to sectorId)
      const orbAddr = d
        .query<OrbAddressRow, [string, number]>(
          "SELECT * FROM orb_addresses WHERE id = ? AND sector_id = ?",
        )
        .get(input.addressId, sectorId);

      let providerConnectionId: string | null = null;
      let providerRef: string;
      let address: string;
      let chainType: Family;
      let accountType: AccountType = "eoa";

      if (orbAddr) {
        providerConnectionId = orbAddr.provider_connection_id;
        providerRef = orbAddr.provider_ref;
        address = orbAddr.address;
        chainType = orbAddr.chain_type as Family;
        accountType =
          orbAddr.account_type === "smart-4337" ||
          orbAddr.account_type === "eip7702" ||
          orbAddr.account_type === "keypair"
            ? orbAddr.account_type
            : "eoa";
      } else {
        // Also support retired_addresses scoped to this sector's provider connections
        const retired = d
          .query<RetiredAddressRow, [string, number]>(
            `SELECT ra.* FROM retired_addresses ra
             JOIN provider_connections pc ON pc.id = ra.provider_connection_id
             WHERE ra.id = ? AND pc.sector_id = ?`,
          )
          .get(input.addressId, sectorId);
        if (!retired || !retired.provider_connection_id) {
          throw new Refusal(404, `address "${input.addressId}" not found in sector ${sectorId}`);
        }
        providerConnectionId = retired.provider_connection_id;
        providerRef = retired.provider_ref;
        address = retired.address;
        chainType = retired.chain_type as Family;
      }

      const connRow = requireConnectionInSector(sectorId, providerConnectionId);
      const factory = getFactory(connRow.provider);
      if (factory.descriptor.export === "none") {
        throw new Refusal(400, `provider "${connRow.provider}" does not support key export`);
      }

      const provider = await getProviderInstance(connRow);
      if (!provider.exportKey) {
        throw new Refusal(400, `provider "${connRow.provider}" does not implement exportKey`);
      }
      const exported = await provider.exportKey({
        account: {
          providerRef,
          address: address as `0x${string}`,
          family: chainType,
          accountType,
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
     * Validate that a provider connection in `sectorId` covers the required CAIP-2 chains (P2).
     */
    async validateProviderCoversChains(
      sectorId: number,
      providerConnectionId: string,
      chains: string[],
    ): Promise<{ row: ProviderConnectionRow; descriptor: ProviderDescriptor }> {
      const row = requireConnectionInSector(sectorId, providerConnectionId);
      const factory = getFactory(row.provider);
      const provider = await getProviderInstance(row);
      for (const chain of chains) {
        const chainType = chainTypeOfCaip2(chain);
        const cov = await provider.covers(chainType, chain as Caip2);
        if (!cov.ok) {
          throw new Refusal(400, cov.reason);
        }
      }
      return { row, descriptor: factory.descriptor };
    },

    /**
     * Idempotent orb address provisioning (12.3k):
     * - Passes provisioningId as idempotencyKey to provider.createAddress.
     * - Inserts orb_addresses + address_networks (carrying gasReserve).
     * - If a prior row exists for provisioningId unbound (orb_id IS NULL), binds it to orbId.
     */
    async provisionOrbAddress(input: {
      sectorId: number;
      providerConnectionId: string;
      orbId: number | null;
      chainType: Family;
      network?: Caip2;
      gasReserve?: string;
      provisioningId: string;
      label?: string;
    }): Promise<OrbAddressRow> {
      const d = requireDb();
      const existing = d
        .query<OrbAddressRow, [string]>("SELECT * FROM orb_addresses WHERE provisioning_id = ?")
        .get(input.provisioningId);

      if (existing) {
        if (existing.orb_id === null && input.orbId !== null) {
          d.query("UPDATE orb_addresses SET orb_id = ? WHERE id = ?").run(input.orbId, existing.id);
          if (input.network) {
            d.query(
              `INSERT INTO address_networks (address_id, network, gas_reserve, added_by, added_at)
               VALUES (?, ?, ?, 'agentix', ?)
               ON CONFLICT(address_id, network) DO UPDATE SET gas_reserve = COALESCE(excluded.gas_reserve, address_networks.gas_reserve)`,
            ).run(existing.id, input.network, input.gasReserve ?? null, Date.now());
          }
          return d.query<OrbAddressRow, [string]>("SELECT * FROM orb_addresses WHERE id = ?").get(existing.id)!;
        }
        return existing;
      }

      const connRow = requireConnectionInSector(input.sectorId, input.providerConnectionId);
      const provider = await getProviderInstance(connRow);
      const created = await provider.createAddress({
        chainType: input.chainType,
        label: input.label ?? `orb-${input.orbId ?? "pending"}`,
        idempotencyKey: input.provisioningId,
        ...(input.network ? { chain: input.network } : {}),
      });

      const id = `oa_${randomUUID().replace(/-/g, "").slice(0, 16)}`;
      const now = Date.now();
      d.transaction(() => {
        d.query(
          `INSERT INTO orb_addresses
            (id, sector_id, orb_id, chain_type, provider_connection_id, provider_ref, address, account_type, provisioning_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        ).run(
          id,
          input.sectorId,
          input.orbId,
          created.family,
          connRow.id,
          created.providerRef,
          created.address,
          created.accountType,
          input.provisioningId,
          now,
        );

        if (input.network) {
          d.query(
            `INSERT INTO address_networks (address_id, network, gas_reserve, added_by, added_at)
             VALUES (?, ?, ?, 'agentix', ?)`,
          ).run(id, input.network, input.gasReserve ?? null, now);
        }
      }).immediate();

      return d.query<OrbAddressRow, [string]>("SELECT * FROM orb_addresses WHERE id = ?").get(id)!;
    },

    bindProvisionedAccount(provisioningId: string, orbId: number): OrbAddressRow | null {
      const d = requireDb();
      const existing = d
        .query<OrbAddressRow, [string]>("SELECT * FROM orb_addresses WHERE provisioning_id = ?")
        .get(provisioningId);
      if (!existing) return null;
      if (existing.orb_id === null) {
        d.query("UPDATE orb_addresses SET orb_id = ? WHERE id = ?").run(orbId, existing.id);
      }
      return d.query<OrbAddressRow, [string]>("SELECT * FROM orb_addresses WHERE id = ?").get(existing.id);
    },

    releaseUnboundProvisionedAccount(provisioningId: string): void {
      const d = requireDb();
      const row = d
        .query<{ id: string }, [string]>(
          "SELECT id FROM orb_addresses WHERE provisioning_id = ? AND orb_id IS NULL",
        )
        .get(provisioningId);
      if (!row) return;
      d.transaction(() => {
        d.query("DELETE FROM address_networks WHERE address_id = ?").run(row.id);
        d.query("DELETE FROM orb_addresses WHERE id = ? AND orb_id IS NULL").run(row.id);
      }).immediate();
    },

    listChains(): HostChainEntry[] {
      return listChainRows().map(toHostChain);
    },

    updateChain(
      caip2: string,
      input: { nodes: string[]; native?: string; explorer?: string; name?: string },
    ): HostChainEntry {
      const d = requireDb();
      const existing = d.query<ChainRow, [string]>("SELECT * FROM chains WHERE caip2 = ?").get(caip2);
      if (existing) {
        d.query(
          `UPDATE chains SET nodes = ?, native = ?, explorer = ?, name = ? WHERE caip2 = ?`,
        ).run(
          JSON.stringify(input.nodes),
          input.native ?? existing.native,
          input.explorer ?? existing.explorer,
          input.name ?? existing.name,
          caip2,
        );
      } else {
        d.query(
          `INSERT INTO chains (caip2, name, nodes, native, explorer) VALUES (?, ?, ?, ?, ?)`,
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
      const row = d.query<ChainRow, [string]>("SELECT * FROM chains WHERE caip2 = ?").get(caip2);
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

    checkRetiredAddressesBalances: (onFinding?: (finding: RetiredBalanceFinding) => void) =>
      checkRetiredAddressesBalances(requireDb(), deps.fetchImpl, onFinding),

    getAddressBalances: (addressId: string) =>
      balances({ store: createSqliteWalletStore(deps.db, deps.fetchImpl) }, { addressId }),

    getDepositAddress: (addressId: string, network: Caip2) =>
      depositAddress({ store: createSqliteWalletStore(deps.db, deps.fetchImpl) }, { addressId, network }),

    async addAddressNetwork(
      sectorId: number,
      addressId: string,
      input: { network: Caip2; gasReserve: string; issueId?: number },
    ): Promise<AddressNetworkEntry> {
      const d = requireDb();
      requireSector(sectorId);
      const addrRow = d
        .query<OrbAddressRow, [string, number]>(
          "SELECT * FROM orb_addresses WHERE id = ? AND sector_id = ? AND released_at IS NULL",
        )
        .get(addressId, sectorId);
      if (!addrRow) {
        throw new Refusal(404, `address "${addressId}" not found in sector ${sectorId}`);
      }

      if (!/^\d+$/.test(input.gasReserve)) {
        throw new Refusal(400, "gasReserve must be a non-negative base-unit integer string");
      }
      const gasReserveBig = BigInt(input.gasReserve);

      if (input.issueId !== undefined) {
        const proposal = readNetworkProposedIssue(d, input.issueId);
        if (!proposal || proposal.sectorId !== sectorId) {
          throw new Refusal(404, `network proposal issue ${input.issueId} not found in sector ${sectorId}`);
        }
        const p = proposal.payload;
        if (p.network !== input.network) {
          throw new Refusal(400, `issue ${input.issueId} proposes "${p.network}", not "${input.network}"`);
        }
        // Add or refresh the chains row from the proposal's fields before addNetwork runs checkNetwork.
        const existingChain = d
          .query<ChainRow, [string]>("SELECT * FROM chains WHERE caip2 = ?")
          .get(p.network);
        if (existingChain) {
          d.query("UPDATE chains SET name = ?, nodes = ?, native = ?, explorer = ? WHERE caip2 = ?").run(
            p.chainName,
            JSON.stringify(p.rpcUrls),
            p.nativeCurrency.symbol,
            p.blockExplorerUrls?.[0] ?? existingChain.explorer,
            p.network,
          );
        } else {
          d.query("INSERT INTO chains (caip2, name, nodes, native, explorer) VALUES (?, ?, ?, ?, ?)").run(
            p.network,
            p.chainName,
            JSON.stringify(p.rpcUrls),
            p.nativeCurrency.symbol,
            p.blockExplorerUrls?.[0] ?? "",
          );
        }
      }

      const walletStore = createSqliteWalletStore(deps.db, deps.fetchImpl);
      let rec;
      try {
        rec = await addNetwork(
          {
            store: walletStore,
            getProvider: async (connectionId: string) => getProviderInstance(getConnectionRow(connectionId)),
          },
          {
            addressId,
            network: input.network,
            gasReserve: gasReserveBig,
            addedBy: input.issueId !== undefined ? "thread" : "owner",
          },
        );
      } catch (err) {
        if (err instanceof WalletCallRefused) {
          const status: 400 | 404 | 409 | 503 =
            err.status === 404 ? 404 : err.status === 409 ? 409 : err.status === 503 ? 503 : 400;
          throw new Refusal(status, err.message);
        }
        throw err;
      }

      if (input.issueId !== undefined) {
        resolveIssueById(d, input.issueId);
      }

      let dep: { address: string; qrPayload: string } | null = null;
      try {
        dep = depositAddress({ store: walletStore }, { addressId, network: rec.network });
      } catch {
        // non-fatal
      }

      return {
        network: rec.network,
        gasReserve: rec.gasReserve.toString(),
        addedBy: rec.addedBy,
        addedAt: new Date(rec.addedAt).toISOString(),
        ...(dep ? { depositAddress: dep.address, depositQrPayload: dep.qrPayload } : {}),
      };
    },

    recoverUnsettledSends: () =>
      recover({
        store: createSqliteWalletStore(deps.db, deps.fetchImpl),
        getProvider: async (connectionId: string) => getProviderInstance(getConnectionRow(connectionId)),
      }),

    withdraw: transferService.withdraw,
    transferBetweenOrbs: transferService.transferBetweenOrbs,
    getProviderForConnection: async (connectionId: string) =>
      getProviderInstance(getConnectionRow(connectionId)),
  };
}

export type TreasuryService = ReturnType<typeof createTreasuryService>;
