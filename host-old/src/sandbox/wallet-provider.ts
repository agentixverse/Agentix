import { randomUUID } from "node:crypto";

/**
 * Sandbox `env.wallet` EIP-1193 / EIP-5792 JSON-RPC provider and active invocation registry.
 * Build plan 12.3e; spec: docs/reference/threads/bindings/wallet.mdx; treasury.md H2, H3, H12.
 */

export type InvocationEntry = {
  action_id: string;
  release_hash: string;
  expires_at: number;
};

export type InvocationRegistry = {
  register(orbId: number, actionId: string, releaseHash: string, ttlMs?: number): string;
  get(orbId: number, invocationId: string, now?: number): InvocationEntry | null;
  delete(orbId: number, invocationId: string): void;
  size(): number;
};

const DEFAULT_INVOCATION_TTL_MS = 60_000;

export function createInvocationRegistry(): InvocationRegistry {
  const entries = new Map<string, InvocationEntry>();
  const key = (orbId: number, invocationId: string) => `${orbId}:${invocationId}`;

  return {
    register(orbId, actionId, releaseHash, ttlMs = DEFAULT_INVOCATION_TTL_MS) {
      const id = randomUUID();
      entries.set(key(orbId, id), {
        action_id: actionId,
        release_hash: releaseHash,
        expires_at: Date.now() + ttlMs,
      });
      return id;
    },
    get(orbId, invocationId, now = Date.now()) {
      const k = key(orbId, invocationId);
      const entry = entries.get(k);
      if (!entry) return null;
      if (now > entry.expires_at) {
        entries.delete(k);
        return null;
      }
      return entry;
    },
    delete(orbId, invocationId) {
      entries.delete(key(orbId, invocationId));
    },
    size() {
      return entries.size;
    },
  };
}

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
  | { kind: "send_calls"; calls: WalletCall[]; chainId?: string; from?: string; capabilities?: Record<string, unknown> }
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

export type WalletProviderDeps = {
  /** Returns whether this release_hash is trusted to access the orb's wallet. */
  isTrustedRelease: (scope: WalletScopeContext) => boolean;
  /** Returns the orb's EVM address, chainId, and whether gas is sponsored. */
  getAccount: (orbId: number) => { address: string; chainId: number; sponsored?: boolean } | null;
  /** Active door-call invocation registry. */
  invocations: InvocationRegistry;
  /** Host RPC proxy for read methods and eth_estimateGas. */
  rpcCall: (chainId: number, method: string, params: unknown[]) => Promise<unknown>;
  /** Signing handler (delegates to packages/wallet sign pipeline). */
  signHandler: (ctx: WalletSignContext, request: WalletSignRequest) => Promise<WalletSignResult>;
  /** Optional custom EIP-5792 batch status reader. */
  getCallsStatus?: (orbId: number, batchId: string) => Promise<WalletCallsStatus | null>;
  /** Allowlist of EIP-712 primaryTypes for eth_signTypedData_v4 (empty refuses all). */
  allowedTypedDataTypes: ReadonlySet<string>;
};

export const REFUSED_METHODS = new Set([
  "eth_sign",
  "eth_signTransaction",
  "eth_decrypt",
  "wallet_addEthereumChain",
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

function parseTypedData(raw: unknown): Record<string, unknown> | null {
  let obj: unknown = raw;
  if (typeof raw === "string") {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const rec = obj as Record<string, unknown>;
  if (typeof rec.primaryType !== "string" || !rec.primaryType) return null;
  if (!rec.types || typeof rec.types !== "object" || Array.isArray(rec.types)) return null;
  if (!rec.domain || typeof rec.domain !== "object" || Array.isArray(rec.domain)) return null;
  if (!rec.message || typeof rec.message !== "object" || Array.isArray(rec.message)) return null;
  const types = rec.types as Record<string, unknown>;
  if (!Array.isArray(types[rec.primaryType])) return null;
  return rec;
}

export type WalletProvider = {
  handle(
    scope: WalletScopeContext,
    body: { method: string; params?: unknown },
    invocationId: string | null,
  ): Promise<WalletRpcResult>;
};

export function createWalletProvider(deps: WalletProviderDeps): WalletProvider {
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

      const chainHex = `0x${account.chainId.toString(16)}`;

      // 3. Identity & capability methods (allowed outside a door call for trusted releases).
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
              atomic: { status: "supported" },
            },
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
              const rawReceipt = (await deps.rpcCall(
                account.chainId,
                "eth_getTransactionReceipt",
                [txHash],
              )) as {
                logs?: unknown[];
                status?: string;
                blockHash?: string;
                blockNumber?: string;
                gasUsed?: string;
                effectiveGasPrice?: string;
                l1Fee?: string;
                transactionHash?: string;
              } | null;
              if (rawReceipt && rawReceipt.blockHash && rawReceipt.transactionHash) {
                const ok = rawReceipt.status === "0x1";
                const resolved: WalletCallsStatus = {
                  ...cached,
                  status: ok ? 200 : 500,
                  receipts: [
                    {
                      logs: Array.isArray(rawReceipt.logs) ? rawReceipt.logs : [],
                      status: ok ? "0x1" : "0x0",
                      blockHash: rawReceipt.blockHash,
                      blockNumber: rawReceipt.blockNumber ?? "0x0",
                      gasUsed: rawReceipt.gasUsed ?? "0x0",
                      ...(rawReceipt.effectiveGasPrice ? { effectiveGasPrice: rawReceipt.effectiveGasPrice } : {}),
                      ...(rawReceipt.l1Fee ? { l1Fee: rawReceipt.l1Fee } : {}),
                      transactionHash: rawReceipt.transactionHash,
                    },
                  ],
                };
                batchStatuses.set(batchKey, resolved);
                return { result: resolved };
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
          const existingOverride = (rpcParams[2] && typeof rpcParams[2] === "object" ? rpcParams[2] : {}) as Record<string, unknown>;
          const mergedOverride = {
            ...existingOverride,
            [account.address]: {
              ...(typeof existingOverride[account.address] === "object" && existingOverride[account.address] !== null
                ? (existingOverride[account.address] as Record<string, unknown>)
                : {}),
              balance: SPONSORED_BALANCE_OVERRIDE,
            },
          };
          rpcParams[0] = tx;
          rpcParams[1] = block;
          rpcParams[2] = mergedOverride;
        }
        try {
          const result = await deps.rpcCall(account.chainId, method, rpcParams);
          return { result };
        } catch (err) {
          return { error: { code: -32000, message: err instanceof Error ? err.message : String(err) } };
        }
      }

      // 6. All eth_* read methods (allowed outside a door call for trusted releases).
      if (READ_METHODS.has(method)) {
        try {
          const result = await deps.rpcCall(account.chainId, method, params);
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
          chainId: account.chainId,
          from: account.address,
        };

        if (method === "wallet_sendCalls") {
          const req = (params[0] && typeof params[0] === "object" ? params[0] : null) as {
            calls?: WalletCall[];
            chainId?: string;
            from?: string;
            capabilities?: Record<string, unknown>;
          } | null;
          const calls = Array.isArray(req?.calls) ? req.calls : [];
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
              chainId: req?.chainId,
              from: req?.from ?? account.address,
              capabilities: req?.capabilities,
            });
            const batchId = signed.batchId ?? `0x${randomUUID().replaceAll("-", "")}`;
            const batchKey = `${scope.orb_id}:${batchId}`;
            const status: WalletCallsStatus = signed.status ?? {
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
          const call = (params[0] && typeof params[0] === "object" ? params[0] : null) as WalletCall | null;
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
