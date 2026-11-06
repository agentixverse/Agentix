/**
 * What every thread may import, built once from source: `agentix:mcp`, with the official server in
 * it, and `agentix:broadcast`. Supplied by the sandbox, so a release holds only its author's code.
 */
import { readFileSync } from "node:fs";

let built: Promise<Record<string, string>> | null = null;

export function threadKit(): Promise<Record<string, string>> {
  built ??= (async () => {
    const mcp = await Bun.build({ entrypoints: [new URL("./mcp.ts", import.meta.url).pathname], target: "browser", minify: true });
    if (!mcp.success || !mcp.outputs[0]) throw new Error(`the thread kit didn't build: ${mcp.logs.join("; ")}`);
    return { mcp: await mcp.outputs[0].text(), broadcast: readFileSync(new URL("./broadcast.js", import.meta.url), "utf8") };
  })();
  return built;
}
