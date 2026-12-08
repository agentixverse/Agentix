import { randomUUID } from "node:crypto";
import { parseEip155ChainId, type Caip2 } from "../../provider";
import type { InvocationRegistry } from "../../wallet/invocations";

/**
 * EVM EIP-1193 / EIP-5792 JSON-RPC provider for sandbox `env.wallet`.
 * Ported from `host-old/src/sandbox/wallet-provider.ts` into `chain-types/evm/`.
 */

export type WalletRpcError = {
  code: number;
  message: string;
  data?: unknown;
};

export type WalletRpcResult =
  | { result: unknown }
  | { error: WalletRpcError };

export type WalletCall = {
  to?: string;
  data?: string;
  value?: string;
};

export type WalletBatchReceipt = {
  logs: unknown[];
  status: "0x1" | "0x0";
  blockHash: string;
  blockNumber: string;
  gasUsed: string;
  effectiveGasPrice?: string;
  l1Fee?: string;
  transactionHash: string;
};

export type WalletCallsStatus = {
  version: string;
  id: string;
  chainId: string;
  atomic: boolean;
  status: 100 | 200 | 400 | 500 | 600;
  receipts?: WalletBatchReceipt[];
};

export type WalletSignContext = {
  orbId: number;
  actionId: string;
  releaseHash: string;
  chainId: number;
  from: string;
};

export type WalletSignRequest =
  | { kind: "send_calls"; calls: WalletCall[]; chainId?: string; from?: string; atomicRequired?: boolean; capabilities?: Record<string, unknown>; requestId?: string }
  | { kind: "send_transaction"; call: WalletCall; from?: string }
  | { kind: "sign_typed_data"; address: string; typedData: Record<string, unknown> }
  | { kind: "personal_sign"; address: string; message: string };

export type WalletSignResult = {
  batchId?: string;
  txHash?: string;
  signature?: string;
  status?: WalletCallsStatus;
};

export type WalletScopeContext = {
  orb_id: number;
  release_hash: string;
  thread: string;
};

export type AddEthereumChainParams = {
  chainId: string;
  chainName: string;
  rpcUrls: string[];
  nativeCurrency: {
    name: string;
    symbol: string;
    decimals: number;
  };
  blockExplorerUrls?: string[];
};

export type EvmProviderDeps = {
  /** Returns whether this release_hash is trusted to access the orb's wallet. */
  isTrustedRelease: (scope: WalletScopeContext) => boolean;
  /** Returns the orb's EVM address on this network, and whether gas is sponsored or atomic batching is supported. */
  getAccount: (orbId: number) => { address: string; chainId?: number; sponsored?: boolean; atomicSupported?: boolean } | null;
  /** Active door-call invocation registry. */
  invocations: InvocationRegistry;
  /** Host RPC proxy for read methods and eth_estimateGas. */
  rpcCall: (chainId: number, method: string, params: unknown[]) => Promise<unknown>;
  /** Signing handler (delegates to packages/wallet sign pipeline). */
  signHandler: (ctx: WalletSignContext, request: WalletSignRequest) => Promise<WalletSignResult>;
  /** Optional custom EIP-5792 batch status reader. */
  getCallsStatus?: (orbId: number, batchId: string) => Promise<WalletCallsStatus | null>;
  /** Optional EIP-3085 network proposal handler (decision 66). */
  proposeNetwork?: (input: {
    orbId: number;
    network: Caip2;
    params: AddEthereumChainParams;
  }) => Promise<"approved" | "proposed">;
  /** Allowlist of EIP-712 primaryTypes for eth_signTypedData_v4 (empty refuses all). */
  allowedTypedDataTypes: ReadonlySet<string>;
};

export const REFUSED_METHODS = new Set([
  "eth_sign",
  "eth_signTransaction",
  "eth_decrypt",
  // Refused because the CAIP-27 `scope` on each request already names the network.
  "wallet_switchEthereumChain",
]);

export const SIGNING_METHODS = new Set([
  "wallet_sendCalls",
  "eth_sendTransaction",
  "eth_signTypedData_v4",
  "personal_sign",
]);

export const READ_METHODS = new Set([
  "eth_call",
  "eth_getBalance",
  "eth_blockNumber",
  "eth_getTransactionReceipt",
  "eth_getLogs",
  "eth_gasPrice",
  "eth_maxPriorityFeePerGas",
  "eth_feeHistory",
  "eth_getCode",
  "eth_getStorageAt",
  "eth_getTransactionCount",
  "eth_getBlockByNumber",
  "eth_getBlockByHash",
  "eth_getTransactionByHash",
  "eth_getBlockTransactionCountByHash",
  "eth_getBlockTransactionCountByNumber",
  "eth_getUncleCountByBlockHash",
  "eth_getUncleCountByBlockNumber",
  "eth_getTransactionByBlockHashAndIndex",
  "eth_getTransactionByBlockNumberAndIndex",
  "eth_getUncleByBlockHashAndIndex",
  "eth_getUncleByBlockNumberAndIndex",
  "eth_syncing",
  "eth_protocolVersion",
  "eth_coinbase",
  "eth_mining",
  "eth_hashrate",
  "eth_blobBaseFee",
  "eth_getProof",
  "eth_createAccessList",
  "eth_simulateV1",
  "eth_subscribe",
]);

/** ERC-20 approve(address,uint256) and ERC-721/1155 setApprovalForAll(address,bool) selectors. */
const APPROVE_SELECTORS = new Set(["0x095ea7b3", "0xa22cb465"]);
const STANDALONE_APPROVE_MESSAGE = "send it with its swap in one wallet_sendCalls";
const SPONSORED_BALANCE_OVERRIDE = "0x3635c9adc5dea00000"; // 1000 ETH/HSK

export function isApprovalCalldata(data: unknown): boolean {
  if (typeof data !== "string") return false;
  const selector = data.slice(0, 10).toLowerCase();
  return APPROVE_SELECTORS.has(selector);
}

export function isStandaloneApprove(calls: WalletCall[]): boolean {
  return calls.length === 1 && isApprovalCalldata(calls[0]?.data);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function optStr(v: unknown): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function parseAddEthereumChainParams(
  raw: unknown,
): { ok: true; network: Caip2; params: AddEthereumChainParams } | { ok: false; message: string } {
  if (!isRecord(raw)) {
    return { ok: false, message: "wallet_addEthereumChain requires a parameter object" };
  }
  const chainIdRaw = optStr(raw.chainId)?.trim();
  if (!chainIdRaw) {
    return { ok: false, message: "wallet_addEthereumChain requires chainId" };
  }
  const chainIdNum = /^0x[0-9a-fA-F]+$/.test(chainIdRaw)
    ? Number.parseInt(chainIdRaw, 16)
    : /^\d+$/.test(chainIdRaw)
      ? Number.parseInt(chainIdRaw, 10)
      : Number.NaN;
  if (!Number.isSafeInteger(chainIdNum) || chainIdNum <= 0) {
    return { ok: false, message: `wallet_addEthereumChain invalid chainId: ${chainIdRaw}` };
  }

  const chainName = optStr(raw.chainName)?.trim();
  if (!chainName) {
    return { ok: false, message: "wallet_addEthereumChain requires chainName" };
  }

  if (!Array.isArray(raw.rpcUrls) || raw.rpcUrls.length === 0) {
    return { ok: false, message: "wallet_addEthereumChain requires non-empty rpcUrls" };
  }
  const rpcUrls: string[] = [];
  for (const item of raw.rpcUrls) {
    if (typeof item !== "string") {
      return { ok: false, message: "wallet_addEthereumChain rpcUrls must be https URLs" };
    }
    try {
      const parsed = new URL(item);
      if (parsed.protocol !== "https:") {
        return { ok: false, message: `wallet_addEthereumChain rpcUrl must use https: ${item}` };
      }
      rpcUrls.push(item);
    } catch {
      return { ok: false, message: `wallet_addEthereumChain invalid rpcUrl: ${item}` };
    }
  }

  if (!isRecord(raw.nativeCurrency)) {
    return { ok: false, message: "wallet_addEthereumChain requires nativeCurrency" };
  }
  const ncName = optStr(raw.nativeCurrency.name)?.trim();
  const ncSymbol = optStr(raw.nativeCurrency.symbol)?.trim();
  const ncDecimals = raw.nativeCurrency.decimals;
  if (
    !ncName ||
    !ncSymbol ||
    typeof ncDecimals !== "number" ||
    !Number.isInteger(ncDecimals) ||
    ncDecimals < 0 ||
    ncDecimals > 36
  ) {
    return { ok: false, message: "wallet_addEthereumChain requires valid nativeCurrency (name, symbol, integer decimals)" };
  }

  let blockExplorerUrls: string[] | undefined;
  if (raw.blockExplorerUrls !== undefined) {
    if (!Array.isArray(raw.blockExplorerUrls)) {
      return { ok: false, message: "wallet_addEthereumChain blockExplorerUrls must be an array" };
    }
    blockExplorerUrls = [];
    for (const item of raw.blockExplorerUrls) {
      if (typeof item !== "string") {
        return { ok: false, message: "wallet_addEthereumChain blockExplorerUrls must be URLs" };
      }
      try {
        const parsed = new URL(item);
        if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
          return { ok: false, message: `wallet_addEthereumChain invalid explorer URL: ${item}` };
        }
        blockExplorerUrls.push(item);
      } catch {
        return { ok: false, message: `wallet_addEthereumChain invalid explorer URL: ${item}` };
      }
    }
  }

  return {
    ok: true,
    network: `eip155:${chainIdNum}`,
    params: {
      chainId: `0x${chainIdNum.toString(16)}`,
      chainName,
      rpcUrls,
      nativeCurrency: { name: ncName, symbol: ncSymbol, decimals: ncDecimals },
      ...(blockExplorerUrls ? { blockExplorerUrls } : {}),
    },
  };
}

function parseWalletCall(v: unknown): WalletCall | null {
  if (!isRecord(v)) return null;
  return {
    to: optStr(v.to),
    data: optStr(v.data),
    value: optStr(v.value),
  };
}

function parseTypedData(raw: unknown): Record<string, unknown> | null {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!isRecord(obj)) return null;
  if (typeof obj.primaryType !== "string" || !obj.primaryType) return null;
  if (!isRecord(obj.types)) return null;
  if (!isRecord(obj.domain)) return null;
  if (!isRecord(obj.message)) return null;
  if (!Array.isArray(obj.types[obj.primaryType])) return null;
  return obj;
}

export type EvmWalletProvider = {
  handle(
    scope: WalletScopeContext,
    body: { method: string; params?: unknown },
    invocationId: string | null,
  ): Promise<WalletRpcResult>;
};

export function createEvmProvider(input: {
  network: Caip2;
  deps: EvmProviderDeps;
}): EvmWalletProvider {
  const { deps } = input;
  const networkChainId = parseEip155ChainId(input.network);
  const chainHex = `0x${networkChainId.toString(16)}`;
  const batchStatuses = new Map<string, WalletCallsStatus>();
  const batchTxHashes = new Map<string, string>();

  return {
    async handle(scope, body, invocationId): Promise<WalletRpcResult> {
      const { method } = body;
      const params = Array.isArray(body.params) ? body.params : body.params !== undefined ? [body.params] : [];

      if (typeof method !== "string" || !method) {
        return { error: { code: -32600, message: "Invalid JSON-RPC request: missing method" } };
      }

      // 1. Untrusted release check (applies to every method).
      if (!deps.isTrustedRelease(scope)) {
        return { error: { code: 4100, message: "Release is not trusted for this orb's wallet" } };
      }

      // 2. Explicitly refused methods (4200).
      if (REFUSED_METHODS.has(method)) {
        return { error: { code: 4200, message: `Method ${method} is not supported` } };
      }

      const account = deps.getAccount(scope.orb_id);
      if (!account) {
        return { error: { code: 4100, message: `No wallet account configured for orb ${scope.orb_id}` } };
      }

      // 3. Identity & capability methods (allowed outside a door call for trusted releases).
      // eth_chainId always answers this provider's network chain id.
      if (method === "eth_chainId") {
        return { result: chainHex };
      }
      if (method === "eth_accounts" || method === "eth_requestAccounts") {
        return { result: [account.address] };
      }
      if (method === "wallet_getCapabilities") {
        return {
          result: {
            [chainHex]: {
              atomic: { status: account.atomicSupported === false ? "unsupported" : "supported" },
            },
          },
        };
      }

      // 3b. EIP-3085 network proposal (decision 66).
      if (method === "wallet_addEthereumChain") {
        const parsed = parseAddEthereumChainParams(params[0]);
        if (!parsed.ok) {
          return { error: { code: -32602, message: parsed.message } };
        }
        if (!deps.proposeNetwork) {
          return { error: { code: 4200, message: "Method wallet_addEthereumChain is not supported" } };
        }
        const outcome = await deps.proposeNetwork({
          orbId: scope.orb_id,
          network: parsed.network,
          params: parsed.params,
        });
        if (outcome === "approved") {
          return { result: null };
        }
        return {
          error: {
            code: 4001,
            message: `network ${parsed.network} proposed; waiting for the owner's approval`,
          },
        };
      }

      // 4. EIP-5792 batch status (allowed outside a door call for the orb's own batches).
      if (method === "wallet_getCallsStatus") {
        const batchId = typeof params[0] === "string" ? params[0] : "";
        if (!batchId) {
          return { error: { code: -32602, message: "wallet_getCallsStatus requires a batch id" } };
        }
        if (deps.getCallsStatus) {
          const status = await deps.getCallsStatus(scope.orb_id, batchId);
          if (status) return { result: status };
        }
        const batchKey = `${scope.orb_id}:${batchId}`;
        const cached = batchStatuses.get(batchKey);
        if (!cached) {
          return { error: { code: 5730, message: `Unknown batch id: ${batchId}` } };
        }
        if (cached.status === 100) {
          const txHash = batchTxHashes.get(batchKey);
          if (txHash) {
            try {
              const rawReceipt = await deps.rpcCall(
                networkChainId,
                "eth_getTransactionReceipt",
                [txHash],
              );
              if (isRecord(rawReceipt)) {
                const blockHash = optStr(rawReceipt.blockHash);
                const transactionHash = optStr(rawReceipt.transactionHash);
                if (blockHash && transactionHash) {
                  const ok = rawReceipt.status === "0x1";
                  const effectiveGasPrice = optStr(rawReceipt.effectiveGasPrice);
                  const l1Fee = optStr(rawReceipt.l1Fee);
                  const resolved: WalletCallsStatus = {
                    ...cached,
                    status: ok ? 200 : 500,
                    receipts: [
                      {
                        logs: Array.isArray(rawReceipt.logs) ? rawReceipt.logs : [],
                        status: ok ? "0x1" : "0x0",
                        blockHash,
                        blockNumber: optStr(rawReceipt.blockNumber) ?? "0x0",
                        gasUsed: optStr(rawReceipt.gasUsed) ?? "0x0",
                        ...(effectiveGasPrice ? { effectiveGasPrice } : {}),
                        ...(l1Fee ? { l1Fee } : {}),
                        transactionHash,
                      },
                    ],
                  };
                  batchStatuses.set(batchKey, resolved);
                  return { result: resolved };
                }
              }
            } catch {
              // Receipt not yet available or transient RPC error: remain 100 (pending).
            }
          }
        }
        return { result: cached };
      }

      // 5. Gas estimation (adds balance stateOverride when gas-sponsored).
      if (method === "eth_estimateGas") {
        const rpcParams = [...params];
        if (account.sponsored) {
          const tx = rpcParams[0] ?? {};
          const block = rpcParams[1] ?? "latest";
          const existingOverride = isRecord(rpcParams[2]) ? rpcParams[2] : {};
          const existingAddrOverride = existingOverride[account.address];
          const mergedOverride = {
            ...existingOverride,
            [account.address]: {
              ...(isRecord(existingAddrOverride) ? existingAddrOverride : {}),
              balance: SPONSORED_BALANCE_OVERRIDE,
            },
          };
          rpcParams[0] = tx;
          rpcParams[1] = block;
          rpcParams[2] = mergedOverride;
        }
        try {
          const result = await deps.rpcCall(networkChainId, method, rpcParams);
          return { result };
        } catch (err) {
          return { error: { code: -32000, message: err instanceof Error ? err.message : String(err) } };
        }
      }

      // 6. All eth_* read methods (allowed outside a door call for trusted releases).
      if (READ_METHODS.has(method)) {
        try {
          const result = await deps.rpcCall(networkChainId, method, params);
          return { result };
        } catch (err) {
          return { error: { code: -32000, message: err instanceof Error ? err.message : String(err) } };
        }
      }

      // 7. Signing & sending methods (require an active door call invocation).
      if (SIGNING_METHODS.has(method)) {
        if (!invocationId) {
          return { error: { code: 4100, message: "Signing is only allowed inside an active door call" } };
        }
        const entry = deps.invocations.get(scope.orb_id, invocationId);
        if (!entry || entry.release_hash !== scope.release_hash) {
          return { error: { code: 4100, message: "Signing invocation is missing, expired, or does not match release" } };
        }

        const ctx: WalletSignContext = {
          orbId: scope.orb_id,
          actionId: entry.action_id,
          releaseHash: scope.release_hash,
          chainId: networkChainId,
          from: account.address,
        };

        if (method === "wallet_sendCalls") {
          const req = isRecord(params[0]) ? params[0] : null;
          let requestId: string | undefined;
          if (req?.id !== undefined) {
            if (typeof req.id !== "string" || req.id.length === 0 || req.id.length > 256) {
              return { error: { code: -32602, message: "wallet_sendCalls id must be a non-empty string (<= 256 chars)" } };
            }
            requestId = req.id;
          }
          const rawCalls = Array.isArray(req?.calls) ? req.calls : [];
          const calls = rawCalls.map(parseWalletCall).filter((c): c is WalletCall => c !== null);
          if (calls.length === 0) {
            return { error: { code: -32602, message: "wallet_sendCalls requires a non-empty calls array" } };
          }
          if (isStandaloneApprove(calls)) {
            return { error: { code: 4100, message: STANDALONE_APPROVE_MESSAGE } };
          }
          try {
            const signed = await deps.signHandler(ctx, {
              kind: "send_calls",
              calls,
              chainId: optStr(req?.chainId),
              from: optStr(req?.from) ?? account.address,
              ...(req?.atomicRequired === true ? { atomicRequired: true } : {}),
              capabilities: isRecord(req?.capabilities) ? req.capabilities : undefined,
              ...(requestId ? { requestId } : {}),
            });
            const batchId = requestId ?? signed.batchId ?? `0x${randomUUID().replaceAll("-", "")}`;
            const batchKey = `${scope.orb_id}:${batchId}`;
            const status: WalletCallsStatus = signed.status
              ? { ...signed.status, id: batchId }
              : {
                  version: "2.0.0",
                  id: batchId,
                  chainId: chainHex,
                  atomic: true,
                  status: 100,
                  receipts: [],
                };
            batchStatuses.set(batchKey, status);
            if (signed.txHash) {
              batchTxHashes.set(batchKey, signed.txHash);
            }
            return { result: { id: batchId } };
          } catch (err) {
            return { error: { code: 4100, message: err instanceof Error ? err.message : String(err) } };
          }
        }

        if (method === "eth_sendTransaction") {
          const call = parseWalletCall(params[0]);
          if (!call) {
            return { error: { code: -32602, message: "eth_sendTransaction requires a transaction object" } };
          }
          if (isStandaloneApprove([call])) {
            return { error: { code: 4100, message: STANDALONE_APPROVE_MESSAGE } };
          }
          try {
            const signed = await deps.signHandler(ctx, {
              kind: "send_transaction",
              call,
              from: account.address,
            });
            if (!signed.txHash) {
              return { error: { code: -32000, message: "Signing handler did not return a transaction hash" } };
            }
            return { result: signed.txHash };
          } catch (err) {
            return { error: { code: 4100, message: err instanceof Error ? err.message : String(err) } };
          }
        }

        if (method === "eth_signTypedData_v4") {
          const address = typeof params[0] === "string" ? params[0] : account.address;
          const typedData = parseTypedData(params[1]);
          if (!typedData) {
            return { error: { code: 4100, message: "Refused: eth_signTypedData_v4 requires decoded EIP-712 typed data" } };
          }
          if (!deps.allowedTypedDataTypes.has(String(typedData.primaryType))) {
            return { error: { code: 4100, message: `Refused: unknown typed data primaryType ${String(typedData.primaryType)}` } };
          }
          try {
            const signed = await deps.signHandler(ctx, {
              kind: "sign_typed_data",
              address,
              typedData,
            });
            return { result: signed.signature };
          } catch (err) {
            return { error: { code: 4100, message: err instanceof Error ? err.message : String(err) } };
          }
        }

        if (method === "personal_sign") {
          const message = typeof params[0] === "string" ? params[0] : "";
          const address = typeof params[1] === "string" ? params[1] : account.address;
          try {
            const signed = await deps.signHandler(ctx, {
              kind: "personal_sign",
              address,
              message,
            });
            return { result: signed.signature };
          } catch (err) {
            return { error: { code: 4100, message: err instanceof Error ? err.message : String(err) } };
          }
        }
      }

      return { error: { code: 4200, message: `Unsupported method: ${method}` } };
    },
  };
}
