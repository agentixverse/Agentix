import type {
  AccountRef,
  AccountType,
  Caip2,
  EngineSession,
  Family,
  Hex,
} from "../engine";
import type { ChainAsset, ChainNode } from "../chain-types/types";
import type { SerialNonceQueue } from "../pipeline";

export const ALLOWLIST_WAIT_MS = 24 * 60 * 60 * 1000;

export type WalletSendState =
  | "reserved"
  | "signing"
  | "submitted"
  | "confirmed"
  | "reverted"
  | "failed";

export class WalletCallRefused extends Error {
  readonly status: number;
  readonly code: string;
  readonly settled?: "reverted" | "failed";

  constructor(
    status: number,
    code: string,
    message: string,
    settled?: "reverted" | "failed",
  ) {
    super(message);
    this.name = "WalletCallRefused";
    this.status = status;
    this.code = code;
    this.settled = settled;
  }
}

export interface OrbInfo {
  id: number;
  sectorId: number;
  name: string;
  state: string;
  sectorMode: "live" | "paper";
}

export interface OrbAddressRecord {
  id: string;
  sectorId: number;
  orbId: number | null;
  chainType: Family;
  engineConnectionId: string;
  engineRef: string;
  address: string;
  accountType: AccountType;
  provisioningId: string | null;
  createdAt: number;
  releasedAt: number | null;
}

export type NetworkAddedBy = "agentix" | "owner" | "thread";

export interface AddressNetworkRecord {
  addressId: string;
  network: Caip2;
  gasReserve: bigint;
  addedBy: NetworkAddedBy;
  addedAt: number;
}

export interface NetworkInfo {
  network: Caip2;
  chainType: Family;
  node: ChainNode;
  nativeCurrency: {
    name: string;
    symbol: string;
    decimals: number;
  };
  explorerUrl?: string;
  defaultGasReserve?: bigint;
  /** Additional known assets (e.g., ERC-20 tokens) to include in `balances`. */
  knownAssets?: ChainAsset[];
}

export interface AllowlistRecord {
  sectorId: number;
  network: Caip2;
  address: string;
  label: string;
  addedAt: number;
}

export interface WalletSendRecord {
  id: string;
  actionId: string;
  addressId: string;
  network: Caip2;
  intentHash: string;
  handleKind?: "tx" | "userOp";
  handleId?: string;
  signedBytes?: string;
  txHash?: string;
  state: WalletSendState;
  feeWei?: bigint;
  l1FeeWei?: bigint;
}

/**
 * Persistence port implemented by the host over `orb_addresses`, `address_networks`,
 * `chains`, `wallet_allowlist`, `wallet_sends`, and `orbs`.
 */
export interface WalletStore {
  findOrb(orbId: number): OrbInfo | null;
  findAddress(addressId: string): OrbAddressRecord | null;
  findLiveOrbAddress(orbId: number, chainType: Family): OrbAddressRecord | null;
  insertAddress(input: {
    id: string;
    sectorId: number;
    orbId: number | null;
    chainType: Family;
    engineConnectionId: string;
    engineRef: string;
    address: string;
    accountType: AccountType;
    provisioningId: string;
    createdAt: number;
  }): OrbAddressRecord;
  findAddressNetwork(addressId: string, network: Caip2): AddressNetworkRecord | null;
  listAddressNetworks(addressId: string): AddressNetworkRecord[];
  upsertAddressNetwork(input: {
    addressId: string;
    network: Caip2;
    gasReserve: bigint;
    addedBy: NetworkAddedBy;
    addedAt: number;
  }): AddressNetworkRecord;
  findNetwork(network: Caip2): NetworkInfo | null;
  findAllowlist(
    sectorId: number,
    network: Caip2,
    normalizedAddress: string,
  ): AllowlistRecord | null;
  reserveTransfer(input: {
    actionId: string;
    addressId: string;
    network: Caip2;
    intentHash: string;
  }): { send: WalletSendRecord; created: boolean };
  updateSend(id: string, patch: Partial<WalletSendRecord>): void;
  settleSend?(id: string, patch: Partial<WalletSendRecord>): boolean;
  listUnsettledSends(): WalletSendRecord[];
}

/**
 * Books port implemented by the host over `postings` and `journal`.
 * Amounts and fees are bigint base units; asset names are spelled by `chainType.assetName`.
 */
export interface WalletBooks {
  postTransfer(input: {
    sectorId: number;
    orbId: number;
    transferId: string;
    kind: "withdrawal" | "transfer";
    asset: string;
    amount: bigint;
    decimals: number;
    counterAccount: "external" | "transfer";
    fee?: {
      asset: string;
      amount: bigint;
      decimals: number;
    };
    at: number;
  }): number;
  postGasBurned(input: {
    sectorId: number;
    orbId: number;
    entry: string;
    asset: string;
    decimals: number;
    fee: bigint;
    at: number;
  }): number | null;
}

export interface WalletDeps {
  store: WalletStore;
  books: WalletBooks;
  getEngine: (engineConnectionId: string) => Promise<EngineSession>;
  nonceQueue?: SerialNonceQueue;
  now?: () => number;
  idGenerator?: () => string;
}

export function toAccountRef(record: OrbAddressRecord): AccountRef {
  return {
    engineRef: record.engineRef,
    address: record.address as Hex,
    family: record.chainType,
    accountType: record.accountType,
  };
}
