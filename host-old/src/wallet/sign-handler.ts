/**
 * Host Signing Handler & SQLite-backed PipelineStore (`host-old/src/wallet/sign-handler.ts`).
 *
 * Bridges `env.wallet` (`createWalletProvider`) in the sandbox to `createSigningPipeline` in
 * `@agentix/wallet`:
 * - Persists send intents & budget reservations in SQLite (`wallet_sends`) so crash/restart recovery works.
 * - Reads action state, stored swap limits (`actions.limits`), orb `wallet_accounts`, chain `delegate_contract`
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
  RpcNodeError,
  SerialNonceQueue,
  WalletSignRefused,
  chainTypeOf,
  createSigningPipeline,
  createSolanaSigningPipeline,
  evmJsonRpc,
  fetchEvmTxStatus,
  fetchEvmTxStatusOrResend,
  settleSend,
  settledStateOf,
  solanaAccountRef,
  solanaJsonRpc,
  type AccountRef,
  type ActionContext,
  type Caip2,
  type Call,
  type EvmProviderDeps,
  type Family,
  type Hex,
  type InvocationRegistry,
  type KillLevel,
  type PipelineStore,
  type ProviderSession,
  type SendStatus,
  type SolanaSignAndSendOptions,
  type WalletBatchReceipt,
  type WalletCallsStatus,
  type WalletRpcResult,
  type WalletSendIntent,
  type WalletSignContext,
  type WalletSignRequest,
  type WalletSignResult,
  type WalletSignedJournalEntry,
} from "@agentix/wallet";
import { postGasBurned } from "../trading/books";
import { openNetworkProposedIssue } from "../reflex/adjustments";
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
  if (s === "smart-4337" || s === "eip7702" || s === "keypair") return s;
  return "eoa";
}

function toHandleKind(s: string | null): "tx" | "userOp" | "signOnly" | undefined {
  if (s === "tx" || s === "userOp" || s === "signOnly") return s;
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
  request_id: string | null;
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
    requestId: r.request_id ?? undefined,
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
    if (patch.requestId !== undefined) {
      sets.push("request_id = ?");
      params.push(patch.requestId);
    }
    params.push(id);
    return d.query(`UPDATE wallet_sends SET ${sets.join(", ")} WHERE id = ?${guard}`).run(...params).changes;
  }

  return {
    reserveAndPersistIntent(input) {
      const d = requireDb();
      return d.transaction(() => {
        const existingByReqId = input.requestId
          ? d
              .query<WalletSendRow, [string]>("SELECT * FROM wallet_sends WHERE request_id = ?")
              .get(input.requestId)
          : null;
        if (existingByReqId && !(existingByReqId.state === "failed" && !existingByReqId.handle_id)) {
          return { intent: rowToIntent(existingByReqId), created: false };
        }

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
        // and suffixing their unique keys so a clean retry can insert a fresh row.
        if (existingByReqId && existingByReqId.state === "failed" && !existingByReqId.handle_id) {
          const sameRow = existing?.id === existingByReqId.id;
          d.query(
            sameRow
              ? "UPDATE wallet_sends SET state = 'superseded', request_id = ?, intent_hash = ?, updated_at = ? WHERE id = ?"
              : "UPDATE wallet_sends SET state = 'superseded', request_id = ?, updated_at = ? WHERE id = ?",
          ).run(
            ...(sameRow
              ? [
                  `${existingByReqId.request_id}:failed:${existingByReqId.id}`,
                  `${existingByReqId.intent_hash}:failed:${existingByReqId.id}`,
                  Date.now(),
                  existingByReqId.id,
                ]
              : [`${existingByReqId.request_id}:failed:${existingByReqId.id}`, Date.now(), existingByReqId.id]),
          );
        }
        if (existing && existing.state === "failed" && existing.id !== existingByReqId?.id) {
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
             id, action_id, seq, address_id, chain, intent_hash, request_id,
             budget_asset, budget_amount, state, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'reserved', ?, ?)`,
        ).run(
          id,
          input.actionId,
          seq,
          input.accountId,
          input.chain,
          input.intentHash,
          input.requestId ?? null,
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

export { RpcNodeError };

function parseHexBigInt(val: string | undefined): bigint {
  if (!val || val === "0x") return 0n;
  return BigInt(val);
}

function toBatchReceipt(
  r: {
    logs: unknown[];
    status: string;
    blockHash?: string;
    blockNumber?: string;
    gasUsed?: string;
    effectiveGasPrice?: string;
    l1Fee?: string;
    transactionHash?: string;
  } | null,
  fallbackTxHash: Hex,
): WalletBatchReceipt | null {
  if (!r) return null;
  return {
    logs: r.logs as WalletBatchReceipt["logs"],
    status: r.status === "0x1" || r.status === "1" ? "0x1" : "0x0",
    blockHash: r.blockHash ?? "0x0",
    blockNumber: r.blockNumber ?? "0x0",
    gasUsed: r.gasUsed ?? "0x0",
    ...(r.effectiveGasPrice ? { effectiveGasPrice: r.effectiveGasPrice } : {}),
    ...(r.l1Fee ? { l1Fee: r.l1Fee } : {}),
    transactionHash: r.transactionHash ?? fallbackTxHash,
  };
}

export async function fetchTxStatus(
  rpcUrl: string,
  txHash: Hex,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ status: SendStatus; receipt: WalletBatchReceipt | null }> {
  const res = await fetchEvmTxStatus({ node: { url: rpcUrl, fetch: fetchImpl }, handle: txHash });
  return { status: res.status, receipt: toBatchReceipt(res.receipt, txHash) };
}

export async function fetchTxStatusOrResend(
  rpcUrl: string,
  txHash: Hex,
  signedBytes?: string,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<{ status: SendStatus; receipt: WalletBatchReceipt | null }> {
  const res = await fetchEvmTxStatusOrResend({
    node: { url: rpcUrl, fetch: fetchImpl },
    handle: txHash,
    signedBytes,
  });
  return { status: res.status, receipt: toBatchReceipt(res.receipt, txHash) };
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

function readTrustedChainContractsForRelease(db: Database, releaseHash: string, chain: Caip2): string[] {
  const row = db
    .query<{ manifest: string }, [string]>(
      "SELECT manifest FROM thread_registry WHERE hash = ? LIMIT 1",
    )
    .get(releaseHash);
  if (!row) return [];
  try {
    const parsed = ManifestSignMeta.safeParse(JSON.parse(row.manifest));
    const contracts = parsed.success ? parsed.data.capabilities?.sign?.contracts ?? [] : [];
    const ct = chainTypeOf(chain);
    const prefix = `${chain}:`;
    const out: string[] = [];
    for (const c of contracts) {
      if (c.startsWith(prefix)) {
        const addr = c.slice(prefix.length);
        try {
          out.push(ct.parseAddress(addr));
        } catch {
          // Ignore malformed contract addresses.
        }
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
  getProviderForConnection: (providerConnectionId: string) => Promise<ProviderSession>;
  invocations: InvocationRegistry;
  fetchImpl?: typeof fetch;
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
        { nodes: string; delegate_contract: string | null },
        [string]
      >("SELECT nodes, delegate_contract FROM chains WHERE caip2 = ?")
      .get(chain);
    if (!row) return null;
    const nodes = z.array(z.string()).parse(JSON.parse(row.nodes));
    return {
      rpcUrl: nodes[0] ?? "",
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
    let chainId = ctx.chainId;
    if (request.kind === "send_calls" && request.chainId) {
      const parsed = Number.parseInt(request.chainId, 16);
      if (!Number.isFinite(parsed) || parsed !== ctx.chainId) {
        throw new WalletSignRefused(
          "chain_mismatch",
          `requested chainId ${request.chainId} (${parsed}) does not match invocation chainId ${ctx.chainId}`,
        );
      }
      chainId = parsed;
    }
    const chain: Caip2 = `eip155:${chainId}`;

    const chainType = chain.split(":")[0] ?? "eip155";
    const waRow = db
      .query<
        {
          id: string;
          provider_connection_id: string;
          chain_type: string;
          provider_ref: string;
          address: string;
          account_type: string;
        },
        [number, string]
      >(
        "SELECT id, provider_connection_id, chain_type, provider_ref, address, account_type FROM orb_addresses WHERE orb_id = ? AND chain_type = ? AND released_at IS NULL",
      )
      .get(ctx.orbId, chainType);
    if (!waRow) {
      throw new WalletSignRefused("no_wallet_account", `orb ${ctx.orbId} has no bound ${chainType} address`);
    }

    const account: AccountRef = {
      providerRef: waRow.provider_ref,
      address: toHex(waRow.address),
      family: toFamily(waRow.chain_type),
      accountType: toAccountType(waRow.account_type),
    };
    const provider = await deps.getProviderForConnection(waRow.provider_connection_id);

    if (request.kind === "personal_sign") {
      if (!provider.signMessage) {
        throw new WalletSignRefused("unsupported", "provider does not support personal_sign");
      }
      const signature = await provider.signMessage({ account, message: request.message });
      return { signature };
    }

    if (request.kind === "sign_typed_data") {
      if (!provider.signTypedData) {
        throw new WalletSignRefused("unsupported", "provider does not support signTypedData");
      }
      const td = TypedDataSchema.parse(request.typedData);
      const signature = await provider.signTypedData({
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
        if (storedLimits && storedLimits.chain !== chain) {
          throw new WalletSignRefused(
            "chain_mismatch",
            `signing chain ${chain} does not match action limits chain ${storedLimits.chain}`,
          );
        }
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
      provider,
      store,
      nonceQueue: sharedAccountNonceQueue,
      node: (c) => {
        const info = getChainInfo(db, c);
        return info?.rpcUrl ? { url: info.rpcUrl, fetch: deps.fetchImpl } : null;
      },
    });

    const requestId = request.kind === "send_calls" ? request.requestId : undefined;
    const atomicRequired = request.kind === "send_calls" ? request.atomicRequired : undefined;
    const outcome = await pipeline.sign({
      actionId: ctx.actionId,
      account,
      accountId: waRow.id,
      chain,
      calls,
      allowedContracts,
      delegateContract: chainInfo?.delegateContract,
      ...(atomicRequired ? { atomicRequired } : {}),
      ...(requestId ? { requestId } : {}),
    });

    const batchId = requestId ?? outcome.handleId;
    const chainIdHex = `0x${chainId.toString(16)}`;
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
        id: batchId,
        chainId: chainIdHex,
        atomic: true,
        status: settledAs === "confirmed" ? 200 : 500,
        receipts,
      };
    }

    return {
      batchId,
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
        .query<{ provider_connection_id: string }, [string]>(
          "SELECT provider_connection_id FROM orb_addresses WHERE id = ?",
        )
        .get(intent.accountId);
      if (!wa) continue;
      try {
        const provider = await deps.getProviderForConnection(wa.provider_connection_id);
        const chainInfo = getChainInfo(db, intent.chain);
        let status: SendStatus;
        if (intent.handleKind === "signOnly") {
          if (!chainInfo?.rpcUrl) continue;
          const ct = chainTypeOf(intent.chain);
          status = (
            await ct.status({
              node: { url: chainInfo.rpcUrl, fetch: deps.fetchImpl },
              handle: intent.handleId,
            })
          ).status;
        } else if (
          intent.handleKind !== "userOp" &&
          provider.descriptor.broadcastByChain(intent.chain) === "host" &&
          chainInfo?.rpcUrl
        ) {
          if (intent.chain.startsWith("solana:")) {
            const ct = chainTypeOf(intent.chain);
            status = (
              await ct.resend({
                node: { url: chainInfo.rpcUrl, fetch: deps.fetchImpl },
                handle: intent.handleId,
                signedBytes: intent.signedBytes,
              })
            ).status;
          } else {
            const lookupHash = intent.txHash ?? toHex(intent.handleId);
            status = (await fetchTxStatusOrResend(chainInfo.rpcUrl, lookupHash, intent.signedBytes, deps.fetchImpl)).status;
          }
        } else {
          status = await provider.status(intent.handleId, intent.chain);
        }

        settleSend(store, intent, status, intent.sponsor);
        recovered++;
      } catch {
        // Leave pending for next check if engine/RPC is temporarily unreachable at boot.
      }
    }
    return recovered;
  }

  /** Single owner for P4 network-approval check (refuses reads AND writes with 4100). */
  function checkNetworkApproved(
    db: Database,
    threadScope: { orb_id: number; release_hash: string },
    network: string,
  ): { ok: true; network: Caip2; address: string } | { ok: false; error: WalletRpcResult } {
    if (!/^(eip155|solana):.+/.test(network)) {
      return {
        ok: false,
        error: { error: { code: 4100, message: `Unsupported network scope "${network}"` } },
      };
    }
    const relRow = db
      .query<{ manifest: string }, [string]>(
        `SELECT manifest FROM thread_registry WHERE hash = ? AND state IN ${sqlList(RELEASE_TRUSTED)} LIMIT 1`,
      )
      .get(threadScope.release_hash);
    if (!relRow) {
      return {
        ok: false,
        error: { error: { code: 4100, message: "Release is not trusted for this orb's wallet" } },
      };
    }
    const parsed = ManifestSignMeta.safeParse(JSON.parse(relRow.manifest));
    const declaredChains = parsed.success ? parsed.data.capabilities?.sign?.chains ?? [] : [];
    if (!declaredChains.includes(network)) {
      return {
        ok: false,
        error: { error: { code: 4100, message: `Network "${network}" is not declared in release sign.chains` } },
      };
    }
    const chainType = network.split(":")[0] ?? "eip155";
    const row = db
      .query<{ address: string }, [string, number, string]>(
        `SELECT oa.address
         FROM orb_addresses oa
         JOIN address_networks an ON an.address_id = oa.id AND an.network = ?
         WHERE oa.orb_id = ? AND oa.chain_type = ? AND oa.released_at IS NULL`,
      )
      .get(network, threadScope.orb_id, chainType);
    if (!row) {
      return {
        ok: false,
        error: { error: { code: 4100, message: `Network "${network}" is not approved on this orb's address` } },
      };
    }
    return { ok: true, network: network as Caip2, address: row.address };
  }

  function buildWalletProvider(opts?: {
    allowedTypedDataTypes?: ReadonlySet<string>;
  }) {
    const providerDeps: EvmProviderDeps = {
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
        const wa = db
          .query<{ address: string }, [number]>(
            "SELECT address FROM orb_addresses WHERE orb_id = ? AND chain_type = 'eip155' AND released_at IS NULL",
          )
          .get(orbId);
        if (!wa) return null;
        return { address: wa.address };
      },
      invocations: deps.invocations,
      async rpcCall(chainId, method, params) {
        const db = requireDb();
        const info = getChainInfo(db, `eip155:${chainId}`);
        if (!info?.rpcUrl) {
          throw new Error(`no RPC node configured for chain eip155:${chainId}`);
        }
        return evmJsonRpc({ url: info.rpcUrl, fetch: deps.fetchImpl }, method, params);
      },
      signHandler,
      async getCallsStatus(orbId, batchId): Promise<WalletCallsStatus | null> {
        const db = deps.db();
        if (!db) return null;
        const ws = db
          .query<WalletSendRow & { provider_connection_id: string }, [number, string, string, string, string]>(
            `SELECT ws.*, oa.provider_connection_id
             FROM wallet_sends ws
             JOIN orb_addresses oa ON oa.id = ws.address_id
             WHERE oa.orb_id = ? AND (ws.handle_id = ? OR ws.tx_hash = ? OR ws.id = ? OR ws.request_id = ?)
             ORDER BY ws.created_at DESC
             LIMIT 1`,
          )
          .get(orbId, batchId, batchId, batchId, batchId);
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
            const provider = await deps.getProviderForConnection(ws.provider_connection_id);
            status = await provider.status(intent.handleId, intent.chain);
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
      async proposeNetwork({ orbId, network, params }) {
        const db = deps.db();
        if (!db) return "proposed";
        const chainType = network.split(":")[0] ?? "eip155";
        const addrRow = db
          .query<{ id: string; sector_id: number }, [number, string]>(
            "SELECT id, sector_id FROM orb_addresses WHERE orb_id = ? AND chain_type = ? AND released_at IS NULL",
          )
          .get(orbId, chainType);
        if (!addrRow) return "proposed";
        const existingNet = db
          .query<unknown, [string, string]>(
            "SELECT 1 FROM address_networks WHERE address_id = ? AND network = ? LIMIT 1",
          )
          .get(addrRow.id, network);
        if (existingNet) return "approved";
        const orbMeta = db
          .query<{ name: string; network: string }, [number]>("SELECT name, network FROM orbs WHERE id = ?")
          .get(orbId);
        openNetworkProposedIssue(db, addrRow.sector_id, {
          orbId,
          ...(orbMeta ? { orbName: orbMeta.name, threadName: orbMeta.network } : {}),
          addressId: addrRow.id,
          network,
          chainName: params.chainName,
          rpcUrls: params.rpcUrls,
          nativeCurrency: params.nativeCurrency,
          ...(params.blockExplorerUrls ? { blockExplorerUrls: params.blockExplorerUrls } : {}),
        });
        return "proposed";
      },
    };

    const providersByNetwork = new Map<
      Caip2,
      {
        handle(
          scope: { orb_id: number; release_hash: string; thread: string },
          body: { method: string; params?: unknown },
          invocationId: string | null,
        ): Promise<WalletRpcResult>;
      }
    >();

    return {
      async handle(
        threadScope: { orb_id: number; release_hash: string; thread: string },
        body: { scope: string; request: { method: string; params?: unknown } },
        invocationId: string | null,
      ): Promise<WalletRpcResult> {
        const db = deps.db();
        if (!db) {
          return { error: { code: 4100, message: "Database is not open" } };
        }
        const isProposal = body.request.method === "wallet_addEthereumChain";
        let targetNetwork: Caip2;
        if (isProposal) {
          if (!/^(eip155|solana):.+/.test(body.scope)) {
            return { error: { code: 4100, message: `Unsupported network scope "${body.scope}"` } };
          }
          targetNetwork = body.scope.startsWith("solana:")
            ? `solana:${body.scope.slice("solana:".length)}`
            : `eip155:${body.scope.replace(/^eip155:/, "")}`;
          // Decision 78 security check: a thread may only propose networks declared in its trusted manifest sign.chains.
          const relRow = db
            .query<{ manifest: string }, [string]>(
              `SELECT manifest FROM thread_registry WHERE hash = ? AND state IN ${sqlList(RELEASE_TRUSTED)} LIMIT 1`,
            )
            .get(threadScope.release_hash);
          if (!relRow) {
            return { error: { code: 4100, message: "Release is not trusted for this orb's wallet" } };
          }
          const parsedManifest = ManifestSignMeta.safeParse(JSON.parse(relRow.manifest));
          const declaredChains = parsedManifest.success ? parsedManifest.data.capabilities?.sign?.chains ?? [] : [];
          // Check the proposed chainId from params[0] when present (or targetNetwork as fallback).
          let proposedNetwork: string = targetNetwork;
          const firstParam = Array.isArray(body.request.params) ? body.request.params[0] : undefined;
          const parsedChainParam = z.object({ chainId: z.string() }).safeParse(firstParam);
          if (parsedChainParam.success) {
            const rawCid = parsedChainParam.data.chainId.trim();
            const cidNum = /^0x[0-9a-fA-F]+$/.test(rawCid)
              ? Number.parseInt(rawCid, 16)
              : /^\d+$/.test(rawCid)
                ? Number.parseInt(rawCid, 10)
                : Number.NaN;
            if (Number.isSafeInteger(cidNum) && cidNum > 0) {
              proposedNetwork = `eip155:${cidNum}`;
            }
          }
          if (!declaredChains.includes(proposedNetwork)) {
            return {
              error: {
                code: 4100,
                message: `Network "${proposedNetwork}" is not declared in release sign.chains`,
              },
            };
          }
        } else {
          const approved = checkNetworkApproved(db, threadScope, body.scope);
          if (!approved.ok) {
            return approved.error;
          }
          targetNetwork = approved.network;
        }
        let provider = providersByNetwork.get(targetNetwork);
        if (!provider) {
          const makeProvider = chainTypeOf(targetNetwork).provider;
          if (!makeProvider) {
            return { error: { code: 4100, message: `No wallet provider for network "${targetNetwork}"` } };
          }
          const chainType = targetNetwork.split(":")[0] ?? "eip155";
          const getAccountForNetwork = (orbId: number) => {
            const d = deps.db();
            if (!d) return null;
            const wa = d
              .query<{ address: string }, [number, string]>(
                "SELECT address FROM orb_addresses WHERE orb_id = ? AND chain_type = ? AND released_at IS NULL",
              )
              .get(orbId, chainType);
            if (!wa) return null;
            const chainId =
              chainType === "eip155"
                ? Number.parseInt(targetNetwork.replace(/^eip155:/, ""), 10) || 177
                : 0;
            return { address: wa.address, chainId };
          };
          const executeHostSolanaSign = async (
            mode: "signAndSend" | "signTransaction",
            ctx: { orbId: number; releaseHash: string; network: Caip2; from: string },
            txBase64: string,
            invId: string | null,
            options?: SolanaSignAndSendOptions,
          ) => {
            if (!invId) {
              throw new WalletSignRefused("no_action", "Signing is only allowed inside an active door call");
            }
            const entry = deps.invocations.get(ctx.orbId, invId);
            if (!entry || entry.release_hash !== ctx.releaseHash) {
              throw new WalletSignRefused(
                "untrusted_release",
                "Signing invocation is missing, expired, or does not match release",
              );
            }
            const d = requireDb();
            const oa = d
              .query<
                {
                  id: string;
                  provider_connection_id: string;
                  provider_ref: string;
                  address: string;
                  account_type: string;
                },
                [number]
              >(
                "SELECT id, provider_connection_id, provider_ref, address, account_type FROM orb_addresses WHERE orb_id = ? AND chain_type = 'solana' AND released_at IS NULL",
              )
              .get(ctx.orbId);
            if (!oa) {
              throw new WalletSignRefused("no_wallet_account", `orb ${ctx.orbId} has no bound solana address`);
            }
            const providerSession = await deps.getProviderForConnection(oa.provider_connection_id);
            const allowedContracts = readTrustedChainContractsForRelease(d, ctx.releaseHash, ctx.network);
            const solAccount: AccountRef = solanaAccountRef({
              providerRef: oa.provider_ref,
              address: oa.address,
              accountType: toAccountType(oa.account_type),
            });
            const solPipeline = createSolanaSigningPipeline({
              getAction(actionId): ActionContext | null {
                const row = d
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
                let riskReducing = row.kind === "close" || row.kind === "stop" || row.kind === "cancel";
                if (!riskReducing && row.kind === "trade") {
                  try {
                    const actionObj = getAction(d, actionId);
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
                };
              },
              getKillLevel: (orbId) => getKillLevelForOrb(d, orbId),
              provider: providerSession,
              store,
              nonceQueue: sharedAccountNonceQueue,
              node: (c) => {
                const info = getChainInfo(d, c);
                return info?.rpcUrl ? { url: info.rpcUrl, fetch: deps.fetchImpl } : null;
              },
            });
            return solPipeline.execute({
              mode,
              actionId: entry.action_id,
              account: solAccount,
              accountId: oa.id,
              network: ctx.network,
              txBase64,
              allowedContracts,
              ...(options ? { options } : {}),
            });
          };
          const scopedDeps = targetNetwork.startsWith("solana:")
            ? {
                isTrustedRelease: providerDeps.isTrustedRelease,
                getAccount: (orbId: number) => {
                  const acc = getAccountForNetwork(orbId);
                  return acc ? { address: acc.address } : null;
                },
                async rpcCall(network: Caip2, method: string, params: unknown[]) {
                  const d = requireDb();
                  const info = getChainInfo(d, network);
                  if (!info?.rpcUrl) {
                    throw new Error(`no RPC node configured for chain ${network}`);
                  }
                  return solanaJsonRpc({ url: info.rpcUrl, fetch: deps.fetchImpl }, method, params);
                },
                async signAndSend(
                  ctx: { orbId: number; releaseHash: string; network: Caip2; from: string },
                  txBase64: string,
                  invId: string | null,
                  options?: SolanaSignAndSendOptions,
                ) {
                  const out = await executeHostSolanaSign("signAndSend", ctx, txBase64, invId, options);
                  return { signature: out.signature };
                },
                async signTransaction(
                  ctx: { orbId: number; releaseHash: string; network: Caip2; from: string },
                  txBase64: string,
                  invId: string | null,
                ) {
                  const out = await executeHostSolanaSign("signTransaction", ctx, txBase64, invId);
                  return { signedTransaction: out.signedTransaction, signature: out.signature };
                },
              }
            : {
                ...providerDeps,
                getAccount: getAccountForNetwork,
              };
          provider = makeProvider({
            network: targetNetwork,
            deps: scopedDeps,
          }) as {
            handle(
              scope: { orb_id: number; release_hash: string; thread: string },
              body: { method: string; params?: unknown },
              invocationId: string | null,
            ): Promise<WalletRpcResult>;
          };
          providersByNetwork.set(targetNetwork, provider);
        }
        return provider.handle(threadScope, body.request, invocationId);
      },
    };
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
    asset: resolveChainAsset(entry.chain, `native:${entry.chain}`).id,
    feeWei: entry.feeWei,
    at,
  });
}
