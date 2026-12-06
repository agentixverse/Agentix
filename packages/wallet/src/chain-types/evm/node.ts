import {
  parseEip155ChainId,
  type AccountRef,
  type Caip2,
  type Call,
  type Eip7702Authorization,
  type Hex,
  type UnsignedEvmTx,
} from "../../provider";
import { buildAtomicSelfCall, eip7702DelegationCode } from "./calibur";
import { checkChainNodeHealth } from "./network";
import type {
  ChainAsset,
  ChainNode,
  ChainStatusResult,
  NetworkCheckInput,
  NetworkCheckResult,
  SimulationApprovalEvent,
  SimulationResult,
} from "../types";

const NATIVE_TOKEN: Hex = "0x0000000000000000000000000000000000000000";
const NATIVE_TRACE_ADDRESS = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";
const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const APPROVAL_TOPIC =
  "0x8c5be1e5ebec7d5bd14f71427d1e84f3dd0314c0f7b2291e5b200ac8c7c3b925";
const APPROVAL_FOR_ALL_TOPIC =
  "0x17307eab39ab6107e8899845ad3d59bd9653f200f220920489ca2b5937696c31";
const PERMIT2_APPROVAL_TOPIC =
  "0xc6a377bfc4eb120024a8ac08eef205be16b817020812c73223e81d1bdb9708ec";
const MAX_UINT256 = (1n << 256n) - 1n;
const ERC20_DECIMALS_SELECTOR: Hex = "0x313ce567";

/** Thrown when the EVM JSON-RPC node returns an application-level `error` object. */
export class RpcNodeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RpcNodeError";
  }
}

function toHex(s: string): Hex {
  return `0x${s.replace(/^0x/i, "")}`;
}

function parseHexBigInt(val: string | undefined): bigint | undefined {
  if (!val || val === "0x") return undefined;
  try {
    return BigInt(val);
  } catch {
    return undefined;
  }
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function optString(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

/** Single JSON-RPC helper for the EVM chain-type module. */
export async function evmJsonRpc(
  node: ChainNode,
  method: string,
  params: unknown[],
): Promise<unknown> {
  const fetchImpl = node.fetch ?? globalThis.fetch;
  const controller = node.timeoutMs ? new AbortController() : undefined;
  const timer =
    controller && node.timeoutMs
      ? setTimeout(() => controller.abort(), node.timeoutMs)
      : undefined;
  try {
    const res = await fetchImpl(node.url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (!res.ok) {
      throw new Error(`RPC ${method} failed with HTTP ${res.status}`);
    }
    const raw: unknown = await res.json();
    if (!isRecord(raw)) {
      throw new Error(`RPC ${method} returned non-object response`);
    }
    if (isRecord(raw.error)) {
      const msg = typeof raw.error.message === "string" ? raw.error.message : "unknown";
      throw new RpcNodeError(`RPC ${method} error: ${msg}`);
    }
    return raw.result;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Encode ERC-20 `transfer(address to, uint256 amount)` calldata (selector 0xa9059cbb). */
export function encodeErc20Transfer(to: Hex, amount: bigint): Hex {
  const addr = to.replace(/^0x/i, "").toLowerCase().padStart(64, "0");
  const amt = amount.toString(16).padStart(64, "0");
  return `0xa9059cbb${addr}${amt}`;
}

/** Encode ERC-20 `balanceOf(address owner)` calldata (selector 0x70a08231). */
export function encodeErc20BalanceOf(owner: Hex): Hex {
  const addr = owner.replace(/^0x/i, "").toLowerCase().padStart(64, "0");
  return `0x70a08231${addr}`;
}

/**
 * Builds an unsigned EVM transaction (EIP-1559 or EIP-7702) from a call batch.
 * Single shared copy formerly duplicated in `local.ts` and `openfort.ts`.
 */
export async function buildEvmTx(input: {
  node?: ChainNode;
  account: AccountRef;
  network: Caip2;
  payload: Call[];
  nonce?: number;
  fees?: { gasLimit?: bigint; maxFeePerGas?: bigint; maxPriorityFeePerGas?: bigint };
  authorization?: Eip7702Authorization[];
}): Promise<UnsignedEvmTx> {
  if (input.payload.length === 0) {
    throw new Error("build requires at least one call");
  }
  const chainId = parseEip155ChainId(input.network);
  let effectiveAuth =
    input.authorization && input.authorization.length > 0 ? input.authorization : undefined;
  if (effectiveAuth && input.node) {
    try {
      const code = await evmJsonRpc(input.node, "eth_getCode", [input.account.address, "latest"]);
      if (
        typeof code === "string" &&
        code.toLowerCase() === eip7702DelegationCode(effectiveAuth[0]!.address).toLowerCase()
      ) {
        effectiveAuth = undefined;
      }
    } catch {
      // If eth_getCode is unsupported by a stub node, keep the authorization.
    }
  }
  const hasAuth = Boolean(effectiveAuth && effectiveAuth.length > 0);
  const isBatch =
    input.payload.length > 1 || Boolean(input.authorization && input.authorization.length > 0);
  const outerCall = isBatch
    ? buildAtomicSelfCall(input.account.address, input.payload)
    : input.payload[0]!;

  const defaultGas = isBatch
    ? 500_000n
    : outerCall.data && outerCall.data !== "0x"
      ? 150_000n
      : 21_000n;
  const gas = input.fees?.gasLimit ?? defaultGas;
  const maxFeePerGas = input.fees?.maxFeePerGas ?? 1_000_000_000n;
  const maxPriorityFeePerGas = input.fees?.maxPriorityFeePerGas ?? 1_000_000_000n;
  const nonce = input.nonce ?? 0;

  return {
    account: input.account,
    type: hasAuth ? "eip7702" : "eip1559",
    chainId,
    to: outerCall.to,
    data: outerCall.data ?? "0x",
    value: outerCall.value ?? 0n,
    nonce,
    gas,
    maxFeePerGas,
    maxPriorityFeePerGas,
    ...(hasAuth ? { authorizationList: effectiveAuth } : {}),
  };
}

/** Builds a native or ERC-20 transfer call batch (`Call[]`). */
export function buildEvmTransfer(input: {
  asset: ChainAsset;
  to: Hex;
  amount: bigint;
}): Call[] {
  if (input.asset.kind === "native") {
    return [{ to: input.to, data: "0x", value: input.amount }];
  }
  const tokenAddr = toHex(input.asset.address);
  return [
    {
      to: tokenAddr,
      data: encodeErc20Transfer(input.to, input.amount),
      value: 0n,
    },
  ];
}

/** Submits signed raw transaction bytes via `eth_sendRawTransaction` and returns the tx hash. */
export async function submitEvmRawTransaction(input: {
  node: ChainNode;
  signedBytes: string;
}): Promise<Hex> {
  const result = await evmJsonRpc(input.node, "eth_sendRawTransaction", [input.signedBytes]);
  if (typeof result !== "string" || !result.startsWith("0x")) {
    throw new Error("eth_sendRawTransaction returned invalid transaction hash");
  }
  return toHex(result);
}

/** Queries `eth_getTransactionReceipt` and returns `SendStatus` + receipt. */
export async function fetchEvmTxStatus(input: {
  node: ChainNode;
  handle: string;
}): Promise<ChainStatusResult> {
  const txHash = toHex(input.handle);
  if (!input.node.url) {
    return { status: { id: txHash, state: "pending", txHash }, receipt: null };
  }
  const raw = await evmJsonRpc(input.node, "eth_getTransactionReceipt", [txHash]);
  if (!isRecord(raw)) {
    return { status: { id: txHash, state: "pending", txHash }, receipt: null };
  }
  const statusStr = optString(raw.status);
  const ok = statusStr === "0x1";
  const gasUsedHex = optString(raw.gasUsed);
  const effectiveGasPriceHex = optString(raw.effectiveGasPrice);
  const gasPriceHex = optString(raw.gasPrice);
  const l1FeeHex = optString(raw.l1Fee);
  const blockNumberHex = optString(raw.blockNumber);
  const blockHashStr = optString(raw.blockHash);
  const txHashStr = optString(raw.transactionHash);

  const gasUsed = parseHexBigInt(gasUsedHex);
  const effectiveGasPrice = parseHexBigInt(effectiveGasPriceHex) ?? parseHexBigInt(gasPriceHex);
  const l1Fee = parseHexBigInt(l1FeeHex) ?? 0n;
  const blockNumber = parseHexBigInt(blockNumberHex);
  const resolvedHash = txHashStr ? toHex(txHashStr) : txHash;

  return {
    status: {
      id: txHash,
      state: ok ? "confirmed" : "reverted",
      txHash: resolvedHash,
      blockNumber,
      gasUsed,
      effectiveGasPrice,
      l1Fee,
    },
    receipt: {
      logs: Array.isArray(raw.logs) ? raw.logs : [],
      status: ok ? "0x1" : "0x0",
      blockHash: blockHashStr ?? "0x0",
      blockNumber: blockNumberHex ?? "0x0",
      gasUsed: gasUsedHex ?? "0x0",
      ...(effectiveGasPriceHex ?? gasPriceHex ? { effectiveGasPrice: effectiveGasPriceHex ?? gasPriceHex } : {}),
      ...(l1FeeHex ? { l1Fee: l1FeeHex } : {}),
      transactionHash: resolvedHash,
    },
  };
}

/**
 * Queries tx status; if unknown to the node and `signedBytes` are given, resends the same bytes.
 * Faithfully ported from `host-old/src/wallet/sign-handler.ts:452-473`.
 */
export async function fetchEvmTxStatusOrResend(input: {
  node: ChainNode;
  handle: string;
  signedBytes?: string;
}): Promise<ChainStatusResult> {
  const txHash = toHex(input.handle);
  const got = await fetchEvmTxStatus({ node: input.node, handle: txHash });
  if (got.receipt || !input.signedBytes) return got;
  const known = await evmJsonRpc(input.node, "eth_getTransactionByHash", [txHash]);
  if (known) return got;
  try {
    await evmJsonRpc(input.node, "eth_sendRawTransaction", [input.signedBytes]);
    return got;
  } catch (err) {
    if (!(err instanceof RpcNodeError)) throw err;
    if (/already known|known transaction/i.test(err.message)) return got;
    const again = await fetchEvmTxStatus({ node: input.node, handle: txHash });
    if (again.receipt) return again;
    return {
      status: {
        id: txHash,
        state: "failed",
        txHash,
        detail: `the node refused it: ${err.message}`,
      },
      receipt: null,
    };
  }
}

/**
 * Simulates a call batch via `eth_simulateV1` with optional EIP-7702 delegation state override.
 * Faithfully ported from `host-old/src/wallet/sign-handler.ts:480-653`.
 */
export async function simulateEvmBatch(input: {
  node: ChainNode;
  account: AccountRef;
  payload: Call[];
  guard?: { delegateContract?: Hex };
}): Promise<SimulationResult> {
  const accountLower = input.account.address.toLowerCase();
  const delegateContract = input.guard?.delegateContract;

  let stateOverrides: Record<string, { code?: string }> | undefined;
  if (delegateContract && input.account.accountType === "eip7702") {
    const expectedCode = eip7702DelegationCode(delegateContract);
    try {
      const code = await evmJsonRpc(input.node, "eth_getCode", [input.account.address, "latest"]);
      if (typeof code !== "string" || code.toLowerCase() !== expectedCode) {
        stateOverrides = { [input.account.address]: { code: expectedCode } };
      }
    } catch {
      stateOverrides = { [input.account.address]: { code: expectedCode } };
    }
  }

  const useAtomicSelfCall =
    input.payload.length > 1 ||
    Boolean(delegateContract && input.account.accountType === "eip7702");
  const simCalls: Call[] = useAtomicSelfCall
    ? [buildAtomicSelfCall(input.account.address, input.payload)]
    : input.payload;

  const blockStateCall = {
    calls: simCalls.map((c) => ({
      from: input.account.address,
      to: c.to,
      data: c.data ?? "0x",
      value: c.value ? `0x${c.value.toString(16)}` : "0x0",
    })),
    ...(stateOverrides ? { stateOverrides } : {}),
  };

  try {
    const rawBlocks = await evmJsonRpc(input.node, "eth_simulateV1", [
      { blockStateCalls: [blockStateCall], validation: false, traceTransfers: true },
      "latest",
    ]);
    if (!Array.isArray(rawBlocks) || rawBlocks.length === 0 || !isRecord(rawBlocks[0])) {
      return {
        ok: false,
        revertReason: "eth_simulateV1 returned no call results",
        outflows: {},
        inflows: {},
        approvals: [],
      };
    }
    const callResults = Array.isArray(rawBlocks[0].calls) ? rawBlocks[0].calls : [];
    if (callResults.length === 0) {
      return {
        ok: false,
        revertReason: "eth_simulateV1 returned no call results",
        outflows: {},
        inflows: {},
        approvals: [],
      };
    }

    const netByAsset = new Map<string, bigint>();
    const approvals: SimulationApprovalEvent[] = [];
    let sawNativeTrace = false;
    let totalGasUsed = 0n;

    for (let i = 0; i < callResults.length; i++) {
      const res = callResults[i];
      if (!isRecord(res)) continue;
      const callGas = parseHexBigInt(optString(res.gasUsed));
      if (callGas !== undefined && callGas > 0n) {
        totalGasUsed += callGas;
      }
      if (res.status === "0x0" || res.error) {
        const errMsg = isRecord(res.error) ? optString(res.error.message) : undefined;
        return {
          ok: false,
          revertReason: errMsg ?? `call ${i} reverted`,
          outflows: {},
          inflows: {},
          approvals,
        };
      }
      const logs = Array.isArray(res.logs) ? res.logs : [];
      for (const log of logs) {
        if (!isRecord(log)) continue;
        const logAddr = optString(log.address);
        const logData = optString(log.data) ?? "0x";
        const topics = Array.isArray(log.topics)
          ? log.topics.filter((t): t is string => typeof t === "string")
          : [];
        if (!logAddr || topics.length === 0) continue;
        const topic0 = topics[0]?.toLowerCase();

        if (topic0 === TRANSFER_TOPIC && topics.length >= 3) {
          const from = `0x${topics[1]!.slice(-40)}`.toLowerCase();
          const to = `0x${topics[2]!.slice(-40)}`.toLowerCase();
          const value = BigInt(logData && logData !== "0x" ? logData : "0x0");
          const rawAddr = logAddr.toLowerCase();
          const token = rawAddr === NATIVE_TRACE_ADDRESS ? NATIVE_TOKEN : rawAddr;
          if (from === accountLower && to !== accountLower) {
            if (token === NATIVE_TOKEN) sawNativeTrace = true;
            netByAsset.set(token, (netByAsset.get(token) ?? 0n) - value);
          } else if (to === accountLower && from !== accountLower) {
            if (token === NATIVE_TOKEN) sawNativeTrace = true;
            netByAsset.set(token, (netByAsset.get(token) ?? 0n) + value);
          }
        } else if (topic0 === APPROVAL_TOPIC && topics.length >= 3) {
          const owner = `0x${topics[1]!.slice(-40)}`.toLowerCase();
          const spender: Hex = `0x${topics[2]!.slice(-40)}`;
          const amount = BigInt(logData && logData !== "0x" ? logData : "0x0");
          if (owner === accountLower) {
            approvals.push({
              token: toHex(logAddr),
              spender,
              amount,
              kind: "Approval",
            });
          }
        } else if (topic0 === APPROVAL_FOR_ALL_TOPIC && topics.length >= 3) {
          const owner = `0x${topics[1]!.slice(-40)}`.toLowerCase();
          const spender: Hex = `0x${topics[2]!.slice(-40)}`;
          const approved = BigInt(logData && logData !== "0x" ? logData : "0x0") !== 0n;
          if (owner === accountLower && approved) {
            approvals.push({
              token: toHex(logAddr),
              spender,
              amount: MAX_UINT256,
              kind: "ApprovalForAll",
            });
          }
        } else if (topic0 === PERMIT2_APPROVAL_TOPIC && topics.length >= 4) {
          const owner = `0x${topics[1]!.slice(-40)}`.toLowerCase();
          const token: Hex = `0x${topics[2]!.slice(-40)}`;
          const spender: Hex = `0x${topics[3]!.slice(-40)}`;
          const rawData = logData.replace(/^0x/i, "");
          const amount = rawData.length >= 64 ? BigInt(`0x${rawData.slice(0, 64)}`) : 0n;
          if (owner === accountLower) {
            approvals.push({
              token,
              spender,
              amount,
              kind: "Permit2",
            });
          }
        }
      }
    }

    if (!sawNativeTrace) {
      let nativeSent = 0n;
      for (const c of input.payload) {
        if (c.value && c.value > 0n) nativeSent += c.value;
      }
      if (nativeSent > 0n) {
        netByAsset.set(NATIVE_TOKEN, (netByAsset.get(NATIVE_TOKEN) ?? 0n) - nativeSent);
      }
    }

    const outflows: Record<string, bigint> = {};
    const inflows: Record<string, bigint> = {};
    for (const [asset, delta] of netByAsset.entries()) {
      if (delta < 0n) outflows[asset] = -delta;
      else if (delta > 0n) inflows[asset] = delta;
    }

    return {
      ok: true,
      outflows,
      inflows,
      approvals,
      ...(totalGasUsed > 0n ? { gasUsed: totalGasUsed } : {}),
    };
  } catch (err) {
    return {
      ok: false,
      revertReason: err instanceof Error ? err.message : String(err),
      outflows: {},
      inflows: {},
    };
  }
}

/** Reads native balance (`eth_getBalance`) or ERC-20 `balanceOf(owner)` (`eth_call`). */
export async function evmBalanceOf(input: {
  node: ChainNode;
  asset: ChainAsset;
  owner: Hex;
}): Promise<bigint> {
  if (input.asset.kind === "native") {
    const hex = await evmJsonRpc(input.node, "eth_getBalance", [input.owner, "latest"]);
    if (typeof hex !== "string" || !hex.startsWith("0x")) return 0n;
    return BigInt(hex);
  }
  const tokenAddr = toHex(input.asset.address);
  const hex = await evmJsonRpc(input.node, "eth_call", [
    { to: tokenAddr, data: encodeErc20BalanceOf(input.owner) },
    "latest",
  ]);
  if (typeof hex !== "string" || !hex.startsWith("0x") || hex.length <= 2) return 0n;
  return BigInt(hex);
}

/**
 * Resolves token decimals: `explicitDecimals` if provided, `18` for native, or on-chain `decimals()`.
 * Faithfully ported from `host-old/src/wallet/transfers.ts:267-295`.
 */
export async function evmDecimalsOf(input: {
  node: ChainNode;
  asset: ChainAsset;
  explicitDecimals?: number;
}): Promise<number> {
  if (input.explicitDecimals !== undefined) return input.explicitDecimals;
  if (input.asset.kind === "native") return 18;
  const tokenAddress = toHex(input.asset.address);
  try {
    const hex = await evmJsonRpc(input.node, "eth_call", [
      { to: tokenAddress, data: ERC20_DECIMALS_SELECTOR },
      "latest",
    ]);
    if (typeof hex === "string" && hex.startsWith("0x") && hex.length > 2) {
      const dec = Number(BigInt(hex));
      if (Number.isInteger(dec) && dec >= 0 && dec <= 36) {
        return dec;
      }
    }
  } catch {
    // Fall through to explicit error below.
  }
  throw new Error(
    `could not read ERC-20 decimals() for ${tokenAddress}; pass decimals explicitly`,
  );
}

/**
 * Checks EVM node health (`eth_chainId` + `eth_simulateV1`), verifies chainId matches `network`,
 * and validates optional EIP-3085 fields (`nativeCurrency`, `explorerUrl`).
 */
export async function checkEvmNetwork(input: NetworkCheckInput): Promise<NetworkCheckResult> {
  let expectedChainId: number;
  try {
    expectedChainId = parseEip155ChainId(input.network);
  } catch (err) {
    return {
      ok: false,
      chainId: null,
      supportsSimulateV1: false,
      latencyMs: 0,
      detail: err instanceof Error ? err.message : String(err),
    };
  }

  if (input.nativeCurrency) {
    const { name, symbol, decimals } = input.nativeCurrency;
    if (!name.trim() || !symbol.trim() || !Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
      return {
        ok: false,
        chainId: null,
        supportsSimulateV1: false,
        latencyMs: 0,
        detail: `invalid nativeCurrency for ${input.network}`,
      };
    }
  }

  if (input.explorerUrl !== undefined) {
    try {
      const parsed = new URL(input.explorerUrl);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new Error("invalid protocol");
      }
    } catch {
      return {
        ok: false,
        chainId: null,
        supportsSimulateV1: false,
        latencyMs: 0,
        detail: `invalid explorerUrl "${input.explorerUrl}" for ${input.network}`,
      };
    }
  }

  const health = await checkChainNodeHealth(input.node.url, {
    fetch: input.node.fetch,
    timeoutMs: input.node.timeoutMs,
  });
  if (!health.ok) return health;
  if (health.chainId !== expectedChainId) {
    return {
      ok: false,
      chainId: health.chainId,
      supportsSimulateV1: health.supportsSimulateV1,
      latencyMs: health.latencyMs,
      detail: `chainId mismatch: node answered ${health.chainId}, expected ${expectedChainId} (${input.network})`,
    };
  }
  return health;
}

export async function evmNextNonce(input: {
  node: ChainNode;
  account: AccountRef;
}): Promise<number> {
  const nonceHex = await evmJsonRpc(
    input.node,
    "eth_getTransactionCount",
    [input.account.address, "pending"],
  );
  if (typeof nonceHex !== "string") {
    throw new Error(`eth_getTransactionCount returned non-string: ${String(nonceHex)}`);
  }
  return Number.parseInt(nonceHex, 16);
}

export async function evmEstimateFee(input: {
  node: ChainNode;
  tx?: { from: Hex; to: Hex; data?: Hex; value?: bigint };
  hasAuthorization?: boolean;
}): Promise<{ gasLimit?: bigint; maxFeePerGas: bigint; maxPriorityFeePerGas: bigint }> {
  const gasPriceHex = await evmJsonRpc(input.node, "eth_gasPrice", []);
  const gasPrice = typeof gasPriceHex === "string" ? BigInt(gasPriceHex) : 0n;
  let tip = 1_000_000_000n;
  try {
    const tipHex = await evmJsonRpc(input.node, "eth_maxPriorityFeePerGas", []);
    if (typeof tipHex === "string") {
      const parsed = BigInt(tipHex);
      if (parsed > 0n) tip = parsed;
    }
  } catch {
    if (gasPrice > 0n) tip = gasPrice;
  }
  const base = gasPrice > tip ? gasPrice : tip;
  const maxFeePerGas = base > 0n ? base * 2n : 2_000_000_000n;
  const maxPriorityFeePerGas = tip;

  let gasLimit: bigint | undefined;
  if (input.tx) {
    try {
      const estHex = await evmJsonRpc(input.node, "eth_estimateGas", [
        {
          from: input.tx.from,
          to: input.tx.to,
          data: input.tx.data ?? "0x",
          value: input.tx.value ? `0x${input.tx.value.toString(16)}` : "0x0",
        },
      ]);
      if (typeof estHex === "string") {
        const est = BigInt(estHex);
        const margin = input.hasAuthorization ? 60_000n : 20_000n;
        gasLimit = (est * 13n) / 10n + margin;
      }
    } catch {
      // Caller falls back to its default gas limit if estimateGas fails
    }
  }
  return { gasLimit, maxFeePerGas, maxPriorityFeePerGas };
}
