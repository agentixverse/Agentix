/**
 * What the sandbox supplies, built once from source: `agentix:thread`, the kit a thread is written against
 * (build plan 6.2b), and what a paper orb starts with in front of it. A release holds only its author's code.
 */
import { readFileSync } from "node:fs";

let built: Promise<{ modules: Record<string, string>; paper: Record<string, string> }> | null = null;
const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
const core = () => source("./paper-core.js").replace('from "./fill.js"', 'from "./paper-fill.js"');

export const THREAD_KIT_URL = new URL("../../../../packages/sandbox/src/kit/thread.js", import.meta.url).href;

export function threadKit() {
  built ??= Promise.resolve({
    modules: { thread: source("../../../../packages/sandbox/src/kit/thread.js") },
    // Beside the thread's own files, under names it can't have: a release's modules sit in `logic/`.
    paper: { "paper-entry.js": source("./paper-kit.js"), "paper-core.js": core(), "paper-fill.js": source("./fill.js") },
  });
  return built;
}
