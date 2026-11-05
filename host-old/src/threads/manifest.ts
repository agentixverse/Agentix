import { z } from "zod";

// agx.json, per docs/threads/manifest.mdx. Unknown keys are refused, because a key this code
// silently ignores is a promise nobody is keeping.
export const Manifest = z
  .strictObject({
    name: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    version: z.string().regex(/^\d+\.\d+\.\d+/),
    author: z.string(),
    group: z.string().optional(),
    network: z.strictObject({ id: z.string().min(1), custody: z.enum(["thread", "wallet"]) }).optional(),
    requires: z.strictObject({ network: z.string().regex(/^[a-z0-9-]+@.+$/) }).optional(),
    implements: z.array(z.string()),
    hosts: z.array(z.string()),
    permissions: z.array(z.string()),
    // The subjects it may publish and read on the bus. {orb} is filled in when its sandbox starts.
    publishes: z.array(z.string()).optional(),
    subscribes: z.array(z.string()).optional(),
    contributes: z.record(z.string(), z.unknown()).optional(),
    ui: z.record(z.string(), z.unknown()).optional(),
    tape: z.strictObject({ intervals: z.array(z.string()).optional(), max_range_days: z.number().optional(), simulated: z.boolean() }).optional(),
    // How a backtest fills orders so it behaves like this venue. The venue says it, never the test.
    backtest: z.strictObject({ fee_bps: z.number().int().min(0).max(1000), slippage_bps: z.number().int().min(0).max(1000), fill: z.literal("next_bar_open") }).optional(),
  })
  .refine((m) => !(m.network && m.requires), "a thread is a network or an extension, not both")
  // Calls and their replies travel on these, and every call to every thread would match a leading *.
  .refine((m) => [...(m.publishes ?? []), ...(m.subscribes ?? [])].every((s) => !["mcp", "_inbox", "*"].includes(s.split(".")[0]!)), "a thread can't name mcp or _inbox subjects, or begin one with a wildcard")
  .refine((m) => [...(m.publishes ?? []), ...(m.subscribes ?? [])].every((s) => !/^(orders|statement)\./.test(s) || s.split(".")[1] === "{orb}"), "a thread's orders and statement subjects name {orb}: it can only speak for its own");
export type Manifest = z.infer<typeof Manifest>;

export const kindOf = (m: Manifest) => (m.network ? "network" : m.requires ? "extension" : "data");
export const isSimulated = (m: Manifest) => m.tape?.simulated === true;

/** Does this extension go on an orb made by that network thread? */
export function fitsNetwork(extension: Manifest, network: Manifest): boolean {
  if (!extension.requires || !network.network) return false;
  const at = extension.requires.network.indexOf("@");
  const id = extension.requires.network.slice(0, at);
  const range = extension.requires.network.slice(at + 1);
  return id === network.network.id && Bun.semver.satisfies(network.version, range);
}

/** True if this release asks for nothing the installed one didn't have. */
export function asksForNothingNew(next: Manifest, installed: Manifest): boolean {
  const within = (a: string[], b: string[]) => a.every((x) => b.includes(x));
  return (
    within(next.hosts, installed.hosts) &&
    within(next.permissions, installed.permissions) &&
    within(next.publishes ?? [], installed.publishes ?? []) &&
    within(next.subscribes ?? [], installed.subscribes ?? []) &&
    next.network?.custody === installed.network?.custody
  );
}
