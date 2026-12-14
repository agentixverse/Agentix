import { canonicalHash, intervalMs } from "@agentix/kernel";
import type { AssetList } from "@agentix/modes";
import { Bars } from "@agentix/spec";

export { intervalMs };

export type Bar = [t: number, o: number, h: number, l: number, c: number, v: number | null];
export type Ask = (tool: string, input: unknown) => Promise<unknown>;

export const barsAsked = (thread: string, assets: AssetList, interval: string, from: number, to: number) =>
  `${thread}.bars ${JSON.stringify({ assets, interval, from, to })}`;

export const closedBy = (bars: Bar[], interval: string, now: number): Bar[] => {
  const ms = intervalMs(interval);
  return bars.filter((b) => b[0] + ms <= now);
};

export async function readBars(
  ask: Ask,
  thread: string,
  assets: AssetList,
  interval: string,
  from: number,
  to: number,
  opts?: { skipFingerprint?: boolean },
): Promise<{ bars: Bar[]; fingerprint: string; uri: string }> {
  const uri = barsAsked(thread, assets, interval, from, to);
  const bars: Bar[] = [];
  let end = to;
  for (let page = 0; page < 1000; page++) {
    const parsed = Bars.safeParse(await ask("bars", { assets, interval, from, to: end }));
    if (!parsed.success) throw new Error(`${thread} sent its bars in the wrong shape`);
    bars.push(...parsed.data.items.map((i): Bar => [i.time, i.body.open, i.body.high, i.body.low, i.body.close, i.body.volume]));
    const next = parsed.data.next;
    if (next === undefined) break;
    if (next <= from || next >= end) throw new Error(`${thread} sent an invalid bars page`);
    end = next;
    if (page === 999) throw new Error(`${thread} sent too many bars pages`);
  }
  bars.sort((a, b) => a[0] - b[0]);
  return { bars, fingerprint: opts?.skipFingerprint ? "" : canonicalHash({ thread, assets, interval, bars }), uri };
}
