/**
 * What the sandbox supplies, built once from source: `agentix:mcp`, with the official server in it,
 * `agentix:broadcast`, and the entry a paper orb starts with. A release holds only its author's code.
 */
import { readFileSync } from "node:fs";

let built: Promise<{ modules: Record<string, string>; paper: Record<string, string>; paperKit: Record<string, string> }> | null = null;
const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");
const core = () => source("./paper-core.js").replace('from "./fill.js"', 'from "./paper-fill.js"');

export function threadKit() {
  built ??= (async () => {
    const bundled = async (file: string) => {
      const out = await Bun.build({ entrypoints: [new URL(file, import.meta.url).pathname], target: "browser", minify: true });
      if (!out.success || !out.outputs[0]) throw new Error(`the thread kit didn't build ${file}: ${out.logs.join("; ")}`);
      return out.outputs[0].text();
    };
    const mcp = await Bun.build({ entrypoints: [new URL("./mcp.ts", import.meta.url).pathname], target: "browser", minify: true });
    if (!mcp.success || !mcp.outputs[0]) throw new Error(`the thread kit didn't build: ${mcp.logs.join("; ")}`);
    return {
      // `agentix:thread`, the kit a thread is written against (build plan 6.2b), beside the old two until 6.2c.
      modules: { mcp: await mcp.outputs[0].text(), broadcast: await bundled("./broadcast.js"), thread: source("../../../../packages/sandbox/src/kit/thread.js") },
      // Beside the thread's own files, under names it can't have: a release's modules sit in `logic/`.
      // The account is one core, shared; the entry is the thread's kit's (build plan 6.2b).
      paper: { "paper-entry.js": source("./paper-entry.js"), "paper-core.js": core(), "paper-fill.js": source("./fill.js") },
      paperKit: { "paper-entry.js": source("./paper-kit.js"), "paper-core.js": core(), "paper-fill.js": source("./fill.js") },
    };
  })();
  return built;
}
