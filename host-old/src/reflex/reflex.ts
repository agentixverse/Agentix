import type { Database } from "bun:sqlite";
import { z } from "zod";
import { type AssetList, assetsKey, assetsSubject, assetsText, fromKey, sameAssets } from "../modes/assets";
import type { Judge } from "../agents/scout";
import { Refused, SectorPolicy, sectorFacts } from "../trading/door";
import { liftKill, raiseKill, type ReasonName, standingKills } from "../trading/kills";
import { append, type By } from "../trading/journal";
import { actionsOf, MissionRow, openingOf, positionOf } from "../trading/positions";
import { readTrade, TradeJson } from "../modes";
import type { Trading } from "../trading/trading";
import { Refusal } from "../tradespace/errors";
import { getSector } from "../tradespace/sectors";
import { type Block, type Entry, type Evaluate, type Outcome, type Read, type Values } from "./blocks";
import { barRan, fittedOf, readVersion } from "./commands";
import { factVars, type Levels, type OpenTrade, type Says, stepBar, type TradeImpl } from "./step";
import { DATA_WINDOW_MS, type Item, type LiveInputs, type Needs } from "./needs";
import { appendBar, closedBy, intervalMs, isStale, segmentOf, type Bar } from "./bars";
import { canonicalHash, failPause, failPoint, MoneyWire, row, rows, singleFlight, sqlList, stopIfBroken } from "@agentix/kernel";
import { DEPLOYMENT_WATCHED, MISSION_HOLDING } from "../lifecycle/machines";

const HOST: By = { kind: "host" };
const COMPOSER: By = { kind: "composer" };
const DOOR: By = { kind: "door" };
const ENOUGH_TO_SEE_STALE = 300;
const SCOUT: By = { kind: "scout" };

export const DeploymentRow = z.object({
  id: z.number(),
  sector_id: z.number(),
  orb_id: z.number(),
  version_id: z.number(),
  // What it opens: its mode's own JSON, as a trade is everywhere. Its list is read from it.
  trade: z.string().transform((t) => TradeJson.parse(JSON.parse(t))),
  interval: z.string(),
  state: z.string(),
  /** The last bar it ran. Null until its first. */
  last_bar: z.number().nullable().optional(),
  /** Where each value came from: you, or the template. */
  sources: z.string(),
  /** What its values make of its blocks. */
  fitted: z.string().nullable().optional(),
  /** Its strategy file, and the hash of the surface it was checked against (build plan 6.8b). */
  file: z.string().nullable().optional(),
  surface_hash: z.string().nullable().optional(),
}).transform((d) => ({ ...d, assets: readTrade(d.trade).ticket.assets }));
export type Deployment = z.infer<typeof DeploymentRow>;
/** What a template states for itself, as a recipe states its quantities. Every value is optional. */
export type Defaults = { assets?: AssetList[]; interval?: string; trade?: TradeJson } & Record<string, unknown>;
class NotYet extends Error {}
export type ReadBars = (d: Deployment, from: number, to: number) => Promise<{ bars: Bar[]; thread: string }>;

const versionOf = (db: Database, versionId: number): { blocks: Block[]; entry: Entry; warmUp: number; needs: Needs } => {
  const { blocks, entry, needs } = readVersion(db, versionId)!;
  return { blocks, entry, warmUp: warmUpOf(blocks, entry), needs };
};

/** The longest lookback any block uses: read from them, so nobody types it. */
export const warmUpOf = (blocks: readonly Block[], entry: Entry) => Math.max(1, entry.warm_up ?? 1, ...blocks.map((b) => b.warm_up ?? 1));

/** The bars a block may see at `now` are the closed ones in this range: exactly its warm-up, live or in a test. */
export function lookback(interval: string, now: number, warmUp: number) {
  const ms = intervalMs(interval);
  const to = now - (now % ms);
  return { from: to - warmUp * ms, to };
}

// The reflex: blocks running with no model, live, on the wall clock.
export function createReflex(deps: {
  db: () => Database | null;
  trading: Pick<Trading, "startMission" | "close" | "exitScope" | "prepare" | "armStop">;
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
  /** History, once, for what a block reads before anything has been heard, and across a gap. */
  history?: { bars: (d: Deployment, interval: string, from: number, to: number) => Promise<Bar[]>; topic: (topic: string, from: number, to: number) => Promise<Item[]> };
}) {
  const latest = new Map<number, number>(); // deployment → the close it is working on
  // What threads have broadcast. Each is what its listener consumed, not a copy of a venue's history.
  const barsHeard = new Map<string, Bar[]>();
  const quotesHeard = new Map<string, { bid?: number; ask?: number }>();
  const itemsHeard = new Map<string, Item[]>();
  const barKey = (venue: string, subject: string, interval: string) => `${venue} ${subject} ${interval}`;
  const KEEP_BARS = 1000;
  const keep = (bars: Bar[]) => (bars.length > KEEP_BARS ? bars.slice(-KEEP_BARS) : bars);

  /** Bars for this range from what was heard, or from history once when they aren't there: at the start, or across a hole. */
  async function barsFor(venue: string, assets: AssetList, interval: string, from: number, to: number, read: () => Promise<Bar[]>) {
    const key = barKey(venue, assetsSubject(assets), interval);
    const heard = barsHeard.get(key);
    if (heard?.length && heard[0]![0] <= from) return heard.filter((b) => b[0] >= from && b[0] < to);
    const bars = await read();
    barsHeard.set(key, keep(bars));
    return bars;
  }

  /** What this strategy's blocks read beyond their own bars, as it was heard. What can't be had is left out, so a block that wanted it can't say, and holds. */
  async function inputsFor(dep: Deployment, reads: readonly Read[], needs: Needs, now: number): Promise<LiveInputs> {
    const venue = deps.venueOf?.(dep) ?? "";
    const out: LiveInputs = {};
    await Promise.all(
      reads.map(async (r) => {
        try {
          if (r.kind === "bars" && deps.history) {
            const ms = intervalMs(r.interval!);
            const to = now - (now % ms);
            const from = to - (r.reach ?? 1) * ms * 2;
            (out.others ??= {})[r.interval!] = closedBy(await barsFor(venue, dep.assets, r.interval!, from, to, () => deps.history!.bars(dep, r.interval!, from, to)), r.interval!, now);
          } else if (r.kind === "data" && deps.history) {
            const topic = needs[r.role!]!.data!;
            let items = itemsHeard.get(topic);
            if (!items) {
              items = await deps.history.topic(topic, now - DATA_WINDOW_MS, now);
              itemsHeard.set(topic, items);
            }
            (out.data ??= {})[r.role!] = items;
          } else if (r.kind === "quote") {
            const quote = quotesHeard.get(`${venue} ${assetsSubject(dep.assets)}`);
            if (quote) out.quote = quote;
          }
        } catch {
          // Can't say isn't quiet: the block holds, and it is journaled.
        }
      })
    );
    return out;
  }
  const flights = singleFlight(deps.log);
  // One orb and list runs one deployment at a time, lowest id first, so two strategies firing on
  // the same bar resolve to the earlier signal, and the other is refused by the door.
  const lines = new Map<string, Promise<void>>();
  const waiting = new Set<number>();
  let admitting = true;
  const db = () => {
    const d = deps.db();
    if (!d) throw new Error("the database is closed");
    return d;
  };

  const once = (d: Database, sectorId: number, block: string, reason: string, cause: string, missionId: number | null) => {
    const already = d.query("SELECT 1 FROM journal WHERE type = 'block.unknown' AND cause = ?").get(cause);
    if (!already) d.transaction(() => append(d, { sector_id: sectorId, mission_id: missionId, type: "block.unknown", by: COMPOSER, cause, content: { block, reason } })).immediate();
  };

  /** What the record says of a mission's entry: its coin, its first price, and the levels it fixed. */
  function tradeOf(d: Database, missionId: number) {
    const fill = row(z.object({ price: z.string(), decimals: z.number(), at: z.number() }), d.query(
      `SELECT json_extract(content, '$.price') AS price, json_extract(content, '$.qty.decimals') AS decimals, at FROM journal
       WHERE type = 'fill' AND json_extract(content, '$.mission_id') = ? ORDER BY seq LIMIT 1`
    ).get(missionId));
    const levels = row(z.object({ target: z.string().nullable() }), d.query(
      "SELECT json_extract(content, '$.target') AS target FROM journal WHERE type = 'entry.levels' AND cause = ? ORDER BY seq DESC LIMIT 1"
    ).get(String(missionId)));
    return { entryPrice: Number(fill?.price ?? 0), decimals: fill?.decimals ?? 0, enteredAt: fill?.at ?? 0, target: levels?.target ?? null };
  }

  /** A stop asked for at entry goes on once the trade is live, however late the fill was reported. */
  async function protectStop(missionId: number) {
    const d = db();
    const m = row(MissionRow, d.query("SELECT * FROM missions WHERE id = ?").get(missionId));
    if (m?.state !== "live") return;
    const levels = row(z.object({ stop: z.string().nullable() }), d.query("SELECT json_extract(content, '$.stop') AS stop FROM journal WHERE type = 'entry.levels' AND cause = ? ORDER BY seq DESC LIMIT 1").get(String(m.id)));
    if (!levels?.stop) return;
    // One that failed is tried again: a position with no stop is what this is here to prevent.
    if (actionsOf(d, m.id).some((a) => a.kind === "trade" && (a.trade as { spot?: { type?: string } } | null)?.spot?.type === "stop_loss" && a.state !== "failed")) return;
    try {
      await deps.trading.armStop(m.id, levels.stop, HOST);
    } catch (error) {
      if (!(error instanceof Refused || error instanceof Refusal)) throw error; // the door journaled it
    }
  }

  /** `trade-impl`: the bar step's orders go to the door. Paper or live is the door's business, from the sector's mode. */
  function tradeImpl(dep: Deployment, plan: { entry: Entry }, segment: ReturnType<typeof segmentOf>, bar: Bar, now: number, from: number): TradeImpl {
    const d = db();
    const barT = bar[0];
    const key = `signal:${dep.id}:${assetsSubject(dep.assets)}:${barT}`;
    const blocked = (reason: string) => void d.transaction(() => append(d, { sector_id: dep.sector_id, mission_id: null, type: "blocked", by: DOOR, cause: key, content: { orb_id: dep.orb_id, assets: dep.assets, reason } })).immediate();
    let by: By["kind"] = "host";
    return {
      open() {
        const open = rows(MissionRow, d.query(`SELECT * FROM missions WHERE deployment_id = ? AND state IN ${sqlList(MISSION_HOLDING)}`).all(dep.id));
        return open.flatMap((m): OpenTrade[] => {
          if (m.state !== "live") return [];
          const trade = tradeOf(d, m.id);
          // A mission keeps the rules it started under, whatever the deployment has moved to since.
          const opened = openingOf(d, m.id)!;
          return [{ id: m.id, heldAs: opened.mode.heldAs(opened.ticket), position: positionOf(d, m.id), decimals: trade.decimals, entryPrice: trade.entryPrice, enteredAt: trade.enteredAt, target: trade.target, blocks: versionOf(d, m.version_id ?? dep.version_id).blocks }];
        });
      },
      protect: (trade) => protectStop(trade.id),
      async close(id) {
        try {
          await deps.trading.close(id, undefined, HOST);
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
        }
      },
      cantSay(block, reason, mission) {
        once(d, dep.sector_id, block.name, reason, mission === undefined ? `unknown:${dep.id}:${block.hash}:${barT}` : `unknown:${block.hash}:${mission}:${barT}`, typeof mission === "number" ? mission : null);
      },
      signalled: () => !!d.query("SELECT 1 FROM journal WHERE type = 'signal' AND cause = ?").get(key),
      signal() {
        d.transaction(() =>
          append(d, {
            sector_id: dep.sector_id,
            mission_id: null,
            type: "signal",
            by: COMPOSER,
            cause: key,
            content: {
              key, deployment_id: dep.id, orb_id: dep.orb_id, assets: dep.assets, bar_t: barT, close: bar[4],
              input: { thread: segment.thread, uri: segment.uri, from, to: now, fingerprint: segment.fingerprint },
            },
          })
        ).immediate();
      },
      // The pre-check: fresh market data first, so this holds with the scout off.
      async stale() {
        if (isStale(barT, dep.interval, now)) return `stale market data: as_of ${barT + intervalMs(dep.interval)}`;
        await failPause("reflex.entry.checking");
        return null;
      },
      blocked,
      // The rest of the pre-check is the door's own question, creating nothing. Nobody is asked
      // about a signal the door would refuse.
      async ask() {
        try {
          await deps.trading.prepare({ orb_id: dep.orb_id, trade: dep.trade });
          return true;
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          blocked(error.message);
          return false;
        }
      },
      async judge() {
        if (!(deps.judge && getSector(d, dep.sector_id).scout_on)) return true;
        const j = await deps.judge(d, { key, sector_id: dep.sector_id, orb_id: dep.orb_id, deployment_id: dep.id, assets: dep.assets, interval: dep.interval, trade: dep.trade, bar_t: barT, fingerprint: segment.fingerprint, bars: [...latestBars] });
        d.transaction(() => {
          append(d, { sector_id: dep.sector_id, mission_id: null, type: "scout.decided", by: SCOUT, cause: key, content: { key, go: j.go, reason: j.reason, brief_hash: j.brief_hash, ms: j.ms } });
          if (!j.go) append(d, { sector_id: dep.sector_id, mission_id: null, type: "no_go", by: SCOUT, cause: key, content: { key, reason: j.reason } });
        }).immediate();
        if (j.go) by = "scout";
        return j.go;
      },
      async start(levels: Levels) {
        // A stop asked for while this was being checked wins: draining admits nothing new.
        if (!admitting) {
          d.transaction(() => append(d, { sector_id: dep.sector_id, mission_id: null, type: "no_go", by: HOST, cause: key, content: { key, reason: "the host is stopping" } })).immediate();
          return;
        }
        try {
          const { mission } = await deps.trading.startMission({ command_id: key, orb_id: dep.orb_id, trade: dep.trade, started_by: by, deployment_id: dep.id, version_id: dep.version_id });
          if (levels.stop || levels.target) d.transaction(() => append(d, { sector_id: dep.sector_id, mission_id: mission.id, type: "entry.levels", by: DOOR, cause: String(mission.id), content: { mission_id: mission.id, ...levels } })).immediate();
          await protectStop(mission.id);
        } catch (error) {
          if (!(error instanceof Refusal || error instanceof Refused)) throw error; // the door journaled it as blocked
        }
      },
    };
  }
  let latestBars: readonly Bar[] = [];

  /**
   * One deployment on one close. Every closed bar after the last one it ran, in order, so a late
   * timer skips no bar, and a restart picks up where it stopped. Its first run is the newest bar.
   */
  async function step(dep_: Deployment, close?: number) {
    const d = db();
    const dep = row(DeploymentRow, d.query("SELECT * FROM deployments WHERE id = ?").get(dep_.id))!;
    const ms = intervalMs(dep.interval);
    const now = Date.now();
    const { blocks, entry, warmUp: stated, needs } = versionOf(d, dep.version_id);
    const fitted = fittedOf(dep);
    const warmUp = Math.max(stated, fitted.warm_up);
    const reads = fitted.reads.length ? fitted.reads : [...blocks.flatMap((b) => b.reads ?? []), ...(entry.reads ?? [])];
    // Always a good way back, so a thread that stopped serving is seen as stale, not as nothing to do.
    const window = lookback(dep.interval, now, Math.max(warmUp, ENOUGH_TO_SEE_STALE));
    const from = dep.last_bar != null ? Math.min(window.from, dep.last_bar - warmUp * ms) : window.from;
    const venue = deps.venueOf?.(dep) ?? "";
    let thread = venue;
    let uriFrom = from;
    const heardBars = await barsFor(venue, dep.assets, dep.interval, from, window.to, async () => {
      const read = await deps.readBars(dep, from, window.to);
      thread = read.thread;
      return read.bars;
    });
    uriFrom = from;
    const segment = segmentOf(thread, dep.assets, dep.interval, heardBars, uriFrom, window.to);
    const bars = closedBy(heardBars, dep.interval, now);
    const last = bars[bars.length - 1];
    if (!last) return;
    const todo = dep.last_bar != null ? bars.filter((b) => b[0] > dep.last_bar!) : [last];
    const inputsNow: LiveInputs = reads.length ? await inputsFor(dep, reads, needs, now) : {};
    for (const bar of todo) {
      const upTo = bars.indexOf(bar);
      const seen = bars.slice(Math.max(0, upTo - warmUp + 1), upTo + 1);
      latestBars = seen;
      const closesAt = bar[0] + ms;
      const inputs: LiveInputs & { values?: Values } = {
        values: fitted.values,
        ...(inputsNow.others ? { others: Object.fromEntries(Object.entries(inputsNow.others).map(([iv, b]) => [iv, closedBy(b, iv, closesAt)])) } : {}),
        ...(inputsNow.data ? { data: Object.fromEntries(Object.entries(inputsNow.data).map(([role, items]) => [role, items.filter((x) => x.visible_at <= closesAt)])) } : {}),
        ...(inputsNow.quote ? { quote: inputsNow.quote } : {}),
      };
      const says: Says = (block, vars) => deps.evaluate(block, { bars: seen, ...(vars ? { vars } : {}), inputs });
      await stepBar({ t: bar[0], close: bar[4], ms }, { blocks, entry, entriesOpen: dep.state === "deployed" }, says, tradeImpl(dep, { entry }, segment, bar, now, from));
      d.transaction(() => barRan(d, dep.id, bar[0])).immediate();
    }
    // The clock said this bar closed, and the venue hasn't served it yet: read again shortly.
    if (close !== undefined && last[0] + ms < close) throw new NotYet(`${assetsText(dep.assets)} ${dep.interval} hasn't served the bar closing at ${close}`);
  }

  /**
   * A read that failed, or a bar not served yet, is tried again until it works or the next close
   * takes over. A hung thread holds up its own orb and list only.
   */
  function stepUnit(dep: Deployment, close?: number) {
    latest.set(dep.id, close ?? 0);
    if (waiting.has(dep.id)) return; // it hasn't started, and when it does it reads to the newest bar
    waiting.add(dep.id);
    const line = `${dep.orb_id}:${assetsKey(dep.assets)}`;
    const run = async () => {
      waiting.delete(dep.id);
      const at = latest.get(dep.id);
      try {
        await step(dep, at || undefined);
      } catch (error) {
        stopIfBroken(error);
        if (!(error instanceof NotYet)) deps.log("step-failed", { deployment: dep.id, reason: (error as Error).message });
        if (!admitting) return;
        const retry = setTimeout(() => {
          if (admitting && latest.get(dep.id) === at) stepUnit(dep, at || undefined);
        }, deps.retryMs ?? 1000);
        retry.unref();
      }
    };
    const next = (lines.get(line) ?? Promise.resolve()).then(run);
    lines.set(line, next);
  }

  const watched = () =>
    rows(
      DeploymentRow,
      db()
        .query(
          `SELECT d.* FROM deployments d JOIN orbs o ON o.id = d.orb_id
           WHERE d.state IN ${sqlList(DEPLOYMENT_WATCHED)} AND o.state = 'connected' AND d.file IS NULL ORDER BY d.id`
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
        r = await deps.evaluate({ kind: "threshold", code: t.code }, { vars: factVars(facts) });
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
        d.transaction(() => raiseKill(d, sectorId, { reason, scope, detail: t.id, why }, HOST)).immediate();
        failPoint("reflex.threshold.before-close");
        if (t.effect === "flatten") await deps.trading.exitScope(sectorId, scope, HOST);
      } else if (!violated && held && t.effect === "reduce") {
        d.transaction(() => liftKill(d, sectorId, id, `threshold ${t.id} is clear`, HOST, "conditionMet")).immediate();
      }
    }
  }

  return {
    step,
    thresholds,

    /** A fill landed: a live trade whose stop was waiting for it gets it now. */
    keepStops(sectorId: number) {
      const d = deps.db();
      if (!d) return;
      for (const { id } of d.query("SELECT id FROM missions WHERE sector_id = ? AND state = 'live' AND deployment_id IS NOT NULL").all(sectorId) as { id: number }[]) {
        flights.run(`stop:${id}`, () => protectStop(id));
      }
    },

    /** Every deployment once, at boot: bars missed while offline still count for exits. */
    catchUp() {
      if (!deps.db()) return;
      for (const dep of watched()) stepUnit(dep);
    },

    /** The intervals anyone listens for, which the clock watches. */
    intervals() {
      if (!deps.db()) return [];
      const names = new Set<string>();
      for (const list of this.wanted().values()) for (const w of list) names.add(w.interval);
      return [...names].map((name) => ({ name, ms: intervalMs(name) }));
    },

    /** A thread broadcast a closed bar: what listens to it steps, each as its own unit. */
    barHeard(venue: string, subject: string, interval: string, bar: Bar) {
      if (!deps.db()) return;
      const key = barKey(venue, subject, interval);
      const window = barsHeard.get(key);
      if (window) {
        const next = appendBar(window, bar, intervalMs(interval));
        // A hole: history fills it the next time anyone needs this range.
        if (next) barsHeard.set(key, keep(next));
        else barsHeard.delete(key);
      }
      for (const dep of watched()) {
        if (dep.interval === interval && assetsSubject(dep.assets) === subject && deps.venueOf?.(dep) === venue) stepUnit(dep, bar[0] + intervalMs(interval));
      }
    },

    quoteHeard(venue: string, subject: string, quote: { bid?: number; ask?: number }) {
      quotesHeard.set(`${venue} ${subject}`, quote);
    },

    /** One new item on a topic. Until history is read there is nothing to add it to, and that read will include it. */
    itemHeard(topic: string, item: Item) {
      const items = itemsHeard.get(topic);
      if (items && !items.some((x) => x.visible_at === item.visible_at)) itemsHeard.set(topic, [...items.filter((x) => x.visible_at > Date.now() - DATA_WINDOW_MS), item]);
    },

    /** What listeners want of each thread, so a venue with thousands of lists broadcasts only these. */
    wanted(): Map<string, { assets: AssetList; interval: string; quotes?: boolean }[]> {
      const out = new Map<string, { assets: AssetList; interval: string; quotes?: boolean }[]>();
      if (!deps.db()) return out;
      const d = db();
      for (const dep of watched()) {
        const venue = deps.venueOf?.(dep);
        if (!venue) continue;
        const { blocks, entry } = versionOf(d, dep.version_id);
        const reads = [...blocks.flatMap((b) => b.reads ?? []), ...(entry.reads ?? [])];
        const list = out.get(venue) ?? [];
        const add = (interval: string, quotes = false) => {
          const had = list.find((w) => sameAssets(w.assets, dep.assets) && w.interval === interval);
          if (had) had.quotes ||= quotes;
          else list.push({ assets: dep.assets, interval, ...(quotes ? { quotes } : {}) });
        };
        add(dep.interval, reads.some((r) => r.kind === "quote"));
        for (const r of reads) if (r.kind === "bars") add(r.interval!);
        out.set(venue, list);
      }
      return out;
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
    drain: async () => {
      await Promise.allSettled([...lines.values()]);
      await flights.drain();
    },

    /** A signal with no outcome when the host died has missed its moment. */
    recover() {
      const d = db();
      d.transaction(() => {
        const rows = d.query("SELECT sector_id, cause FROM journal WHERE type = 'signal'").all() as { sector_id: number; cause: string }[];
        for (const { sector_id, cause } of rows) {
          const settled = d.query("SELECT 1 FROM journal WHERE cause = ? AND type IN ('blocked', 'no_go', 'mission.started') LIMIT 1").get(cause);
          if (!settled) append(d, { sector_id, mission_id: null, type: "no_go", by: HOST, cause, content: { key: cause, reason: "the host restarted, and this signal is too old" } });
        }
      }).immediate();
    },
  };
}
export type Reflex = ReturnType<typeof createReflex>;

export const versionHash = (blocks: Block[], entry: Entry, defaults: Defaults, needs: Needs = {}) => canonicalHash({ blocks: blocks.map((b) => ({ kind: b.kind, hash: b.hash })), entry, defaults, needs });
