// The replay's Bun Worker entry (build plan 6.10a, Q2): the batch in, the report out; a cancel is
// `worker.terminate()`. This file lives apart from `replay.ts` on purpose — Bun defines
// `globalThis.self.postMessage` in ordinary scripts too, so touching `self.*` at import in the
// replay module would keep a host process alive waiting for messages.
import { replayBatch } from "./replay";
import type { Batch } from "./replay";

declare const self: {
  postMessage: (m: unknown) => void;
  onmessage: ((e: { data: { batch: Batch } }) => Promise<void>) | null;
};

self.onmessage = async (e) => {
  try {
    const reports = await replayBatch(e.data.batch);
    self.postMessage(JSON.stringify(reports));
  } catch (error) {
    self.postMessage(JSON.stringify({ workerError: (error as Error).stack ?? String(error) }));
  }
};
