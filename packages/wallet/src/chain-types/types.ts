import type { AccountRef, Caip2, Eip7702Authorization, Family, Hex, SendStatus } from "../provider";

export class WalletSignRefused extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "WalletSignRefused";
    this.code = code;
  }
}

export interface SwapLimits {
  inAsset: string;
  outAsset: string;
  maxIn: bigint;
  minOut: bigint;
  expiry?: number;
  riskReducing?: boolean;
}

export interface SimulationApprovalEvent {
  token: Hex;
  spender: Hex;
  amount: bigint;
  kind: "Approval" | "ApprovalForAll" | "Permit2";
}

export interface SimulationResult {
  ok: boolean;
  revertReason?: string;
  /** Asset address -> net outflow (positive = spent by account). */
  outflows: Record<string, bigint>;
  /** Asset address -> net inflow (positive = received by account). */
  inflows: Record<string, bigint>;
  approvals?: SimulationApprovalEvent[];
  /** Sum of simulated gasUsed across calls, when reported by the node. */
  gasUsed?: bigint;
}

export type ChainAsset =
  | { network: Caip2; kind: "native" }
  | { network: Caip2; kind: "token"; address: string };

export interface CheckResult<Payload = unknown, Meta = unknown> {
  payload: Payload;
  meta?: Meta;
}

export interface GuardSettings {
  checkContract?: string;
}

export interface ChainNode {
  url: string;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
}

export interface ChainReceipt {
  logs: unknown[];
  status: Hex;
  blockHash: string;
  blockNumber: string;
  gasUsed: string;
  effectiveGasPrice?: string;
  l1Fee?: string;
  transactionHash: Hex;
}

export interface ChainStatusResult {
  status: SendStatus;
  receipt: ChainReceipt | null;
}

export interface NetworkCheckInput {
  node: ChainNode;
  network: Caip2;
  nativeCurrency?: { name: string; symbol: string; decimals: number };
  explorerUrl?: string;
}

export interface NetworkCheckResult {
  ok: boolean;
  chainId: number | null;
  supportsSimulateV1: boolean;
  latencyMs: number;
  detail: string;
}

export interface FeeEstimate {
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
}

/** What differs between kinds of chain (wallet-folders.md section 2). One module per CAIP-2 namespace. */
export interface ChainType<
  Payload = unknown,
  Sim = unknown,
  Meta = unknown,
  Unsigned = unknown,
  ProviderDeps = unknown,
  Provider = unknown,
> {
  readonly namespace: Family;
  /** Throws on a bad address; EVM accepts hex in any case and returns normalized hex. */
  parseAddress(raw: string): string;
  /** Formats an address in its canonical form (EVM: EIP-55 checksummed). */
  formatAddress(addr: string): string;
  /** Parses a house-spelled asset name ("native:<caip2>" | "erc20:<caip2>:<addr>"); null if not this namespace. */
  assetOf(name: string): ChainAsset | null;
  /** Inverse of assetOf, in the house spelling. */
  assetName(asset: ChainAsset): string;
  /** Steps 4-5: every target and spender allowed, approvals only inside a batch, each <= max_in. */
  check(input: {
    payload: Payload;
    limits: SwapLimits;
    allowedContracts: readonly string[];
  }): CheckResult<Payload, Meta>;
  /** Step 6: wrap with the on-chain guard (EVM: AgentixCheck snapshot ... approve-0, assertAllowanceZero, assertMinDelta). */
  guard(input: {
    payload: Payload;
    limits: SwapLimits;
    checked: CheckResult<Payload, Meta>;
    settings: GuardSettings;
  }): Payload;
  /** Step 7: flows within max_in, inflow >= min_out, approval events allowed. */
  verify(input: {
    sim: Sim;
    limits: SwapLimits;
    allowedContracts: readonly string[];
  }): void;
  /** Builds an unsigned transaction from a payload, nonce, fees, and optional authorizations. */
  build(input: {
    node?: ChainNode;
    account: AccountRef;
    network: Caip2;
    payload: Payload;
    nonce?: number;
    fees?: { gasLimit?: bigint; maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint };
    authorization?: Eip7702Authorization[];
  }): Promise<Unsigned>;
  /** Builds a native or token transfer payload. */
  buildTransfer(input: { asset: ChainAsset; to: string; amount: bigint }): Payload;
  /** Simulates a payload against the network's node. */
  simulate(input: {
    node: ChainNode;
    account: AccountRef;
    payload: Payload;
    guard?: { delegateContract?: Hex };
  }): Promise<Sim>;
  /** Submits signed raw transaction bytes to the network's node and returns its handle/hash. */
  submit(input: { node: ChainNode; signedBytes: string }): Promise<string>;
  /** Queries the current status and receipt of a submitted transaction handle. */
  status(input: { node: ChainNode; handle: string }): Promise<ChainStatusResult>;
  /** Queries status; if unknown to the node and signedBytes are given, resends the same bytes. */
  resend(input: { node: ChainNode; handle: string; signedBytes?: string }): Promise<ChainStatusResult>;
  /** Reads the native or token balance of `owner` on the network's node. */
  balanceOf(input: { node: ChainNode; asset: ChainAsset; owner: string }): Promise<bigint>;
  /** Reads the decimals of a native coin or token on the network's node. */
  decimalsOf(input: { node: ChainNode; asset: ChainAsset; explicitDecimals?: number }): Promise<number>;
  /** Fetches the next pending nonce for `account` from the network's node. */
  nextNonce(input: { node: ChainNode; account: AccountRef }): Promise<number>;
  /** Estimates EIP-1559 fee parameters from the network's node. */
  estimateFee(input: { node: ChainNode }): Promise<FeeEstimate>;
  /** Checks node health, chain id match, simulation support, and EIP-3085 fields. */
  checkNetwork(input: NetworkCheckInput): Promise<NetworkCheckResult>;
  /** Returns a chain-type wallet provider bound to a single network. */
  provider?(input: { network: Caip2; deps: ProviderDeps }): Provider;
}
