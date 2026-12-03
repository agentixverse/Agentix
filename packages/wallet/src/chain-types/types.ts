import type { Caip2, Family, Hex } from "../engine";

export class WalletSignRefused extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "WalletSignRefused";
    this.code = code;
  }
}

export interface SwapLimits {
  inAsset: Hex;
  outAsset: Hex;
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
}

export type ChainAsset =
  | { network: Caip2; kind: "native" }
  | { network: Caip2; kind: "token"; address: string };

export interface CheckResult<Payload = unknown, Meta = unknown> {
  payload: Payload;
  meta?: Meta;
}

export interface GuardSettings {
  checkContract?: Hex;
}

/** What differs between kinds of chain (wallet-folders.md section 2). One module per CAIP-2 namespace. */
export interface ChainType<Payload = unknown, Sim = unknown, Meta = unknown> {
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
}
