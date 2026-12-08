import { getAddress } from "viem";
import type { Caip2, Call, Hex, UnsignedEvmTx } from "../../provider";
import {
  buildEvmTransfer,
  buildEvmTx,
  checkEvmNetwork,
  evmBalanceOf,
  evmDecimalsOf,
  evmEstimateFee,
  evmNextNonce,
  fetchEvmTxStatus,
  fetchEvmTxStatusOrResend,
  simulateEvmBatch,
  submitEvmRawTransaction,
} from "./node";
import {
  WalletSignRefused,
  type ChainAsset,
  type ChainType,
  type CheckResult,
  type SimulationResult,
} from "../types";

import { createEvmProvider, type EvmProviderDeps, type EvmWalletProvider } from "./provider";

export * from "./calibur";
export * from "./network";
export * from "./node";
export * from "./provider";

const ERC20_APPROVE_SELECTOR = "0x095ea7b3";
const EVM_ADDR_RE = /^0x[0-9a-fA-F]{40}$/;
const EVM_NETWORK_RE = /^eip155:\d+$/;
const ZERO_ADDR = "0x0000000000000000000000000000000000000000";

export interface DecodedApprove {
  token: Hex;
  spender: Hex;
  amount: bigint;
}

function normalizeAddr(addr: string): string {
  return addr.toLowerCase();
}

export function encodeErc20Approve(spender: Hex, amount: bigint): Hex {
  const addr = spender.replace(/^0x/i, "").toLowerCase().padStart(64, "0");
  const amt = amount.toString(16).padStart(64, "0");
  return `0x095ea7b3${addr}${amt}` as Hex;
}

export function decodeErc20Approve(call: Call): DecodedApprove | null {
  if (!call.data || call.data.length !== 138) return null;
  if (call.data.slice(0, 10).toLowerCase() !== ERC20_APPROVE_SELECTOR) return null;
  const spenderHex = `0x${call.data.slice(10 + 24, 10 + 64)}` as Hex;
  const amountHex = `0x${call.data.slice(10 + 64, 10 + 128)}`;
  return {
    token: call.to,
    spender: spenderHex,
    amount: BigInt(amountHex),
  };
}

export function parseEvmAddress(raw: string): Hex {
  const trimmed = raw.trim();
  if (!EVM_ADDR_RE.test(trimmed)) {
    throw new Error(`Invalid EVM address: "${raw}"`);
  }
  return getAddress(trimmed);
}

export function formatEvmAddress(addr: string): Hex {
  return parseEvmAddress(addr);
}

/**
 * Parses house-spelled EVM asset names:
 * - `native:eip155:<chainId>` (prefix matched case-insensitively)
 * - `erc20:eip155:<chainId>:<0x40hex>` (prefix matched case-insensitively; zero address resolves to native)
 * Returns null if the name is not an `eip155` asset.
 */
export function evmAssetOf(name: string): ChainAsset | null {
  const trimmed = name.trim();
  const nativeMatch = trimmed.match(/^native:eip155:(\d+)$/i);
  if (nativeMatch) {
    const network: Caip2 = `eip155:${nativeMatch[1]!}`;
    return { network, kind: "native" };
  }
  const erc20Match = trimmed.match(/^erc20:eip155:(\d+):(0x[0-9a-fA-F]{40})$/i);
  if (erc20Match) {
    const network: Caip2 = `eip155:${erc20Match[1]!}`;
    const rawAddr = erc20Match[2]!;
    if (rawAddr.toLowerCase() === ZERO_ADDR) {
      return { network, kind: "native" };
    }
    return { network, kind: "token", address: getAddress(rawAddr) };
  }
  return null;
}

/** Inverse of `evmAssetOf` in the house spelling (`native:<caip2>` or `erc20:<caip2>:<checksummed>`). */
export function evmAssetName(asset: ChainAsset): string {
  if (!EVM_NETWORK_RE.test(asset.network)) {
    throw new Error(`Invalid EVM network: "${asset.network}"`);
  }
  if (asset.kind === "native") {
    return `native:${asset.network}`;
  }
  const checksummed = parseEvmAddress(asset.address);
  if (checksummed.toLowerCase() === ZERO_ADDR) {
    return `native:${asset.network}`;
  }
  return `erc20:${asset.network}:${checksummed}`;
}

export const evm: ChainType<
  Call[],
  SimulationResult,
  DecodedApprove[],
  UnsignedEvmTx,
  EvmProviderDeps,
  EvmWalletProvider
> = {
  namespace: "eip155",
  parseAddress: parseEvmAddress,
  formatAddress: formatEvmAddress,
  assetOf: evmAssetOf,
  assetName: evmAssetName,

  check({ payload, limits, allowedContracts }): CheckResult<Call[], DecodedApprove[]> {
    const allowedSet = new Set(allowedContracts.map(normalizeAddr));
    const inAssetNorm = limits?.inAsset ? normalizeAddr(limits.inAsset) : null;
    const approvals: DecodedApprove[] = [];

    for (const call of payload) {
      const targetNorm = normalizeAddr(call.to);
      const decoded = decodeErc20Approve(call);

      if (!allowedSet.has(targetNorm)) {
        // Decision 74: allow an exact 68-byte ERC-20 approve on limits.inAsset (non-native)
        // when value === 0n, spender is in sign.contracts, amount <= limits.maxIn, and batch has >= 2 calls.
        if (!decoded) {
          throw new WalletSignRefused(
            "contract_not_allowed",
            `call target ${call.to} is outside sign.contracts`,
          );
        }
        if ((call.value ?? 0n) !== 0n) {
          throw new WalletSignRefused(
            "value_on_approve",
            `approve call on ${call.to} must not carry native value`,
          );
        }
        if (!limits || !inAssetNorm || targetNorm !== inAssetNorm || inAssetNorm === ZERO_ADDR) {
          throw new WalletSignRefused(
            "contract_not_allowed",
            `call target ${call.to} is outside sign.contracts`,
          );
        }
        if (!allowedSet.has(normalizeAddr(decoded.spender))) {
          throw new WalletSignRefused(
            "spender_not_allowed",
            `approval spender ${decoded.spender} is outside sign.contracts`,
          );
        }
        if (decoded.amount > limits.maxIn) {
          throw new WalletSignRefused(
            "approval_exceeds_max_in",
            `approval amount ${decoded.amount} exceeds max_in ${limits.maxIn}`,
          );
        }
        if (payload.length < 2) {
          throw new WalletSignRefused(
            "standalone_approve",
            "send it with its swap in one wallet_sendCalls",
          );
        }
        approvals.push(decoded);
        continue;
      }

      if (decoded) {
        if (!allowedSet.has(normalizeAddr(decoded.spender))) {
          throw new WalletSignRefused(
            "spender_not_allowed",
            `approval spender ${decoded.spender} is outside sign.contracts`,
          );
        }
        approvals.push(decoded);
      }
    }

    if (approvals.length > 0) {
      if (payload.length < 2) {
        throw new WalletSignRefused(
          "standalone_approve",
          "send it with its swap in one wallet_sendCalls",
        );
      }
      if (limits) {
        for (const app of approvals) {
          if (app.amount > limits.maxIn) {
            throw new WalletSignRefused(
              "approval_exceeds_max_in",
              `approval amount ${app.amount} exceeds max_in ${limits.maxIn}`,
            );
          }
        }
      }
    }

    return { payload, meta: approvals };
  },

  /**
   * Decision 84: EVM no longer injects on-chain balance-assertion guards or post-swap
   * approval resets. Installed, hash-pinned threads own approval sizing, router calls,
   * recipient, price bounds, expiry, and residual allowance cleanup.
   */
  guard({ payload }): Call[] {
    return payload;
  },

  /** Decision 84: verify confirms simulation succeeded without swap-only outflow/inflow locking. */
  verify({ sim }): void {
    if (!sim.ok) {
      throw new WalletSignRefused(
        "simulation_failed",
        `simulation reverted: ${sim.revertReason ?? "unknown"}`,
      );
    }
  },

  build(input) {
    return buildEvmTx(input);
  },

  buildTransfer({ asset, to, amount }) {
    return buildEvmTransfer({ asset, to: parseEvmAddress(to), amount });
  },

  simulate({ node, account, payload, guard }) {
    return simulateEvmBatch({ node, account, payload, guard });
  },

  submit({ node, signedBytes }) {
    return submitEvmRawTransaction({ node, signedBytes });
  },

  status({ node, handle }) {
    return fetchEvmTxStatus({ node, handle });
  },

  resend({ node, handle, signedBytes }) {
    return fetchEvmTxStatusOrResend({ node, handle, signedBytes });
  },

  balanceOf({ node, asset, owner }) {
    return evmBalanceOf({ node, asset, owner: parseEvmAddress(owner) });
  },

  decimalsOf({ node, asset, explicitDecimals }) {
    return evmDecimalsOf({ node, asset, explicitDecimals });
  },

  nextNonce({ node, account }) {
    return evmNextNonce({ node, account });
  },

  estimateFee({ node }) {
    return evmEstimateFee({ node });
  },

  checkNetwork(input) {
    return checkEvmNetwork(input);
  },

  provider(input: { network: Caip2; deps: EvmProviderDeps }): EvmWalletProvider {
    return createEvmProvider(input);
  },
};
