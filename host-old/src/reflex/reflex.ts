import type { Database } from "bun:sqlite";
import { z } from "zod";
import type { Judge } from "../agents/scout";
import { Refused, SectorPolicy, checkStart } from "../trading/door";
import { liftKill, raiseKill, type ReasonName, standingKills } from "../trading/kills";
import { append, type By } from "../trading/journal";
import { MissionRow, positionOf } from "../trading/positions";
import type { Trading } from "../trading/trading";
import { Refusal } from "../tradespace/errors";
import { getSector } from "../tradespace/sectors";
import type { Block, Evaluate, Outcome } from "./blocks";
import { storeBlock } from "./blocks";
import { closedBy, intervalMs, isStale, type Bar } from "./bars";
import { Amounts, canonicalHash, failPoint, Money, type MoneyWire, rows, singleFlight, sqlList } from "@agentix/kernel";
import { DEPLOYMENT_WATCHED, MISSION_HOLDING } from "../lifecycle/machines";

const REFLEX: By = { kind: "reflex" };
const SCOUT: By = { kind: "scout" };
const LOOKBACK = 300;

export const DeploymentRow = z.object({
  id: z.number(),
  sector_id: z.number(),
  orb_id: z.number(),
  version_id: z.number(),
  pair: z.string(),
  interval: z.string(),
  qty: z.string(),
  state: z.string(),
  /** Where each value came from: you, or the template. */
  sources: z.string(),
});
export type Deployment = z.infer<typeof DeploymentRow>;
/** What a template states for itself, as a recipe states its quantities. Every value is optional. */
export type Defaults = { pairs?: string[]; interval?: string; qty?: MoneyWire };
class NotYet extends Error {}
export type ReadBars = (d: Deployment, from: number, to: number) => Promise<{ bars: Bar[]; fingerprint: string; uri: string; thread: string }>;

const blocksOf = (db: Database, versionId: number): Block[] => {
  const row = db.query("SELECT blocks FROM template_versions WHERE id = ?").get(versionId) as { blocks: string };
  return JSON.parse(row.blocks) as Block[];
};

// What the blocks say, as plain functions: the reflex below and a studio test both call them, so a
// test decides exactly as live does.

/** The bars a block may see at `now` are the closed ones in this range. */
export function lookback(interval: string, now: number) {
  const ms = intervalMs(interval);
  const to = now - (now % ms);
  return { from: to - LOOKBACK * ms, to };
}

type CantSay = { block: Block; reason: string };

/** Whether an auto exit fires, trying them in order, and the ones before it that can't say. */
export async function exitFires(evaluate: Evaluate, blocks: Block[], input: { bars: Bar[]; position: string; side: string }) {
  const unknown: CantSay[] = [];
  for (const block of blocks.filter((b) => b.kind === "auto_exit")) {
    const r = await evaluate(block.hash, input);
    if (r.outcome === "unknown") unknown.push({ block, reason: r.reason ?? "unknown" });
    if (r.outcome === "fired") return { fired: true, unknown };
  }
  return { fired: false, unknown };
}

/** Whether any probe fires, and the ones that can't say. */
export async function probeFires(evaluate: Evaluate, blocks: Block[], bars: Bar[]) {
  const probes = blocks.filter((b) => b.kind === "probe");
  const results = await Promise.all(probes.map((b) => evaluate(b.hash, { bars })));
  const unknown = results.flatMap((r, i): CantSay[] => (r.outcome === "unknown" ? [{ block: probes[i]!, reason: r.reason ?? "unknown" }] : []));
  return { fired: results.some((r) => r.outcome === "fired"), unknown };
}

/** A condition gates the firing, and only a real yes passes. The first that doesn't, as a reason. */
export async function conditionFails(evaluate: Evaluate, blocks: Block[], bars: Bar[]): Promise<string | null> {
  for (const c of blocks.filter((b) => b.kind === "condition")) {
    const r = await evaluate(c.hash, { bars });
    if (r.outcome !== "fired") return `condition ${c.name}: ${r.outcome}`;
  }
  return null;
}

// The reflex: blocks running with no model, live, on the wall clock.
export function createReflex(deps: {
  db: () => Database | null;
  trading: Pick<Trading, "startMission" | "close" | "exitScope">;
  evaluate: Evaluate;
  readBars: ReadBars;
  /** The thread a deployment trades through, which names the venue on the bus. */
  venueOf?: (d: Deployment) => string;
  /** How soon a failed read, or a bar not served yet, is tried again. */
  retryMs?: number;
  dataDir: string;
  log: (event: string, detail?: Record<string, unknown>) => void;
  /** The scout, for sectors that have it on. A studio test has none: it tests the reflex alone. */
  judge?: Judge;
}) {
  const seen = new Map<number, number>(); // deployment → newest bar evaluated
  const latest = new Map<number, number>(); // deployment → the close it is working on
  const flights = singleFlight(deps.log);
  let admitting = true;
  const db = () => {
    const d = deps.db();
    if (!d) throw new Error("the database is closed");
    return d;
  };

  const once = (d: Database, sectorId: number, block: string, reason: string, cause: string) => {
    const already = d.query("SELECT 1 FROM journal WHERE type = 'block.unknown' AND cause = ?").get(cause);
    if (!already) d.transaction(() => append(d, { sector_id: sectorId, type: "block.unknown", by: REFLEX, cause, content: { block, reason } })).immediate();
  };

  async function exits(dep: Deployment, blocks: Block[], bars: Bar[], barT: number) {
    const d = db();
    const open = rows(MissionRow, d.query(`SELECT * FROM missions WHERE deployment_id = ? AND state IN ${sqlList(MISSION_HOLDING)}`).all(dep.id));
    for (const m of open) {
      if (m.state !== "live") continue;
      const exit = await exitFires(deps.evaluate, blocks, { bars, position: String(positionOf(d, m.id)), side: m.side });
      // Can't say isn't quiet. It holds, and says so; stops at the venue still stand.
      for (const u of exit.unknown) once(d, dep.sector_id, u.block.name, u.reason, `unknown:${u.block.hash}:${m.id}:${barT}`);
      if (!exit.fired) continue;
      try {
        await deps.trading.close(m.id, undefined, REFLEX);
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
      }
    }
  }

  async function entries(dep: Deployment, blocks: Block[], segment: Awaited<ReturnType<ReadBars>>, bars: Bar[], barT: number, now: number, from: number) {
    const d = db();
    const key = `signal:${dep.id}:${dep.pair}:${barT}`;
    // One firing per deployment, pair and bar, so a restart can't fire the same bar twice.
    if (d.query("SELECT 1 FROM journal WHERE type = 'signal' AND cause = ?").get(key)) return;

    const probe = await probeFires(deps.evaluate, blocks, bars);
    // The same code can run in many deployments, so the deployment is part of what it was.
    for (const u of probe.unknown) once(d, dep.sector_id, u.block.name, u.reason, `unknown:${dep.id}:${u.block.hash}:${barT}`);
    if (!probe.fired) return;

    d.transaction(() =>
      append(d, {
        sector_id: dep.sector_id,
        type: "signal",
        by: REFLEX,
        cause: key,
        content: {
          key, deployment_id: dep.id, orb_id: dep.orb_id, pair: dep.pair, bar_t: barT,
          input: { thread: segment.thread, uri: segment.uri, from, to: now, fingerprint: segment.fingerprint },
        },
      })
    ).immediate();

    const blocked = (reason: string) =>
      d.transaction(() => append(d, { sector_id: dep.sector_id, type: "blocked", by: REFLEX, cause: key, content: { orb_id: dep.orb_id, pair: dep.pair, reason } })).immediate();

    // The pre-check: fresh market data first, so this holds with the scout off.
    if (isStale(barT, dep.interval, now)) return blocked(`stale market data: as_of ${barT + intervalMs(dep.interval)}`);
    const failed = await conditionFails(deps.evaluate, blocks, bars);
    if (failed) return blocked(failed);
    // The rest of the pre-check is the door's own question, creating nothing. Nobody is asked
    // about a signal the door would refuse.
    const qty = JSON.parse(dep.qty) as MoneyWire;
    try {
      checkStart(d, { orb_id: dep.orb_id, pair: dep.pair, qty, side: "buy" });
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return blocked(error.message);
    }
    let by: By["kind"] = "reflex";
    if (deps.judge && getSector(d, dep.sector_id).scout_on) {
      const j = await deps.judge(d, {
        key, sector_id: dep.sector_id, orb_id: dep.orb_id, deployment_id: dep.id, pair: dep.pair, interval: dep.interval, qty, bar_t: barT, fingerprint: segment.fingerprint, bars,
      });
      d.transaction(() => {
        append(d, { sector_id: dep.sector_id, type: "scout.decided", by: SCOUT, cause: key, content: { key, go: j.go, reason: j.reason, brief_hash: j.brief_hash, ms: j.ms } });
        if (!j.go) append(d, { sector_id: dep.sector_id, type: "no_go", by: SCOUT, cause: key, content: { key, reason: j.reason } });
      }).immediate();
      if (!j.go) return;
      by = "scout";
    }
    // A stop asked for while this was being checked wins: draining admits nothing new.
    if (!admitting) {
      d.transaction(() => append(d, { sector_id: dep.sector_id, type: "no_go", by: REFLEX, cause: key, content: { key, reason: "the host is stopping" } })).immediate();
      return;
    }
    try {
      await deps.trading.startMission({
        command_id: key, orb_id: dep.orb_id, pair: dep.pair, side: "buy", qty, started_by: by, deployment_id: dep.id,
      });
    } catch (error) {
      if (!(error instanceof Refusal)) throw error; // the door journaled it as blocked
    }
  }

  /** One deployment on one close. A new closed bar is what moves it. */
  async function step(dep: Deployment, close?: number) {
    const d = db();
    const now = Date.now();
    const { from, to } = lookback(dep.interval, now);
    const segment = await deps.readBars(dep, from, to);
    const bars = closedBy(segment.bars, dep.interval, now);
    const last = bars[bars.length - 1];
    if (!last) return;
    const barT = last[0];
    if ((seen.get(dep.id) ?? -1) < barT) {
      seen.set(dep.id, barT);
      const blocks = blocksOf(d, dep.version_id);
      await exits(dep, blocks, bars, barT);
      if (dep.state === "deployed") await entries(dep, blocks, segment, bars, barT, now, from);
    }
    // The clock said this bar closed, and the venue hasn't served it yet: read again shortly.
    if (close !== undefined && barT + intervalMs(dep.interval) < close) throw new NotYet(`${dep.pair} ${dep.interval} hasn't served the bar closing at ${close}`);
  }

  /**
   * A read that failed, or a bar not served yet, is tried again until it works or the next close
   * takes over. A hung thread holds up its own deployment only.
   */
  function stepUnit(dep: Deployment, close?: number) {
    latest.set(dep.id, close ?? 0);
    flights.run(`step:${dep.id}`, async () => {
      try {
        await step(dep, close);
      } catch (error) {
        if (!(error instanceof NotYet)) deps.log("step-failed", { deployment: dep.id, reason: (error as Error).message });
        if (!admitting) return;
        const retry = setTimeout(() => {
          if (admitting && latest.get(dep.id) === (close ?? 0)) stepUnit(dep, close);
        }, deps.retryMs ?? 1000);
        retry.unref();
      }
    });
  }

  const watched = () =>
    rows(
      DeploymentRow,
      db()
        .query(
          `SELECT d.* FROM deployments d JOIN orbs o ON o.id = d.orb_id
           WHERE d.state IN ${sqlList(DEPLOYMENT_WATCHED)} AND o.state = 'connected'`
        )
        .all()
    );

  async function thresholds(sectorId: number) {
    const d = db();
    const row = d.query("SELECT policy FROM sectors WHERE id = ?").get(sectorId) as { policy: string };
    const list = SectorPolicy.parse(JSON.parse(row.policy)).thresholds ?? [];
    if (!list.length) return;
    const facts = sectorFacts(d, sectorId);
    const scope = { kind: "sector" as const, id: sectorId };
    for (const t of list) {
      const reason: ReasonName = t.effect === "flatten" ? "threshold_flatten" : "threshold_reduce";
      const id = `${reason}:sector-${sectorId}:${t.id}`;
      let r: Outcome;
      try {
        r = await deps.evaluate(storeBlock(deps.dataDir, t.id, t.code), facts);
      } catch (error) {
        r = { outcome: "unknown", reason: (error as Error).message };
      }
      // A threshold that can't be evaluated counts as violated, and names itself.
      const violated = r.outcome !== "quiet";
      const why = r.outcome === "unknown" ? `threshold ${t.id} can't be evaluated: ${r.reason}` : `threshold ${t.id} is violated`;
      const held = standingKills(d, sectorId).some((k) => k.id === id);
      if (violated && !held) {
        // One kill, on the record before anything closes: a flatten is a standing order from this
        // moment, so a crash before the closes go out only delays them.
        d.transaction(() => raiseKill(d, sectorId, { reason, scope, detail: t.id, why }, REFLEX)).immediate();
        failPoint("reflex.threshold.before-close");
        if (t.effect === "flatten") await deps.trading.exitScope(sectorId, scope, REFLEX);
      } else if (!violated && held && t.effect === "reduce") {
        d.transaction(() => liftKill(d, sectorId, id, `threshold ${t.id} is clear`, REFLEX, "conditionMet")).immediate();
      }
    }
  }

  return {
    step,
    thresholds,

    /** Every deployment once, at boot: bars missed while offline still count for exits. */
    catchUp() {
      if (!deps.db()) return;
      for (const dep of watched()) stepUnit(dep);
    },

    /** The intervals deployments run on, which the clock watches. */
    intervals: () => [...new Set(deps.db() ? watched().map((d) => d.interval) : [])].map((name) => ({ name, ms: intervalMs(name) })),

    /** A bar closed: the deployments on that interval step, each as its own unit. */
    barClosed(interval: string, close: number) {
      if (!deps.db()) return;
      for (const dep of watched()) if (dep.interval === interval) stepUnit(dep, close);
    },

    /** A venue pushed a closed bar: its deployments on that pair and interval step at once. */
    barPushed(venue: string, pair: string, interval: string, t: number) {
      if (!deps.db()) return;
      for (const dep of watched()) {
        if (dep.interval === interval && dep.pair.replace("/", "-") === pair && deps.venueOf?.(dep) === venue) stepUnit(dep, t + intervalMs(interval));
      }
    },

    /** A sector's thresholds, unless they are still running. Every sector when none is named. */
    checkThresholds(sectorId?: number) {
      const d = deps.db();
      if (!d) return;
      const ids = sectorId !== undefined ? [sectorId] : (d.query("SELECT id FROM sectors WHERE state = 'active'").all() as { id: number }[]).map((s) => s.id);
      for (const id of ids) flights.run(`thresholds:${id}`, () => thresholds(id));
    },

    /** From here no signal opens a mission. Exits and thresholds still run. */
    close() {
      admitting = false;
    },
    drain: () => flights.drain(),

    /** A signal with no outcome when the host died has missed its moment. */
    recover() {
      const d = db();
      d.transaction(() => {
        const rows = d.query("SELECT sector_id, cause FROM journal WHERE type = 'signal'").all() as { sector_id: number; cause: string }[];
        for (const { sector_id, cause } of rows) {
          const settled = d.query("SELECT 1 FROM journal WHERE cause = ? AND type IN ('blocked', 'no_go', 'mission.started') LIMIT 1").get(cause);
          if (!settled) append(d, { sector_id, type: "no_go", by: REFLEX, cause, content: { key: cause, reason: "the host restarted, and this signal is too old" } });
        }
      }).immediate();
    },
  };
}
export type Reflex = ReturnType<typeof createReflex>;

/** What a threshold sees. Money is whole units per asset, never added across assets. */
function sectorFacts(d: Database, sectorId: number) {
  const realized = new Amounts();
  const rows = d.query("SELECT content FROM journal WHERE sector_id = ? AND type = 'fill'").all(sectorId) as { content: string }[];
  for (const r of rows) {
    const pnl = (JSON.parse(r.content) as { pnl?: MoneyWire }).pnl;
    if (pnl) realized.add(Money.from(pnl));
  }
  const open = (d.query("SELECT COUNT(*) AS n FROM missions WHERE sector_id = ? AND state != 'closed'").get(sectorId) as { n: number }).n;
  return { open_missions: open, realized: realized.toRecord(), fills: rows.length };
}

export const versionHash = (blocks: Block[], defaults: Defaults) => canonicalHash({ blocks: blocks.map((b) => ({ kind: b.kind, hash: b.hash })), defaults });
