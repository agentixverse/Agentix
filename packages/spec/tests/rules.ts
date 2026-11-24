// Spec: docs/reference/conventions.mdx, "Rules". Every reference page states its rules as a numbered
// list under "## Rules" (or "## The rules"). A rule's id is its page's path under docs/reference and
// its number: `composer/runtime.7`.
import { Glob } from "bun";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const ROOT = join(import.meta.dir, "../../..");
export const REFERENCE = join(ROOT, "docs/reference");

/** Every rule on every reference page, by id. */
export function rules(): Map<string, string> {
  const found = new Map<string, string>();
  for (const file of new Glob("**/*.mdx").scanSync(REFERENCE)) {
    const page = file.replace(/\.mdx$/, "");
    let inRules = false;
    let fenced = false;
    for (const line of readFileSync(join(REFERENCE, file), "utf8").split("\n")) {
      if (line.trim().startsWith("```")) fenced = !fenced;
      if (fenced) continue;
      if (/^## /.test(line)) inRules = /^## (The rules|Rules)\s*$/.test(line);
      const rule = inRules && /^(\d+)\. (.+)/.exec(line);
      if (rule) found.set(`${page}.${rule[1]}`, rule[2]!);
    }
  }
  return found;
}

/** Every rule a test or a case file says it proves, with the file that says so. */
export function proved(): { rule: string; file: string }[] {
  const out: { rule: string; file: string }[] = [];
  const say = (file: string, list: string) => {
    for (const rule of list.split(",").map((r) => r.trim()).filter(Boolean)) out.push({ rule, file });
  };
  for (const pattern of ["packages/**/*.test.ts", "packages/**/*.rs", "host/**/*.test.ts", "host-old/**/*.test.ts", "app/**/*.test.ts"]) {
    for (const file of new Glob(pattern).scanSync(ROOT)) {
      if (file.includes("node_modules")) continue;
      // A proves line is a comment line of its own; "// proves:" inside a test title is prose.
      for (const m of readFileSync(join(ROOT, file), "utf8").matchAll(/^\s*\/\/ proves: ([^\n]+)/gm)) say(file, m[1]!);
    }
  }
  for (const file of new Glob("packages/spec/cases/**/*.json").scanSync(ROOT)) {
    for (const c of JSON.parse(readFileSync(join(ROOT, file), "utf8")) as { proves?: string[] }[]) say(file, (c.proves ?? []).join(","));
  }
  return out;
}
