// The build plan's steps, and the finished ones in the build history: one reader, used by plan.test.ts
// and closure.test.ts. A finished step leaves the plan for the history ("How every step is done", 10),
// and is still a step the plan and the docs may name.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const ROOT = join(import.meta.dir, "../../..");
export const PLAN_PATH = join(ROOT, "context/build-plan.md");
export const PLAN = readFileSync(PLAN_PATH, "utf8");
export const LINES = PLAN.split("\n");

/** Where `## The steps` starts and `## Not in the first version` ends the steps. */
const STEPS_START = LINES.findIndex((l) => l === "## The steps");
const STEPS_END = LINES.findIndex((l) => l === "## Not in the first version");

export type Step = { id: string; line: number; text: string };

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

/** Each finished step in the history, by its `### <id> · ` heading, with its text up to the next heading. */
function done(): Map<string, string> {
  const lines = readFileSync(join(ROOT, "context/build-history.md"), "utf8").split("\n");
  const out = new Map<string, string>();
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i]!.match(/^### (\d+\.\d+[a-z]?) · /);
    if (!m) continue;
    let j = i + 1;
    while (j < lines.length && !/^#{2,3} /.test(lines[j]!)) j++;
    out.set(m[1]!, lines.slice(i, j).join("\n"));
  }
  return out;
}

export const STEPS = steps();
export const DONE = done();
export const STEP_IDS = new Set([...STEPS.map((s) => s.id), ...DONE.keys()]);

/** Steps the plan may name without a heading: 12.2 was removed (decision 49); 12.6 exists only if 11.2 says yes. */
export const NAMED_WITHOUT_HEADING = new Set(["12.2", "12.6"]);

/** A step's text, from the plan or the history. */
export const stepText = (id: string): string | undefined => STEPS.find((s) => s.id === id)?.text ?? DONE.get(id);
