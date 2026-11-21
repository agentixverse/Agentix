import type { Database } from "bun:sqlite";
import { z } from "zod";
import { canonicalHash, failPoint, singleFlight } from "@agentix/kernel";
import { type AssetList } from "../modes/assets";
import { readTrade, TradeJson } from "../modes";
import { SectorPolicy, sectorFacts } from "../trading/door";
import { type By } from "../trading/journal";
import { liftKill, raiseKill, type ReasonName, standingKills } from "../trading/kills";
import type { Trading } from "../trading/trading";
import { intervalMs } from "./bars";
import { type Block, type Entry, type Evaluate, type Outcome } from "./blocks";
import { factVars } from "./step";

const HOST: By = { kind: "host" };

export const DeploymentRow = z.object({
  id: z.number(),
  sector_id: z.number(),
  orb_id: z.number(),
  version_id: z.number(),
  // What it opens: its mode's own JSON, as a trade is everywhere. Its list is read from it. Null while fitting (build plan 7.2a).
  trade: z.string().nullable().transform((t) => (t === null ? null : TradeJson.parse(JSON.parse(t)))),
  interval: z.string().nullable(),
  state: z.string(),
  /** The last bar it ran. Null until its first. */
  last_bar: z.number().nullable().optional(),
  /** Where each value came from: you, the template, or the scout (scout values carry a reason). */
  sources: z.string(),
  /** What its values make of its blocks. */
  fitted: z.string().nullable().optional(),
  /** Its strategy file, and the hash of the surface it was checked against (build plan 6.8b). */
  file: z.string().nullable().optional(),
  surface_hash: z.string().nullable().optional(),
  /** Its own `explore`, overriding the strategy file's (build plan 7.1): JSON `"once"` or `{"every": "1s"}`. */
  explore: z.string().nullable().optional(),
}).transform((d) => ({ ...d, assets: d.trade ? readTrade(d.trade).ticket.assets : null }));
export type Deployment = z.infer<typeof DeploymentRow>;
/** What a template states for itself, as a recipe states its quantities. Every value is optional. */
export type Defaults = { assets?: AssetList[]; interval?: string; trade?: TradeJson } & Record<string, unknown>;

/** The longest lookback any block uses: read from them, so nobody types it. */
export const warmUpOf = (blocks: readonly Block[], entry: Entry) => Math.max(1, entry.warm_up ?? 1, ...blocks.map((b) => b.warm_up ?? 1));

/** The bars a block may see at `now` are the closed ones in this range: exactly its warm-up, live or in a test. */
export function lookback(interval: string, now: number, warmUp: number) {
  const ms = intervalMs(interval);
  const to = now - (now % ms);
  return { from: to - warmUp * ms, to };
}

/** Policy thresholds runner, kept until 6.10a moves thresholds off the Go CEL. */
export function createThresholds(deps: {
  db: () => Database | null;
  trading: Pick<Trading, "exitScope">;
  evaluate: Evaluate;
  log: (event: string, detail?: Record<string, unknown>) => void;
}) {
  const flights = singleFlight(deps.log);

  async function thresholds(sectorId: number) {
    const d = deps.db();
    if (!d) return;
    const row = d.query("SELECT policy FROM sectors WHERE id = ?").get(sectorId) as { policy: string } | null;
    if (!row) return;
    const list = SectorPolicy.parse(JSON.parse(row.policy)).thresholds ?? [];
    if (!list.length) return;
    const facts = sectorFacts(d, sectorId);
    const scope = { kind: "sector" as const, id: sectorId };
    for (const t of list) {
      const reason: ReasonName = t.effect === "flatten" ? "threshold_flatten" : "threshold_reduce";
      const id = `${reason}:sector-${sectorId}:${t.id}`;
      let r: Outcome;
      try {
        r = await deps.evaluate({ kind: "threshold", code: t.code }, { vars: factVars(facts) });
      } catch (error) {
        r = { outcome: "unknown", reason: (error as Error).message };
      }
      // A threshold that can't be evaluated counts as violated, and names itself.
      const violated = r.outcome !== "quiet";
      const why = r.outcome === "unknown" ? `threshold ${t.id} can't be evaluated: ${r.reason}` : `threshold ${t.id} is violated`;
      const held = standingKills(d, sectorId).some((k) => k.id === id);
      if (violated && !held) {
        d.transaction(() => raiseKill(d, sectorId, { reason, scope, detail: t.id, why }, HOST)).immediate();
        failPoint("reflex.threshold.before-close");
        if (t.effect === "flatten") await deps.trading.exitScope(sectorId, scope, HOST);
      } else if (!violated && held && t.effect === "reduce") {
        d.transaction(() => liftKill(d, sectorId, id, `threshold ${t.id} is clear`, HOST, "conditionMet")).immediate();
      }
    }
  }

  return {
    checkThresholds(sectorId?: number) {
      const d = deps.db();
      if (!d) return;
      const ids = sectorId !== undefined ? [sectorId] : (d.query("SELECT id FROM sectors WHERE state = 'active'").all() as { id: number }[]).map((s) => s.id);
      for (const id of ids) flights.run(`thresholds:${id}`, () => thresholds(id));
    },
    drain: () => flights.drain(),
  };
}
export type ThresholdRunner = ReturnType<typeof createThresholds>;

export const versionHash = (blocks: Block[], entry: Entry, defaults: Defaults, needs: Record<string, unknown> = {}) => canonicalHash({ blocks: blocks.map((b) => ({ kind: b.kind, hash: b.hash })), entry, defaults, needs });
