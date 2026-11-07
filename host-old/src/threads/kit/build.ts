/**
 * What the sandbox supplies, built once from source: `agentix:mcp`, with the official server in it,
 * `agentix:broadcast`, and the entry a paper orb starts with. A release holds only its author's code.
 */
import { readFileSync } from "node:fs";

let built: Promise<{ modules: Record<string, string>; paper: Record<string, string> }> | null = null;
const source = (file: string) => readFileSync(new URL(file, import.meta.url), "utf8");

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
      modules: { mcp: await mcp.outputs[0].text(), broadcast: await bundled("./broadcast.js") },
      // Beside the thread's own files, under names it can't have: a release's modules sit in `logic/`.
      paper: { "paper-entry.js": source("./paper-entry.js").replace('from "./fill.js"', 'from "./paper-fill.js"'), "paper-fill.js": source("./fill.js") },
    };
  })();
  return built;
}
