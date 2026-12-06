/**
 * 12.3a Signing Pipeline (`packages/wallet/src/pipeline.ts`).
 * Owns: wallet_sends
 * Today: host-old/src/wallet/sign-handler.ts, host-old/src/wallet/wallet-store.ts
 *
 * Implements `sign(request)` in the exact check order from build-plan.md 12.3a:
 * 1. Active door invocation for action_id, action state === "sent", orb & trusted release hash match.
 * 2. Live sector only (refuse paper sector and test mode, H15).
 * 3. Kill switch (`freeze` refuses all; `reduce` allows only risk-reducing actions).
 * 4. Every call target and approval spender in thread calls is in `sign.contracts`
 *    (`AgentixCheck`, injected by host, is verified against the chain list instead).
 * 5. Approvals allowed ONLY inside a batch that also spends them (`calls.length >= 2`),
 *    for exact amount <= `max_in`; standalone `approve` is refused with
 *    "send it with its swap in one wallet_sendCalls".
 * 6. Wrap swaps into `[snapshot(out_asset), ...threadCalls, approve(spender, 0) + assertAllowanceZero(token, spender), assertMinDelta(out_asset, min_out)]`
 *    and simulate as ONE call on the chain list's node (with 7702 delegation stateOverride when needed).
 * 7. Verify outflows <= `max_in` of `in_asset`, inflows are `out_asset`, and decoded
 *    Approval/ApprovalForAll/Permit2 events match exact amount + allowed spender.
 * 8. Re-check kill switch, action state, and `expiry` immediately before signing.
 * 9. Atomic store transaction: reserve budget against action's remaining amount and persist
 *    send intent keyed by `hash(action_id, chain, calls)`.
 * 10. Two-step engine execution: `prepare` -> persist lookup id + signedBytes before `submit`
 *     -> `submit` -> `status` -> journal `wallet.signed` with full fee + sponsor.
 * 11. Per-(account, chain) serial nonce queue + `recoverPendingSends()` on restart.
 */
import { createHash } from "node:crypto";
import {
  type AccountRef,
  type Caip2,
  type Call,
  type Eip7702Authorization,
  type Hex,
  type ProviderSession,
  type SendStatus,
} from "./provider";
import {
  chainTypeOf,
  decodeErc20Approve,
  encodeErc20Approve,
  WalletSignRefused,
  type ChainNode,
  type SimulationApprovalEvent,
  type SimulationResult,
  type SwapLimits,
} from "./chain-types";

export {
  decodeErc20Approve,
  encodeErc20Approve,
  WalletSignRefused,
  type SimulationApprovalEvent,
  type SimulationResult,
  type SwapLimits,
};

export const NATIVE_TOKEN: Hex = "0x0000000000000000000000000000000000000000";

export type KillLevel = "none" | "reduce" | "freeze";

export interface ActionContext {
  actionId: string;
  state: string;
  orbId: number;
  sectorMode: "live" | "paper";
  releaseHash: string;
  trustedReleaseHash: string;
  inDoorInvocation: boolean;
  isTest?: boolean;
  riskReducing?: boolean;
  sizeLimit?: bigint;
  limits?: SwapLimits;
}

export interface WalletSendIntent {
  id: string;
  actionId: string;
  seq: number;
  accountId: string;
  chain: Caip2;
  intentHash: string;
  requestId?: string;
  budgetAsset?: string;
  budgetAmount?: bigint;
  handleKind?: "tx" | "userOp";
  handleId?: string;
  signedBytes?: Hex;
  txHash?: Hex;
  state: "reserved" | "signing" | "submitted" | "confirmed" | "reverted" | "failed";
  feeWei?: bigint;
  l1FeeWei?: bigint;
  sponsor?: string;
}

export interface WalletSignedJournalEntry {
  actionId: string;
  accountId: string;
  chain: Caip2;
  txHash?: Hex;
  blockNumber?: bigint;
  status: SendStatus["state"];
  feeWei: bigint;
  l1FeeWei: bigint;
  sponsor?: string;
}

export interface PipelineStore {
  /**
   * Atomically reserve budget and persist send intent keyed by intentHash.
   * If an intent with the same intentHash already exists, return it with `created: false`.
   */
  reserveAndPersistIntent(input: {
    actionId: string;
    accountId: string;
    chain: Caip2;
    intentHash: string;
    requestId?: string;
    budgetAsset?: string;
    budgetAmount?: bigint;
    maxActionBudget?: bigint;
  }): { intent: WalletSendIntent; created: boolean };
  updateIntent(id: string, patch: Partial<WalletSendIntent>): void;
  /**
   * Compare-and-set: apply `patch` only while the stored intent is not yet settled, and say whether it changed.
   * Two status checks that overlap then settle (and journal) a send once. Without it, `updateIntent` is used.
   */
  settleIntent?(id: string, patch: Partial<WalletSendIntent>): boolean;
  /**
   * Compare-and-set: apply `patch` only while the stored intent is still `signing`, and say whether it changed.
   * A status read before another check settled the send can't then move it back to `submitted`.
   */
  advanceSigningIntent?(id: string, patch: Partial<WalletSendIntent>): boolean;
  /** Release budget reserved by an intent (e.g. when engine.prepare throws before signing). */
  releaseBudget?(id: string): void;
  getPendingIntents(): WalletSendIntent[];
  journalSigned(entry: WalletSignedJournalEntry): void;
}

export interface SignRequest {
  actionId: string;
  account: AccountRef;
  accountId: string;
  chain: Caip2;
  calls: Call[] | readonly unknown[];
  allowedContracts: readonly string[];
  requestId?: string;
  checkContract?: string;
  delegateContract?: Hex;
  sponsor?: string;
  nowMs?: number;
}

export interface PipelineDeps {
  getAction: (actionId: string) => ActionContext | null;
  getKillLevel: (orbId: number) => KillLevel;
  provider: ProviderSession;
  store: PipelineStore;
  /** Chain-type-agnostic node resolver: the pipeline delegates simulate/nonce/fee/submit/status/resend to `chainTypeOf(chain)`. */
  node: (chain: Caip2) => ChainNode | null;
  /** Shared per-(account, chain) serial nonce queue (defaults to a local queue if omitted). */
  nonceQueue?: SerialNonceQueue;
  /** Optional test hook to simulate a crash right after prepare() or submit(). */
  onAfterPrepare?: (intent: WalletSendIntent) => void;
  onAfterSubmit?: (intent: WalletSendIntent) => void;
}

export interface SignOutcome {
  intentId: string;
  intentHash: string;
  handleId: string;
  txHash?: Hex;
  status: SendStatus;
  wrappedCalls: Call[];
  deduplicated: boolean;
}

export function computeIntentHash(actionId: string, chain: Caip2, calls: readonly unknown[]): string {
  const canonical = JSON.stringify(
    {
      actionId,
      chain,
      calls: calls.map((c) =>
        typeof c === "object" && c !== null && "to" in c && typeof c.to === "string"
          ? {
              to: c.to.toLowerCase(),
              data: "data" in c && typeof c.data === "string" ? c.data.toLowerCase() : "0x",
              value: "value" in c && typeof c.value === "bigint" ? c.value.toString() : "0",
            }
          : c,
      ),
    },
    (_k, v) => (typeof v === "bigint" ? v.toString() : v instanceof Uint8Array ? Buffer.from(v).toString("hex") : v),
  );
  return createHash("sha256").update(canonical).digest("hex");
}

/**
 * Per-(account, chain) serial nonce queue (wallet.2).
 */
export class SerialNonceQueue {
  private readonly tails = new Map<string, Promise<void>>();

  enqueue<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => next);
    this.tails.set(key, chained);

    return prev.then(async () => {
      try {
        return await fn();
      } finally {
        release();
        if (this.tails.get(key) === chained) {
          this.tails.delete(key);
        }
      }
    });
  }
}

export function createInMemoryPipelineStore(): PipelineStore & {
  intents: Map<string, WalletSendIntent>;
  journal: WalletSignedJournalEntry[];
} {
  const intents = new Map<string, WalletSendIntent>();
  const byHash = new Map<string, string>();
  const byRequestId = new Map<string, string>();
  const budgetUsed = new Map<string, bigint>();
  const journal: WalletSignedJournalEntry[] = [];
  let seqCounter = 0;

  return {
    intents,
    journal,
    reserveAndPersistIntent(input) {
      const clearFailed = (existing: WalletSendIntent) => {
        const suffix = `:failed:${existing.id}`;
        if (existing.requestId && byRequestId.get(existing.requestId) === existing.id) {
          byRequestId.delete(existing.requestId);
        }
        if (byHash.get(existing.intentHash) === existing.id) {
          byHash.delete(existing.intentHash);
        }
        intents.set(existing.id, {
          ...existing,
          intentHash: `${existing.intentHash}${suffix}`,
          ...(existing.requestId ? { requestId: `${existing.requestId}${suffix}` } : {}),
        });
      };

      if (input.requestId) {
        const existingByReqId = byRequestId.get(input.requestId);
        if (existingByReqId) {
          const existing = intents.get(existingByReqId)!;
          if (existing.state === "failed" && !existing.handleId) {
            clearFailed(existing);
          } else {
            return { intent: existing, created: false };
          }
        }
      }

      const existingId = byHash.get(input.intentHash);
      if (existingId) {
        const existing = intents.get(existingId)!;
        if (existing.state === "failed" && !existing.handleId) {
          clearFailed(existing);
        } else {
          return { intent: existing, created: false };
        }
      }
      if (input.budgetAmount !== undefined && input.maxActionBudget !== undefined) {
        const key = `${input.actionId}:${input.budgetAsset ?? NATIVE_TOKEN}`;
        const used = budgetUsed.get(key) ?? 0n;
        if (used + input.budgetAmount > input.maxActionBudget) {
          throw new WalletSignRefused(
            "budget_exceeded",
            `action ${input.actionId} budget exceeded (${used + input.budgetAmount} > ${input.maxActionBudget})`
          );
        }
        budgetUsed.set(key, used + input.budgetAmount);
      }
      seqCounter++;
      const intent: WalletSendIntent = {
        id: `ws_${seqCounter}`,
        actionId: input.actionId,
        seq: seqCounter,
        accountId: input.accountId,
        chain: input.chain,
        intentHash: input.intentHash,
        ...(input.requestId ? { requestId: input.requestId } : {}),
        budgetAsset: input.budgetAsset,
        budgetAmount: input.budgetAmount,
        state: "reserved",
      };
      intents.set(intent.id, intent);
      byHash.set(input.intentHash, intent.id);
      if (input.requestId) {
        byRequestId.set(input.requestId, intent.id);
      }
      return { intent, created: true };
    },
    updateIntent(id, patch) {
      const cur = intents.get(id);
      if (!cur) return;
      intents.set(id, { ...cur, ...patch });
    },
    settleIntent(id, patch) {
      const cur = intents.get(id);
      if (!cur || isSettledSendState(cur.state)) return false;
      intents.set(id, { ...cur, ...patch });
      return true;
    },
    advanceSigningIntent(id, patch) {
      const cur = intents.get(id);
      if (!cur || cur.state !== "signing") return false;
      intents.set(id, { ...cur, ...patch });
      return true;
    },
    releaseBudget(id) {
      const cur = intents.get(id);
      if (!cur) return;
      if (cur.budgetAmount !== undefined) {
        const key = `${cur.actionId}:${cur.budgetAsset ?? NATIVE_TOKEN}`;
        const used = budgetUsed.get(key) ?? 0n;
        const next = used > cur.budgetAmount ? used - cur.budgetAmount : 0n;
        budgetUsed.set(key, next);
      }
      if (byHash.get(cur.intentHash) === id) {
        byHash.delete(cur.intentHash);
      }
    },
    getPendingIntents() {
      return [...intents.values()].filter((i) => {
        if (i.state === "signing") return true;
        return i.state === "submitted";
      });
    },
    journalSigned(entry) {
      journal.push(entry);
    },
  };
}

function parseEip155ChainId(chain: Caip2): number | null {
  const m = /^eip155:(\d+)$/.exec(chain);
  return m ? Number(m[1]) : null;
}

// Whether nothing more will happen to a send in each state: one definition, made exhaustive by the compiler.
const SETTLED: Record<WalletSendIntent["state"], boolean> = {
  reserved: false,
  signing: false,
  submitted: false,
  confirmed: true,
  reverted: true,
  failed: true,
};
export function isSettledSendState(state: WalletSendIntent["state"]): boolean {
  return SETTLED[state];
}

// What a send becomes when the engine or node reports a status; `null` while it is still in flight.
const SETTLES_AS: Record<SendStatus["state"], WalletSendIntent["state"] | null> = {
  pending: null,
  unknown: null,
  confirmed: "confirmed",
  reverted: "reverted",
  failed: "failed",
};
export function settledStateOf(status: SendStatus["state"]): WalletSendIntent["state"] | null {
  return SETTLES_AS[status];
}

/**
 * Record a status against a stored send: once it settles, write its fee and journal `wallet.signed` exactly once
 * (compare-and-set through `settleIntent`). A status still in flight only moves a `signing` send to `submitted`.
 * Shared by the pipeline, the host's boot recovery and `wallet_getCallsStatus`.
 */
export function settleSend(store: PipelineStore, intent: WalletSendIntent, status: SendStatus, sponsor?: string): WalletSendIntent["state"] {
  const settled = settledStateOf(status.state);
  const txHash = status.txHash ?? intent.txHash;
  if (!settled) {
    // Only a send still `signing` moves on, checked against the store: `intent` may have been read before
    // another check settled it, and a late "pending" must never reopen a settled send.
    if (intent.state !== "signing") return intent.state;
    const moved = store.advanceSigningIntent
      ? store.advanceSigningIntent(intent.id, { state: "submitted", txHash })
      : (store.updateIntent(intent.id, { state: "submitted", txHash }), true);
    return moved ? "submitted" : intent.state;
  }
  const l1FeeWei = status.l1Fee ?? 0n;
  const feeWei = (status.gasUsed ?? 0n) * (status.effectiveGasPrice ?? 0n) + l1FeeWei;
  const patch: Partial<WalletSendIntent> = { state: settled, txHash, feeWei, l1FeeWei, ...(sponsor ? { sponsor } : {}) };
  let changed: boolean;
  if (store.settleIntent) {
    changed = store.settleIntent(intent.id, patch);
  } else {
    changed = !isSettledSendState(intent.state);
    if (changed) store.updateIntent(intent.id, patch);
  }
  if (changed) {
    store.journalSigned({
      actionId: intent.actionId,
      accountId: intent.accountId,
      chain: intent.chain,
      txHash,
      blockNumber: status.blockNumber,
      status: status.state,
      feeWei,
      l1FeeWei,
      sponsor,
    });
  }
  return settled;
}

export function createSigningPipeline(deps: PipelineDeps) {
  const queue = deps.nonceQueue ?? new SerialNonceQueue();

  async function queryStatus(
    handleId: string,
    handleKind: "tx" | "userOp" | undefined,
    chain: Caip2,
    txHash?: Hex,
    broadcast?: "host" | "provider",
    resend?: { signedBytes?: Hex; from: Hex },
  ): Promise<SendStatus> {
    const useHostRpc =
      broadcast === "host" ||
      (broadcast === undefined &&
        handleKind !== "userOp" &&
        deps.provider.descriptor.broadcastByChain(chain) === "host");
    if (useHostRpc) {
      const node = deps.node(chain);
      if (node) {
        const ct = chainTypeOf(chain);
        const res = resend?.signedBytes
          ? await ct.resend({ node, handle: handleId, signedBytes: resend.signedBytes })
          : await ct.status({ node, handle: handleId });
        return res.status;
      }
    }
    return deps.provider.status(handleId, chain);
  }

  async function finalizeAndJournal(intent: WalletSendIntent, status: SendStatus, sponsor?: string) {
    settleSend(deps.store, intent, status, sponsor);
  }

  async function sign(req: SignRequest): Promise<SignOutcome> {
    const now = req.nowMs ?? Date.now();

    // 1. Verify active door invocation, action state === "sent", orb & trusted release hash match.
    const action = deps.getAction(req.actionId);
    if (!action || !action.inDoorInvocation) {
      throw new WalletSignRefused("no_action", "no active door invocation for this action");
    }
    if (action.state !== "sent") {
      throw new WalletSignRefused("action_not_sent", `action ${req.actionId} is in state "${action.state}", expected "sent"`);
    }
    if (action.releaseHash !== action.trustedReleaseHash) {
      throw new WalletSignRefused("untrusted_release", "release hash does not match trusted release");
    }

    // 2. Refuse paper sector or test mode (H15).
    if (action.sectorMode !== "live" || action.isTest) {
      throw new WalletSignRefused("paper_or_test", "wallet signing is refused in paper sector or test mode");
    }

    const isRiskReducing = Boolean(action.riskReducing || action.limits?.riskReducing);

    // 3. Check kill switch (`freeze` refuses everything; `reduce` allows only risk-reducing actions).
    const kill = deps.getKillLevel(action.orbId);
    if (kill === "freeze") {
      throw new WalletSignRefused("kill_freeze", "kill switch is frozen: signing refused");
    }
    if (kill === "reduce" && !isRiskReducing) {
      throw new WalletSignRefused("kill_reduce", "kill switch is in reduce mode: only risk-reducing actions may sign");
    }

    if (req.calls.length === 0) {
      throw new WalletSignRefused("empty_calls", "cannot sign an empty call batch");
    }

    // M1: Chain orb trades MUST carry limits and an AgentixCheck contract.
    if (!action.limits) {
      throw new WalletSignRefused("no_limits", "chain orb trade requires swap limits");
    }
    if (!req.checkContract) {
      throw new WalletSignRefused(
        "no_check_contract",
        "cannot sign a swap without an AgentixCheck contract"
      );
    }

    // 4-7. Chain-type check, on-chain guard wrap, simulation, and flow/approval verification.
    const ct = chainTypeOf(req.chain);
    const checked = ct.check({
      payload: req.calls,
      limits: action.limits,
      allowedContracts: req.allowedContracts,
    });
    const wrappedCalls: Call[] = ct.guard({
      payload: req.calls,
      limits: action.limits,
      checked,
      settings: { checkContract: req.checkContract },
    });

    // Simulate as ONE call on the chain list's node (with 7702 delegation stateOverride when needed).
    const chainNode = deps.node(req.chain);
    if (!chainNode) {
      throw new WalletSignRefused("no_node", `no node configured for ${req.chain}`);
    }
    const sim = await ct.simulate({
      node: chainNode,
      account: req.account,
      payload: wrappedCalls,
      guard: req.delegateContract ? { delegateContract: req.delegateContract } : undefined,
    });
    if (!sim.ok) {
      throw new WalletSignRefused(
        "simulation_failed",
        `simulation reverted: ${sim.revertReason ?? "unknown"}`
      );
    }

    ct.verify({
      sim,
      limits: action.limits,
      allowedContracts: req.allowedContracts,
    });

    // 8-10. Serialize per (account, chain) via SerialNonceQueue.
    // Final re-check of kill switch, action state, and expiry happens INSIDE the queue,
    // right before engine.prepare(), so nothing queued behind a slow tx signs after a kill or expiry.
    const queueKey = `${req.account.address.toLowerCase()}:${req.chain}`;
    return queue.enqueue(queueKey, async () => {
      const checkNow = req.nowMs ?? Date.now();
      const killNow = deps.getKillLevel(action.orbId);
      if (killNow === "freeze" || (killNow === "reduce" && !isRiskReducing)) {
        throw new WalletSignRefused("kill_recheck_failed", `kill switch changed to ${killNow} before signing`);
      }
      const actionNow = deps.getAction(req.actionId);
      if (!actionNow || actionNow.state !== "sent") {
        throw new WalletSignRefused("action_recheck_failed", "action is no longer in sent state");
      }
      if (action.limits?.expiry !== undefined && checkNow > action.limits.expiry) {
        throw new WalletSignRefused("action_expired", "action has expired");
      }

      const intentHash = computeIntentHash(req.actionId, req.chain, req.calls);
      const { intent, created } = deps.store.reserveAndPersistIntent({
        actionId: req.actionId,
        accountId: req.accountId,
        chain: req.chain,
        intentHash,
        ...(req.requestId ? { requestId: req.requestId } : {}),
        budgetAsset: action.limits?.inAsset,
        budgetAmount: action.limits?.maxIn,
        maxActionBudget: action.limits?.maxIn,
      });

      // Crash/retry deduplication (wallet.4): never sign a second transaction for the same intent.
      if (!created && intent.handleId) {
        const status = await queryStatus(intent.handleId, intent.handleKind, req.chain, intent.txHash, undefined, {
          signedBytes: intent.signedBytes,
          from: req.account.address,
        });
        await finalizeAndJournal(intent, status, req.sponsor);
        return {
          intentId: intent.id,
          intentHash,
          handleId: intent.handleId,
          txHash: status.txHash ?? intent.txHash,
          status,
          wrappedCalls,
          deduplicated: true,
        };
      }

      const broadcastMode = deps.provider.descriptor.broadcastByChain(req.chain);
      let handleKind: "tx" | "userOp" = broadcastMode === "provider" ? "userOp" : "tx";
      let submittedId: string;
      let submittedTxHash: Hex | undefined;
      let afterPrepareIntent: WalletSendIntent = intent;

      if (broadcastMode === "host") {
        let signed;
        try {
          if (!deps.provider.sign) {
            throw new WalletSignRefused("provider_missing_sign", `provider "${deps.provider.descriptor.id}" does not implement sign()`);
          }
          const nonce = await ct.nextNonce({ node: chainNode, account: req.account });
          let authorizationList: Eip7702Authorization[] | undefined;
          if (req.account.accountType === "eip7702" && req.delegateContract) {
            const chainIdNum = parseEip155ChainId(req.chain);
            if (chainIdNum !== null) {
              authorizationList = [
                {
                  chainId: chainIdNum,
                  address: req.delegateContract,
                  nonce: (typeof nonce === "number" ? nonce : 0) + 1,
                },
              ];
            }
          }
          const gasParams = await ct.estimateFee({ node: chainNode });
          const simGasUsed =
            sim && typeof sim === "object" && "gasUsed" in sim && typeof (sim as { gasUsed?: unknown }).gasUsed === "bigint"
              ? (sim as { gasUsed: bigint }).gasUsed
              : undefined;
          let gasLimit: bigint | undefined;
          if (simGasUsed !== undefined && simGasUsed > 0n) {
            const buffered = (simGasUsed * 13n) / 10n + (authorizationList?.length ? 60_000n : 30_000n);
            gasLimit = buffered > 250_000n ? buffered : 250_000n;
          }
          const fees = gasLimit !== undefined ? { ...gasParams, gasLimit } : gasParams;
          const unsigned = await ct.build({
            node: chainNode,
            account: req.account,
            network: req.chain,
            payload: wrappedCalls,
            nonce,
            fees,
            authorization: authorizationList,
          });
          signed = await deps.provider.sign(req.account.family, unsigned);
        } catch (err) {
          deps.store.releaseBudget?.(intent.id);
          deps.store.updateIntent(intent.id, { state: "failed" });
          throw err;
        }

        // Persist lookup id + signedBytes BEFORE submit (wallet.4).
        deps.store.updateIntent(intent.id, {
          state: "signing",
          handleKind: "tx",
          handleId: signed.id,
          signedBytes: signed.signedBytes,
          txHash: signed.id,
        });
        afterPrepareIntent = {
          ...intent,
          state: "signing",
          handleKind: "tx",
          handleId: signed.id,
          signedBytes: signed.signedBytes,
          txHash: signed.id,
        };
        deps.onAfterPrepare?.(afterPrepareIntent);

        submittedTxHash = signed.id;
        try {
          const submittedHandle = await ct.submit({ node: chainNode, signedBytes: signed.signedBytes });
          submittedId = submittedHandle;
          if (submittedHandle.startsWith("0x")) {
            submittedTxHash = `0x${submittedHandle.slice(2)}`;
          }
        } catch (err) {
          // The node may have it anyway (a timeout), or have refused it for good (funds, nonce). Ask once:
          // known or mined means it went; refused means this send failed and its budget frees.
          const after = await ct.resend({
            node: chainNode,
            handle: signed.id,
            signedBytes: signed.signedBytes,
          });
          if (after.status.state === "failed") {
            deps.store.updateIntent(intent.id, { state: "failed" });
            throw err;
          }
          submittedId = signed.id;
          submittedTxHash = signed.id;
        }
      } else {
        let sent;
        try {
          if (!deps.provider.send) {
            throw new WalletSignRefused("provider_missing_send", `provider "${deps.provider.descriptor.id}" does not implement send()`);
          }
          sent = await deps.provider.send({
            chainType: req.account.family,
            network: req.chain,
            account: req.account,
            payload: wrappedCalls,
            sponsor: req.sponsor,
            onPrepared: ({ id }) => {
              handleKind = "userOp";
              deps.store.updateIntent(intent.id, {
                state: "signing",
                handleKind: "userOp",
                handleId: id,
              });
              afterPrepareIntent = {
                ...intent,
                state: "signing",
                handleKind: "userOp",
                handleId: id,
              };
              deps.onAfterPrepare?.(afterPrepareIntent);
            },
          });
        } catch (err) {
          if (afterPrepareIntent.state !== "signing") {
            deps.store.releaseBudget?.(intent.id);
            deps.store.updateIntent(intent.id, { state: "failed" });
          }
          throw err;
        }
        submittedId = sent.id;
      }

      deps.store.updateIntent(intent.id, {
        state: "submitted",
        handleId: submittedId,
        txHash: submittedTxHash,
      });
      const afterSubmitIntent: WalletSendIntent = {
        ...afterPrepareIntent,
        state: "submitted",
        handleId: submittedId,
        txHash: submittedTxHash,
      };
      deps.onAfterSubmit?.(afterSubmitIntent);

      const status = await queryStatus(
        submittedId,
        handleKind,
        req.chain,
        submittedTxHash,
        broadcastMode,
      );
      await finalizeAndJournal(afterSubmitIntent, status, req.sponsor);

      return {
        intentId: intent.id,
        intentHash,
        handleId: submittedId,
        txHash: status.txHash ?? submittedTxHash,
        status,
        wrappedCalls,
        deduplicated: false,
      };
    });
  }

  /**
   * Restart recovery (wallet.4): query status(id) for any signing/submitted intent without re-sending.
   */
  async function recoverPendingSends(): Promise<WalletSendIntent[]> {
    const pending = deps.store.getPendingIntents();
    const recovered: WalletSendIntent[] = [];
    for (const intent of pending) {
      if (!intent.handleId) continue;
      const status = await queryStatus(
        intent.handleId,
        intent.handleKind,
        intent.chain,
        intent.txHash,
        undefined,
        intent.signedBytes ? { signedBytes: intent.signedBytes, from: "0x" } : undefined,
      );
      const state = settleSend(deps.store, intent, status, intent.sponsor);
      recovered.push({ ...intent, txHash: status.txHash ?? intent.txHash, state });
    }
    return recovered;
  }

  return { sign, recoverPendingSends };
}
