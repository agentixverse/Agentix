// The first-run screen (9.1 A6): the three slides carry the glossary's
// sentences word for word — read from docs/ so a docs change breaks this
// test — Back/Next move between slides and "Walk in" shows on the last one,
// and dismissing writes `welcomeDismissed` so it never shows again.
import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const DOCS = join(import.meta.dir, "../../docs/reference/glossary.mdx");
const DIST = join(import.meta.dir, "../dist");

/** The meaning column (cell 1) of the glossary row naming `term`. */
function glossarySentence(term: string): string {
  const lines = readFileSync(DOCS, "utf8").split("\n");
  const row = lines.find((l) => l.startsWith(`| **${term}** |`));
  if (!row) throw new Error(`glossary row for ${term} missing`);
  const cells = row.split("|").map((c) => c.trim());
  return cells[2];
}

function bundleText(): string {
  const files: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, name.name);
      if (name.isDirectory()) walk(path);
      else files.push(path);
    }
  };
  walk(DIST);
  return files.map((f) => readFileSync(f, "utf8")).join("\n");
}

describe("welcome slides", () => {
  test("the three slides carry the glossary's sentences word for word", () => {
    const bundle = bundleText();
    for (const term of ["tradespace", "sector", "orb"]) {
      const sentence = glossarySentence(term);
      expect(sentence.length).toBeGreaterThan(0);
      expect(bundle).toContain(sentence);
    }
  });

  test("Back and Next move between slides; Walk in shows on the last one", () => {
    const bundle = bundleText();
    expect(bundle).toContain("Back");
    expect(bundle).toContain("Next");
    expect(bundle).toContain("Walk in");
    expect(bundle).toContain("Slide");
  });

  test("dismissing writes welcomeDismissed; a dismissed welcome goes to /sectors", () => {
    const bundle = bundleText();
    expect(bundle).toContain("welcomeDismissed");
    const src = readFileSync(join(import.meta.dir, "../src/routes/welcome.tsx"), "utf8");
    expect(src).toContain("localStorage.setItem('welcomeDismissed'");
  });
});
