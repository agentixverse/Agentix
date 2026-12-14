import type { Database } from "bun:sqlite";
import { z } from "zod";
import { failPoint, singleFlight } from "@agentix/kernel";
import { readTrade, TradeJson } from "@agentix/modes";
import type { By } from "../activity/journal";
import { sectorFacts, SectorPolicy, tradespaceFacts, tradespacePolicy } from "../trading/door";
import { liftKill, raiseKill, standingKills, type ReasonName } from "../trading/kills";
import type { Trading } from "../trading/trading";
import { intervalMs } from "./bars";
import { factVars, type EvaluateThreshold, type Outcome } from "./composer/wasm";

const HOST: By = { kind: "host" };

export type Values = Record<string, number>;

export const DeploymentRow = z
  .object({
    id: z.number(),
    sector_id: z.number(),
    version_id: z.number(),
    trade: z.string().nullable().transform((t) => (t === null ? null : TradeJson.parse(JSON.parse(t)))),
    interval: z.string().nullable(),
    state: z.string(),
    last_bar: z.number().nullable().optional(),
    sources: z.string(),
    fitted: z.string().nullable().optional(),
    file: z.string().nullable().optional(),
    surface_hash: z.string().nullable().optional(),
    explore: z.string().nullable().optional(),
    approved_wiring: z.string().nullable().optional(),
    approved_hash: z.string().nullable().optional(),
    upgrade_base_hash: z.string().nullable().optional(),
    created_at: z.number().optional(),
  })
  .transform((d) => ({ ...d, assets: d.trade ? readTrade(d.trade).ticket.assets : null }));
export type Deployment = z.infer<typeof DeploymentRow>;

export function lookback(interval: string, now: number, warmUp: number) {
  const ms = intervalMs(interval);
  const to = now - (now % ms);
  return { from: to - warmUp * ms, to };
}

export function createThresholds(deps: {
  db: () => Database | null;
  trading: Pick<Trading, "exitScope">;
  evaluate: EvaluateThreshold;
  log: (event: string, detail?: Record<string, unknown>) => void;
}) {
  const flights = singleFlight(deps.log);

  async function thresholds(sectorId: number) {
    const d = deps.db();
    if (!d) return;
    const r = d.query("SELECT policy FROM sectors WHERE id = ?").get(sectorId) as { policy: string } | null;
    if (!r) return;
    const list = SectorPolicy.parse(JSON.parse(r.policy)).thresholds ?? [];
    const sectorMode = d.query("SELECT mode, state FROM sectors WHERE id = ?").get(sectorId) as { mode: string; state: string };
    const liveActive = sectorMode.mode === "live" && sectorMode.state === "active";
    const tradespace = liveActive ? tradespacePolicy(d).thresholds : [];
    const layers: {
      thresholds: typeof list;
      facts: ReturnType<typeof sectorFacts>;
      killId: (reason: string, t: string) => string;
      scope: { kind: "sector"; id: number } | { kind: "tradespace" };
    }[] = [
      { thresholds: tradespace, facts: liveActive ? tradespaceFacts(d) : sectorFacts(d, sectorId), killId: (reason, t) => `${reason}:tradespace:${t}`, scope: { kind: "tradespace" } },
      { thresholds: list, facts: sectorFacts(d, sectorId), killId: (reason, t) => `${reason}:sector-${sectorId}:${t}`, scope: { kind: "sector", id: sectorId } },
    ];
    for (const layer of layers) {
      const scope = layer.scope;
      for (const t of layer.thresholds) {
        const reason: ReasonName = t.effect === "flatten" ? "threshold_flatten" : "threshold_reduce";
        const id = layer.killId(reason, t.id);
        let outcome: Outcome;
        try {
          outcome = await deps.evaluate({ kind: "threshold", code: t.code }, { vars: factVars(layer.facts) });
        } catch (error) {
          outcome = { outcome: "unknown", reason: (error as Error).message };
        }
        const violated = outcome.outcome !== "quiet";
        const why = outcome.outcome === "unknown" ? `threshold ${t.id} can't be evaluated: ${outcome.reason}` : `threshold ${t.id} is violated`;
        const held = standingKills(d, sectorId).some((k) => k.id === id);
        if (violated && !held) {
          const k = d.transaction(() => raiseKill(d, sectorId, { reason, scope, detail: t.id, why }, HOST)).immediate();
          failPoint("thresholds.before-close");
          if (t.effect === "flatten") await deps.trading.exitScope(sectorId, scope, HOST, false, k.id);
        } else if (!violated && held && t.effect === "reduce") {
          d.transaction(() => liftKill(d, sectorId, id, `threshold ${t.id} is clear`, HOST, "conditionMet")).immediate();
        }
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
