import { describe, expect, test } from "bun:test";
import * as React from "react";

import { ApiError } from "@/api/client";
import type { HostDeployment } from "@/api/hooks/use-deployments";
import {
  asStaleApprovalConflict,
  partitionHandleDiffs,
  shortReleaseHash,
  summarizeHandleAuthority,
  type InstanceConsumersResponse,
  type WiringDiff,
  type WiringHandle,
  type WiringView,
} from "@/api/hooks/use-wiring";
import { InstanceConsumersView, WiringDiffContent, WiringInspectorView } from "./wiring-inspector";

/** Walk a React element tree (expanding our own function components, skipping lucide-react icons) into flat text + testids. */
function flattenTree(node: unknown): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(flattenTree).join("");
  if (typeof node === "object" && "type" in node && "props" in node) {
    const el = node as { type: unknown; props: Record<string, unknown> };
    if (typeof el.type === "function") {
      // Skip forwardRef / lucide-react icons; expand our own local stateless components.
      if (el.type.name === "WiringInspectorView" || el.type.name === "WiringHandleDetail" || el.type.name === "WiringDiffContent" || el.type.name === "HandleDiffCard" || el.type.name === "InstanceConsumersView") {
        return flattenTree((el.type as (p: Record<string, unknown>) => unknown)(el.props));
      }
      return "";
    }
    const testId = typeof el.props["data-testid"] === "string" ? `[${el.props["data-testid"]}]` : "";
    return `${testId} ${flattenTree(el.props.children)}`.trim();
  }
  return "";
}

function makeHandle(overrides: Partial<WiringHandle> & { handle: string }): WiringHandle {
  return {
    kind: "orb",
    expected_thread: "binance-testnet",
    sector_id: 1,
    sector_mode: "live",
    source: "you",
    status: "active",
    stopped_at: null,
    reason: null,
    target: {
      instance_id: 10,
      thread: "binance-testnet",
      release_hash: "aaaa1111bbbb2222",
      reviewed_release_hash: "aaaa1111bbbb2222",
      orb_id: 1,
      orb_name: "Operating",
      orb_address: "0x1111",
      paper: false,
    },
    rooms: [],
    bus_tools: [],
    door_ops: [],
    ...overrides,
  };
}

describe("WiringInspector & WiringDiffView", () => {
  test("two-orb preview distinguishes Reserve (hedge) and Operating (main) on the same thread/release", () => {
    const wiring: WiringView = {
      version_hash: "v1hash",
      sector_id: 1,
      sector_mode: "live",
      handles: [
        makeHandle({
          handle: "hedge",
          target: {
            instance_id: 21,
            thread: "binance-testnet",
            release_hash: "samehash12345678",
            reviewed_release_hash: "samehash12345678",
            orb_id: 2,
            orb_name: "Reserve",
            orb_address: "0xRESERVE",
            paper: false,
          },
          rooms: [{ key: "stmt_hedge", room: "statement.binance-testnet.2", last: 1, clock: false }],
          door_ops: [{ tool: "trade", op: "trade", conditional: false, implicit: false }],
        }),
        makeHandle({
          handle: "main",
          target: {
            instance_id: 22,
            thread: "binance-testnet",
            release_hash: "samehash12345678",
            reviewed_release_hash: "samehash12345678",
            orb_id: 3,
            orb_name: "Operating",
            orb_address: "0xOPERATING",
            paper: false,
          },
          rooms: [{ key: "stmt_main", room: "statement.binance-testnet.3", last: 1, clock: false }],
          door_ops: [
            { tool: "trade", op: "trade", conditional: false, implicit: false },
            { tool: "cancel", op: "cancel", conditional: true, implicit: true },
          ],
        }),
      ],
      clocks: [{ key: "clk", room: "clock.1m", last: 1, clock: true }],
      local_pure_tools: [{ tool: "indicators.ema", op: "ema", pure: true, conditional: false }],
    };

    const htmlHedge = flattenTree(<WiringInspectorView wiring={wiring} selectedHandle="hedge" />);
    expect(htmlHedge).toContain("Reserve");
    expect(htmlHedge).toContain("#2");
    expect(htmlHedge).toContain("#21");
    expect(htmlHedge).toContain("0xRESERVE");
    expect(htmlHedge).toContain("statement.binance-testnet.2");
    expect(htmlHedge).toContain("Door: trade");
    expect(htmlHedge).toContain("clock.1m");
    expect(htmlHedge).toContain("indicators.ema");

    const htmlMain = flattenTree(<WiringInspectorView wiring={wiring} selectedHandle="main" />);
    expect(htmlMain).toContain("Operating");
    expect(htmlMain).toContain("#3");
    expect(htmlMain).toContain("#22");
    expect(htmlMain).toContain("0xOPERATING");
    expect(htmlMain).toContain("statement.binance-testnet.3");
    expect(htmlMain).toContain("Door: trade, cancel");
    expect(htmlMain).toContain("implicit");
  });

  test("zero-orb data-only preview & approval rendering", () => {
    const wiring: WiringView = {
      version_hash: "dataonly1",
      sector_id: 4,
      sector_mode: "paper",
      handles: [
        makeHandle({
          handle: "feed",
          kind: "thread",
          expected_thread: "coingecko-feed",
          source: "sector",
          target: {
            instance_id: 55,
            thread: "coingecko-feed",
            release_hash: "feedhash00001111",
            reviewed_release_hash: null,
            orb_id: null,
            orb_name: null,
            orb_address: null,
            paper: false,
          },
          rooms: [{ key: "prices", room: "market.coingecko.bar.1h", last: 100, clock: false }],
          bus_tools: [{ tool: "send", op: "send", pure: false, conditional: true }],
          door_ops: [],
        }),
      ],
      clocks: [],
      local_pure_tools: [],
    };

    expect(summarizeHandleAuthority(wiring.handles[0]!)).toBe("Bus: send");
    const html = flattenTree(<WiringInspectorView wiring={wiring} selectedHandle="feed" />);
    expect(html).toContain("coingecko-feed");
    expect(html).toContain("#55");
    expect(html).toContain("market.coingecko.bar.1h");
    expect(html).toContain("last 100");
    expect(html).toContain("possible");
  });

  test("upgrade diff leads with authority changes, then account swap, then release change, with unchanged handles", () => {
    const reserve = makeHandle({
      handle: "hedge",
      target: {
        instance_id: 21,
        thread: "binance-testnet",
        release_hash: "oldhash11111111",
        reviewed_release_hash: "oldhash11111111",
        orb_id: 2,
        orb_name: "Reserve",
        orb_address: null,
        paper: false,
      },
    });
    const operating = makeHandle({
      handle: "hedge",
      target: {
        instance_id: 22,
        thread: "binance-testnet",
        release_hash: "newhash22222222",
        reviewed_release_hash: "oldhash11111111",
        orb_id: 3,
        orb_name: "Operating",
        orb_address: null,
        paper: false,
      },
    });

    const diff: WiringDiff = {
      changed: true,
      summary: ["Added Door authority on main", "Swapped hedge from Reserve to Operating"],
      handles: [
        {
          handle: "feed",
          change: "unchanged",
          authority_changed: false,
          target_changed: false,
          release_changed: false,
          status_changed: false,
          rooms_changed: false,
          summary: [],
          before: null,
          after: null,
          added_door_ops: [],
          removed_door_ops: [],
          added_bus_tools: [],
          removed_bus_tools: [],
          added_rooms: [],
          removed_rooms: [],
          changed_rooms: [],
        },
        {
          handle: "hedge",
          change: "changed",
          authority_changed: false,
          target_changed: true,
          release_changed: true,
          status_changed: false,
          rooms_changed: false,
          summary: ["Reserve (#2) replaced by Operating (#3)"],
          before: reserve,
          after: operating,
          added_door_ops: [],
          removed_door_ops: [],
          added_bus_tools: [],
          removed_bus_tools: [],
          added_rooms: [],
          removed_rooms: [],
          changed_rooms: [],
        },
        {
          handle: "main",
          change: "changed",
          authority_changed: true,
          target_changed: false,
          release_changed: false,
          status_changed: false,
          rooms_changed: false,
          summary: ["Added close Door op"],
          before: reserve,
          after: reserve,
          added_door_ops: [{ tool: "close", op: "close", conditional: false, implicit: false }],
          removed_door_ops: [],
          added_bus_tools: [],
          removed_bus_tools: [],
          added_rooms: [],
          removed_rooms: [],
          changed_rooms: [],
        },
      ],
    };

    const { changed, unchanged } = partitionHandleDiffs(diff.handles);
    expect(changed.map((h) => h.handle)).toEqual(["main", "hedge"]);
    expect(unchanged.map((h) => h.handle)).toEqual(["feed"]);

    const html = flattenTree(<WiringDiffContent diff={diff} />);
    expect(html.indexOf("wiring-diff-handle-main")).toBeLessThan(html.indexOf("wiring-diff-handle-hedge"));
    expect(html).toContain("Reserve (Orb #2, instance #21)");
    expect(html).toContain("Operating (Orb #3, instance #22)");
    expect(html).toContain(shortReleaseHash("oldhash11111111"));
    expect(html).toContain(shortReleaseHash("newhash22222222"));
    expect(html).toContain("Unchanged handles (feed)");
  });

  test("409 stale-approval conflict helper extracts fresh deployment and diff, ignoring non-wiring errors", () => {
    const fresh = { id: 7, values_hash: "fresh-hash" } as HostDeployment;
    const diff: WiringDiff = { changed: true, summary: ["Release changed"], handles: [] };
    const conflictErr = new ApiError(409, "Approval is stale; review the updated wiring.", {
      error: "Approval is stale; review the updated wiring.",
      fresh,
      diff,
    });

    const parsed = asStaleApprovalConflict(conflictErr);
    expect(parsed).not.toBeNull();
    expect(parsed!.error).toBe("Approval is stale; review the updated wiring.");
    expect(parsed!.fresh?.values_hash).toBe("fresh-hash");
    expect(parsed!.diff?.summary).toEqual(["Release changed"]);

    // Non-409 or plain 409 without fresh/diff returns null
    expect(asStaleApprovalConflict(new ApiError(500, "boom", { error: "boom" }))).toBeNull();
    expect(asStaleApprovalConflict(new ApiError(409, "plain conflict", { error: "plain conflict" }))).toBeNull();
  });

  test("shared feed consumers view displays effective_last 100 -> 1 -> 0 and sleeping worker state", () => {
    const twoReaders: InstanceConsumersResponse = {
      instance_id: 55,
      sector_id: 1,
      thread: "coingecko-feed",
      release_hash: "feedhash00001111",
      orb_id: null,
      worker_state: "ready",
      in_flight_calls: 2,
      rooms: [
        {
          room: "market.coingecko.bar.1h",
          effective_last: 100,
          consumers: [
            { deployment_id: 1, version: "1", key: "bars", last: 1 },
            { deployment_id: 2, version: "2", key: "bars", last: 100 },
          ],
        },
      ],
    };
    const html100 = flattenTree(<InstanceConsumersView data={twoReaders} />);
    expect(html100).toContain("Ready");
    expect(html100).toContain("2 in-flight calls");
    expect(html100).toContain("effective_last: 100");

    const oneReader: InstanceConsumersResponse = {
      ...twoReaders,
      in_flight_calls: 0,
      rooms: [
        {
          room: "market.coingecko.bar.1h",
          effective_last: 1,
          consumers: [{ deployment_id: 1, version: "1", key: "bars", last: 1 }],
        },
      ],
    };
    const html1 = flattenTree(<InstanceConsumersView data={oneReader} />);
    expect(html1).toContain("effective_last: 1");

    const sleepingZero: InstanceConsumersResponse = {
      ...twoReaders,
      worker_state: "sleeping",
      in_flight_calls: 0,
      rooms: [],
    };
    const html0 = flattenTree(<InstanceConsumersView data={sleepingZero} />);
    expect(html0).toContain("Sleeping");
    expect(html0).toContain("effective demand: 0");
  });
});
