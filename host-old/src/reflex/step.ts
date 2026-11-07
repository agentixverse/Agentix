import { Refused } from "../trading/engine";
import type { Block, Entry, Outcome } from "./blocks";

// One bar of one strategy (docs/concepts/strategies.mdx#one-engine): exits, then entries. Live and a
// test both run this. Only what answers its orders differs: `trade-impl` goes to the door, and
// `backtest-impl` to the engine. It imports nothing that needs a database, so it runs in a sandbox.

/** What the blocks say on this bar. Whether it asks the reflex or a list of answers isn't its business. */
export type Says = (block: { kind: Block["kind"] | "stop" | "target"; code: string; name?: string }, vars?: Record<string, unknown>) => Promise<Outcome>;

export type OpenTrade = {
  id: number;
  /** How the venue's statement shows it, which says which way a price must move to reach its target. */
  heldAs: "long" | "short";
  position: bigint;
  decimals: number;
  entryPrice: number;
  enteredAt: number;
  target: string | null;
  /** A mission keeps the rules it started under. */
  blocks: Block[];
};
export type Levels = { stop?: string; target?: string };

export interface TradeImpl {
  open(): OpenTrade[] | Promise<OpenTrade[]>;
  /** A live trade whose stop should be there and isn't gets it now. */
  protect(trade: OpenTrade): void | Promise<void>;
  close(id: number): void | Promise<void>;
  cantSay(block: Block, reason: string, mission?: number): void;
  /** One firing per bar, so a restart can't fire the same bar twice. */
  signalled(): boolean;
  signal(): void;
  stale(): Promise<string | null> | string | null;
  blocked(reason: string, step?: "policy"): void;
  /** The door's whole question, creating nothing. A no is recorded by whoever answers. */
  ask(): Promise<boolean>;
  /** The scout: live it judges, and in a test its recorded answer stands. */
  judge(): Promise<boolean>;
  start(levels: Levels): void | Promise<void>;
}

/** What an auto exit sees of its trade, as numbers. */
export function tradeVars(position: bigint, decimals: number, entryPrice: number, barsHeld: number) {
  return { position: Number(position) / 10 ** decimals, entry_price: entryPrice, bars_held: barsHeld };
}

/** A target is a price the entry fixed: a close past it ends the trade. */
export const targetHit = (heldAs: "long" | "short", close: number, target: number) => (heldAs === "long" ? close >= target : close <= target);

async function exits(bar: { t: number; close: number; ms: number }, says: Says, impl: TradeImpl) {
  for (const trade of await impl.open()) {
    await impl.protect(trade);
    const held = Math.max(0, Math.floor((bar.t + bar.ms - trade.enteredAt) / bar.ms));
    const vars = tradeVars(trade.position, trade.decimals, trade.entryPrice, held);
    let fired = false;
    for (const block of trade.blocks) {
      if (block.kind !== "auto_exit") continue;
      const r = await says(block, vars);
      // Can't say isn't quiet. It holds, and says so; a stop at the venue still stands.
      if (r.outcome === "unknown") impl.cantSay(block, r.reason ?? "unknown", trade.id);
      if (r.outcome === "fired") {
        fired = true;
        break;
      }
    }
    const reached = trade.target !== null && targetHit(trade.heldAs, bar.close, Number(trade.target));
    if (fired || reached) await impl.close(trade.id);
  }
}

async function entries(says: Says, blocks: readonly Block[], entry: Entry, impl: TradeImpl) {
  if (impl.signalled()) return;
  let fired = false;
  for (const block of blocks) {
    if (block.kind !== "probe") continue;
    const r = await says(block);
    if (r.outcome === "unknown") impl.cantSay(block, r.reason ?? "unknown");
    if (r.outcome === "fired") fired = true;
  }
  if (!fired) return;
  impl.signal();

  const stale = await impl.stale();
  if (stale) return impl.blocked(stale);
  // A condition gates the firing, and only a real yes passes.
  for (const block of blocks) {
    if (block.kind !== "condition") continue;
    const r = await says(block);
    if (r.outcome !== "fired") return impl.blocked(`condition ${block.name}: ${r.outcome}${r.reason ? ` (${r.reason})` : ""}`);
  }
  // A stop and a target that can't be read aren't left out: there is no such trade.
  const levels: Levels = {};
  for (const k of ["stop", "target"] as const) {
    if (!entry[k]) continue;
    const r = await says({ kind: k, code: entry[k] });
    if (r.value === undefined || !Number.isFinite(r.value) || r.value <= 0) return impl.blocked(`the entry's ${k} can't be read: ${r.reason ?? r.value}`, "policy");
    levels[k] = r.value.toFixed(8);
  }
  if (!(await impl.ask())) return;
  if (!(await impl.judge())) return;
  await impl.start(levels);
}

/** One closed bar: what is open may close, then what fired may open. */
export async function stepBar(bar: { t: number; close: number; ms: number }, plan: { blocks: readonly Block[]; entry: Entry; entriesOpen: boolean }, says: Says, impl: TradeImpl) {
  await exits(bar, says, impl);
  if (plan.entriesOpen) await entries(says, plan.blocks, plan.entry, impl);
}

export type Threshold = { id: string; code: string; effect: "reduce" | "flatten" };
export type Facts = { open_missions: number; fills: number; realized: Record<string, string> };
/** What a threshold sees: the sector's facts, as numbers. Money is whole units per asset, never added across assets. */
export const factVars = (f: Facts) => ({
  open_missions: f.open_missions,
  fills: f.fills,
  realized: Object.fromEntries(Object.entries(f.realized).map(([asset, amount]) => [asset, Number(amount)])),
});

/** The door's threshold check: a threshold on what is known before the trade, read as if this one had opened. A crash counts as violated. */
export async function refuseOverThreshold(list: readonly Threshold[], facts: Facts, say: (t: Threshold, vars: ReturnType<typeof factVars>) => Promise<Outcome>) {
  const vars = factVars({ ...facts, open_missions: facts.open_missions + 1 });
  for (const t of list) {
    let r: Outcome;
    try {
      r = await say(t, vars);
    } catch (error) {
      r = { outcome: "unknown", reason: (error as Error).message };
    }
    if (r.outcome === "unknown") throw new Refused("policy", `threshold ${t.id} can't be evaluated: ${r.reason}`);
    if (r.outcome !== "quiet") throw new Refused("policy", `this would violate threshold ${t.id}`);
  }
}
