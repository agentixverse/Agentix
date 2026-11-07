// Portfolio modes (docs/modes/overview.mdx): a new mode is one file and one entry. The page's table and
// the registry are one list, and nothing outside modes/ decides by a mode's name.
import { describe, expect, test } from "bun:test";
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { declaresOrder, MODES, modeOf, modeProblem, opensOn, simulatesOrder, SPECCED } from "../src/modes";
import { moneyOf } from "../src/threads/kit/fill.js";
import { Instrument } from "../src/threads/market";
import { pairRules } from "../src/trading/instruments";

const DOCS = join(import.meta.dir, "../../docs/modes");
const PAGE = readFileSync(join(DOCS, "overview.mdx"), "utf8");
const table = PAGE.split("\n").filter((l) => /^\| `[a-z:]+` \|/.test(l)).map((l) => l.split("|").map((c) => c.trim()));
const rows = table.filter((r) => r.length === 7).map((r) => ({ name: r[1]!.replaceAll("`", ""), status: r[5]! }));

describe("the page and the registry", () => {
  test("every row marked built is in the registry, and every other row is specced", () => {
    expect(rows.filter((r) => r.status === "**built**").map((r) => r.name).sort()).toEqual(Object.keys(MODES).sort());
    expect(rows.filter((r) => r.status === "spec").map((r) => r.name).sort()).toEqual([...SPECCED].sort());
  });

  test("every mode has its section, with all nine items", () => {
    const pages = [...new Glob("*.mdx").scanSync(DOCS)].filter((f) => f !== "overview.mdx").map((f) => readFileSync(join(DOCS, f), "utf8")).join("\n");
    const headed = (name: string) => pages.includes(`## \`${name}\``) || pages.includes(`\`${name}\` and`) || pages.includes(`and \`${name}\``);
    expect(rows.map((r) => r.name).filter((n) => !headed(n))).toEqual([]);
    // Every table that opens with its list carries the rest.
    expect(pages.split("| **Its list** |").length - 1).toBe(rows.length - 1);
    for (const item of ["Its list", "You hold", "Worst case", "A thread declares", "A thread serves", "A USD limit measures", "Money in the books", "Rehearsal", "`agx test` proves"]) expect(pages).toContain(`**${item}**`);
  });
});

describe("a mode", () => {
  test("each built one has its sums, a market order and a side to open on", () => {
    for (const m of Object.values(MODES)) {
      expect(typeof moneyOf(m.name)).toBe("function");
      expect(m.opens.length).toBeGreaterThan(0);
      expect(modeOf(m.kind)?.name).toBe(m.name);
    }
  });

  test("what's refused says why", () => {
    expect(modeProblem("spot", { order_types: ["market"] }, ["spot"])).toBeNull();
    expect(modeProblem("swing", {}, ["spot"])).toContain("no such mode");
    expect(modeProblem("perp::isolated", {}, ["perp"])).toContain("isn't built");
    expect(modeProblem("spot", { order_types: ["market"] }, ["perp"])).toContain("instruments.kinds");
    expect(modeProblem("spot", { order_types: ["market"], sides: ["long", "short"] }, ["spot"])).toContain("spot:");
  });

  test("spot opens with a buy, and simulates market and stop, not limit", () => {
    const trade = { spot: { order_types: ["market", "limit"] as const } };
    expect([opensOn(trade, "buy"), opensOn(trade, "sell")]).toEqual([true, false]);
    expect([declaresOrder(trade, "limit"), declaresOrder(trade, "stop")]).toEqual([true, false]);
    expect([simulatesOrder(trade, "stop"), simulatesOrder(trade, "limit")]).toEqual([true, false]);
  });
});

describe("a pair at the door", () => {
  const pair = Instrument.parse({ pair: "ETH/USDC", kind: "spot", base: "eth", quote: "usdc", settle: "usdc", price_asset: "usdc", qty_asset: "eth", contract_size: "1", contract_asset: "eth", lot_step: "1", min_qty: "1", tick_size: "0.01" });
  const rules = (modes: string[]) => () => pairRules(pair, { thread: "t", pair: "ETH/USDC", kinds: ["spot"], modes, simulating: false });
  test("a thread must declare the mode its pair needs", () => {
    expect(rules(["spot"])()).toBeDefined();
    expect(rules([])).toThrow("doesn't declare spot");
  });
});

describe("nothing outside modes/ decides by a mode", () => {
  test("no code branches on a mode's kind or name", () => {
    const src = join(import.meta.dir, "../src");
    // An instrument's own shape in threads/market.ts is about what a pair is, not how it's traded.
    const names = [...Object.keys(MODES), ...SPECCED].join("|");
    const branch = new RegExp(`\\.kind\\s*[!=]==\\s*"(spot|perp|future|option|pool|outcome)"|(mode|name)\\s*[!=]==\\s*"(${names})"`);
    const wrong = [...new Glob("**/*.{ts,js}").scanSync(src)].filter((f) => !f.startsWith("modes/") && f !== "threads/market.ts").filter((f) => branch.test(readFileSync(join(src, f), "utf8")));
    expect(wrong).toEqual([]);
  });
});
