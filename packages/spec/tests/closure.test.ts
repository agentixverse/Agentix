// The checks of "A closed page" a machine can run: 1, 2, 7 and 8, and that every rule is numbered.
// Checks 3 to 6 need reading, so the master runs them on the pages a step touches.
// proves: conventions.5, conventions.6, conventions.8
//
// Spec: docs/reference/conventions.mdx, "A closed page"
import { Glob } from "bun";
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { SCHEMAS } from "../build";
import { SHAPES } from "../shapes";
import { proved } from "./rules";
import { DONE, NAMED_WITHOUT_HEADING, ROOT, STEP_IDS, stepText } from "./steps";

const DOCS = join(ROOT, "docs");

type Page = { path: string; text: string };
const PAGES: Page[] = [...new Glob("**/*.mdx").scanSync(DOCS)]
  .filter((p) => !p.startsWith("snippets/"))
  .sort()
  .map((p) => ({ path: p.replace(/\.mdx$/, ""), text: readFileSync(join(DOCS, p), "utf8") }));
const BY_PATH = new Map(PAGES.map((p) => [p.path, p]));

/** The text outside code blocks, so a word inside an example isn't read as the page's own. */
const prose = (text: string) => text.replace(/^```[\s\S]*?^```/gm, "");

const title = (text: string) => /^title:\s*"?([^"\n]+)"?/m.exec(text)?.[1]?.trim().toLowerCase() ?? "";

// ── Check 1: every word is defined ──
//
// A bold term in a table's first column, and every word in a page's `{/* new words: … */}` comment, must
// mean something a reader can follow. A bold term passes when one of these holds:
//   1. it is in the glossary (its tables or its Retired words), or a page has its title;
//   2. it sits in a definition table: one where a column after the first has a header saying what the first means;
//   3. it is used in another table, on a page that links to a page whose definition table defines it;
//   4. it is an identifier, not a word: a rule id, a step number or a flow's name.

/** Headers that say what the first column means. A table is a definition table when any column after the
 * first has one. Derived from every table on the pages check 1 first failed on (context/reports/6.1c.md). */
export const DEFINITION_HEADERS = ["Means", "Meaning", "What it is", "Does", "What it holds", "Values", "Shows", "Effect", "What happens", "What it says", "Allowed at first"];

/** The identifiers the docs use, and nothing else: a rule id (S1, L3), a panel step (U0, U0 Web hostile panels), a
 * step by its number (13.2, 13.2 Show a panel), a flow by its two digits (01 Boot). Not "1% margin" or "2 atr". */
export const IDENTIFIER = /^(?:[SL]\d+|U\d+[a-z]?(?: [A-Za-z].*)?|\d+\.\d+[a-z]?(?: [A-Za-z].*)?|0\d [A-Za-z].*)$/;

const GLOSSARY = BY_PATH.get("reference/glossary")!.text;
const GLOSSED = new Set<string>([
  ...[...GLOSSARY.matchAll(/^\| \*\*([^*]+)\*\* \|/gm)].map((m) => m[1]!.toLowerCase()),
  ...[...GLOSSARY.slice(GLOSSARY.indexOf("## Retired words")).matchAll(/^\| ([^|]+) \|/gm)].flatMap((m) => m[1]!.split(/,\s*/).map((w) => w.trim().toLowerCase())),
  ...PAGES.map((p) => title(p.text)),
]);

const norm = (w: string) => w.toLowerCase().replace(/`/g, "").trim();
const known = (set: Set<string>, w: string) => [norm(w), norm(w).replace(/s$/, ""), norm(w).replace(/es$/, "")].some((x) => set.has(x));

type Bold = { term: string; definition: boolean };
/** Every bold first-column term in a page's tables, and whether its table is a definition table. */
function bolds(text: string): Bold[] {
  const out: Bold[] = [];
  let header: string[] | null = null;
  for (const line of prose(text).split("\n")) {
    if (!line.startsWith("|")) { header = null; continue; }
    const cells = line.split("|").slice(1, -1).map((c) => c.trim());
    if (!header) { header = cells; continue; }
    if (/^:?-+:?$/.test(cells[0] ?? "")) continue;
    const m = /^\*\*([^*|]+)\*\*$/.exec(cells[0] ?? "");
    if (m) out.push({ term: m[1]!.trim(), definition: header.slice(1).some((h) => DEFINITION_HEADERS.includes(h)) });
  }
  return out;
}

/** Each term, by the pages whose definition tables define it. */
const DEFINED_ON = new Map<string, Set<string>>();
for (const page of PAGES) for (const b of bolds(page.text)) if (b.definition) {
  if (!DEFINED_ON.has(norm(b.term))) DEFINED_ON.set(norm(b.term), new Set());
  DEFINED_ON.get(norm(b.term))!.add(page.path);
}

/** The pages a page links to. */
const linksOf = (page: Page) =>
  new Set([...prose(page.text).matchAll(/\]\(\/([^)#\s]*)/g)].flatMap((m) => [m[1]!.replace(/\/$/, ""), `${m[1]!.replace(/\/$/, "")}/overview`]));

describe("check 1: every word is defined, in the glossary or on its own page", () => {
  for (const page of PAGES) {
    if (page.path === "reference/glossary") continue;
    const declared = [...page.text.matchAll(/(?<!`)\{\/\* new words: ([^*]+)\*\/\}/g)].flatMap((m) => m[1]!.trim().split(/\s+/));
    const terms = bolds(page.text);
    if (!declared.length && !terms.length) continue;
    test(page.path, () => {
      const links = linksOf(page);
      const wrong = [
        ...declared.filter((w) => !known(GLOSSED, w)),
        ...terms
          .filter((b) => !b.definition && !known(GLOSSED, b.term) && !IDENTIFIER.test(b.term))
          .filter((b) => ![...(DEFINED_ON.get(norm(b.term)) ?? [])].some((p) => links.has(p)))
          .map((b) => b.term),
      ];
      expect(wrong).toEqual([]);
    });
  }
});

// ── Check 2: every shape an example names has a schema file ──

describe("check 2: every schema a page names is a file", () => {
  for (const page of PAGES) {
    const named = [...page.text.matchAll(/\{\/\* schema: (\S+?)(?:, built in [0-9]+\.[0-9]+[a-z]?)? \*\/\}/g)].map((m) => m[1]!);
    if (!named.length) continue;
    test(page.path, () => expect(named.filter((f) => !existsSync(join(SCHEMAS, f.replace(/\.json$/, ".schema.json"))))).toEqual([]));
  }
});

// ── Check 7: everything not built names a step, and that step names the page ──

/** The step ids a note names, from its first "build plan" on, such as `6.7c` and `6.8b` in "Build plan 6.7c for …,
 * 6.8b for …" or `6.2a` and `6.2c` in "The router is build plan 6.2a, and threads publishing the room is 6.2c". */
export const stepsOf = (note: string): string[] => {
  const at = note.search(/build plan/i);
  if (at === -1) return [];
  const tail = note.slice(at).split("[How to read")[0]!;
  return [...tail.matchAll(/\b(\d+\.\d+[a-z]?)\b/g)].map((m) => m[1]!);
};

/** A step exists when it is in the plan, or finished and in the history. */
const exists = (id: string) => STEP_IDS.has(id) || NAMED_WITHOUT_HEADING.has(id);

/** The words a step's text may name a page by: its path under docs, its last part, or its title. */
const namesOf = (page: Page) => {
  const last = page.path.split("/").at(-1)!;
  const name = last === "overview" ? page.path.split("/").at(-2)! : last;
  return [page.path, `${name}.mdx`, `/${name}`, title(page.text)].filter((n) => n.length > 2);
};

/** A step may name its pages by a template, such as `docs/reference/modes/<mode>/overview.mdx`. */
const byTemplate = (text: string, path: string) =>
  [...text.matchAll(/docs\/([a-z0-9/<>_-]*<[a-z]+>[a-z0-9/<>_-]*)\.mdx/g)].some((m) =>
    new RegExp(`^${m[1]!.replace(/<[a-z]+>/g, "[a-z0-9-]+")}$`).test(path),
  );

describe("check 7: every not-built note names a step, and that step names the page", () => {
  for (const page of PAGES) {
    const note = /<Note>([\s\S]*?)<\/Note>/.exec(page.text)?.[1];
    if (!note || !/not built|draft|settled/i.test(note) || /^\*\*Built/.test(note.trim())) continue;
    test(page.path, () => {
      const ids = stepsOf(note);
      expect(ids.length, "the note names no build step").toBeGreaterThan(0);
      expect(ids.filter((id) => !exists(id))).toEqual([]);
      const ahead = ids.filter((id) => !DONE.has(id));
      if (!ahead.length) return; // only finished steps: nothing is left to build
      const names = namesOf(page);
      const naming = ahead.filter((id) => names.some((n) => (stepText(id) ?? "").toLowerCase().includes(n.toLowerCase())) || byTemplate(stepText(id) ?? "", page.path));
      expect(naming.length, `no step of ${ahead.join(", ")} names this page (${names.join(", ")})`).toBeGreaterThan(0);
    });
  }
});

// ── Check 8: every internal link lands on a page, and every anchor on a heading in it ──

/** A heading's anchor, as Mintlify makes it. */
const slug = (h: string) =>
  h.toLowerCase().replace(/`/g, "").replace(/[^a-z0-9 _-]/g, "").trim().replace(/\s+/g, "-");
const anchors = (text: string) => new Set([...prose(text).matchAll(/^#{1,6} (.+)$/gm)].map((m) => slug(m[1]!)));

describe("check 8: every internal link lands on a page, and every anchor on a heading", () => {
  for (const page of PAGES) {
    const links = [...prose(page.text).matchAll(/\]\((\/[^)\s]*|#[^)\s]+)\)/g)].map((m) => m[1]!);
    if (!links.length) continue;
    test(page.path, () => {
      const wrong: string[] = [];
      for (const link of links) {
        const [path, anchor] = link.split("#") as [string, string | undefined];
        const target = path === "" ? page : BY_PATH.get(path.replace(/^\//, "").replace(/\/$/, "")) ?? BY_PATH.get(`${path.replace(/^\//, "")}/overview`);
        if (!target) wrong.push(`${link}: no such page`);
        else if (anchor && !anchors(target.text).has(anchor)) wrong.push(`${link}: no such heading`);
      }
      expect(wrong).toEqual([]);
    });
  }
});

// ── Every rule is numbered: a "## Rules" list counts up from 1 with no gap ──

describe("every rule is numbered", () => {
  for (const page of PAGES.filter((p) => p.path.startsWith("reference/"))) {
    const body = prose(page.text);
    const at = body.search(/^## (The rules|Rules)\s*$/m);
    if (at === -1) continue;
    const section = body.slice(at).split(/\n## /)[0]!.split(/\n### /)[0]!;
    const numbers = [...section.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
    test(page.path, () => expect(numbers).toEqual(numbers.map((_, i) => i + 1)));
  }
});

// ── Cases: every page's cases are run, or a step is planned to run them ──
//
// A page with a "Cases" table names, on the line under the heading, the file that holds its cases. When
// a step is named, that step's text, in the plan or in the history once finished, must name the file.
// With no step named, the file exists. A built page may instead say its cases are proven by host-old's
// tests; then each row names its rule, and a test names that rule.
// Decided for build plan 6.1c (context/reports/6.1c.md, "Case files").

describe("cases: every Cases table names the file that runs it", () => {
  const named = new Set(proved().map((p) => p.rule));
  for (const page of PAGES) {
    const at = page.text.search(/^#+ Cases\s*$/m);
    if (at === -1) continue;
    const section = page.text.slice(at).split("\n").slice(1).join("\n").split(/\n#+ /)[0]!;
    test(page.path, () => {
      const line = section.trim().split("\n")[0]!;
      expect(line, "the line under Cases names no file").toMatch(/^These cases are /);
      if (/proven by host-old's tests/.test(line)) {
        const rules = [...section.matchAll(/^\|.*\| (\d+) \|$/gm)].map((m) => `${page.path.replace(/^reference\//, "")}.${m[1]}`);
        expect(rules.length, "no row names its rule").toBeGreaterThan(0);
        expect(rules.filter((r) => !named.has(r))).toEqual([]);
        return;
      }
      const file = /`([^`]+)`/.exec(line)?.[1];
      expect(file, "no file in backticks").toBeDefined();
      const step = /build plan (\d+\.\d+[a-z]?)/.exec(line)?.[1];
      if (step) expect(stepText(step) ?? "", `step ${step} doesn't name ${file}`).toContain(file!);
      else expect(existsSync(join(ROOT, file!)), `${file} doesn't exist`).toBe(true);
    });
  }
});

// ── Every shape's fields are shown: its snippet, or a part of it, is imported by a page ──
// Decided for build plan 6.1c, after the master's first review (context/reports/6.1c.md).

describe("every shape's snippet is imported by a page", () => {
  const imported = new Set(
    PAGES.flatMap((p) => [...p.text.matchAll(/from "\/snippets\/schema\/([^"]+)\.mdx"/g)].map((m) => m[1]!)),
  );
  for (const id of Object.keys(SHAPES)) {
    test(id, () => expect([...imported].some((i) => i === id || i.startsWith(`${id}/`)), `no page imports docs/snippets/schema/${id}.mdx or a part of it`).toBe(true));
  }
});
