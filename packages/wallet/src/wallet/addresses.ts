import { randomUUID } from "node:crypto";
import { parseEip155ChainId, type Caip2, type Family, type ProviderSession } from "../provider";
import { chainTypeOf } from "../chain-types";
import type { ChainAsset } from "../chain-types/types";
import {
  WalletCallRefused,
  type AddressNetworkRecord,
  type NetworkAddedBy,
  type OrbAddressRecord,
  type WalletDeps,
} from "./types";

export interface CreateOrbAddressInput {
  sectorId: number;
  orbId?: number | null;
  chainType: Family;
  connection: {
    id: string;
    provider: ProviderSession;
  };
  networks: Caip2[];
  provisioningId: string;
  label?: string;
  addedBy?: NetworkAddedBy;
}

export interface CreateOrbAddressResult {
  address: OrbAddressRecord;
  networks: AddressNetworkRecord[];
}

export async function createOrbAddress(
  deps: Pick<WalletDeps, "store" | "now" | "idGenerator">,
  input: CreateOrbAddressInput,
): Promise<CreateOrbAddressResult> {
  const now = deps.now ? deps.now() : Date.now();
  const idGen = deps.idGenerator ?? randomUUID;
  const orbId = input.orbId ?? null;

  // P17: one live address per (orb, chainType).
  if (orbId !== null) {
    const existing = deps.store.findLiveOrbAddress(orbId, input.chainType);
    if (existing) {
      throw new WalletCallRefused(
        409,
        "orb_address_exists",
        `orb ${orbId} already has a live ${input.chainType} address (${existing.address})`,
      );
    }
  }

  // P2: check covers for every requested network before calling createAddress.
  const providerName = input.connection.provider.descriptor.name || input.connection.provider.descriptor.id;
  for (const network of input.networks) {
    const cov = await input.connection.provider.covers(input.chainType, network);
    if (!cov.ok) {
      const reason = cov.reason.includes(providerName) && cov.reason.includes(network)
        ? cov.reason
        : `${providerName} does not cover ${network}: ${cov.reason}`;
      throw new WalletCallRefused(400, "provider_does_not_cover_network", reason);
    }
  }

  // Validate network metadata exists before creating the address on the provider (P8).
  const networkInfos = input.networks.map((network) => {
    const info = deps.store.findNetwork(network);
    if (!info) {
      throw new WalletCallRefused(404, "network_not_found", `network "${network}" is not configured`);
    }
    return info;
  });

  const created = await input.connection.provider.createAddress({
    chainType: input.chainType,
    idempotencyKey: input.provisioningId,
    label: input.label ?? `orb-${orbId ?? "unbound"}-${input.chainType}`,
    chain: input.networks[0],
  });

  const ct = chainTypeOf(`${input.chainType}:0` as Caip2);
  const formattedAddress = ct.formatAddress(created.address);

  const addressRecord = deps.store.insertAddress({
    id: idGen(),
    sectorId: input.sectorId,
    orbId,
    chainType: input.chainType,
    providerConnectionId: input.connection.id,
    providerRef: created.providerRef,
    address: formattedAddress,
    accountType: created.accountType,
    provisioningId: input.provisioningId,
    createdAt: now,
  });

  const addedBy = input.addedBy ?? "agentix";
  const networkRecords: AddressNetworkRecord[] = [];
  for (const info of networkInfos) {
    const row = deps.store.upsertAddressNetwork({
      addressId: addressRecord.id,
      network: info.network,
      gasReserve: info.defaultGasReserve ?? 0n,
      addedBy,
      addedAt: now,
    });
    networkRecords.push(row);
  }

  return { address: addressRecord, networks: networkRecords };
}

export interface AddNetworkInput {
  addressId: string;
  network: Caip2;
  gasReserve: bigint;
  addedBy: NetworkAddedBy;
}

export async function addNetwork(
  deps: Pick<WalletDeps, "store" | "getProvider" | "now">,
  input: AddNetworkInput,
): Promise<AddressNetworkRecord> {
  const now = deps.now ? deps.now() : Date.now();
  const addr = deps.store.findAddress(input.addressId);
  if (!addr || addr.releasedAt !== null) {
    throw new WalletCallRefused(404, "address_not_found", `address "${input.addressId}" not found`);
  }

  const netInfo = deps.store.findNetwork(input.network);
  if (!netInfo) {
    throw new WalletCallRefused(404, "network_not_found", `network "${input.network}" is not configured`);
  }

  const ct = chainTypeOf(input.network);
  if (ct.namespace !== addr.chainType) {
    throw new WalletCallRefused(
      400,
      "chain_type_mismatch",
      `network "${input.network}" (${ct.namespace}) does not match address chain type "${addr.chainType}"`,
    );
  }

  const check = await ct.checkNetwork({
    node: netInfo.node,
    network: input.network,
    nativeCurrency: netInfo.nativeCurrency,
    explorerUrl: netInfo.explorerUrl,
  });
  if (!check.ok) {
    throw new WalletCallRefused(
      400,
      "network_check_failed",
      `network check failed for ${input.network}: ${check.detail}`,
    );
  }

  const provider = await deps.getProvider(addr.providerConnectionId);
  const cov = await provider.covers(addr.chainType, input.network);
  if (!cov.ok) {
    const providerName = provider.descriptor.name || provider.descriptor.id;
    const reason = cov.reason.includes(providerName) && cov.reason.includes(input.network)
      ? cov.reason
      : `${providerName} does not cover ${input.network}: ${cov.reason}`;
    throw new WalletCallRefused(400, "provider_does_not_cover_network", reason);
  }

  return deps.store.upsertAddressNetwork({
    addressId: addr.id,
    network: input.network,
    gasReserve: input.gasReserve,
    addedBy: input.addedBy,
    addedAt: now,
  });
}

export interface AssetBalance {
  asset: string;
  kind: ChainAsset["kind"];
  amount: bigint;
}

export interface NetworkBalances {
  network: Caip2;
  gasReserve: bigint;
  assets: AssetBalance[];
}

export async function balances(
  deps: Pick<WalletDeps, "store">,
  input: { addressId: string },
): Promise<NetworkBalances[]> {
  const addr = deps.store.findAddress(input.addressId);
  if (!addr) {
    throw new WalletCallRefused(404, "address_not_found", `address "${input.addressId}" not found`);
  }

  const addrNetworks = deps.store.listAddressNetworks(addr.id);
  const results: NetworkBalances[] = [];

  for (const netRow of addrNetworks) {
    const netInfo = deps.store.findNetwork(netRow.network);
    if (!netInfo) continue;

    const ct = chainTypeOf(netRow.network);
    const assetsToQuery: ChainAsset[] = [
      { network: netRow.network, kind: "native" },
      ...(netInfo.knownAssets ?? []),
    ];

    const assetBalances: AssetBalance[] = [];
    for (const asset of assetsToQuery) {
      const amount = await ct.balanceOf({
        node: netInfo.node,
        asset,
        owner: addr.address,
      });
      assetBalances.push({
        asset: ct.assetName(asset),
        kind: asset.kind,
        amount,
      });
    }

    results.push({
      network: netRow.network,
      gasReserve: netRow.gasReserve,
      assets: assetBalances,
    });
  }

  return results;
}

export interface DepositAddressResult {
  address: string;
  network: Caip2;
  qrPayload: string;
}

export function depositAddress(
  deps: Pick<WalletDeps, "store">,
  input: { addressId: string; network: Caip2 },
): DepositAddressResult {
  const addr = deps.store.findAddress(input.addressId);
  if (!addr) {
    throw new WalletCallRefused(404, "address_not_found", `address "${input.addressId}" not found`);
  }

  const netRow = deps.store.findAddressNetwork(addr.id, input.network);
  if (!netRow) {
    throw new WalletCallRefused(
      404,
      "network_not_on_address",
      `network "${input.network}" is not enabled on address "${addr.id}"`,
    );
  }

  const ct = chainTypeOf(input.network);
  const formatted = ct.formatAddress(addr.address);
  let qrPayload: string;
  if (ct.namespace === "eip155") {
    const chainId = parseEip155ChainId(input.network);
    qrPayload = `ethereum:${formatted}@${chainId}`;
  } else {
    qrPayload = `${ct.namespace}:${formatted}`;
  }

  return {
    address: formatted,
    network: input.network,
    qrPayload,
  };
}
