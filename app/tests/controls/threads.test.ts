// The threads (revoke) screen's functions (9.3 C5): recorded responses only,
// no host boot, no DOM. Revoke posts `{}`; the price-source sentence reads the
// source before and after (kill-switch.mdx:93); a revoking release carries the
// `waiting` list (state-machine.mdx:388). Flattening a revoke closes positions
// (revoking.ts:37) — **STOP**: not wired until the manager lifts it.
import { describe, expect, test } from "bun:test";
import {
  FLATTEN_WIRED,
  priceSentence,
  canFlattenLater,
  canRevoke,
  confirmedRevoke,
  waitingLines,
  revokeBody,
} from "../../src/controls/threads";

// Recorded shapes from GET /threads (Q5: a revoking row gains `waiting`).
const REVOKING = {
  hash: "hash-depeg",
  name: "depeg-watcher",
  version: "1.4.0",
  state: "revoking",
  waiting: [{ orb_id: 3, message: "1 open mission(s) depend on this" }],
};
const INSTALLED = { hash: "hash-paper", name: "paper-net", version: "0.9.0", state: "installed" };
const SUPERSEDED = { hash: "hash-old", name: "paper-net", version: "0.8.0", state: "superseded" };

describe("threads screen functions", () => {
  test("installed and superseded releases can be revoked (state-machine.mdx:386-387); others can't", () => {
    expect(canRevoke(INSTALLED)).toBe(true);
    expect(canRevoke(SUPERSEDED)).toBe(true);
    expect(canRevoke(REVOKING)).toBe(false);
    expect(canRevoke({ ...INSTALLED, state: "scanned" })).toBe(false);
    // ...but a revoking release can still be flattened later (:89).
    expect(canFlattenLater(REVOKING)).toBe(true);
    expect(canFlattenLater(INSTALLED)).toBe(false);
  });

  test("revoke without flatten posts {}; flatten is a different button, wired behind the confirm step", () => {
    expect(revokeBody(false)).toEqual({});
    expect(revokeBody(true)).toEqual({ flatten: true });
    expect(FLATTEN_WIRED).toBe(true);
  });

  test("a revoke without confirming sends nothing", () => {
    const pending = { hash: "hash-depeg", name: "depeg-watcher", version: "1.4.0", later: false };
    expect(confirmedRevoke(null, false)).toBeNull();
    expect(confirmedRevoke(pending, false)).toBeNull();
    expect(confirmedRevoke(pending, true)).toEqual({ flatten: true });
  });

  test("the price-source sentence: a null source after the revoke names what happened", () => {
    // If it was the price source, it stops being the source at once (:93).
    expect(priceSentence("depeg-watcher", null, "depeg-watcher")).toBe(
      "If it was the price source, it stops being the source at once. Nothing can be valued in USD, so new risk waits until the user chooses another source.",
    );
    expect(priceSentence("other-thread", null, "depeg-watcher")).toBe("No price source is chosen.");
    expect(priceSentence("depeg-watcher", "other-thread", "depeg-watcher")).toBeNull();
  });

  test("a revoking row lists the orbs it waits on, each with why", () => {
    expect(waitingLines(REVOKING)).toEqual(["orb 3: 1 open mission(s) depend on this"]);
    expect(waitingLines(INSTALLED)).toEqual([]);
  });
});
