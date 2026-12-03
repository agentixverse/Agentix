import { describe, expect, test } from "bun:test";
import { createRooms } from "../../src/infrastructure/rooms";

describe("rooms bar_late_seconds auditing", () => {
  test("ignores initial historical backfill and only audits newly closed live bar body[0]", () => {
    const calls: Array<{ room: string; intervalMs: number; barClose: number; sent: number }> = [];
    let clock = 1_800_000_000_000;
    const rooms = createRooms({
      now: () => clock,
      log: () => {},
      declared: () => [
        {
          thread: "paper-net",
          pattern: "market.paper-net.{assets}.bar.{interval}",
          check: () => null,
        },
      ],
      onBarLate: (room, intervalMs, barClose, sent) => {
        calls.push({ room, intervalMs, barClose, sent });
      },
    });

    const pub = { thread: "paper-net", orb: 1, source: "paper-net" };
    const room = "market.paper-net.paper:sol+paper:usdc.bar.1h";
    const hour = 3_600_000;
    const mkBar = (t: number) => ({ time: t, open: 100, high: 101, low: 99, close: 100.5, volume: 10 });

    // 1. Initial 100-bar historical backfill (newest bar closed 25m ago) -> 0 onBarLate calls
    const backfill = Array.from({ length: 100 }, (_, i) => mkBar(clock - 25 * 60_000 - (i + 1) * hour));
    rooms.publish(pub, room, backfill, { time: clock });
    expect(calls).toHaveLength(0);

    // 2. Re-publishing the same newest bar -> still 0 calls
    clock += 5_000;
    rooms.publish(pub, room, backfill, { time: clock });
    expect(calls).toHaveLength(0);

    // 3. New live bar arrives (sliding window of 100 bars, body[0] is new) -> exactly 1 call for body[0]
    clock += 35 * 60_000;
    const nextOpen = backfill[0]!.time + hour;
    const liveWindow = [mkBar(nextOpen), ...backfill.slice(0, 99)];
    rooms.publish(pub, room, liveWindow, { time: clock });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.room).toBe(room);
    expect(calls[0]!.intervalMs).toBe(hour);
    expect(calls[0]!.barClose).toBe(nextOpen + hour);
  });
});
