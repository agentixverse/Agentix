// Step 6.10a, R1: the parity "before" fixtures. Regenerate with
// `bun bench/parity-fixtures/generate.ts` (worktree-only).
import { describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Manifest } from "../../src/threads/manifest";
import { composerCheck } from "../../src/composer/wasm";
import { surfaceOf } from "../../src/composer/surface";

const DIR = join(import.meta.dir, "../fixtures", "parity-reports");

const fixtures = readdirSync(DIR).filter((f) => f.endsWith(".json") && !f.endsWith(".strategy.json")).sort();
const threads = ["parity-net", "agree-net"].map((n) => join(import.meta.dir, "../fixtures", "parity-threads", n, "agx.json"));
const news = join(import.meta.dir, "../fixtures", "parity-threads", "news-feed", "agx.json");
const { surface } = surfaceOf([...threads, news].map((f) => Manifest.parse(JSON.parse(readFileSync(f, "utf8")))));

type F = {
  name: string;
  strategy?: unknown;
  convertError?: string;
  synthetic_stop?: string;
  old_engine_fault?: string;
  setup?: Record<string, unknown>;
  result: { id?: number; version_id?: number; state: string; report: Record<string, unknown> | null; reason?: string | null };
  report_without_stop: { state: string; report: Record<string, unknown> | null; reason?: string | null };
};

const parsedCache = new Map<string, F>();
const load = (f: string): F => {
  let hit = parsedCache.get(f);
  if (!hit) { hit = JSON.parse(readFileSync(join(DIR, f), "utf8")) as F; parsedCache.set(f, hit); }
  return hit;
};

describe("parity fixture reports (step 6.10a R1)", () => {
  test("every parity world has a fixture, beside its strategy file", () => {
    expect(fixtures.length).toBe(29);
    for (const f of fixtures) {
      const d = load(f);
      expect(d.name).toBe(f.replace(/\.json$/, ""));
      expect(d.result.state).toBeDefined();
      expect(d.report_without_stop).toBeDefined();
      expect(d.setup).toBeDefined();
      if (d.strategy) {
        const strategyFile = join(DIR, `${d.name}.strategy.json`);
        expect(existsSync(strategyFile)).toBe(true);
        expect(JSON.stringify(d.strategy)).toBe(JSON.stringify(JSON.parse(readFileSync(strategyFile, "utf8"))));
      } else {
        expect(d.convertError).toBeDefined();
        expect(existsSync(join(DIR, `${d.name}.strategy.json`))).toBe(false);
      }
    }
  }, 15_000);

  test("the synthetic stop changes nothing where the old engine never trades", () => {
    for (const f of fixtures) {
      const d = load(f);
      const got = { state: d.result.state, report: d.result.report, reason: d.result.reason ?? null };
      const plain = d.report_without_stop;
      const identical = JSON.stringify(got) === JSON.stringify({ state: plain.state, report: plain.report, reason: plain.reason ?? null });
      if (identical) {
        expect(d.old_engine_fault).toBeUndefined();
      } else {
        // The 10 trading worlds: the old engine fires every armed stop at the next bar's
        // open whatever its level, so the flag records the fault seen in the fixture.
        expect(d.old_engine_fault).toMatch(/backtest-impl\.ts.*265|fill\.js.*79-87/);
      }
    }
  }, 15_000);

  test("the worlds with the old-engine stop fault", () => {
    const flagged = fixtures.filter((f) => load(f).old_engine_fault !== undefined).map((f) => f.replace(/\.json$/, ""));
    // Every one of these opens trades in the plain run, so the stop fires.
    expect(flagged).toEqual([
      "close.lot-quoted",
      "close.lot",
      "costs.fee-named",
      "needs.data-past",
      "sandbox.long",
      "thresholds.flatten",
      "thresholds.lifts",
      "thresholds.no-orb",
      "thresholds.reduce-stops",
      "usd.source",
    ]);
    const flaggedReports = fixtures.filter((f) => load(f).old_engine_fault !== undefined).map((f) => {
      const d = load(f);
      return { name: d.name, fields: Object.keys(d.result.report ?? {}) };
    });
    expect(flaggedReports).toHaveLength(10);
  }, 15_000);

  test("every convertible fixture's strategy file passes the composer's check", () => {
    for (const f of fixtures) {
      const d = load(f);
      if (!d.strategy) continue;
      const checked = composerCheck(JSON.stringify(d.strategy), surface) as { passed: boolean; refusals?: { reason?: string }[] };
      if (checked.passed !== true) throw new Error(`${d.name} refused the check: ${checked.refusals?.[0]?.reason ?? "?"}`);
      expect(checked.passed).toBe(true);
    }
  }, 15_000);
});
