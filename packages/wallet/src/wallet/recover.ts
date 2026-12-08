import { chainTypeOf } from "../chain-types";
import { settledStateOf } from "../pipeline";
import type { WalletDeps, WalletSendRecord } from "./types";

export interface RecoverResult {
  checked: number;
  settled: number;
  resent: number;
  stillPending: number;
}

function settleOnce(
  deps: Pick<WalletDeps, "store">,
  sendId: string,
  patch: Partial<WalletSendRecord>,
): boolean {
  if (deps.store.settleSend) {
    return deps.store.settleSend(sendId, patch);
  }
  deps.store.updateSend(sendId, patch);
  return true;
}

/**
 * Recovers all unsettled sends on startup (P9):
 * - Host-broadcast sends: asks the chain type's `resend` with the stored signed bytes
 *   (which checks `status` first, resends if unknown, or settles if confirmed/reverted/failed).
 * - Provider-broadcast sends: asks `provider.status` and settles if confirmed/reverted/failed.
 */
export async function recover(
  deps: Pick<WalletDeps, "store" | "getProvider">,
): Promise<RecoverResult> {
  const unsettled = deps.store.listUnsettledSends();
  let checked = 0;
  let settled = 0;
  let resent = 0;
  let stillPending = 0;

  for (const send of unsettled) {
    checked += 1;
    if (!send.handleId) {
      // Reserved/signing with no handleId: nothing was broadcast.
      if (settleOnce(deps, send.id, { state: "failed" })) {
        settled += 1;
      }
      continue;
    }

    const addr = deps.store.findAddress(send.addressId);
    const netInfo = deps.store.findNetwork(send.network);
    if (!addr || !netInfo) {
      stillPending += 1;
      continue;
    }

    if (send.handleKind === "signOnly") {
      const ct = chainTypeOf(send.network);
      const handle = send.txHash ?? send.handleId;
      const res = await ct.status({
        node: netInfo.node,
        handle,
      });

      const st = res.status;
      const settledAs = settledStateOf(st.state);
      if (settledAs) {
        const feeWei =
          st.gasUsed !== undefined && st.effectiveGasPrice !== undefined
            ? st.gasUsed * st.effectiveGasPrice + (st.l1Fee ?? 0n)
            : send.feeWei;
        const changed = settleOnce(deps, send.id, {
          state: settledAs,
          txHash: st.txHash ?? handle,
          feeWei,
          l1FeeWei: st.l1Fee ?? send.l1FeeWei,
        });
        if (changed) settled += 1;
      } else {
        stillPending += 1;
      }
      continue;
    }

    const provider = await deps.getProvider(addr.providerConnectionId);
    const useHostBroadcast =
      send.handleKind !== "userOp" &&
      provider.descriptor.broadcastByChain(send.network) === "host";

    if (useHostBroadcast) {
      const ct = chainTypeOf(send.network);
      const handle = send.txHash ?? send.handleId;
      const res = await ct.resend({
        node: netInfo.node,
        handle,
        signedBytes: send.signedBytes,
      });

      const st = res.status;
      const settledAs = settledStateOf(st.state);
      if (settledAs) {
        const feeWei =
          st.gasUsed !== undefined && st.effectiveGasPrice !== undefined
            ? st.gasUsed * st.effectiveGasPrice + (st.l1Fee ?? 0n)
            : send.feeWei;
        const changed = settleOnce(deps, send.id, {
          state: settledAs,
          txHash: st.txHash ?? handle,
          feeWei,
          l1FeeWei: st.l1Fee ?? send.l1FeeWei,
        });
        if (changed) settled += 1;
      } else {
        if (send.signedBytes && st.state === "pending") {
          resent += 1;
        }
        if (send.state === "signing") {
          deps.store.updateSend(send.id, { state: "submitted", txHash: handle });
        }
        stillPending += 1;
      }
      continue;
    }

    const st = await provider.status(send.handleId, send.network);
    const settledAs = settledStateOf(st.state);
    if (settledAs) {
      const feeWei =
        st.gasUsed !== undefined && st.effectiveGasPrice !== undefined
          ? st.gasUsed * st.effectiveGasPrice + (st.l1Fee ?? 0n)
          : send.feeWei;
      const changed = settleOnce(deps, send.id, {
        state: settledAs,
        txHash: st.txHash ?? send.txHash ?? send.handleId,
        feeWei,
        l1FeeWei: st.l1Fee ?? send.l1FeeWei,
      });
      if (changed) settled += 1;
    } else {
      stillPending += 1;
    }
  }

  return { checked, settled, resent, stillPending };
}
