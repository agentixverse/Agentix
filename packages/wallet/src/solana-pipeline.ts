/**
 * Typed Solana Wire-Transaction Signing Pipeline (`packages/wallet/src/solana-pipeline.ts`).
 *
 * Venue-agnostic Solana signing path per Build Plan 12.9 (Decisions 81 & 84):
 * 1. Active Door invocation, action state === "sent", trusted release hash match.
 * 2. Live sector only (refuse paper / test mode).
 * 3. Kill switch (`freeze` refuses all; `reduce` allows only risk-reducing actions).
 * 4. Decode exact Solana wire transaction: refuse ALTs, verify orb is required signer,
 *    verify every instruction's program address against `sign.contracts` for this network.
 * 5. Simulate exact wire transaction on configured Solana node before signing.
 * 6. Serialize per `(orbAddress, network)`: re-check kill switch & action state right before signing.
 * 7. Reserve & persist send intent keyed by exact message bytes; recover/deduplicate on retry.
 * 8. Sign exact `messageBytes` via provider, persist `signedBytes` + base58 signature BEFORE broadcast,
 *    and (for `signAndSend`) submit via configured Solana node & query status / settle.
 *    For `signTransaction` (co-signed flows), return the signed wire tx bound to that exact message.
 */
import { createHash } from "node:crypto";
import type { AccountRef, Caip2, ProviderSession, SendStatus } from "./provider";
import {
  encodeSolanaBase58,
  inspectSolanaWireTransaction,
  simulateSolanaWireTransaction,
  solana,
  type SolanaSignAndSendOptions,
} from "./chain-types/solana";
import { WalletSignRefused, type ChainNode } from "./chain-types/types";
import {
  SerialNonceQueue,
  settleSend,
  type ActionContext,
  type KillLevel,
  type PipelineStore,
  type WalletSendIntent,
} from "./pipeline";

export interface SolanaSignPipelineDeps {
  getAction: (actionId: string) => ActionContext | null;
  getKillLevel: (orbId: number) => KillLevel;
  provider: ProviderSession;
  store: PipelineStore;
  node: (network: Caip2) => ChainNode | null;
  nonceQueue?: SerialNonceQueue;
  /** Optional test hook fired after signedBytes are persisted and before broadcast. */
  onAfterPrepare?: (intent: WalletSendIntent) => void;
  /** Optional test hook fired after broadcast succeeds. */
  onAfterSubmit?: (intent: WalletSendIntent) => void;
}

export interface SolanaWireSignRequest {
  mode: "signAndSend" | "signTransaction";
  actionId: string;
  account: AccountRef;
  accountId: string;
  network: Caip2;
  txBase64: string;
  allowedContracts: readonly string[];
  options?: SolanaSignAndSendOptions;
}

export interface SolanaWireSignOutcome {
  intentId: string;
  intentHash: string;
  signature: string;
  signedTransaction: string;
  status: SendStatus;
  deduplicated: boolean;
}

function hexToBase64(hex: string | undefined): string {
  if (!hex) return "";
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  return Buffer.from(clean, "hex").toString("base64");
}

function computeSolanaIntentHash(
  actionId: string,
  network: Caip2,
  mode: "signAndSend" | "signTransaction",
  messageBytes: Uint8Array,
): string {
  return createHash("sha256")
    .update(`solana:${actionId}:${network}:${mode}:`)
    .update(messageBytes)
    .digest("hex");
}

/**
 * Extracts the canonical base58 transaction signature from the assembled wire bytes:
 * slot 0 when non-zero (Solana's transaction ID), else the orb's signature from `signedIdHex`.
 */
function extractCanonicalBase58Signature(signedBytesHex: string, signedIdHex: string): string {
  const wire = Buffer.from(signedBytesHex.replace(/^0x/i, ""), "hex");
  // Skip compact-u16 signature count (1 byte for count < 128).
  let pos = 0;
  while (pos < 3 && pos < wire.length) {
    const b = wire[pos++]!;
    if ((b & 0x80) === 0) break;
  }
  if (pos + 64 <= wire.length) {
    const firstSig = wire.subarray(pos, pos + 64);
    if (firstSig.some((b) => b !== 0)) {
      return encodeSolanaBase58(firstSig);
    }
  }
  const orbSig = Buffer.from(signedIdHex.replace(/^0x/i, ""), "hex");
  return encodeSolanaBase58(orbSig);
}

export function createSolanaSigningPipeline(deps: SolanaSignPipelineDeps) {
  const queue = deps.nonceQueue ?? new SerialNonceQueue();

  async function execute(req: SolanaWireSignRequest): Promise<SolanaWireSignOutcome> {
    // 1. Active door invocation, action state === "sent", trusted release hash match.
    const action = deps.getAction(req.actionId);
    if (!action || !action.inDoorInvocation) {
      throw new WalletSignRefused("no_action", "no active door invocation for this action");
    }
    if (action.state !== "sent") {
      throw new WalletSignRefused(
        "action_not_sent",
        `action ${req.actionId} is in state "${action.state}", expected "sent"`,
      );
    }
    if (action.releaseHash !== action.trustedReleaseHash) {
      throw new WalletSignRefused("untrusted_release", "release hash does not match trusted release");
    }

    // 2. Live sector only (refuse paper / test mode).
    if (action.sectorMode !== "live" || action.isTest) {
      throw new WalletSignRefused("paper_or_test", "wallet signing is refused in paper sector or test mode");
    }

    const isRiskReducing = Boolean(action.riskReducing || action.limits?.riskReducing);

    // 3. Kill switch (`freeze` blocks all; `reduce` allows only risk-reducing actions).
    const kill = deps.getKillLevel(action.orbId);
    if (kill === "freeze") {
      throw new WalletSignRefused("kill_freeze", "kill switch is frozen: signing refused");
    }
    if (kill === "reduce" && !isRiskReducing) {
      throw new WalletSignRefused(
        "kill_reduce",
        "kill switch is in reduce mode: only risk-reducing actions may sign",
      );
    }

    // 4. Decode exact wire transaction: refuse ALTs, verify signer, verify every program target in sign.contracts.
    const inspected = inspectSolanaWireTransaction({
      txBase64: req.txBase64,
      expectedSigner: req.account.address,
      allowedContracts: req.allowedContracts,
    });

    // 5. Simulate exact wire transaction on configured Solana node before signing.
    const chainNode = deps.node(req.network);
    if (!chainNode) {
      throw new WalletSignRefused("no_node", `no Solana RPC node configured for ${req.network}`);
    }
    await simulateSolanaWireTransaction({
      node: chainNode,
      txBase64: req.txBase64,
    });

    // 6. Serialize per (orbAddress, network) and re-check kill/action immediately before signing.
    const queueKey = `${req.account.address}:${req.network}`;
    return queue.enqueue(queueKey, async () => {
      const killNow = deps.getKillLevel(action.orbId);
      if (killNow === "freeze" || (killNow === "reduce" && !isRiskReducing)) {
        throw new WalletSignRefused(
          "kill_recheck_failed",
          `kill switch changed to ${killNow} before signing`,
        );
      }
      const actionNow = deps.getAction(req.actionId);
      if (!actionNow || actionNow.state !== "sent") {
        throw new WalletSignRefused("action_recheck_failed", "action is no longer in sent state");
      }

      const intentHash = computeSolanaIntentHash(
        req.actionId,
        req.network,
        req.mode,
        inspected.messageBytes,
      );
      const { intent, created } = deps.store.reserveAndPersistIntent({
        actionId: req.actionId,
        accountId: req.accountId,
        chain: req.network,
        intentHash,
      });

      // Crash/retry recovery: never sign a second tx for the same exact message.
      if (!created && intent.handleId) {
        if (req.mode === "signTransaction" || intent.handleKind === "signOnly") {
          return {
            intentId: intent.id,
            intentHash,
            signature: intent.handleId,
            signedTransaction: hexToBase64(intent.signedBytes),
            status: { id: intent.handleId, state: "pending" },
            deduplicated: true,
          };
        }
        try {
          const res =
            intent.state !== "signing"
              ? await solana.status({
                  node: chainNode,
                  handle: intent.handleId,
                })
              : await solana.resend({
                  node: chainNode,
                  handle: intent.handleId,
                  signedBytes: intent.signedBytes,
                });
          settleSend(deps.store, intent, res.status);
          return {
            intentId: intent.id,
            intentHash,
            signature: intent.handleId,
            signedTransaction: hexToBase64(intent.signedBytes),
            status: res.status,
            deduplicated: true,
          };
        } catch (err) {
          if (intent.state === "submitted") {
            return {
              intentId: intent.id,
              intentHash,
              signature: intent.handleId,
              signedTransaction: hexToBase64(intent.signedBytes),
              status: { id: intent.handleId, state: "pending" },
              deduplicated: true,
            };
          }
          throw err;
        }
      }

      if (!deps.provider.sign) {
        deps.store.releaseBudget?.(intent.id);
        deps.store.updateIntent(intent.id, { state: "failed" });
        throw new WalletSignRefused(
          "provider_missing_sign",
          `provider "${deps.provider.descriptor.id}" does not implement sign()`,
        );
      }

      let signed;
      try {
        signed = await deps.provider.sign("solana", {
          account: req.account,
          network: req.network,
          messageBytes: inspected.messageBytes,
          wireTransactionBytes: inspected.wireBytes,
          signerIndex: inspected.signerIndex,
          numRequiredSignatures: inspected.numRequiredSignatures,
        });
      } catch (err) {
        deps.store.releaseBudget?.(intent.id);
        deps.store.updateIntent(intent.id, { state: "failed" });
        throw err;
      }

      const base58Sig = extractCanonicalBase58Signature(signed.signedBytes, signed.id);
      const signedWireBase64 = hexToBase64(signed.signedBytes);

      const handleKind = req.mode === "signTransaction" ? "signOnly" : "tx";

      // Persist signedBytes + handle BEFORE broadcast so crash recovery can resubmit the exact bytes
      // (or, for signOnly, never broadcast on restart).
      deps.store.updateIntent(intent.id, {
        state: "signing",
        handleKind,
        handleId: base58Sig,
        signedBytes: signed.signedBytes,
      });
      const afterPrepareIntent: WalletSendIntent = {
        ...intent,
        state: "signing",
        handleKind,
        handleId: base58Sig,
        signedBytes: signed.signedBytes,
      };
      deps.onAfterPrepare?.(afterPrepareIntent);

      if (req.mode === "signTransaction") {
        // Co-signed flow: return signed wire bytes bound to this exact message without host broadcast.
        deps.store.updateIntent(intent.id, {
          state: "submitted",
          handleKind: "signOnly",
          handleId: base58Sig,
        });
        return {
          intentId: intent.id,
          intentHash,
          signature: base58Sig,
          signedTransaction: signedWireBase64,
          status: { id: base58Sig, state: "pending" },
          deduplicated: false,
        };
      }

      let submittedSig = base58Sig;
      try {
        submittedSig = await solana.submit({
          node: chainNode,
          signedBytes: signed.signedBytes,
        });
      } catch (err) {
        // Re-check node once: if already known/processed, keep going; if permanently failed, mark failed.
        const after = await solana.resend({
          node: chainNode,
          handle: base58Sig,
          signedBytes: signed.signedBytes,
        });
        if (after.status.state === "failed") {
          deps.store.updateIntent(intent.id, { state: "failed" });
          throw err;
        }
        submittedSig = base58Sig;
      }

      deps.store.updateIntent(intent.id, {
        state: "submitted",
        handleId: submittedSig,
      });
      const afterSubmitIntent: WalletSendIntent = {
        ...afterPrepareIntent,
        state: "submitted",
        handleId: submittedSig,
      };
      deps.onAfterSubmit?.(afterSubmitIntent);

      let finalStatus: SendStatus = { id: submittedSig, state: "pending" };
      try {
        const statusRes = await solana.status({
          node: chainNode,
          handle: submittedSig,
        });
        settleSend(deps.store, afterSubmitIntent, statusRes.status);
        finalStatus = statusRes.status;
      } catch {
        // Submit already succeeded and state: "submitted" + submittedSig are persisted.
        // Do not throw on transient post-submit status RPC failure.
      }

      return {
        intentId: intent.id,
        intentHash,
        signature: submittedSig,
        signedTransaction: signedWireBase64,
        status: finalStatus,
        deduplicated: false,
      };
    });
  }

  /** Restart recovery: queries status / resends persisted Solana signed bytes without re-signing. */
  async function recoverPendingSends(): Promise<WalletSendIntent[]> {
    const pending = deps.store.getPendingIntents().filter((i) => i.chain.startsWith("solana:"));
    const recovered: WalletSendIntent[] = [];
    for (const intent of pending) {
      if (!intent.handleId) continue;
      const chainNode = deps.node(intent.chain);
      if (!chainNode) continue;
      const res =
        intent.handleKind === "signOnly"
          ? await solana.status({
              node: chainNode,
              handle: intent.handleId,
            })
          : await solana.resend({
              node: chainNode,
              handle: intent.handleId,
              signedBytes: intent.signedBytes,
            });
      const state = settleSend(deps.store, intent, res.status, intent.sponsor);
      recovered.push({ ...intent, state });
    }
    return recovered;
  }

  return { execute, recoverPendingSends };
}
