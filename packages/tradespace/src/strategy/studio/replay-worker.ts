import { z } from "zod";
import { canonicalHash } from "@agentix/kernel";
import { replayBatch, type Batch } from "./replay";

const SweepFileSchema = z.looseObject({
  inputs: z.record(z.string(), z.looseObject({ default: z.unknown().optional() })).optional(),
});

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
    let ranked: { values: Record<string, number>; realized: string; fills: number }[] | undefined;
    if (combos?.length && batch.costs[0] !== undefined) {
      const baseFile = SweepFileSchema.parse(JSON.parse(batch.file!));
      const rows: { values: Record<string, number>; made: bigint; fills: number }[] = [];
      for (let i = 0; i < combos.length; i++) {
        if (cancelAfter !== undefined && i === cancelAfter) throw new Error("cancelled");
        const combo = combos[i]!;
        const comboFile = SweepFileSchema.parse(JSON.parse(JSON.stringify(baseFile)));
        for (const [k, v] of Object.entries(combo)) {
          if (comboFile.inputs?.[k]) comboFile.inputs[k]!.default = v;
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
