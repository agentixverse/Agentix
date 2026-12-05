import { describe, expect, test } from "bun:test";

import { latestWaitingReleases } from "./catalog";

type R = { name: string; version: string; id?: number; hash: string; state: string };

const r = (name: string, version: string, hash: string, state = "scanned", id?: number): R => ({
  name,
  version,
  hash,
  state,
  id,
});

describe("latestWaitingReleases", () => {
  test("empty input stays empty", () => {
    expect(latestWaitingReleases([])).toEqual([]);
  });

  test("filters to scanned only, even when a decided row is newer", () => {
    const out = latestWaitingReleases([
      r("a", "9.0.0", "h9", "installed"),
      r("a", "2.0.0", "h2"),
      r("b", "1.0.0", "hb", "declined"),
    ]);
    expect(out.map((x) => x.hash)).toEqual(["h2"]);
  });

  test("duplicate 2.0.0 scanned rows collapse to one", () => {
    const out = latestWaitingReleases([r("a", "2.0.0", "h1"), r("a", "2.0.0", "h2")]);
    expect(out).toHaveLength(1);
    expect(out[0].hash).toBe("h2"); // no id: later index wins
  });

  test("different versions keep the highest semver", () => {
    const out = latestWaitingReleases([r("a", "2.0.0", "h2"), r("a", "1.9.0", "h1"), r("a", "2.0.1", "h2p")]);
    expect(out.map((x) => x.hash)).toEqual(["h2p"]);
    const out2 = latestWaitingReleases([r("a", "2.0.0", "h2"), r("a", "1.9.0", "h1")]);
    expect(out2.map((x) => x.hash)).toEqual(["h2"]);
  });

  test("same version breaks ties by highest id", () => {
    const out = latestWaitingReleases([
      r("a", "2.0.0", "high", "scanned", 9),
      r("a", "2.0.0", "low", "scanned", 3),
    ]);
    expect(out.map((x) => x.hash)).toEqual(["high"]);
    const out2 = latestWaitingReleases([
      r("a", "2.0.0", "low", "scanned", 3),
      r("a", "2.0.0", "high", "scanned", 9),
    ]);
    expect(out2.map((x) => x.hash)).toEqual(["high"]);
  });

  test("keeps distinct threads apart and preserves first-seen order", () => {
    const out = latestWaitingReleases([r("b", "1.0.0", "hb"), r("a", "1.0.0", "h1"), r("a", "1.0.0", "h1b")]);
    expect(out.map((x) => x.hash)).toEqual(["hb", "h1b"]);
  });
});
