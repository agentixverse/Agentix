/**
 * A replay off the host's main thread. The composer and the indicators WASM run synchronously, so a replay on the
 * main thread stopped the host answering anything else for its whole run (~10 s for 30 days of 1h bars; issue 4).
 * The host posts one batch; this answers `{ reports }` or `{ error }` and is then terminated.
 */
import { replayBatch, type Batch } from "@agentix/tradespace";
import { createPureIndicatorInvoker } from "./indicators-wasm";

const pureInvoke = createPureIndicatorInvoker();

declare const self: { postMessage: (m: unknown) => void; onmessage: ((e: { data: { batch: Batch } }) => Promise<void>) | null };

self.onmessage = async (e) => {
  try {
    self.postMessage({ reports: await replayBatch(e.data.batch, { pureInvoke }) });
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? (err.stack ?? err.message) : String(err) });
  }
};
