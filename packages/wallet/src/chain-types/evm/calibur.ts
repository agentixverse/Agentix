/**
 * ERC-7821 / Uniswap Calibur v1.1.0 atomic batch execution helpers (`packages/wallet/src/calibur.ts`).
 *
 * Mode `0x0100000000000000000000000000000000000000000000000000000000000000` (`BATCHED_CALL`)
 * enforces `revertOnFailure = true`: any reverting inner call (including AgentixCheck's
 * `assertAllowanceZero` or `assertMinDelta`) reverts the entire batch atomically.
 *
 * Verified against Uniswap/calibur v1.1.0 in `context/reports/12.3-r5-calibur-openfort-abi.md`.
 */
import { encodeAbiParameters, encodeFunctionData } from "viem";
import type { Call, Hex } from "../../provider";

export const ERC7821_BATCHED_CALL_MODE: Hex =
  "0x0100000000000000000000000000000000000000000000000000000000000000";

export const CALIBUR_CANONICAL_ADDRESS: Hex =
  "0x000000005c84F8Fd50b21CAC312528A64437030e";

export const ERC7821_ABI = [
  {
    type: "function",
    name: "execute",
    stateMutability: "payable",
    inputs: [
      { name: "mode", type: "bytes32" },
      { name: "executionData", type: "bytes" },
    ],
    outputs: [],
  },
  {
    type: "function",
    name: "supportsExecutionMode",
    stateMutability: "view",
    inputs: [{ name: "mode", type: "bytes32" }],
    outputs: [{ name: "result", type: "bool" }],
  },
] as const;

const CALL_ARRAY_PARAMS = [
  {
    type: "tuple[]",
    components: [
      { name: "to", type: "address" },
      { name: "value", type: "uint256" },
      { name: "data", type: "bytes" },
    ],
  },
] as const;

/**
 * Encodes an array of inner calls into a single ERC-7821 / Calibur `execute(BATCHED_CALL, abi.encode(Call[]))`
 * calldata payload where ANY reverting call rolls back the entire batch.
 */
export function encodeErc7821Batch(calls: readonly Call[]): Hex {
  const executionData = encodeAbiParameters(CALL_ARRAY_PARAMS, [
    calls.map((c) => ({
      to: c.to,
      value: c.value ?? 0n,
      data: c.data ?? "0x",
    })),
  ]);
  return encodeFunctionData({
    abi: ERC7821_ABI,
    functionName: "execute",
    args: [ERC7821_BATCHED_CALL_MODE, executionData],
  });
}

/**
 * Wraps a call list into a single self-call `{ to: accountAddress, data: execute(...), value: 0n }`
 * for EIP-7702 delegated accounts (both simulation and on-chain execution).
 */
export function buildAtomicSelfCall(accountAddress: Hex, calls: readonly Call[]): Call {
  return {
    to: accountAddress,
    data: encodeErc7821Batch(calls),
    value: 0n,
  };
}

/**
 * Formats the EIP-7702 delegation indicator bytecode (`0xef0100 || delegateAddress`).
 */
export function eip7702DelegationCode(delegateAddress: Hex): Hex {
  return `0xef0100${delegateAddress.replace(/^0x/i, "").toLowerCase()}` as const;
}
