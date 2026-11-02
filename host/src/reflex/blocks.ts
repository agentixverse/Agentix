import { z } from "zod";
import type { Sandboxes } from "../sandbox/sandboxes";
import { ThreadUnavailable } from "../sandbox/sandboxes";
import { Manifest } from "../threads/manifest";
import { storeFiles } from "../threads/releases";
import { scan } from "../threads/scan";
import { Refusal } from "../tradespace/errors";

// A block is code, and it runs in workerd like a thread: no network, no bindings, nothing of the
// host. Its input is a copy, frozen, so it can't change the prices it's measured on (13 F12).
export const BlockKind = z.enum(["probe", "condition", "auto_exit"]);
export const BlockInput = z.strictObject({ kind: BlockKind, name: z.string().trim().min(1).max(100), code: z.string().min(1).max(200_000) });
export type Block = z.infer<typeof BlockInput> & { hash: string };
export type Outcome = { outcome: "fired" | "quiet" | "unknown"; reason?: string };

const WRAPPER = `import { evaluate } from "./block.js";
const freeze = (o) => { if (o && typeof o === "object") { Object.values(o).forEach(freeze); Object.freeze(o); } return o; };
const rpc = (id, body) => Response.json({ jsonrpc: "2.0", id, ...body });
export default {
  async fetch(request) {
    const { id, method, params } = await request.json();
    if (method === "ping") return rpc(id, { result: {} });
    if (method !== "evaluate") return rpc(id, { error: { message: "no such method" } });
    try {
      const value = await evaluate(freeze(params));
      // Only a real yes or no counts. Anything else is "can't say", never "no".
      if (value === true) return rpc(id, { result: { outcome: "fired" } });
      if (value === false) return rpc(id, { result: { outcome: "quiet" } });
      return rpc(id, { result: { outcome: "unknown", reason: "it didn't return true or false" } });
    } catch (e) {
      return rpc(id, { result: { outcome: "unknown", reason: String(e && e.message || e) } });
    }
  },
};
`;
const Reply = z.object({ outcome: z.enum(["fired", "quiet", "unknown"]), reason: z.string().optional() });

/** Stores a block's code under its hash, once it passes the scan. */
export function storeBlock(dataDir: string, name: string, code: string): string {
  const manifest = Manifest.parse({ name: "block", version: "1.0.0", author: "you", implements: [], hosts: [], permissions: [] });
  const report = scan(manifest, { [name]: code });
  if (report.flags.length) throw new Refusal(400, `block ${name}: ${report.flags.join("; ")}`);
  const encode = (s: string) => new TextEncoder().encode(s);
  return storeFiles(dataDir, manifest, {
    "agx.json": encode(JSON.stringify(manifest)),
    "logic/worker.js": encode(WRAPPER),
    "logic/block.js": encode(code),
  });
}

export type Evaluate = (hash: string, input: unknown) => Promise<Outcome>;

export function blockRunner(sandboxes: Pick<Sandboxes, "call">, timeoutMs = 2000): Evaluate {
  return async (hash, input) => {
    try {
      // Pure code, so it holds no scope: orb 0 means no orb.
      const result = await sandboxes.call(
        { release_hash: hash, thread: `block-${hash.slice(0, 12)}`, orb_id: 0, sector_id: 0 },
        "evaluate",
        input,
        timeoutMs
      );
      const parsed = Reply.safeParse(result);
      return parsed.success ? parsed.data : { outcome: "unknown", reason: "the block answered in the wrong shape" };
    } catch (error) {
      if (error instanceof ThreadUnavailable) return { outcome: "unknown", reason: error.message };
      throw error;
    }
  };
}
