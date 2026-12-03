/**
 * Wallet Engine Contract (`packages/wallet/src/engine.ts`).
 * Owns: treasury_accounts, wallet_accounts, system_secrets, wallet_allowlist
 * Today: host-old/src/wallet/treasury-service.ts, host-old/src/sandbox/secrets.ts, host-old/src/wallet/transfers.ts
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

export type BroadcastMode = "host" | "engine";

export type EngineKind = "wallet" | "card";

export type CustodyModel = "local" | "remote-tee" | "remote-mpc";

export type AccountType = "eoa" | "smart-4337" | "eip7702";

export type ExportMode = "browser-sealed" | "passphrase" | "none";

export interface EngineCapabilities {
  atomicBatch: boolean;
  gasSponsorship: boolean;
  sessionKeys: boolean;
  signMessage: boolean;
  signTypedData: boolean;
}

export interface EngineDescriptor {
  id: string;
  name: string;
  kinds: EngineKind[];
  families: Family[];
  chains: Caip2[] | "any";
  custody: CustodyModel;
  account: AccountType;
  export: ExportMode;
  config: ConfigField[];
  broadcastByChain: (chain: Caip2) => BroadcastMode;
  capabilities: EngineCapabilities;
}

export interface EngineDescriptorJson
  extends Omit<EngineDescriptor, "broadcastByChain"> {
  defaultBroadcast: BroadcastMode;
}

export interface AccountRef {
  engineRef: string;
  address: Hex;
  family: Family;
  accountType: AccountType;
}

export interface CreateAccountRequest {
  family: Family;
  label: string;
  idempotencyKey: string;
  chain?: Caip2;
}

export interface Eip7702Authorization {
  chainId: number;
  address: Hex;
  nonce: number;
}

export interface PrepareRequest {
  account: AccountRef;
  chain: Caip2;
  calls: Call[];
  nonce?: number;
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
  gasLimit?: bigint;
  authorizationList?: Eip7702Authorization[];
  sponsor?: string;
}

export interface PreparedSend {
  /** Deterministic lookup id (txHash or userOpHash) available before broadcast. */
  id: string;
  broadcast: BroadcastMode;
  payload: unknown;
  signedBytes?: Hex;
  txHash?: Hex;
  userOpHash?: Hex;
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

export interface EngineHealth {
  ok: boolean;
  detail: string;
  latencyMs: number;
}

export interface SecretStore {
  get(key: string): Promise<string | undefined>;
  set(key: string, value: string): Promise<void>;
  delete?(key: string): Promise<void>;
}

export interface EngineConnectContext {
  config: Record<string, string>;
  secrets: SecretStore;
  fetch?: typeof globalThis.fetch;
}

export interface EngineSession {
  readonly descriptor: EngineDescriptor;
  health(): Promise<EngineHealth>;
  createAccount(req: CreateAccountRequest): Promise<AccountRef>;
  prepare(req: PrepareRequest): Promise<PreparedSend>;
  submit(prepared: PreparedSend): Promise<{ id: string }>;
  status(id: string, chain: Caip2): Promise<SendStatus>;
  signMessage?(req: SignMessageRequest): Promise<Hex>;
  signTypedData?(req: SignTypedDataRequest): Promise<Hex>;
  exportKey?(req: ExportKeyRequest): Promise<ExportedKey>;
}

export interface EnginePlugin {
  readonly descriptor: EngineDescriptor;
  connect(ctx: EngineConnectContext): EngineSession;
}

export function descriptorToJson(
  descriptor: EngineDescriptor,
  sampleChain: Caip2 = "eip155:177",
): EngineDescriptorJson {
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
