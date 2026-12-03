import { randomUUID } from "node:crypto";
import type { Caip2, Call, EngineSession, Hex, SendStatus } from "../engine";
import { chainTypeOf } from "../chain-types";
import type { ChainAsset, ChainNode, ChainReceipt, ChainType } from "../chain-types/types";
import { computeIntentHash, SerialNonceQueue, settledStateOf } from "../pipeline";
import {
  ALLOWLIST_WAIT_MS,
  toAccountRef,
  WalletCallRefused,
  type WalletDeps,
  type WalletSendRecord,
} from "./types";

const DEFAULT_RECEIPT_TIMEOUT_MS = 60_000;
const RECEIPT_POLL_INTERVAL_MS = 250;
const defaultNonceQueue = new SerialNonceQueue();

export interface TransferInput {
  transferId?: string;
  sectorId: number;
  from: { addressId: string };
  to: { addressId: string } | { external: string };
  network: Caip2;
  asset: ChainAsset;
  amount: bigint;
  decimals?: number;
  receiptTimeoutMs?: number;
  pollIntervalMs?: number;
  now?: number;
}

export interface TransferResult {
  transferId: string;
  txHash: string;
  network: Caip2;
  asset: string;
  amount: bigint;
  decimals: number;
  fromAddress: string;
  toAddress: string;
  feeWei: bigint;
  l1FeeWei: bigint;
}

function ended(settled: "reverted" | "failed", message: string): WalletCallRefused {
  return new WalletCallRefused(502, `transfer_${settled}`, message, settled);
}


function computeReceiptFees(receipt: ChainReceipt): {
  gasUsed: bigint;
  feeWei: bigint;
  l1FeeWei: bigint;
} {
  const gasUsed = receipt.gasUsed ? BigInt(receipt.gasUsed) : 0n;
  const effectiveGasPrice = receipt.effectiveGasPrice ? BigInt(receipt.effectiveGasPrice) : 0n;
  const l1FeeWei = receipt.l1Fee ? BigInt(receipt.l1Fee) : 0n;
  return { gasUsed, feeWei: gasUsed * effectiveGasPrice + l1FeeWei, l1FeeWei };
}

async function waitForNodeReceipt(
  ct: ChainType<any, any, any, any>,
  node: ChainNode,
  handle: string,
  timeoutMs: number,
  pollIntervalMs: number,
): Promise<ChainReceipt> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const res = await ct.status({ node, handle });
    if (res.receipt) return res.receipt;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((r) => setTimeout(r, Math.min(pollIntervalMs, remaining)));
  }
  throw new WalletCallRefused(
    503,
    "receipt_timeout",
    `timed out waiting for transaction receipt (${handle})`,
  );
}

async function waitForEngineConfirmation(
  engine: EngineSession,
  handleId: string,
  network: Caip2,
  timeoutMs: number,
  pollIntervalMs: number,
): Promise<SendStatus> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const status = await engine.status(handleId, network);
    if (settledStateOf(status.state)) return status;
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((r) => setTimeout(r, Math.min(pollIntervalMs, remaining)));
  }
  throw new WalletCallRefused(
    503,
    "engine_timeout",
    `timed out waiting for engine transfer confirmation (${handleId})`,
  );
}

function settleOrUpdate(
  deps: WalletDeps,
  sendId: string,
  patch: Partial<WalletSendRecord>,
): boolean {
  if (deps.store.settleSend) {
    return deps.store.settleSend(sendId, patch);
  }
  deps.store.updateSend(sendId, patch);
  return true;
}

export async function transfer(
  deps: WalletDeps,
  input: TransferInput,
): Promise<TransferResult> {
  const now = input.now ?? (deps.now ? deps.now() : Date.now());
  const idGen = deps.idGenerator ?? randomUUID;
  const timeoutMs = input.receiptTimeoutMs ?? DEFAULT_RECEIPT_TIMEOUT_MS;
  const pollIntervalMs = input.pollIntervalMs ?? RECEIPT_POLL_INTERVAL_MS;

  if (input.amount <= 0n) {
    throw new WalletCallRefused(400, "invalid_amount", "transfer amount must be positive");
  }

  const fromAddr = deps.store.findAddress(input.from.addressId);
  if (!fromAddr || fromAddr.releasedAt !== null) {
    throw new WalletCallRefused(404, "address_not_found", `address "${input.from.addressId}" not found`);
  }
  if (fromAddr.sectorId !== input.sectorId) {
    throw new WalletCallRefused(
      404,
      "address_not_in_sector",
      `address "${input.from.addressId}" not found in sector ${input.sectorId}`,
    );
  }

  const fromOrb = fromAddr.orbId !== null ? deps.store.findOrb(fromAddr.orbId) : null;
  if (!fromOrb) {
    throw new WalletCallRefused(404, "orb_not_found", `orb ${fromAddr.orbId ?? "none"} not found`);
  }
  if (fromOrb.sectorMode !== "live") {
    throw new WalletCallRefused(
      400,
      "paper_orb_refused",
      `paper orb "${fromOrb.name}" refuses transfer (tools/transfer.mdx rule 2)`,
    );
  }

  const ct = chainTypeOf(input.network);
  if (ct.namespace !== fromAddr.chainType) {
    throw new WalletCallRefused(
      400,
      "chain_type_mismatch",
      `network "${input.network}" does not match address chain type "${fromAddr.chainType}"`,
    );
  }

  let toAddress: string;
  let toOrb: { id: number; sectorId: number } | null = null;
  let isWithdrawal = false;

  if ("addressId" in input.to) {
    if (input.to.addressId === input.from.addressId) {
      throw new WalletCallRefused(400, "self_transfer", "cannot transfer from an orb to itself");
    }
    const toAddr = deps.store.findAddress(input.to.addressId);
    if (!toAddr || toAddr.releasedAt !== null) {
      throw new WalletCallRefused(404, "address_not_found", `address "${input.to.addressId}" not found`);
    }
    // P7: orb-to-orb must stay within one sector (checked before any engine/chain call).
    if (toAddr.sectorId !== fromAddr.sectorId) {
      throw new WalletCallRefused(
        400,
        "cross_sector_transfer",
        "orb-to-orb transfer must stay within one sector",
      );
    }
    const destOrb = toAddr.orbId !== null ? deps.store.findOrb(toAddr.orbId) : null;
    if (!destOrb) {
      throw new WalletCallRefused(404, "orb_not_found", `orb ${toAddr.orbId ?? "none"} not found`);
    }
    if (destOrb.sectorMode !== "live") {
      throw new WalletCallRefused(
        400,
        "paper_orb_refused",
        `paper orb "${destOrb.name}" refuses transfer (tools/transfer.mdx rule 2)`,
      );
    }
    if (destOrb.id === fromOrb.id) {
      throw new WalletCallRefused(400, "self_transfer", "cannot transfer from an orb to itself");
    }
    toAddress = ct.parseAddress(toAddr.address);
    toOrb = { id: destOrb.id, sectorId: destOrb.sectorId };
  } else {
    isWithdrawal = true;
    toAddress = ct.parseAddress(input.to.external);
    const allow = deps.store.findAllowlist(
      input.sectorId,
      input.network,
      toAddress.toLowerCase(),
    );
    if (!allow) {
      throw new WalletCallRefused(
        400,
        "destination_not_allowlisted",
        `destination ${input.to.external} is not in the allowlist for ${input.network}`,
      );
    }
    const maturesAt = allow.addedAt + ALLOWLIST_WAIT_MS;
    if (now < maturesAt) {
      const remainingHours = Math.ceil((maturesAt - now) / 3_600_000);
      throw new WalletCallRefused(
        400,
        "destination_not_mature",
        `destination ${input.to.external} is still in its 24-hour waiting period (${remainingHours}h remaining)`,
      );
    }
  }

  const netInfo = deps.store.findNetwork(input.network);
  if (!netInfo) {
    throw new WalletCallRefused(404, "network_not_found", `chain "${input.network}" is not configured`);
  }

  const engine = await deps.getEngine(fromAddr.engineConnectionId);
  const decimals = await ct.decimalsOf({
    node: netInfo.node,
    asset: input.asset,
    explicitDecimals: input.decimals,
  });

  const transferId = input.transferId ?? idGen();
  const payload = ct.buildTransfer({
    asset: input.asset,
    to: toAddress,
    amount: input.amount,
  });

  const fromRef = toAccountRef(fromAddr);
  const nativeAssetName = ct.assetName({ network: input.network, kind: "native" });
  const assetName = ct.assetName(input.asset);
  const queue = deps.nonceQueue ?? defaultNonceQueue;
  const queueKey = `${fromAddr.address.toLowerCase()}:${input.network}`;

  const onRevertedFee = (feeWei: bigint) => {
    if (feeWei <= 0n) return;
    deps.books.postGasBurned({
      sectorId: fromOrb.sectorId,
      orbId: fromOrb.id,
      entry: `transfer:${transferId}:gas`,
      asset: nativeAssetName,
      decimals: netInfo.nativeCurrency.decimals,
      fee: feeWei,
      at: now,
    });
  };

  const { txHash, feeWei, l1FeeWei } = await queue.enqueue(queueKey, async () => {
    const actionId = `transfer:${transferId}`;
    const intentHash = computeIntentHash(actionId, input.network, payload as Call[]);
    const { send, created } = deps.store.reserveTransfer({
      actionId,
      addressId: fromAddr.id,
      network: input.network,
      intentHash,
    });

    // Crash/retry deduplication: never broadcast a second tx for the same transfer intent.
    if (!created && send.handleId) {
      const useHostBroadcast =
        send.handleKind !== "userOp" &&
        engine.descriptor.broadcastByChain(input.network) === "host";

      if (useHostBroadcast) {
        const existingHash = send.txHash ?? send.handleId;
        const res = await ct.resend({
          node: netInfo.node,
          handle: existingHash,
          signedBytes: send.signedBytes,
        });
        if (res.status.state === "failed") {
          settleOrUpdate(deps, send.id, { state: "failed" });
          throw ended("failed", `on-chain transfer can't be sent (${res.status.detail ?? existingHash})`);
        }
        const receipt =
          res.receipt ??
          (await waitForNodeReceipt(ct, netInfo.node, existingHash, timeoutMs, pollIntervalMs));
        const { feeWei, l1FeeWei } = computeReceiptFees(receipt);
        if (receipt.status === "0x0") {
          settleOrUpdate(deps, send.id, {
            state: "reverted",
            txHash: existingHash,
            feeWei,
            l1FeeWei,
          });
          onRevertedFee(feeWei);
          throw ended("reverted", `on-chain transfer reverted (${existingHash})`);
        }
        settleOrUpdate(deps, send.id, {
          state: "confirmed",
          txHash: existingHash,
          feeWei,
          l1FeeWei,
        });
        return { txHash: existingHash, feeWei, l1FeeWei };
      }

      const status = await waitForEngineConfirmation(
        engine,
        send.handleId,
        input.network,
        timeoutMs,
        pollIntervalMs,
      );
      const txHash = status.txHash ?? send.txHash ?? send.handleId;
      const gasUsed = status.gasUsed ?? 0n;
      const l1FeeWei = status.l1Fee ?? 0n;
      const feeWei = gasUsed * (status.effectiveGasPrice ?? 0n) + l1FeeWei;
      if (status.state !== "confirmed") {
        const finalState = status.state === "reverted" ? "reverted" : "failed";
        settleOrUpdate(deps, send.id, { state: finalState, txHash, feeWei, l1FeeWei });
        if (finalState === "reverted") onRevertedFee(feeWei);
        throw ended(finalState, `on-chain transfer ${status.state} (${txHash})`);
      }
      settleOrUpdate(deps, send.id, { state: "confirmed", txHash, feeWei, l1FeeWei });
      return { txHash, feeWei, l1FeeWei };
    }

    const broadcast = engine.descriptor.broadcastByChain(input.network);

    if (broadcast === "host") {
      if (!engine.sign) {
        deps.store.updateSend(send.id, { state: "failed" });
        throw ended("failed", `engine "${engine.descriptor.id}" does not implement sign()`);
      }

      let signed;
      try {
        const nonce = await ct.nextNonce({ node: netInfo.node, account: fromRef });
        const feeEstimate = await ct.estimateFee({ node: netInfo.node });
        const unsigned = await ct.build({
          node: netInfo.node,
          account: fromRef,
          network: input.network,
          payload,
          nonce,
          fees: {
            gasLimit: input.asset.kind === "native" ? 21_000n : 120_000n,
            maxFeePerGas: feeEstimate.maxFeePerGas,
            maxPriorityFeePerGas: feeEstimate.maxPriorityFeePerGas,
          },
        });
        signed = await engine.sign(ct.namespace, unsigned);
      } catch (err) {
        deps.store.updateSend(send.id, { state: "failed" });
        throw err;
      }

      // Persist lookup id + signedBytes BEFORE broadcast so a crash never sends twice.
      deps.store.updateSend(send.id, {
        state: "signing",
        handleKind: "tx",
        handleId: signed.id,
        signedBytes: signed.signedBytes,
        txHash: signed.id,
      });

      let txHash: string;
      try {
        txHash = await ct.submit({ node: netInfo.node, signedBytes: signed.signedBytes });
      } catch (err) {
        const after = await ct.resend({
          node: netInfo.node,
          handle: signed.id,
          signedBytes: signed.signedBytes,
        });
        if (after.status.state === "failed") {
          settleOrUpdate(deps, send.id, { state: "failed" });
          throw ended("failed", `on-chain transfer can't be sent (${after.status.detail ?? String(err)})`);
        }
        txHash = signed.id;
      }

      deps.store.updateSend(send.id, { state: "submitted", txHash });

      const receipt = await waitForNodeReceipt(ct, netInfo.node, txHash, timeoutMs, pollIntervalMs);
      const { feeWei, l1FeeWei } = computeReceiptFees(receipt);
      if (receipt.status === "0x0") {
        settleOrUpdate(deps, send.id, { state: "reverted", txHash, feeWei, l1FeeWei });
        onRevertedFee(feeWei);
        throw ended("reverted", `on-chain transfer reverted (${txHash})`);
      }

      settleOrUpdate(deps, send.id, { state: "confirmed", txHash, feeWei, l1FeeWei });
      return { txHash, feeWei, l1FeeWei };
    }

    if (!engine.send) {
      deps.store.updateSend(send.id, { state: "failed" });
      throw ended("failed", `engine "${engine.descriptor.id}" does not implement send()`);
    }

    let submitted: { id: string; userOpHash?: Hex };
    try {
      submitted = await engine.send({
        chainType: ct.namespace,
        network: input.network,
        account: fromRef,
        payload: payload as Call[],
        onPrepared: (prepared) => {
          deps.store.updateSend(send.id, {
            state: "signing",
            handleKind: prepared.userOpHash ? "userOp" : "tx",
            handleId: prepared.id,
          });
        },
      });
    } catch (err) {
      deps.store.updateSend(send.id, { state: "failed" });
      throw err;
    }

    deps.store.updateSend(send.id, { state: "submitted", handleId: submitted.id });

    // Poll until confirmed/reverted/failed; NEVER post to books on pending or unknown!
    const status = await waitForEngineConfirmation(
      engine,
      submitted.id,
      input.network,
      timeoutMs,
      pollIntervalMs,
    );
    const txHash = status.txHash ?? submitted.id;
    const gasUsed = status.gasUsed ?? 0n;
    const l1FeeWei = status.l1Fee ?? 0n;
    const feeWei = gasUsed * (status.effectiveGasPrice ?? 0n) + l1FeeWei;

    if (status.state !== "confirmed") {
      const finalState = status.state === "reverted" ? "reverted" : "failed";
      settleOrUpdate(deps, send.id, { state: finalState, txHash, feeWei, l1FeeWei });
      if (finalState === "reverted") onRevertedFee(feeWei);
      throw ended(finalState, `on-chain transfer ${status.state} (${txHash})`);
    }
    settleOrUpdate(deps, send.id, { state: "confirmed", txHash, feeWei, l1FeeWei });
    return { txHash, feeWei, l1FeeWei };
  });

  const fee =
    feeWei > 0n
      ? { asset: nativeAssetName, amount: feeWei, decimals: netInfo.nativeCurrency.decimals }
      : undefined;

  if (isWithdrawal) {
    deps.books.postTransfer({
      sectorId: fromOrb.sectorId,
      orbId: fromOrb.id,
      transferId,
      kind: "withdrawal",
      asset: assetName,
      amount: -input.amount,
      decimals,
      counterAccount: "external",
      fee,
      at: now,
    });
  } else {
    deps.books.postTransfer({
      sectorId: fromOrb.sectorId,
      orbId: fromOrb.id,
      transferId,
      kind: "transfer",
      asset: assetName,
      amount: -input.amount,
      decimals,
      counterAccount: "transfer",
      fee,
      at: now,
    });
    deps.books.postTransfer({
      sectorId: toOrb!.sectorId,
      orbId: toOrb!.id,
      transferId,
      kind: "transfer",
      asset: assetName,
      amount: input.amount,
      decimals,
      counterAccount: "transfer",
      at: now,
    });
  }

  return {
    transferId,
    txHash,
    network: input.network,
    asset: assetName,
    amount: input.amount,
    decimals,
    fromAddress: fromAddr.address,
    toAddress,
    feeWei,
    l1FeeWei,
  };
}
