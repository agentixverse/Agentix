/**
 * Wallet Provider Contract (`packages/wallet/src/provider.ts`).
 * Owns: provider_connections, orb_addresses, address_networks, retired_addresses, system_secrets
 * Today: host-old/src/wallet/treasury-service.ts, host-old/src/sandbox/secrets.ts, host-old/src/wallet/transfers.ts, host-old/src/wallet/wallet-store.ts
 */
export type Family = "eip155" | "solana";

export type Caip2 = `${Family}:${string}`;

export type Hex = `0x${string}`;

export interface Call {
  to: Hex;
  data?: Hex;
  value?: bigint;
}

export type ConfigFieldKind = "text" | "secret" | "url" | "select" | "chains";

export interface ConfigFieldOption {
  value: string;
  label: string;
}

export interface ConfigField {
  key: string;
  label: string;
  help?: string;
  required: boolean;
  kind: ConfigFieldKind;
  options?: ConfigFieldOption[];
  placeholder?: string;
}

export type BroadcastMode = "host" | "provider";

export type ProviderKind = "wallet" | "card";

export type CustodyModel = "local" | "remote-tee" | "remote-mpc";

export type AccountType = "eoa" | "smart-4337" | "eip7702" | "keypair";

export type ExportMode = "browser-sealed" | "passphrase" | "none";

export interface ProviderCapabilities {
  atomicBatch: boolean;
  gasSponsorship: boolean;
  sessionKeys: boolean;
  signMessage: boolean;
  signTypedData: boolean;
}

export interface ChainTypeSupport {
  accounts: AccountType[];
}

export interface ProviderDescriptor {
  id: string;
  name: string;
  kinds: ProviderKind[];
  /** What it can hold, per chain type. Replaces `families`, `account`, and `chains`. */
  chainTypes: Partial<Record<Family, ChainTypeSupport>>;
  custody: CustodyModel;
  export: ExportMode;
  config: ConfigField[];
  broadcastByChain: (chain: Caip2) => BroadcastMode;
  capabilities: ProviderCapabilities;
}

export interface ProviderDescriptorJson
  extends Omit<ProviderDescriptor, "broadcastByChain"> {
  defaultBroadcast: BroadcastMode;
}

export type Covers = { ok: true } | { ok: false; reason: string };

export interface AccountRef {
  providerRef: string;
  address: Hex;
  family: Family;
  accountType: AccountType;
}

/** Builds a typed Solana AccountRef preserving its base58 address without EVM 0x prefixing. */
export function solanaAccountRef(input: {
  providerRef: string;
  address: string;
  accountType?: AccountType;
}): AccountRef {
  return {
    providerRef: input.providerRef,
    address: input.address as Hex,
    family: "solana",
    accountType: input.accountType ?? "keypair",
  };
}

export interface CreateAddressRequest {
  chainType: Family;
  label: string;
  idempotencyKey: string;
  chain?: Caip2;
}

export interface Eip7702Authorization {
  chainId: number;
  address: Hex;
  nonce: number;
}

export interface UnsignedEvmTx {
  account: AccountRef;
  type: "eip1559" | "eip7702";
  chainId: number;
  to: Hex;
  data: Hex;
  value: bigint;
  nonce: number;
  gas: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  authorizationList?: Eip7702Authorization[];
}

export interface UnsignedSolanaSignRequest {
  account: AccountRef;
  network: Caip2;
  /** Compiled Solana transaction message bytes (legacy or v0). Must be non-empty. */
  messageBytes: Uint8Array;
  /** Optional serialized Solana wire transaction bytes to preserve co-signer signatures. */
  wireTransactionBytes?: Uint8Array;
  /** Index of this account's signature in the message's required signer list (default 0). */
  signerIndex?: number;
  /** Total required signature slots in the transaction (default derived from message header). */
  numRequiredSignatures?: number;
}

export type UnsignedTx = UnsignedEvmTx | UnsignedSolanaSignRequest;

export interface SignedTx {
  signedBytes: Hex;
  id: Hex;
}

export interface ProviderSendRequest {
  chainType: Family;
  network: Caip2;
  account: AccountRef;
  payload: Call[];
  sponsor?: string;
  /** Called after the provider builds/signs the UserOp and computes its deterministic id, before broadcast. */
  onPrepared?: (prepared: { id: string; userOpHash?: Hex }) => void;
}

export type SendStatusState =
  | "pending"
  | "confirmed"
  | "reverted"
  | "failed"
  | "unknown";

export interface SendStatus {
  id: string;
  state: SendStatusState;
  txHash?: Hex;
  blockNumber?: bigint;
  gasUsed?: bigint;
  effectiveGasPrice?: bigint;
  l1Fee?: bigint;
  detail?: string;
}

export interface SignMessageRequest {
  account: AccountRef;
  message: string | Uint8Array;
}

export interface SignTypedDataRequest {
  account: AccountRef;
  domain: Record<string, unknown>;
  types: Record<string, Array<{ name: string; type: string }>>;
  primaryType: string;
  message: Record<string, unknown>;
}

export interface ExportKeyRequest {
  account: AccountRef;
  /** For export === "browser-sealed": PEM or base64 SPKI RSA-OAEP public key from browser. */
  browserPublicKey?: string;
  /** For export === "passphrase": user-supplied passphrase for local encryption. */
  passphrase?: string;
}

export interface ExportedKey {
  mode: Exclude<ExportMode, "none">;
  /** Sealed ciphertext (base64 or JSON envelope). NEVER plaintext key material. */
  ciphertext: string;
  algorithm: string;
  kdf?: string;
  salt?: string;
  iv?: string;
  tag?: string;
}

export interface ProviderHealth {
  ok: boolean;
  detail: string;
  latencyMs: number;
}

export interface SecretStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete?(key: string): Promise<void>;
}

export interface ProviderConnectContext {
  config: Record<string, string>;
  secrets: SecretStore;
  fetch?: typeof globalThis.fetch;
}

export interface ProviderSession {
  readonly descriptor: ProviderDescriptor;
  health(): Promise<ProviderHealth>;
  covers(chainType: Family, network: Caip2): Promise<Covers>;
  createAddress(req: CreateAddressRequest): Promise<AccountRef>;
  /** Key-holding providers (broadcast === "host"): sign an unsigned tx built by the chain type. */
  sign?(chainType: Family, unsigned: UnsignedTx): Promise<SignedTx>;
  /** Self-sending providers (broadcast === "provider", e.g. ERC-4337): build, sign, and submit. */
  send?(req: ProviderSendRequest): Promise<{ id: string; userOpHash?: Hex }>;
  status(id: string, chain: Caip2): Promise<SendStatus>;
  signMessage?(req: SignMessageRequest): Promise<Hex>;
  signTypedData?(req: SignTypedDataRequest): Promise<Hex>;
  exportKey?(req: ExportKeyRequest): Promise<ExportedKey>;
}

export interface ProviderPlugin {
  readonly descriptor: ProviderDescriptor;
  connect(ctx: ProviderConnectContext): ProviderSession;
}

export function descriptorToJson(
  descriptor: ProviderDescriptor,
  sampleChain: Caip2 = "eip155:177",
): ProviderDescriptorJson {
  const { broadcastByChain, ...rest } = descriptor;
  return {
    ...rest,
    defaultBroadcast: broadcastByChain(sampleChain),
  };
}

export function parseEip155ChainId(chain: Caip2): number {
  const match = /^eip155:(\d+)$/.exec(chain);
  if (!match || !match[1]) {
    throw new Error(`Invalid EIP-155 CAIP-2 chain id: ${chain}`);
  }
  return Number.parseInt(match[1], 10);
}
