// The replay's Bun Worker entry (build plan 6.10a, Q2): the batch in, the report out; a cancel is
// `worker.terminate()`. This file lives apart from `replay.ts` on purpose — Bun defines
// `globalThis.self.postMessage` in ordinary scripts too, so touching `self.*` at import in the
// replay module would keep a host process alive waiting for messages.
import { canonicalHash } from "@agentix/kernel";
import { replayBatch } from "./replay";
import type { Batch } from "./replay";

function fingerprintOfBatch(batch: Batch): string {
  if (batch.fingerprint) return batch.fingerprint;
  const iv = batch.interval ?? "1m";
  const mainFp = canonicalHash({ thread: batch.thread, assets: batch.assets, interval: iv, bars: batch.bars });
  const fps: Record<string, string> = {};
  for (const [otherIv, o] of Object.entries(batch.others)) {
    fps[otherIv] = canonicalHash({ thread: batch.thread, assets: batch.assets, interval: otherIv, bars: o.bars });
  }
  for (const [role, items] of Object.entries(batch.data)) {
    const topic = batch.dataTopics?.[role] ?? role;
    fps[`data:${topic}`] = canonicalHash(items);
  }
  return Object.keys(fps).length ? canonicalHash({ bars: mainFp, ...fps }) : mainFp;
}

declare const self: {
  postMessage: (m: unknown) => void;
  onmessage: ((e: { data: { batch: Batch; sweep?: Record<string, number>[]; cancelAfter?: number } }) => Promise<void>) | null;
};

self.onmessage = async (e) => {
  try {
    const { batch, sweep: combos, cancelAfter } = e.data;
    const reports = await replayBatch(batch);
    // The sweep runs here, one pair cost per combination, so a cancel terminates the Worker
    // instead of blocking the host thread with main-thread replays.
    let ranked: { values: Record<string, number>; realized: string; fills: number }[] | undefined;
    if (combos?.length && batch.costs[0] !== undefined) {
      const baseFile = JSON.parse(batch.file!) as { connections: Record<string, { is?: number }> };
      const rows: { values: Record<string, number>; made: bigint; fills: number }[] = [];
      for (let i = 0; i < combos.length; i++) {
        // A cancel lands between combinations, never inside one: a cancelled sweep reports the cancel.
        if (cancelAfter !== undefined && i === cancelAfter) throw new Error("cancelled");
        const combo = combos[i]!;
        const comboFile = JSON.parse(JSON.stringify(baseFile)) as typeof baseFile;
        for (const [k, v] of Object.entries(combo)) {
          // A file's own open value by its name (10.1e), else a converted value's `val_` name.
          const name = comboFile.connections[k] ? k : `val_${k.toLowerCase().replace(/[^a-z0-9_]/g, "_")}`;
          if (comboFile.connections[name]) comboFile.connections[name]!.is = v;
        }
        const rep = (await replayBatch({ ...batch, values: combo, file: JSON.stringify(comboFile), costs: [batch.costs[0]!] }))[0]!;
        rows.push({ values: combo, made: BigInt(rep.realized[batch.instrument.quote] ?? "0"), fills: rep.fills.length });
      }
      rows.sort((x, y) => (x.made === y.made ? 0 : x.made > y.made ? -1 : 1));
      ranked = rows.map((r) => ({ values: r.values, realized: String(r.made), fills: r.fills }));
    }
    const fingerprint = fingerprintOfBatch(batch);
    self.postMessage(JSON.stringify({ reports, fingerprint, ...((ranked ?? []).length ? { sweep: ranked } : {}) }));
  } catch (error) {
    self.postMessage(JSON.stringify({ workerError: (error as Error).stack ?? String(error) }));
  }
};
