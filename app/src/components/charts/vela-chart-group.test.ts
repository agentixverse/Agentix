import { describe, expect, it } from "bun:test";

import type { ChartFeed } from "@/charts/parse-chart-feeds";
import { groupChartFeedsByRoom, resolveTabStart } from "@/components/charts/vela-chart-group";

function feed(roomKey: string, interval: string): ChartFeed {
  return {
    id: `bars:binance-testnet:${roomKey}`,
    roomKey,
    label: `SOL/USDT · ${interval}`,
    useKey: "main",
    useKind: "orb",
    requestedThread: "binance-testnet",
    resolvedThread: "binance-testnet",
    interval,
    assets: ["binance:sol", "binance:usdt"],
    pairLabel: "SOL/USDT",
    supportedIntervals: [],
    simulated: false,
    synthetic: false,
  };
}

const f15 = feed("bars", "15m");
const f1h = feed("bars_1h", "1h");
const [tab] = groupChartFeedsByRoom([f15, f1h]);

describe("resolveTabStart", () => {
  it("groups both intervals of one room into one tab", () => {
    expect(groupChartFeedsByRoom([f15, f1h])).toHaveLength(1);
  });

  it("opens the interval of the specific feed activeFeedId names", () => {
    expect(resolveTabStart(tab!, f1h.id, null)).toEqual({ feed: f1h, interval: "1h" });
  });

  it("falls back to the first room interval when the id names the tab", () => {
    expect(resolveTabStart(tab!, tab!.id, null)).toEqual({ feed: f15, interval: "15m" });
  });

  it("starts on the running interval when the run is on this tab", () => {
    expect(resolveTabStart(tab!, f15.id, { roomKey: "bars_1h", interval: "1h" })).toEqual({
      feed: f1h,
      interval: "1h",
    });
  });

  it("ignores a run on another room", () => {
    expect(resolveTabStart(tab!, f15.id, { roomKey: "other", interval: "1h" }).interval).toBe("15m");
  });
});
