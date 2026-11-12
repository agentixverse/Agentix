// The build plan is checked the way a reviewer would read it, so the same faults can't come back.
//
// A worker reads one step and the pages it cites, and trusts them. Each test below is one kind of
// fault a full review of the plan found on 2026-11-12: a step missing one of its eight parts, a
// citation of a rule or page that doesn't exist, a decision whose "Used by" disagrees with the steps
// that wait on it, a pointer that rots (a line number in a docs page, "closure below"), a step
// named that doesn't exist, and words for things that were dropped.
import { Glob } from "bun";
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../../..");
const DOCS = join(ROOT, "docs");
const PLAN_PATH = join(ROOT, "context/build-plan.md");
const PLAN = readFileSync(PLAN_PATH, "utf8");
const LINES = PLAN.split("\n");

/** Where `## The steps` starts and `## Not in the first version` ends the steps. */
const STEPS_START = LINES.findIndex((l) => l === "## The steps");
const STEPS_END = LINES.findIndex((l) => l === "## Not in the first version");

type Step = { id: string; line: number; text: string };

function steps(): Step[] {
  const out: Step[] = [];
  for (let i = STEPS_START; i < STEPS_END; i++) {
    const m = LINES[i]!.match(/^#### (\d+\.\d+[a-z]?) /);
    if (!m) continue;
    let j = i + 1;
    while (j < STEPS_END && !/^#{2,4} /.test(LINES[j]!)) j++;
    out.push({ id: m[1]!, line: i + 1, text: LINES.slice(i, j).join("\n") });
  }
  return out;
}

const STEPS = steps();
/** A finished step leaves the plan for the history ("How every step is done", 10), and is still a step
 * the plan and the docs may name. */
const DONE_IDS = new Set(
  [...readFileSync(join(ROOT, "context/build-history.md"), "utf8").matchAll(/^### (\d+\.\d+[a-z]?) · /gm)].map((m) => m[1]!),
);
const STEP_IDS = new Set([...STEPS.map((s) => s.id), ...DONE_IDS]);

/** Steps the plan may name without a heading: 12.2 was removed (decision 49); 12.6 exists only if 11.2 says yes. */
const NAMED_WITHOUT_HEADING = new Set(["12.2", "12.6"]);

function lineOf(index: number): number {
  return PLAN.slice(0, index).split("\n").length;
}

describe("every step has its eight parts", () => {
  const PARTS = ["**What it is.**", "**Size.**", "**Read first.**", "**Finished shape.**", "**Spikes.**", "**Do.**", "**Waits on you.**", "**Done when.**"];
  for (const step of STEPS) {
    test(step.id, () => {
      const missing = PARTS.filter((p) => !step.text.includes(p));
      expect(missing, `${step.id} (line ${step.line}) lacks ${missing.join(", ")}`).toEqual([]);
    });
  }
});

describe("how long things take", () => {
  test("the size table counts the steps of phases 6 to 11 as they are", () => {
    const start = LINES.findIndex((l) => l === "### 6. The composer, and everything it needs");
    const end = LINES.findIndex((l) => l === "### 12. Built when something needs them");
    const counted: Record<string, number> = {};
    for (const step of STEPS) {
      if (step.line <= start || step.line > end) continue;
      const size = step.text.match(/\*\*Size\.\*\* (\w+)/)?.[1];
      if (size) counted[size] = (counted[size] ?? 0) + 1;
    }
    const table: Record<string, number> = {};
    for (const m of PLAN.matchAll(/^\| (Small|Medium|Large) \| (\d+) \|/gm)) table[m[1]!.toLowerCase()] = Number(m[2]);
    expect(table).toEqual(counted);
    const total = Object.values(counted).reduce((a, b) => a + b, 0);
    expect(PLAN).toContain(`Phases 6 to 11, ${total} steps`);
  });
});

describe("decisions", () => {
  const start = LINES.findIndex((l) => l.startsWith("| # | Question | The docs assume | Used by |"));
  const rows = new Map<number, string>();
  for (let i = start + 2; LINES[i]?.startsWith("|"); i++) {
    const cells = LINES[i]!.split(" | ");
    rows.set(Number(cells[0]!.replace("|", "").trim()), cells.at(-1)!.replace(/\s*\|$/, "").trim());
  }

  /** Each step's "Waits on you" line, read for the decisions it names. "decision 44, 100,000" names 44 only. */
  function waitedOn(): Map<number, string[]> {
    const used = new Map<number, string[]>();
    for (const step of STEPS) {
      const waits = step.text.split("\n").find((l) => l.startsWith("**Waits on you.**"));
      if (!waits) continue;
      const body = waits.replace(/`[^`]*`/g, "");
      for (const group of body.matchAll(/[Dd]ecisions? ((?:\d+(?: \([^)]*\))?(?:,? (?:and )?)?)+)/g)) {
        for (const n of group[1]!.replace(/\([^)]*\)/g, "").matchAll(/(?<![\d.,])(\d+)(?![\d.])(?!,\d)/g)) {
          const k = Number(n[1]);
          if (!rows.has(k)) continue;
          const list = used.get(k) ?? [];
          if (!list.includes(step.id)) list.push(step.id);
          used.set(k, list);
        }
      }
    }
    return used;
  }

  test("each row's \"Used by\" lists exactly the steps that wait on it", () => {
    const used = waitedOn();
    const wrong: string[] = [];
    for (const [n, cell] of rows) {
      const want = [...(used.get(n) ?? [])].sort();
      const have = cell === "—" ? [] : cell.split(", ").sort();
      if (want.join() !== have.join()) wrong.push(`decision ${n}: table says ${cell}, steps say ${want.join(", ") || "—"}`);
    }
    expect(wrong).toEqual([]);
  });

  test("every decision the plan cites is in the table", () => {
    const missing: string[] = [];
    for (const m of PLAN.matchAll(/\b[Dd]ecisions? (\d+)\b(?!,\d)/g)) {
      const n = Number(m[1]);
      if (!rows.has(n)) missing.push(`line ${lineOf(m.index!)}: decision ${n}`);
    }
    expect(missing).toEqual([]);
  });
});

describe("pointers", () => {
  test("every step the plan names exists", () => {
    const missing: string[] = [];
    for (const m of PLAN.matchAll(/(?<![\w.:/-])((?:[6-9]|1[0-4])\.\d{1,2}[a-z]?)(?![\w.]*\.(?:ts|md|mdx|json|js)\b)(?![\d])/g)) {
      const id = m[1]!;
      if (STEP_IDS.has(id) || NAMED_WITHOUT_HEADING.has(id)) continue;
      const line = LINES[lineOf(m.index!) - 1]!;
      // Version numbers and amounts are not steps.
      if (/\d\.\d+\.\d|\$\d|\d+\.\d+ (?:ETH|USDC|BTC|seconds|MB)|cel` 0\.|v\d/.test(line)) continue;
      missing.push(`line ${lineOf(m.index!)}: ${id}`);
    }
    expect(missing).toEqual([]);
  });

  test("every docs page the plan cites exists", () => {
    const missing: string[] = [];
    for (const m of PLAN.matchAll(/(?:\.\.\/)?(docs\/[\w./-]+?\.mdx)/g)) {
      if (!existsSync(join(ROOT, m[1]!))) missing.push(`line ${lineOf(m.index!)}: ${m[1]}`);
    }
    // Pages a step says it will write.
    const written = /tutorials\/(build-your-first-thread|write-your-first-strategy)|groups\/together|app\/notifications/;
    expect(missing.filter((m) => !written.test(m))).toEqual([]);
  });

  test("no pointer that rots: a docs line number, or text that isn't there", () => {
    const BANNED: [RegExp, string][] = [
      [/\.mdx:\d+/, "a line number into a docs page; cite the section"],
      [/\(line \d+\)/, "a line number; cite the section"],
      [/closure (?:below|addition|fix)|see closure/i, "\"closure\": cite the spec rule"],
      [/check along the way/, "text no longer in the plan"],
      [/this draft/i, "\"this draft\": cite the decision"],
      [/\bnew decision \d+/i, "a decision already in the table"],
      [/\bfive calls\b/, "the composer has six calls"],
      [/^Checklist:/, "a drafting checklist"],
      [/^\d+\. Question:|\*\*Spikes\.\*\* Question:/, "a spike in the old layout"],
      [/\bsee the spec\b|; the spec\.|the spec (?:adds|writes|copies|replaces)|after the spec\b|Source: the spec\b/, "a bare \"the spec\": name the page and rule"],
    ];
    const found: string[] = [];
    LINES.forEach((line, i) => {
      for (const [re, why] of BANNED) if (re.test(line)) found.push(`line ${i + 1}: ${why}`);
    });
    expect(found).toEqual([]);
  });

  test("no word for a dropped thing, outside the decision that dropped it", () => {
    const DROPPED: [RegExp, string][] = [
      [/\bgateway\b/i, "the MCP gateway (decision 46)"],
      [/outside assistant/i, "outside assistants (decision 46)"],
      [/mcp\.token|POST \/mcp|mcp-stdio/, "the MCP endpoint (decision 46)"],
      [/\bshadow\b(?!s)/i, "the shadow (decision 48)"],
      [/wrapped MCP|wrapped-mcp/i, "the wrapped MCP server (decision 49)"],
      [/funding (?:of|setting|allows)|its funding\b|`cash`, `cross`|Funding on an orb/i, "the orb's funding setting (decision 49)"],
    ];
    const found: string[] = [];
    LINES.forEach((line, i) => {
      if (/^\| 4[689] \||decision 4[689]|Gone after|^- `?api\/mcp\.ts|^- `mcp\.token`|threads\/gateway\.ts|`host-old\/tests\/mcp/.test(line)) return;
      for (const [re, why] of DROPPED) if (re.test(line)) found.push(`line ${i + 1}: ${why}`);
    });
    expect(found).toEqual([]);
  });
});

describe("rules the plan cites exist", () => {
  /** Short names the plan uses for a page, as `journal.13`. */
  const SHORT: Record<string, string> = {
    door: "reference/laws/door.mdx",
    runtime: "reference/composer/runtime.mdx",
    journal: "reference/threads/rooms/journal.mdx",
    missions: "reference/composer/missions.mdx",
    cel: "reference/composer/cel.mdx",
    selectors: "reference/composer/selectors.mdx",
    connections: "reference/composer/connections.mdx",
    expectations: "reference/composer/expectations.mdx",
    order: "reference/composer/blocks/order.mdx",
    "agent-channel": "reference/composer/agent-channel.mdx",
    fill: "reference/composer/scout-tools/fill.mdx",
    set: "reference/composer/scout-tools/set.mdx",
    select: "reference/composer/scout-tools/select.mdx",
    read: "reference/composer/scout-tools/read.mdx",
    wallet: "reference/threads/bindings/wallet.mdx",
    transfer: "reference/threads/tools/transfer.mdx",
    panels: "reference/threads/panels.mdx",
  };

  function page(name: string): string | null {
    if (SHORT[name]) return join(DOCS, SHORT[name]);
    for (const base of ["reference", ""]) {
      const p = join(DOCS, base, `${name}.mdx`);
      if (existsSync(p)) return p;
      const o = join(DOCS, base, name, "overview.mdx");
      if (existsSync(o)) return o;
    }
    return null;
  }

  function maxRule(path: string): number {
    let max = 0;
    for (const m of readFileSync(path, "utf8").matchAll(/^(\d+)\. /gm)) max = Math.max(max, Number(m[1]));
    return max;
  }

  test("each `page.N` names a rule its page has", () => {
    const wrong: string[] = [];
    for (const m of PLAN.matchAll(/(?<![\w/.-])((?:[a-z-]+\/)*[a-z-]+)\.(\d+)\b(?![\d.]|\s*(?:MB|KB|seconds))/g)) {
      const [name, n] = [m[1]!, Number(m[2])];
      if (/^(?:v|node|bun|cel|wasm32|sha|es|tsc|rfc)$/.test(name)) continue;
      const path = page(name);
      if (!path) continue;
      const max = maxRule(path);
      if (max && n > max) wrong.push(`line ${lineOf(m.index!)}: ${name}.${n}, but the page's last rule is ${max}`);
    }
    expect(wrong).toEqual([]);
  });

  test("every \"Build plan N.Nx\" note in the docs names a step that exists", () => {
    const wrong: string[] = [];
    for (const file of new Glob("**/*.mdx").scanSync(DOCS)) {
      const text = readFileSync(join(DOCS, file), "utf8");
      for (const m of text.matchAll(/[Bb]uild plans? ((?:\d+\.\d+[a-z]?(?:,? (?:and |to )?)?)+)/g)) {
        for (const id of m[1]!.matchAll(/(\d+\.\d+[a-z]?)/g)) {
          const major = Number(id[1]!.split(".")[0]);
          if (major < 6) continue; // earlier steps live in the history
          if (!STEP_IDS.has(id[1]!) && !NAMED_WITHOUT_HEADING.has(id[1]!)) wrong.push(`${file}: build plan ${id[1]}`);
        }
      }
    }
    expect(wrong).toEqual([]);
  });
});
