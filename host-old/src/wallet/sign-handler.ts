/**
 * Host Signing Handler & SQLite-backed PipelineStore (`host-old/src/wallet/sign-handler.ts`).
 *
 * Bridges `env.wallet` (`createWalletProvider`) in the sandbox to `createSigningPipeline` in
 * `@agentix/wallet`:
 * - Persists send intents & budget reservations in SQLite (`wallet_sends`) so crash/restart recovery works.
 * - Reads action state, stored swap limits (`actions.limits`), orb `wallet_accounts`, chain `check_contract`
 *   & `delegate_contract`, trusted release `sign.contracts`, and kill level directly from the host DB.
 * - Runs simulation as ONE `eth_simulateV1` call on the chain list's node (with EIP-7702 delegation
 *   stateOverride when the account is not yet delegated).
 * - Exposes `recoverPendingSends()` for boot recovery in `composition/host.ts`.
 */
import type { Database, SQLQueryBindings } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { sqlList } from "@agentix/kernel";
import {
  NATIVE_TOKEN,
  SerialNonceQueue,
  settleSend,
  settledStateOf,
  WalletSignRefused,
  buildAtomicSelfCall,
  createSigningPipeline,
  eip7702DelegationCode,
  type AccountRef,
  type ActionContext,
  type Caip2,
  type Call,
  type EngineSession,
  type Family,
  type Hex,
  type KillLevel,
  type PipelineStore,
  type SendStatus,
  type SimulationApprovalEvent,
  type SimulationResult,
  type WalletSendIntent,
  type WalletSignedJournalEntry,
} from "@agentix/wallet";
import type {
  InvocationRegistry,
  WalletBatchReceipt,
  WalletCallsStatus,
  WalletProviderDeps,
  WalletSignContext,
  WalletSignRequest,
  WalletSignResult,
} from "../sandbox/wallet-provider";
import { createWalletProvider } from "../sandbox/wallet-provider";
import { postGasBurned } from "../trading/books";
import { resolveChainAsset } from "./transfers";
import {
  RELEASE_TRUSTED,
  WALLET_SEND_INACTIVE,
  WALLET_SEND_PENDING,
  WALLET_SEND_SETTLED,
} from "../lifecycle/machines";
import { readActionLimits, resolveOrbChain as resolveOrbChainRaw } from "../trading/chain-limits";
import { standingKills } from "../trading/kills";
import { getAction, isEntry } from "../trading/positions";

/** Shared per-(account, chain) serial nonce queue used by both swaps and host transfers. */
export const sharedAccountNonceQueue = new SerialNonceQueue();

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

function toHex(s: string): Hex {
  return `0x${s.replace(/^0x/i, "")}`;
}

function toOptHex(s: string | null | undefined): Hex | undefined {
  return s ? toHex(s) : undefined;
}

function toCaip2(s: string): Caip2 {
  if (s.startsWith("solana:")) return `solana:${s.slice(7)}`;
  return `eip155:${s.replace(/^eip155:/, "")}`;
}

function toFamily(s: string): Family {
  return s === "solana" ? "solana" : "eip155";
}

function toAccountType(s: string): AccountRef["accountType"] {
  if (s === "smart-4337" || s === "eip7702") return s;
  return "eoa";
}

function toHandleKind(s: string | null): "tx" | "userOp" | undefined {
  if (s === "tx" || s === "userOp") return s;
  return undefined;
}

function toIntentState(s: string): WalletSendIntent["state"] {
  if (
    s === "reserved" ||
    s === "signing" ||
    s === "submitted" ||
    s === "confirmed" ||
    s === "reverted" ||
    s === "failed"
  ) {
    return s;
  }
  return "failed";
}

type WalletSendRow = {
  id: string;
  action_id: string;
  seq: number;
  address_id: string;
  chain: string;
  intent_hash: string;
  budget_asset: string | null;
  budget_amount: string | null;
  handle_kind: string | null;
  handle_id: string | null;
  signed_bytes: string | null;
  tx_hash: string | null;
  state: string;
  fee_wei: string | null;
  l1_fee_wei: string | null;
  sponsor: string | null;
};

function rowToIntent(r: WalletSendRow): WalletSendIntent {
  return {
    id: r.id,
    actionId: r.action_id,
    seq: r.seq,
    accountId: r.address_id,
    chain: toCaip2(r.chain),
    intentHash: r.intent_hash,
    budgetAsset: toOptHex(r.budget_asset),
    budgetAmount: r.budget_amount !== null ? BigInt(r.budget_amount) : undefined,
    handleKind: toHandleKind(r.handle_kind),
    handleId: r.handle_id ?? undefined,
    signedBytes: toOptHex(r.signed_bytes),
    txHash: toOptHex(r.tx_hash),
    state: toIntentState(r.state),
    feeWei: r.fee_wei !== null ? BigInt(r.fee_wei) : undefined,
    l1FeeWei: r.l1_fee_wei !== null ? BigInt(r.l1_fee_wei) : undefined,
    sponsor: r.sponsor ?? undefined,
  };
}

const inactiveStateSet = new Set<string>(WALLET_SEND_INACTIVE);

/**
 * SQLite-backed `PipelineStore` persisted in `wallet_sends` (survives host restarts).
 */
export function createSqlitePipelineStore(
  getDb: () => Database | null,
  onJournal?: (entry: WalletSignedJournalEntry) => void,
): PipelineStore {
  const requireDb = (): Database => {
    const d = getDb();
    if (!d) throw new Error("database is not open");
    return d;
  };

  // One UPDATE for both: `guard` narrows it (settleIntent's compare-and-set). Returns the rows changed.
  function writeIntent(id: string, patch: Partial<WalletSendIntent>, guard: string): number {
    const d = requireDb();
    const sets: string[] = ["updated_at = ?"];
    const params: (string | number | null)[] = [Date.now()];
    if (patch.state !== undefined) {
      sets.push("state = ?");
      params.push(patch.state);
    }
    if (patch.handleKind !== undefined) {
      sets.push("handle_kind = ?");
      params.push(patch.handleKind);
    }
    if (patch.handleId !== undefined) {
      sets.push("handle_id = ?");
      params.push(patch.handleId);
    }
    if (patch.signedBytes !== undefined) {
      sets.push("signed_bytes = ?");
      params.push(patch.signedBytes);
    }
    if (patch.txHash !== undefined) {
      sets.push("tx_hash = ?");
      params.push(patch.txHash);
    }
    if (patch.feeWei !== undefined) {
      sets.push("fee_wei = ?");
      params.push(patch.feeWei.toString());
    }
    if (patch.l1FeeWei !== undefined) {
      sets.push("l1_fee_wei = ?");
      params.push(patch.l1FeeWei.toString());
    }
    if (patch.sponsor !== undefined) {
      sets.push("sponsor = ?");
      params.push(patch.sponsor);
    }
    params.push(id);
    return d.query(`UPDATE wallet_sends SET ${sets.join(", ")} WHERE id = ?${guard}`).run(...params).changes;
  }

  return {
    reserveAndPersistIntent(input) {
      const d = requireDb();
      return d.transaction(() => {
        const existing = d
          .query<WalletSendRow, [string]>("SELECT * FROM wallet_sends WHERE intent_hash = ?")
          .get(input.intentHash);
        if (existing && !inactiveStateSet.has(existing.state)) {
          return { intent: rowToIntent(existing), created: false };
        }

        if (input.budgetAmount !== undefined && input.maxActionBudget !== undefined) {
          const asset = input.budgetAsset ?? NATIVE_TOKEN;
          const rows = d
            .query<{ budget_amount: string }, [string, string]>(
              `SELECT budget_amount FROM wallet_sends
               WHERE action_id = ? AND budget_asset = ? AND state NOT IN ${sqlList(WALLET_SEND_INACTIVE)} AND budget_amount IS NOT NULL`,
            )
            .all(input.actionId, asset);
          const used = rows.reduce((sum, r) => sum + BigInt(r.budget_amount), 0n);
          if (used + input.budgetAmount > input.maxActionBudget) {
            throw new WalletSignRefused(
              "budget_exceeded",
              `action ${input.actionId} budget exceeded (${used + input.budgetAmount} > ${input.maxActionBudget})`,
            );
          }
        }

        // Preserve failed intent records (they may have paid gas) by marking them superseded
        // and suffixing their intent_hash so the retry can insert a fresh row.
        if (existing && existing.state === "failed") {
          d.query(
            "UPDATE wallet_sends SET state = 'superseded', intent_hash = ?, updated_at = ? WHERE id = ?",
          ).run(`${existing.intent_hash}:failed:${existing.id}`, Date.now(), existing.id);
        }

        const seqRow = d
          .query<{ max_seq: number }, [string]>(
            "SELECT COALESCE(MAX(seq), 0) AS max_seq FROM wallet_sends WHERE action_id = ?",
          )
          .get(input.actionId);
        const seq = (seqRow?.max_seq ?? 0) + 1;
        const id = `ws_${randomUUID()}`;
        const now = Date.now();

        d.query(
          `INSERT INTO wallet_sends (
             id, action_id, seq, address_id, chain, intent_hash,
             budget_asset, budget_amount, state, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?, ?)`,
        ).run(
          id,
          input.actionId,
          seq,
          input.accountId,
          input.chain,
          input.intentHash,
          input.budgetAsset ?? NATIVE_TOKEN,
          input.budgetAmount !== undefined ? input.budgetAmount.toString() : null,
          now,
          now,
        );

        const inserted = d
          .query<WalletSendRow, [string]>("SELECT * FROM wallet_sends WHERE id = ?")
          .get(id)!;
        return { intent: rowToIntent(inserted), created: true };
      })();
    },

    updateIntent(id, patch) {
      writeIntent(id, patch, "");
    },

    settleIntent(id, patch) {
      return writeIntent(id, patch, ` AND state NOT IN ${sqlList(WALLET_SEND_SETTLED)}`) > 0;
    },

    advanceSigningIntent(id, patch) {
      return writeIntent(id, patch, " AND state = 'signing'") > 0;
    },

    releaseBudget(id) {
      const d = requireDb();
      d.query(
        "UPDATE wallet_sends SET budget_amount = NULL, state = 'failed', updated_at = ? WHERE id = ?",
      ).run(Date.now(), id);
    },

    getPendingIntents() {
      const d = requireDb();
      const rows = d
        .query<WalletSendRow, []>(
          `SELECT * FROM wallet_sends WHERE state IN ${sqlList(WALLET_SEND_PENDING)} ORDER BY created_at`,
        )
        .all();
      return rows.map(rowToIntent);
    },

    journalSigned(entry) {
      onJournal?.(entry);
    },
  };
}

const RpcEnvelope = z.object({
  result: z.unknown().optional(),
  error: z.object({ message: z.string().optional() }).optional(),
});

/** The node answered and refused (a JSON-RPC error), as opposed to not being reached at all. */
export class RpcNodeError extends Error {}

async function jsonRpc(
  rpcUrl: string,
  method: string,
  params: unknown[],
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<unknown> {
  const res = await fetchImpl(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (!res.ok) {
    throw new Error(`RPC ${method} failed with HTTP ${res.status}`);
  }
  const parsed = RpcEnvelope.parse(await res.json());
  if (parsed.error) {
    throw new RpcNodeError(`RPC ${method} error: ${parsed.error.message ?? "unknown"}`);
  }
  return parsed.result;
}

const SimulateV1Result = z.array(
  z.object({
    calls: z
      .array(
        z.object({
          status: z.string().optional(),
          error: z.object({ message: z.string().optional() }).optional(),
          logs: z
            .array(
              z.object({
                address: z.string(),
                topics: z.array(z.string()),
                data: z.string(),
              }),
            )
            .optional(),
        }),
      )
      .optional(),
  }),
);

const TxReceiptSchema = z.object({
  status: z.string().optional(),
  blockHash: z.string().optional(),
  blockNumber: z.string().optional(),
  gasUsed: z.string().optional(),
  effectiveGasPrice: z.string().optional(),
  gasPrice: z.string().optional(),
  l1Fee: z.string().optional(),
  transactionHash: z.string().optional(),
  logs: z.array(z.unknown()).optional(),
});

function parseHexBigInt(val: string | undefined): bigint | undefined {
  if (!val || val === "0x") return undefined;
  try {
    return BigInt(val);
  } catch {
    return undefined;
  }
}


async function fetchTxReceipt(
  rpcUrl: string,
  txHash: Hex,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<z.infer<typeof TxReceiptSchema> | null> {
  if (!rpcUrl) return null;
  const raw = await jsonRpc(rpcUrl, "eth_getTransactionReceipt", [txHash], fetchImpl);
  if (!raw || typeof raw !== "object") return null;
  const parsed = TxReceiptSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

export async function fetchTxStatus(
  rpcUrl: string,
  txHash: Hex,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ status: SendStatus; receipt: WalletBatchReceipt | null }> {
  const rec = await fetchTxReceipt(rpcUrl, txHash, fetchImpl);
  if (!rec) {
    return {
      status: { id: txHash, state: "pending", txHash },
      receipt: null,
    };
  }
  const ok = rec.status === "0x1";
  const gasUsed = parseHexBigInt(rec.gasUsed);
  const effectiveGasPrice = parseHexBigInt(rec.effectiveGasPrice) ?? parseHexBigInt(rec.gasPrice);
  const l1Fee = parseHexBigInt(rec.l1Fee) ?? 0n;
  const blockNumber = parseHexBigInt(rec.blockNumber);
  const resolvedHash = rec.transactionHash ? toHex(rec.transactionHash) : txHash;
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
      logs: Array.isArray(rec.logs) ? rec.logs : [],
      status: ok ? "0x1" : "0x0",
      blockHash: rec.blockHash ?? "0x0",
      blockNumber: rec.blockNumber ?? "0x0",
      gasUsed: rec.gasUsed ?? "0x0",
      ...(rec.effectiveGasPrice ? { effectiveGasPrice: rec.effectiveGasPrice } : {}),
      ...(rec.l1Fee ? { l1Fee: rec.l1Fee } : {}),
      transactionHash: resolvedHash,
    },
  };
}

/**
 * A host-broadcast tx's status, made to move. With a receipt it settles. Known to the node, it is in flight.
 * Unknown to the node (the send failed, or the node dropped it) and given its signed bytes, it is sent again:
 * the same bytes, so it can only ever land once. If the node refuses those bytes (its nonce is spent, the
 * funds are short), the tx can never land and it comes back `failed`. Not reaching the node throws, so the
 * send stays in flight for the next check.
 */
export async function fetchTxStatusOrResend(
  rpcUrl: string,
  txHash: Hex,
  signedBytes: Hex | undefined,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ status: SendStatus; receipt: WalletBatchReceipt | null }> {
  const got = await fetchTxStatus(rpcUrl, txHash, fetchImpl);
  if (got.receipt || !signedBytes) return got;
  const known = await jsonRpc(rpcUrl, "eth_getTransactionByHash", [txHash], fetchImpl);
  if (known) return got;
  try {
    await jsonRpc(rpcUrl, "eth_sendRawTransaction", [signedBytes], fetchImpl);
    return got;
  } catch (err) {
    if (!(err instanceof RpcNodeError)) throw err;
    if (/already known|known transaction/i.test(err.message)) return got;
    // Mined between the two reads, so its nonce looks spent: the receipt says which.
    const again = await fetchTxStatus(rpcUrl, txHash, fetchImpl);
    if (again.receipt) return again;
    return { status: { id: txHash, state: "failed", txHash, detail: `the node refused it: ${err.message}` }, receipt: null };
  }
}

/**
 * Simulates a call batch as ONE atomic ERC-7821 self-call via `eth_simulateV1` on the chain list's
 * node, applying an EIP-7702 delegation `stateOverrides` when `delegateContract` is set and the
 * account is not yet delegated.
 */
export async function simulateBatchWithEthSimulateV1(input: {
  rpcUrl: string;
  account: AccountRef;
  calls: Call[];
  delegateContract?: Hex;
  fetchImpl?: typeof fetch;
}): Promise<SimulationResult> {
  const fetchImpl = input.fetchImpl ?? globalThis.fetch;
  const accountLower = input.account.address.toLowerCase();

  let stateOverrides: Record<string, { code?: string }> | undefined;
  if (input.delegateContract && input.account.accountType === "eip7702") {
    const expectedCode = eip7702DelegationCode(input.delegateContract);
    try {
      const code = await jsonRpc(
        input.rpcUrl,
        "eth_getCode",
        [input.account.address, "latest"],
        fetchImpl,
      );
      if (typeof code !== "string" || code.toLowerCase() !== expectedCode) {
        stateOverrides = {
          [input.account.address]: {
            code: expectedCode,
          },
        };
      }
    } catch {
      stateOverrides = {
        [input.account.address]: {
          code: expectedCode,
        },
      };
    }
  }

  // Wrap multi-call / EIP-7702 batches into ONE atomic ERC-7821 self-call so EIP-1153 transient
  // storage (AgentixCheck snapshot -> assertMinDelta) persists across the entire batch!
  const useAtomicSelfCall =
    input.calls.length > 1 ||
    Boolean(input.delegateContract && input.account.accountType === "eip7702");
  const simCalls: Call[] = useAtomicSelfCall
    ? [buildAtomicSelfCall(input.account.address, input.calls)]
    : input.calls;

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
    const rawBlocks = await jsonRpc(
      input.rpcUrl,
      "eth_simulateV1",
      [{ blockStateCalls: [blockStateCall], validation: false, traceTransfers: true }, "latest"],
      fetchImpl,
    );
    const blocks = SimulateV1Result.parse(rawBlocks);
    const callResults = blocks[0]?.calls ?? [];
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

    for (let i = 0; i < callResults.length; i++) {
      const res = callResults[i]!;
      if (res.status === "0x0" || res.error) {
        return {
          ok: false,
          revertReason: res.error?.message ?? `call ${i} reverted`,
          outflows: {},
          inflows: {},
          approvals,
        };
      }
      for (const log of res.logs ?? []) {
        const topic0 = log.topics[0]?.toLowerCase();
        if (topic0 === TRANSFER_TOPIC && log.topics.length >= 3) {
          const from = `0x${log.topics[1]!.slice(-40)}`.toLowerCase();
          const to = `0x${log.topics[2]!.slice(-40)}`.toLowerCase();
          const value = BigInt(log.data && log.data !== "0x" ? log.data : "0x0");
          const rawAddr = log.address.toLowerCase();
          const token = rawAddr === NATIVE_TRACE_ADDRESS ? NATIVE_TOKEN : rawAddr;
          if (from === accountLower && to !== accountLower) {
            if (token === NATIVE_TOKEN) sawNativeTrace = true;
            netByAsset.set(token, (netByAsset.get(token) ?? 0n) - value);
          } else if (to === accountLower && from !== accountLower) {
            if (token === NATIVE_TOKEN) sawNativeTrace = true;
            netByAsset.set(token, (netByAsset.get(token) ?? 0n) + value);
          }
        } else if (topic0 === APPROVAL_TOPIC && log.topics.length >= 3) {
          const owner = `0x${log.topics[1]!.slice(-40)}`.toLowerCase();
          const spender: Hex = `0x${log.topics[2]!.slice(-40)}`;
          const amount = BigInt(log.data && log.data !== "0x" ? log.data : "0x0");
          if (owner === accountLower) {
            approvals.push({
              token: toHex(log.address),
              spender,
              amount,
              kind: "Approval",
            });
          }
        } else if (topic0 === APPROVAL_FOR_ALL_TOPIC && log.topics.length >= 3) {
          const owner = `0x${log.topics[1]!.slice(-40)}`.toLowerCase();
          const spender: Hex = `0x${log.topics[2]!.slice(-40)}`;
          const approved = BigInt(log.data && log.data !== "0x" ? log.data : "0x0") !== 0n;
          if (owner === accountLower && approved) {
            approvals.push({
              token: toHex(log.address),
              spender,
              amount: MAX_UINT256,
              kind: "ApprovalForAll",
            });
          }
        } else if (topic0 === PERMIT2_APPROVAL_TOPIC && log.topics.length >= 4) {
          const owner = `0x${log.topics[1]!.slice(-40)}`.toLowerCase();
          const token: Hex = `0x${log.topics[2]!.slice(-40)}`;
          const spender: Hex = `0x${log.topics[3]!.slice(-40)}`;
          const rawData = log.data.replace(/^0x/i, "");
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

    // Fallback for nodes/mocks that don't emit 0xeeee...eeee Transfer logs for native value sends.
    if (!sawNativeTrace) {
      let nativeSent = 0n;
      for (const c of input.calls) {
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

    return { ok: true, outflows, inflows, approvals };
  } catch (err) {
    return {
      ok: false,
      revertReason: err instanceof Error ? err.message : String(err),
      outflows: {},
      inflows: {},
    };
  }
}

const ManifestSignMeta = z.object({
  capabilities: z
    .object({
      sign: z
        .object({
          chains: z.array(z.string()).optional(),
          contracts: z.array(z.string()).optional(),
        })
        .optional(),
    })
    .optional(),
});

/**
 * Resolves an orb's primary CAIP-2 chain from its attached network thread manifest (`capabilities.sign.chains[0]`).
 * Falls back to HSK Mainnet (`eip155:177`) rather than lexicographically sorting `chains` (which picked testnet `eip155:133`).
 */
export function resolveOrbChain(db: Database, orbId: number): Caip2 {
  return toCaip2(resolveOrbChainRaw(db, orbId));
}

function readTrustedContractsForRelease(db: Database, releaseHash: string, chain: Caip2): Hex[] {
  const row = db
    .query<{ manifest: string }, [string]>(
      "SELECT manifest FROM thread_registry WHERE hash = ? LIMIT 1",
    )
    .get(releaseHash);
  if (!row) return [];
  try {
    const parsed = ManifestSignMeta.safeParse(JSON.parse(row.manifest));
    const contracts = parsed.success ? parsed.data.capabilities?.sign?.contracts ?? [] : [];
    const prefix = `${chain.toLowerCase()}:`;
    const out: Hex[] = [];
    for (const c of contracts) {
      if (c.toLowerCase().startsWith(prefix)) {
        const addr = c.slice(prefix.length);
        if (/^0x[0-9a-fA-F]{40}$/.test(addr)) out.push(toHex(addr));
      }
    }
    return out;
  } catch {
    return [];
  }
}

const TypedDataSchema = z.object({
  domain: z.record(z.string(), z.unknown()).default({}),
  types: z.record(z.string(), z.array(z.object({ name: z.string(), type: z.string() }))).default({}),
  primaryType: z.string().default(""),
  message: z.record(z.string(), z.unknown()).default({}),
});

export interface HostSignHandlerDeps {
  db: () => Database | null;
  getEngineForConnection: (engineConnectionId: string) => Promise<EngineSession>;
  invocations: InvocationRegistry;
  fetchImpl?: typeof fetch;
  /** Optional override for simulation (defaults to `simulateBatchWithEthSimulateV1`). */
  simulate?: (input: {
    rpcUrl: string;
    account: AccountRef;
    chain: Caip2;
    calls: Call[];
    delegateContract?: Hex;
  }) => Promise<SimulationResult>;
  onJournal?: (entry: WalletSignedJournalEntry) => void;
}

export function createHostSignHandler(deps: HostSignHandlerDeps) {
  const store = createSqlitePipelineStore(deps.db, deps.onJournal);

  const requireDb = (): Database => {
    const d = deps.db();
    if (!d) throw new Error("database is not open");
    return d;
  };

  function getChainInfo(db: Database, chain: Caip2) {
    const row = db
      .query<
        { nodes: string; check_contract: string | null; delegate_contract: string | null },
        [string]
      >("SELECT nodes, check_contract, delegate_contract FROM chains WHERE caip2 = ?")
      .get(chain);
    if (!row) return null;
    const nodes = z.array(z.string()).parse(JSON.parse(row.nodes));
    return {
      rpcUrl: nodes[0] ?? "",
      checkContract: toOptHex(row.check_contract),
      delegateContract: toOptHex(row.delegate_contract),
    };
  }

  function getKillLevelForOrb(db: Database, orbId: number): KillLevel {
    const orb = db
      .query<{ sector_id: number }, [number]>("SELECT sector_id FROM orbs WHERE id = ?")
      .get(orbId);
    if (!orb) return "freeze";
    const kills = standingKills(db, orb.sector_id);
    if (kills.some((k) => k.level === "freeze")) return "freeze";
    if (kills.some((k) => k.level === "reduce")) return "reduce";
    return "none";
  }

  async function signHandler(
    ctx: WalletSignContext,
    request: WalletSignRequest,
  ): Promise<WalletSignResult> {
    const db = requireDb();
    const reqChainId =
      request.kind === "send_calls" && request.chainId
        ? Number.parseInt(request.chainId, 16)
        : ctx.chainId;
    const chain: Caip2 = `eip155:${Number.isFinite(reqChainId) ? reqChainId : ctx.chainId}`;

    const chainType = chain.split(":")[0] ?? "eip155";
    const waRow = db
      .query<
        {
          id: string;
          engine_connection_id: string;
          chain_type: string;
          engine_ref: string;
          address: string;
          account_type: string;
        },
        [number, string]
      >(
        "SELECT id, engine_connection_id, chain_type, engine_ref, address, account_type FROM orb_addresses WHERE orb_id = ? AND chain_type = ? AND released_at IS NULL",
      )
      .get(ctx.orbId, chainType);
    if (!waRow) {
      throw new WalletSignRefused("no_wallet_account", `orb ${ctx.orbId} has no bound ${chainType} address`);
    }

    const account: AccountRef = {
      engineRef: waRow.engine_ref,
      address: toHex(waRow.address),
      family: toFamily(waRow.chain_type),
      accountType: toAccountType(waRow.account_type),
    };
    const engine = await deps.getEngineForConnection(waRow.engine_connection_id);

    if (request.kind === "personal_sign") {
      if (!engine.signMessage) {
        throw new WalletSignRefused("unsupported", "engine does not support personal_sign");
      }
      const signature = await engine.signMessage({ account, message: request.message });
      return { signature };
    }

    if (request.kind === "sign_typed_data") {
      if (!engine.signTypedData) {
        throw new WalletSignRefused("unsupported", "engine does not support signTypedData");
      }
      const td = TypedDataSchema.parse(request.typedData);
      const signature = await engine.signTypedData({
        account,
        domain: td.domain,
        types: td.types,
        primaryType: td.primaryType,
        message: td.message,
      });
      return { signature };
    }

    const rawCalls = request.kind === "send_calls" ? request.calls : [request.call];
    const calls: Call[] = rawCalls.map((c) => ({
      to: c.to ? toHex(c.to) : NATIVE_TOKEN,
      data: c.data ? toHex(c.data) : "0x",
      value: c.value ? BigInt(c.value) : 0n,
    }));

    const chainInfo = getChainInfo(db, chain);
    const rpcUrl = chainInfo?.rpcUrl ?? "";
    const allowedContracts = readTrustedContractsForRelease(db, ctx.releaseHash, chain);

    const pipeline = createSigningPipeline({
      getAction(actionId): ActionContext | null {
        const row = db
          .query<
            { id: string; state: string; orb_id: number; kind: string; sector_mode: string },
            [string]
          >(
            `SELECT a.id, a.state, a.orb_id, a.kind, s.mode AS sector_mode
             FROM actions a
             JOIN orbs o ON o.id = a.orb_id
             JOIN sectors s ON s.id = o.sector_id
             WHERE a.id = ?`,
          )
          .get(actionId);
        if (!row) return null;
        const storedLimits = readActionLimits(db, actionId);
        let riskReducing = row.kind === "close" || row.kind === "stop" || row.kind === "cancel";
        if (!riskReducing && row.kind === "trade") {
          try {
            const actionObj = getAction(db, actionId);
            if (actionObj && actionObj.trade !== null && !isEntry(actionObj)) {
              riskReducing = true;
            }
          } catch {
            // Keep riskReducing = false if trade JSON is unparseable.
          }
        }
        return {
          actionId: row.id,
          state: row.state,
          orbId: row.orb_id,
          sectorMode: row.sector_mode === "live" ? "live" : "paper",
          releaseHash: ctx.releaseHash,
          trustedReleaseHash: ctx.releaseHash,
          inDoorInvocation: true,
          riskReducing,
          limits: storedLimits
            ? {
                inAsset: toHex(storedLimits.in_asset),
                outAsset: toHex(storedLimits.out_asset),
                maxIn: BigInt(storedLimits.max_in),
                minOut: BigInt(storedLimits.min_out),
                expiry: storedLimits.expiry * 1000,
                riskReducing,
              }
            : undefined,
        };
      },
      getKillLevel: (orbId) => getKillLevelForOrb(db, orbId),
      engine,
      store,
      nonceQueue: sharedAccountNonceQueue,
      simulate: async ({ account: simAcc, chain: simChain, calls: simCalls, delegateContract }) => {
        if (deps.simulate) {
          return deps.simulate({
            rpcUrl,
            account: simAcc,
            chain: simChain,
            calls: simCalls,
            delegateContract,
          });
        }
        return simulateBatchWithEthSimulateV1({
          rpcUrl,
          account: simAcc,
          calls: simCalls,
          delegateContract,
          fetchImpl: deps.fetchImpl,
        });
      },
      getNextNonce: async (acc) => {
        if (!rpcUrl) return 0;
        const hex = await jsonRpc(
          rpcUrl,
          "eth_getTransactionCount",
          [acc.address, "pending"],
          deps.fetchImpl,
        );
        return typeof hex === "string" ? Number.parseInt(hex, 16) : 0;
      },
      isDelegated: async (acc, _simChain, delegateContract) => {
        if (!rpcUrl) return false;
        try {
          const code = await jsonRpc(rpcUrl, "eth_getCode", [acc.address, "latest"], deps.fetchImpl);
          return typeof code === "string" && code.toLowerCase() === eip7702DelegationCode(delegateContract);
        } catch {
          return false;
        }
      },
      getGasParams: async ({ account: gasAcc, calls: gasCalls, delegateContract, authorizationList }) => {
        if (!rpcUrl) return {};
        let gasPrice = 1_000_000_000n;
        let maxPriorityFeePerGas = 1_000_000_000n;
        try {
          const gp = await jsonRpc(rpcUrl, "eth_gasPrice", [], deps.fetchImpl);
          const parsed = typeof gp === "string" ? parseHexBigInt(gp) : undefined;
          if (parsed && parsed > 0n) gasPrice = parsed;
        } catch {
          // keep default
        }
        try {
          const tip = await jsonRpc(rpcUrl, "eth_maxPriorityFeePerGas", [], deps.fetchImpl);
          const parsed = typeof tip === "string" ? parseHexBigInt(tip) : undefined;
          if (parsed && parsed > 0n) maxPriorityFeePerGas = parsed;
        } catch {
          // keep default
        }
        const maxFeePerGas =
          gasPrice * 2n > maxPriorityFeePerGas * 2n ? gasPrice * 2n : maxPriorityFeePerGas * 2n;

        const hasAuth = Boolean(authorizationList && authorizationList.length > 0);
        const outer =
          gasCalls.length > 1 || hasAuth
            ? buildAtomicSelfCall(gasAcc.address, gasCalls)
            : gasCalls[0]!;
        let gasLimit = gasCalls.length > 1 || hasAuth ? 750_000n : 200_000n;
        try {
          const estParams: unknown[] = [
            {
              from: gasAcc.address,
              to: outer.to,
              data: outer.data ?? "0x",
              value: outer.value ? `0x${outer.value.toString(16)}` : "0x0",
            },
            "latest",
          ];
          if (hasAuth && delegateContract) {
            estParams.push({
              [gasAcc.address]: { code: eip7702DelegationCode(delegateContract) },
            });
          }
          const estHex = await jsonRpc(rpcUrl, "eth_estimateGas", estParams, deps.fetchImpl);
          const est = typeof estHex === "string" ? parseHexBigInt(estHex) : undefined;
          if (est && est > 0n) {
            gasLimit = (est * 130n) / 100n + (hasAuth ? 60_000n : 20_000n);
          }
        } catch {
          // keep safe fallback
        }
        return { gasLimit, maxFeePerGas, maxPriorityFeePerGas };
      },
      broadcastRawTransaction: rpcUrl
        ? async (signedBytes) => {
            const hash = await jsonRpc(
              rpcUrl,
              "eth_sendRawTransaction",
              [signedBytes],
              deps.fetchImpl,
            );
            if (typeof hash !== "string" || !hash.startsWith("0x")) {
              throw new Error(`eth_sendRawTransaction returned invalid txHash: ${String(hash)}`);
            }
            return toHex(hash);
          }
        : undefined,
      getTxStatus: rpcUrl
        ? async (txHash, _chain, resend) => {
            const { status } = await fetchTxStatusOrResend(rpcUrl, txHash, resend?.signedBytes, deps.fetchImpl);
            return status;
          }
        : undefined,
    });

    const outcome = await pipeline.sign({
      actionId: ctx.actionId,
      account,
      accountId: waRow.id,
      chain,
      calls,
      allowedContracts,
      checkContract: chainInfo?.checkContract,
      delegateContract: chainInfo?.delegateContract,
    });

    const chainIdHex = `0x${(Number.isFinite(reqChainId) ? reqChainId : ctx.chainId).toString(16)}`;
    let callsStatus: WalletCallsStatus | undefined;
    const settledAs = settledStateOf(outcome.status.state);
    if (settledAs === "confirmed" || settledAs === "reverted") {
      const txHashForRec = outcome.txHash ?? (outcome.handleId.startsWith("0x") ? toHex(outcome.handleId) : undefined);
      let receipts: WalletBatchReceipt[] = [];
      if (txHashForRec && rpcUrl) {
        try {
          const fetched = await fetchTxStatus(rpcUrl, txHashForRec, deps.fetchImpl);
          if (fetched.receipt) receipts = [fetched.receipt];
        } catch {
          // leave receipts empty if receipt refetch fails
        }
      }
      callsStatus = {
        version: "2.0.0",
        id: outcome.handleId,
        chainId: chainIdHex,
        atomic: true,
        status: settledAs === "confirmed" ? 200 : 500,
        receipts,
      };
    }

    return {
      batchId: outcome.handleId,
      txHash: outcome.txHash,
      ...(callsStatus ? { status: callsStatus } : {}),
    };
  }

  /**
   * Boot recovery: query on-chain receipt (for host-broadcast txs) or `engine.status(id)`
   * for every pending intent in `wallet_sends` without re-signing or re-sending.
   */
  async function recoverPendingSends(): Promise<number> {
    const db = deps.db();
    if (!db) return 0;
    // Release any `reserved` intents with no handleId left behind by a crash mid-prepare,
    // so they cannot permanently lock an action's budget across restarts.
    db.query(
      "UPDATE wallet_sends SET state = 'failed', budget_amount = NULL, updated_at = ? WHERE state = 'reserved' AND handle_id IS NULL",
    ).run(Date.now());
    const pending = store.getPendingIntents();
    let recovered = 0;
    for (const intent of pending) {
      if (!intent.handleId) continue;
      const wa = db
        .query<{ engine_connection_id: string }, [string]>(
          "SELECT engine_connection_id FROM orb_addresses WHERE id = ?",
        )
        .get(intent.accountId);
      if (!wa) continue;
      try {
        const engine = await deps.getEngineForConnection(wa.engine_connection_id);
        const chainInfo = getChainInfo(db, intent.chain);
        let status: SendStatus;
        if (
          intent.handleKind !== "userOp" &&
          engine.descriptor.broadcastByChain(intent.chain) === "host" &&
          chainInfo?.rpcUrl
        ) {
          const lookupHash = intent.txHash ?? toHex(intent.handleId);
          status = (await fetchTxStatusOrResend(chainInfo.rpcUrl, lookupHash, intent.signedBytes, deps.fetchImpl)).status;
        } else {
          status = await engine.status(intent.handleId, intent.chain);
        }

        settleSend(store, intent, status, intent.sponsor);
        recovered++;
      } catch {
        // Leave pending for next check if engine/RPC is temporarily unreachable at boot.
      }
    }
    return recovered;
  }

  function buildWalletProvider(opts?: {
    allowedTypedDataTypes?: ReadonlySet<string>;
  }) {
    const providerDeps: WalletProviderDeps = {
      isTrustedRelease(scope) {
        const db = deps.db();
        if (!db) return false;
        const row = db
          .query<unknown, [string]>(
            `SELECT 1 FROM thread_registry WHERE hash = ? AND state IN ${sqlList(RELEASE_TRUSTED)} LIMIT 1`,
          )
          .get(scope.release_hash);
        return Boolean(row);
      },
      getAccount(orbId) {
        const db = deps.db();
        if (!db) return null;
        const chain = resolveOrbChain(db, orbId);
        const chainType = chain.split(":")[0] ?? "eip155";
        const wa = db
          .query<{ address: string }, [number, string]>(
            "SELECT address FROM orb_addresses WHERE orb_id = ? AND chain_type = ? AND released_at IS NULL",
          )
          .get(orbId, chainType);
        if (!wa) return null;
        const chainId = Number.parseInt(chain.replace(/^eip155:/, ""), 10) || 177;
        return { address: wa.address, chainId };
      },
      invocations: deps.invocations,
      async rpcCall(chainId, method, params) {
        const db = requireDb();
        const info = getChainInfo(db, `eip155:${chainId}`);
        if (!info?.rpcUrl) {
          throw new Error(`no RPC node configured for chain eip155:${chainId}`);
        }
        return jsonRpc(info.rpcUrl, method, params, deps.fetchImpl);
      },
      signHandler,
      async getCallsStatus(orbId, batchId): Promise<WalletCallsStatus | null> {
        const db = deps.db();
        if (!db) return null;
        const ws = db
          .query<WalletSendRow & { engine_connection_id: string }, [number, string, string, string]>(
            `SELECT ws.*, oa.engine_connection_id
             FROM wallet_sends ws
             JOIN orb_addresses oa ON oa.id = ws.address_id
             WHERE oa.orb_id = ? AND (ws.handle_id = ? OR ws.tx_hash = ? OR ws.id = ?)
             ORDER BY ws.created_at DESC
             LIMIT 1`,
          )
          .get(orbId, batchId, batchId, batchId);
        if (!ws) return null;

        const intent = rowToIntent(ws);
        const chainIdNum = Number.parseInt(intent.chain.replace(/^eip155:/, ""), 10) || 177;
        const chainHex = `0x${chainIdNum.toString(16)}`;
        const chainInfo = getChainInfo(db, intent.chain);

        let status: SendStatus | null = null;
        let receipt: WalletBatchReceipt | null = null;
        const lookupTx = intent.txHash ?? (intent.handleId?.startsWith("0x") ? toHex(intent.handleId) : undefined);

        if (intent.handleKind !== "userOp" && chainInfo?.rpcUrl && lookupTx) {
          try {
            const fetched = await fetchTxStatusOrResend(chainInfo.rpcUrl, lookupTx, intent.signedBytes, deps.fetchImpl);
            status = fetched.status;
            receipt = fetched.receipt;
          } catch {
            // Fall back to stored intent state if RPC transiently errors.
          }
        } else if (intent.handleId) {
          try {
            const engine = await deps.getEngineForConnection(ws.engine_connection_id);
            status = await engine.status(intent.handleId, intent.chain);
            if (status.txHash && chainInfo?.rpcUrl) {
              try {
                const fetched = await fetchTxStatus(chainInfo.rpcUrl, status.txHash, deps.fetchImpl);
                receipt = fetched.receipt;
              } catch {
                // optional receipt enrichment
              }
            }
          } catch {
            // Fall back to stored intent state.
          }
        }

        if (status) {
          settleSend(store, intent, status, intent.sponsor);
          const code: WalletCallsStatus["status"] =
            status.state === "confirmed"
              ? 200
              : status.state === "reverted"
                ? 500
                : status.state === "failed"
                  ? 400
                  : 100;
          return {
            version: "2.0.0",
            id: batchId,
            chainId: chainHex,
            atomic: true,
            status: code,
            receipts: receipt ? [receipt] : [],
          };
        }

        const fallbackCode: WalletCallsStatus["status"] =
          intent.state === "confirmed"
            ? 200
            : intent.state === "reverted"
              ? 500
              : intent.state === "failed"
                ? 400
                : 100;
        return {
          version: "2.0.0",
          id: batchId,
          chainId: chainHex,
          atomic: true,
          status: fallbackCode,
          receipts: receipt ? [receipt] : [],
        };
      },
      allowedTypedDataTypes: opts?.allowedTypedDataTypes ?? new Set<string>(),
    };
    return createWalletProvider(providerDeps);
  }

  return {
    store,
    signHandler,
    recoverPendingSends,
    buildWalletProvider,
  };
}

/**
 * Books gas burned by a reverted swap onto the orb's books via `postGasBurned` (entry `gas:<chain>:<txHash>`).
 * Confirmed swaps book gas through their fill's `fee`; `failed` sends were never mined and burned nothing.
 */
export function bookRevertedSend(
  db: Database,
  entry: WalletSignedJournalEntry,
  at?: number,
): number | null {
  if (entry.status !== "reverted") return null;
  if (entry.feeWei <= 0n) return null;
  const act = db
    .query<{ sector_id: number; orb_id: number }, [string]>(
      "SELECT sector_id, orb_id FROM actions WHERE id = ?",
    )
    .get(entry.actionId);
  if (!act) return null;
  const key = `gas:${entry.chain}:${entry.txHash ?? entry.actionId}`;
  return postGasBurned(db, {
    sectorId: act.sector_id,
    orbId: act.orb_id,
    entry: key,
    asset: resolveChainAsset(entry.chain).id,
    feeWei: entry.feeWei,
    at,
  });
}
