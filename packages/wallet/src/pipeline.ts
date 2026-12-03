/**
 * 12.3a Signing Pipeline (`packages/wallet/src/pipeline.ts`).
 * Owns: wallet_sends
 * Today: host-old/src/wallet/sign-handler.ts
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
  type EngineSession,
  type Hex,
  type SendStatus,
} from "./engine";
import {
  encodeAssertAllowanceZeroCall,
  encodeAssertMinDeltaCall,
  encodeSnapshotCall,
} from "./check-contract";

export const NATIVE_TOKEN: Hex = "0x0000000000000000000000000000000000000000";

export function encodeErc20Approve(spender: Hex, amount: bigint): Hex {
  const addr = spender.replace(/^0x/i, "").toLowerCase().padStart(64, "0");
  const amt = amount.toString(16).padStart(64, "0");
  return `0x095ea7b3${addr}${amt}` as Hex;
}

export class WalletSignRefused extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "WalletSignRefused";
    this.code = code;
  }
}

export type KillLevel = "none" | "reduce" | "freeze";

export interface SwapLimits {
  inAsset: Hex;
  outAsset: Hex;
  maxIn: bigint;
  minOut: bigint;
  expiry?: number;
  riskReducing?: boolean;
}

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

export interface WalletSendIntent {
  id: string;
  actionId: string;
  seq: number;
  accountId: string;
  chain: Caip2;
  intentHash: string;
  budgetAsset?: Hex;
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
    budgetAsset?: Hex;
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
  calls: Call[];
  allowedContracts: readonly Hex[];
  checkContract?: Hex;
  delegateContract?: Hex;
  sponsor?: string;
  nowMs?: number;
}

export interface PipelineDeps {
  getAction: (actionId: string) => ActionContext | null;
  getKillLevel: (orbId: number) => KillLevel;
  engine: EngineSession;
  store: PipelineStore;
  simulate: (input: {
    account: AccountRef;
    chain: Caip2;
    calls: Call[];
    delegateContract?: Hex;
  }) => Promise<SimulationResult>;
  /** Shared per-(account, chain) serial nonce queue (defaults to a local queue if omitted). */
  nonceQueue?: SerialNonceQueue;
  getNextNonce?: (account: AccountRef, chain: Caip2) => Promise<number>;
  /** Check whether an EIP-7702 account already has delegation code pointing to `delegateContract`. */
  isDelegated?: (account: AccountRef, chain: Caip2, delegateContract: Hex) => Promise<boolean>;
  /** Fetch live gas limit and EIP-1559 fee parameters from the chain RPC before signing. */
  getGasParams?: (input: {
    account: AccountRef;
    chain: Caip2;
    calls: Call[];
    delegateContract?: Hex;
    authorizationList?: Eip7702Authorization[];
  }) => Promise<{
    gasLimit?: bigint;
    maxFeePerGas?: bigint;
    maxPriorityFeePerGas?: bigint;
  }>;
  /** Broadcast signed raw transaction bytes when `prepared.broadcast === "host"`. */
  broadcastRawTransaction?: (signedBytes: Hex, chain: Caip2) => Promise<Hex>;
  /**
   * Query on-chain receipt status for host-broadcast transactions (`handleKind === "tx"`). Given the stored
   * signed bytes, a tx the node doesn't know is sent again (the same bytes, so it can't double-spend), and one
   * whose nonce was used by another tx comes back `failed`.
   */
  getTxStatus?: (txHash: Hex, chain: Caip2, resend?: { signedBytes?: Hex; from: Hex }) => Promise<SendStatus>;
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

const ERC20_APPROVE_SELECTOR = "0x095ea7b3";

interface DecodedApprove {
  token: Hex;
  spender: Hex;
  amount: bigint;
}

function normalizeAddr(addr: string): string {
  return addr.toLowerCase();
}

export function decodeErc20Approve(call: Call): DecodedApprove | null {
  if (!call.data || call.data.length < 10 + 64 + 64) return null;
  if (call.data.slice(0, 10).toLowerCase() !== ERC20_APPROVE_SELECTOR) return null;
  const spenderHex = `0x${call.data.slice(10 + 24, 10 + 64)}` as Hex;
  const amountHex = `0x${call.data.slice(10 + 64, 10 + 128)}`;
  return {
    token: call.to,
    spender: spenderHex,
    amount: BigInt(amountHex),
  };
}

export function computeIntentHash(actionId: string, chain: Caip2, calls: readonly Call[]): string {
  const canonical = JSON.stringify({
    actionId,
    chain,
    calls: calls.map((c) => ({
      to: c.to.toLowerCase(),
      data: (c.data ?? "0x").toLowerCase(),
      value: (c.value ?? 0n).toString(),
    })),
  });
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
  const budgetUsed = new Map<string, bigint>();
  const journal: WalletSignedJournalEntry[] = [];
  let seqCounter = 0;

  return {
    intents,
    journal,
    reserveAndPersistIntent(input) {
      const existingId = byHash.get(input.intentHash);
      if (existingId) {
        return { intent: intents.get(existingId)!, created: false };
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
        budgetAsset: input.budgetAsset,
        budgetAmount: input.budgetAmount,
        state: "reserved",
      };
      intents.set(intent.id, intent);
      byHash.set(input.intentHash, intent.id);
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
    broadcast?: "host" | "engine",
    resend?: { signedBytes?: Hex; from: Hex },
  ): Promise<SendStatus> {
    const useHostRpc =
      broadcast === "host" ||
      (broadcast === undefined &&
        handleKind !== "userOp" &&
        deps.engine.descriptor.broadcastByChain(chain) === "host");
    if (useHostRpc && deps.getTxStatus) {
      const lookup = txHash ?? (handleId.startsWith("0x") ? (handleId as Hex) : undefined);
      if (lookup) {
        return deps.getTxStatus(lookup, chain, resend);
      }
    }
    return deps.engine.status(handleId, chain);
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

    // 4. Check every call target and approval spender in thread calls is in `sign.contracts`.
    const allowedSet = new Set(req.allowedContracts.map(normalizeAddr));
    const approvals: DecodedApprove[] = [];

    for (const call of req.calls) {
      if (!allowedSet.has(normalizeAddr(call.to))) {
        throw new WalletSignRefused(
          "contract_not_allowed",
          `call target ${call.to} is outside sign.contracts`
        );
      }
      const decoded = decodeErc20Approve(call);
      if (decoded) {
        if (!allowedSet.has(normalizeAddr(decoded.spender))) {
          throw new WalletSignRefused(
            "spender_not_allowed",
            `approval spender ${decoded.spender} is outside sign.contracts`
          );
        }
        approvals.push(decoded);
      }
    }

    // 5. Approvals allowed ONLY inside a batch that also spends them (calls.length >= 2),
    //    for exact amount <= max_in.
    if (approvals.length > 0) {
      if (req.calls.length < 2) {
        throw new WalletSignRefused(
          "standalone_approve",
          "send it with its swap in one wallet_sendCalls"
        );
      }
      if (action.limits) {
        for (const app of approvals) {
          if (app.amount > action.limits.maxIn) {
            throw new WalletSignRefused(
              "approval_exceeds_max_in",
              `approval amount ${app.amount} exceeds max_in ${action.limits.maxIn}`
            );
          }
        }
      }
    }

    // 6. Wrap swaps with AgentixCheck:
    //    [snapshot(out_asset), ...threadCalls, approve(spender, 0) + assertAllowanceZero(token, spender), assertMinDelta(out_asset, min_out)]
    const wrappedCalls: Call[] = [];
    if (action.limits && req.checkContract) {
      wrappedCalls.push({
        to: req.checkContract,
        data: encodeSnapshotCall(action.limits.outAsset),
        value: 0n,
      });
    }
    wrappedCalls.push(...req.calls);
    if (req.checkContract) {
      for (const app of approvals) {
        wrappedCalls.push({
          to: app.token,
          data: encodeErc20Approve(app.spender, 0n),
          value: 0n,
        });
        wrappedCalls.push({
          to: req.checkContract,
          data: encodeAssertAllowanceZeroCall(app.token, app.spender),
          value: 0n,
        });
      }
      if (action.limits) {
        wrappedCalls.push({
          to: req.checkContract,
          data: encodeAssertMinDeltaCall(action.limits.outAsset, action.limits.minOut),
          value: 0n,
        });
      }
    }

    // Simulate as ONE call on the chain list's node (with 7702 delegation stateOverride when needed).
    const sim = await deps.simulate({
      account: req.account,
      chain: req.chain,
      calls: wrappedCalls,
      delegateContract: req.delegateContract,
    });
    if (!sim.ok) {
      throw new WalletSignRefused(
        "simulation_failed",
        `simulation reverted: ${sim.revertReason ?? "unknown"}`
      );
    }

    // 7. Verify outflows <= max_in of in_asset, inflows are out_asset, and decoded approvals match.
    if (action.limits) {
      const inKey = normalizeAddr(action.limits.inAsset);
      const outKey = normalizeAddr(action.limits.outAsset);
      for (const [asset, amt] of Object.entries(sim.outflows)) {
        if (amt <= 0n) continue;
        if (normalizeAddr(asset) !== inKey) {
          throw new WalletSignRefused("unexpected_outflow", `unexpected outflow of asset ${asset}`);
        }
        if (amt > action.limits.maxIn) {
          throw new WalletSignRefused(
            "outflow_exceeds_max_in",
            `simulated outflow ${amt} exceeds max_in ${action.limits.maxIn}`
          );
        }
      }
      for (const [asset, amt] of Object.entries(sim.inflows)) {
        if (amt <= 0n) continue;
        if (normalizeAddr(asset) !== outKey) {
          throw new WalletSignRefused("unexpected_inflow", `unexpected inflow of asset ${asset}`);
        }
      }
      const received = sim.inflows[action.limits.outAsset] ?? sim.inflows[outKey] ?? 0n;
      if (received < action.limits.minOut) {
        throw new WalletSignRefused(
          "inflow_below_min_out",
          `simulated inflow ${received} is below min_out ${action.limits.minOut}`
        );
      }
    }

    if (sim.approvals) {
      for (const ev of sim.approvals) {
        if (ev.amount === 0n) continue;
        if (!allowedSet.has(normalizeAddr(ev.spender))) {
          throw new WalletSignRefused("approval_event_unallowed", `approval event for unallowed spender ${ev.spender}`);
        }
        if (action.limits && ev.amount > action.limits.maxIn) {
          throw new WalletSignRefused("approval_event_exceeds_max_in", `approval event amount ${ev.amount} exceeds max_in`);
        }
      }
    }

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

      const nonce = deps.getNextNonce ? await deps.getNextNonce(req.account, req.chain) : undefined;

      // Build EIP-7702 self-delegation authorization when needed (auth.nonce = tx.nonce + 1 per EIP-7702).
      let authorizationList: Eip7702Authorization[] | undefined;
      if (req.account.accountType === "eip7702" && req.delegateContract) {
        const chainIdNum = parseEip155ChainId(req.chain);
        const alreadyDelegated = deps.isDelegated
          ? await deps.isDelegated(req.account, req.chain, req.delegateContract)
          : false;
        if (!alreadyDelegated && chainIdNum !== null) {
          authorizationList = [
            {
              chainId: chainIdNum,
              address: req.delegateContract,
              nonce: (nonce ?? 0) + 1,
            },
          ];
        }
      }

      const gasParams = deps.getGasParams
        ? await deps.getGasParams({
            account: req.account,
            chain: req.chain,
            calls: wrappedCalls,
            delegateContract: req.delegateContract,
            authorizationList,
          })
        : undefined;

      let prepared;
      try {
        prepared = await deps.engine.prepare({
          account: req.account,
          chain: req.chain,
          calls: wrappedCalls,
          nonce,
          maxFeePerGas: gasParams?.maxFeePerGas,
          maxPriorityFeePerGas: gasParams?.maxPriorityFeePerGas,
          gasLimit: gasParams?.gasLimit,
          authorizationList,
          sponsor: req.sponsor,
        });
      } catch (err) {
        deps.store.releaseBudget?.(intent.id);
        deps.store.updateIntent(intent.id, { state: "failed" });
        throw err;
      }

      const handleKind: "tx" | "userOp" = prepared.userOpHash ? "userOp" : "tx";

      // Persist lookup id + signedBytes BEFORE submit (wallet.4).
      deps.store.updateIntent(intent.id, {
        state: "signing",
        handleKind,
        handleId: prepared.id,
        signedBytes: prepared.signedBytes,
        txHash: prepared.txHash,
      });
      const afterPrepareIntent: WalletSendIntent = {
        ...intent,
        state: "signing",
        handleKind,
        handleId: prepared.id,
        signedBytes: prepared.signedBytes,
        txHash: prepared.txHash,
      };
      deps.onAfterPrepare?.(afterPrepareIntent);

      let submittedId: string;
      let submittedTxHash: Hex | undefined = prepared.txHash;
      if (prepared.broadcast === "host" && prepared.signedBytes && deps.broadcastRawTransaction) {
        try {
          submittedTxHash = await deps.broadcastRawTransaction(prepared.signedBytes, req.chain);
        } catch (err) {
          // The node may have it anyway (a timeout), or have refused it for good (funds, nonce). Ask once:
          // known or mined means it went; refused means this send failed and its budget frees.
          const lookup = prepared.txHash;
          const after = lookup && deps.getTxStatus
            ? await deps.getTxStatus(lookup, req.chain, { signedBytes: prepared.signedBytes, from: req.account.address })
            : undefined;
          if (!after || after.state === "failed") {
            deps.store.updateIntent(intent.id, { state: "failed" });
            throw err;
          }
          submittedTxHash = lookup;
        }
        submittedId = submittedTxHash ?? prepared.id;
      } else {
        const submitted = await deps.engine.submit(prepared);
        submittedId = submitted.id;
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
        prepared.broadcast,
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
      const status = await queryStatus(intent.handleId, intent.handleKind, intent.chain, intent.txHash);
      const state = settleSend(deps.store, intent, status, intent.sponsor);
      recovered.push({ ...intent, txHash: status.txHash ?? intent.txHash, state });
    }
    return recovered;
  }

  return { sign, recoverPendingSends };
}
