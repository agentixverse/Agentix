// One mission as the sidebar lists it (9.2a, plan Q2/Q3): id, state, the close
// fields from Q1 (`realized`, `by`) and a freeze's `why`. The read for the
// close is the journal. Priced at read time when the close has more than one
// quote asset, priced the same way the host prices (server.ts:386's
// `valuation.value`); a price the host can't read leaves `realized_usd` null
// and the app draws the chart glyph — a missing price is never a failed
// sidebar.

import type { Database } from "bun:sqlite";
import { z } from "zod";
import { isOneOf, Money, type MoneyWire, row, rows } from "@agentix/kernel";
import { MISSION_HOLDING, MISSION_OPEN } from "../lifecycle/machines";
import { killsOver, levelOf, missionTarget } from "./kills";
import { orbsOf } from "./positions";
import { NoValue, type Valuation } from "./valuation";
import { getSector } from "../tradespace/sectors";

export type MissionWaitingOn = {
  id: string;
  title: string;
  status: string;
  rule?: string | null;
};

export type MissionPipelineStep = {
  id: string;
  title: string;
  state: "done" | "watching" | "upcoming";
  rule?: string | null;
};

export type MissionHeartbeat = {
  strategy_name: string | null;
  pair: string | null;
  interval: string | null;
  last_checked_at: number | null;
  next_check_at: number | null;
  waiting_on: MissionWaitingOn | null;
  steps: MissionPipelineStep[];
};

export type MissionListRow = {
  id: number;
  state: string;
  orb_id: number | null;
  orb_ids: number[];
  created_at: number;
  realized: MoneyWire[] | null;
  by: string | null;
  realized_usd: MoneyWire | null;
  unrealized_usd: MoneyWire | null;
  frozen_why: string | null;
  // 9.5: a block is asking you and the deadline hasn't passed (agent-channel rule 10):
  // the sidebar marks the row while the question is open.
  asks_user: boolean;
  strategy_name?: string | null;
  pair?: string | null;
};

const INTERVAL_MS: Record<string, number> = {
  "1m": 60_000,
  "5m": 5 * 60_000,
  "15m": 15 * 60_000,
  "1h": 60 * 60_000,
  "4h": 4 * 60 * 60_000,
  "1d": 24 * 60 * 60_000,
  "1w": 7 * 24 * 60 * 60_000,
};

function formatPairFromAssets(assets: unknown): string | null {
  if (!Array.isArray(assets) || assets.length < 2) return null;
  return assets
    .slice(0, 2)
    .map((a) => String(a).replace(/^[^:]+:/, "").toUpperCase())
    .join("/");
}

const HeartbeatNode = z.looseObject({
  id: z.string().optional(),
  kind: z.string().optional(),
  title: z.string().optional(),
  if: z.string().optional(),
  tool: z.string().optional(),
  children: z.array(z.unknown()).optional(),
  then: z.array(z.unknown()).optional(),
  else: z.array(z.unknown()).optional(),
});

function firstActiveBlock(tree: unknown): { id: string; title: string; rule: string | null } | null {
  const parsed = HeartbeatNode.safeParse(tree);
  if (!parsed.success) return null;
  const n = parsed.data;
  if (n.kind === "wait" || n.kind === "call" || n.kind === "let" || n.kind === "set") {
    const rule = typeof n.if === "string" ? n.if : typeof n.tool === "string" ? n.tool : null;
    return { id: n.id ?? "1", title: n.title ?? n.id ?? "Entry", rule };
  }
  for (const list of [n.children, n.then, n.else]) {
    if (!list) continue;
    for (const child of list) {
      const found = firstActiveBlock(child);
      if (found) return found;
    }
  }
  return null;
}

function extractEntrySteps(tree: unknown, missionState: string): MissionPipelineStep[] {
  const root = HeartbeatNode.safeParse(tree);
  if (!root.success || !root.data.children) return [];
  const rawSteps: { id: string; title: string; rule: string | null }[] = [];
  for (const childRaw of root.data.children) {
    const childParsed = HeartbeatNode.safeParse(childRaw);
    if (!childParsed.success) continue;
    const child = childParsed.data;
    // Stop before the parallel exit management combinator (`all`, `race`, or a `manage` line wrapping exits)
    if (
      child.kind === "all" ||
      child.kind === "race" ||
      (child.kind === "line" &&
        ((child.title ?? "").toLowerCase().includes("manage") ||
          (child.children ?? []).some((c) => {
            const sub = HeartbeatNode.safeParse(c);
            return sub.success && (sub.data.kind === "race" || sub.data.kind === "all");
          })))
    ) {
      break;
    }
    const id = child.id ?? String(rawSteps.length + 1);
    const title = child.kind === "if" ? (child.title ?? "Entry") : (child.title ?? child.id ?? "Step");
    const rule = typeof child.if === "string" ? child.if : typeof child.tool === "string" ? child.tool : null;
    rawSteps.push({ id, title, rule });
  }
  if (isOneOf(MISSION_HOLDING, missionState)) {
    return [
      ...rawSteps.map((s) => ({ ...s, state: "done" as const })),
      { id: "manage", title: "Manage position", state: "watching" as const, rule: null },
    ];
  }
  return rawSteps.map((s, idx) => ({
    ...s,
    state: idx === 0 ? ("watching" as const) : ("upcoming" as const),
  }));
}

/** Lightweight live heartbeat metadata for a mission, derived from its deployment & journal. */
export function missionHeartbeat(
  db: Database,
  mission: { id: number; deployment_id?: number | null; state: string; assets?: unknown },
): MissionHeartbeat {
  let strategy_name: string | null = null;
  let pair: string | null = formatPairFromAssets(mission.assets);
  let interval: string | null = null;
  let last_checked_at: number | null = null;
  let waiting_on: MissionWaitingOn | null = null;
  let steps: MissionPipelineStep[] = [];

  if (mission.deployment_id != null) {
    const dep = row(
      z.object({ file: z.string().nullable(), interval: z.string().nullable(), last_bar: z.number().nullable() }),
      db.query("SELECT file, interval, last_bar FROM deployments WHERE id = ?").get(mission.deployment_id),
    );
    if (dep) {
      interval = dep.interval ?? null;
      last_checked_at = typeof dep.last_bar === "number" && dep.last_bar > 0 ? dep.last_bar : null;
      if (dep.file) {
        try {
          const parsedDoc = z
            .looseObject({
              name: z.string().optional(),
              inputs: z
                .record(
                  z.string(),
                  z.looseObject({
                    schema: z.record(z.string(), z.unknown()).optional(),
                    default: z.unknown().optional(),
                  }),
                )
                .optional(),
              rooms: z.record(z.string(), z.looseObject({ room: z.string().optional() })).optional(),
              tree: z.unknown().optional(),
            })
            .safeParse(JSON.parse(dep.file));
          const doc = parsedDoc.success ? parsedDoc.data : {};
          if (typeof doc.name === "string" && doc.name) strategy_name = doc.name;
          if (!pair && doc.inputs) {
            const pairInput =
              doc.inputs.pair ??
              Object.values(doc.inputs).find((inp) => inp.schema?.type === "assets");
            if (pairInput && Array.isArray(pairInput.default)) {
              pair = formatPairFromAssets(pairInput.default);
            }
          }
          if (!interval && doc.rooms) {
            for (const r of Object.values(doc.rooms)) {
              const m = typeof r.room === "string" ? r.room.match(/\.bar\.([1-9][0-9]*[smhdw])$/) : null;
              if (m) {
                interval = m[1]!;
                break;
              }
            }
          }
          steps = extractEntrySteps(doc.tree, mission.state);
          if (mission.state === "exploring") {
            const first = firstActiveBlock(doc.tree);
            if (first) waiting_on = { id: first.id, title: first.title, status: "Watching", rule: first.rule };
          } else if (isOneOf(MISSION_HOLDING, mission.state)) {
            waiting_on = { id: "manage", title: "Active position", status: "Managing", rule: null };
          }
        } catch {
          // ignore malformed strategy file
        }
      }
    }
  }

  const ms = interval ? INTERVAL_MS[interval] ?? null : null;
  const now = Date.now();
  const next_check_at =
    ms != null && isOneOf(MISSION_OPEN, mission.state)
      ? Math.ceil(now / ms) * ms
      : null;

  return { strategy_name, pair, interval, last_checked_at, next_check_at, waiting_on, steps };
}

type Mission = {
  id: number;
  sector_id: number;
  deployment_id: number | null;
  state: string;
};

/** Derive net realized PnL from a closed mission's `fill` journal entries when `mission.closed.realized` is null. */
export function realizedFromFills(db: Database, sectorId: number, missionId: number): MoneyWire[] | null {
  const fills = rows(
    z.object({ content: z.string() }),
    db.query("SELECT content FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'fill' ORDER BY seq ASC").all(sectorId, missionId),
  );
  if (fills.length === 0) return null;

  const byPnl = new Map<string, { asset: string; decimals: number; amount: bigint }>();
  const byMoved = new Map<string, { asset: string; decimals: number; amount: bigint }>();

  for (const row of fills) {
    let parsed: { pnl?: MoneyWire | null; moved?: MoneyWire[] | null };
    try {
      parsed = JSON.parse(row.content) as { pnl?: MoneyWire | null; moved?: MoneyWire[] | null };
    } catch {
      continue;
    }
    if (parsed.pnl && typeof parsed.pnl.amount === "string" && typeof parsed.pnl.asset === "string") {
      const key = `${parsed.pnl.asset}:${parsed.pnl.decimals}`;
      const prev = byPnl.get(key) ?? { asset: parsed.pnl.asset, decimals: parsed.pnl.decimals, amount: 0n };
      prev.amount += BigInt(parsed.pnl.amount);
      byPnl.set(key, prev);
    }
    if (Array.isArray(parsed.moved)) {
      for (const m of parsed.moved) {
        if (!m || typeof m.amount !== "string" || typeof m.asset !== "string") continue;
        const key = `${m.asset}:${m.decimals}`;
        const prev = byMoved.get(key) ?? { asset: m.asset, decimals: m.decimals, amount: 0n };
        prev.amount += BigInt(m.amount);
        byMoved.set(key, prev);
      }
    }
  }

  const source = byPnl.size > 0 ? byPnl : byMoved;
  const out: MoneyWire[] = [];
  for (const entry of source.values()) {
    if (entry.amount !== 0n) {
      out.push({ asset: entry.asset, decimals: entry.decimals, amount: String(entry.amount) });
    }
  }
  return out;
}

export async function missionsOfSector(db: Database, sectorId: number, valuation: Valuation | null) {
  const sector = getSector(db, sectorId);
  const missionRows = rows(
    z.object({ id: z.number(), sector_id: z.number(), deployment_id: z.number().nullable(), state: z.string(), created_at: z.number() }),
    db.query("SELECT id, sector_id, deployment_id, state, created_at FROM missions WHERE sector_id = ? ORDER BY id DESC").all(sectorId),
  );
  // The list carries the orb(s) the mission traded on or was deployed to (missions.orb_id is gone, 6.9).
  return Promise.all(
    missionRows.map(async (m) => {
      const actionOrbs = orbsOf(db, m.id);
      const laneOrbs =
        m.deployment_id !== null
          ? rows(
              z.object({ orb_id: z.number() }),
              db.query("SELECT DISTINCT orb_id FROM deployment_lanes WHERE deployment_id = ? ORDER BY orb_id").all(m.deployment_id),
            ).map((l) => l.orb_id)
          : [];
      const orb_ids = [...new Set([...actionOrbs, ...laneOrbs])].sort((a, b) => a - b);
      const orb_id = orb_ids[0] ?? null;
      let realized: MoneyWire[] | null = null;
      let by: string | null = null;
      if (m.state === "closed") {
        const closedRows = rows(
          z.object({ content: z.string() }),
          db.query("SELECT content FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'mission.closed' ORDER BY seq DESC LIMIT 1").all(sectorId, m.id),
        );
        const content = closedRows[0] ? (JSON.parse(closedRows[0].content) as { realized?: MoneyWire[] | null; by?: string }) : null;
        realized = content?.realized ?? realizedFromFills(db, sectorId, m.id);
        by = content?.by ?? null;
      }
      let realized_usd: MoneyWire | null = null;
      if (realized !== null && realized.length > 1 && valuation) {
        try {
          let total = 0n;
          for (const wire of realized) {
            const v = await valuation.value(Money.from(wire), { mode: sector.mode === "paper" ? "sector" : "live", sectorId });
            total += v.usd.amount;
          }
          realized_usd = { amount: String(total), asset: "fiat:usd", decimals: 8 };
        } catch (error) {
          if (!(error instanceof NoValue)) throw error;
          realized_usd = null;
        }
      }
      let unrealized_usd: MoneyWire | null = null;
      if (isOneOf(MISSION_HOLDING, m.state) && valuation) {
        const netMoved = realizedFromFills(db, sectorId, m.id);
        if (netMoved && netMoved.length > 0) {
          try {
            let total = 0n;
            for (const wire of netMoved) {
              const v = await valuation.value(Money.from(wire), { mode: sector.mode === "paper" ? "sector" : "live", sectorId });
              total += v.usd.amount;
            }
            unrealized_usd = { amount: String(total), asset: "fiat:usd", decimals: 8 };
          } catch (error) {
            if (!(error instanceof NoValue)) throw error;
            unrealized_usd = null;
          }
        }
      }
      const over = killsOver(db, missionTarget(db, m));
      const frozen = over.find((k) => k.level === "freeze");
      const frozen_why = levelOf(over) === "freeze" ? (frozen?.why ?? null) : null;
      // Whether a block is asking you, unanswered, past its deadline is not (rule 10).
      const asked = db.query("SELECT seq, content FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'block.asked' ORDER BY seq DESC").all(sectorId, m.id) as { seq: number; content: string }[];
      let asks_user = false;
      for (const r of asked) {
        const c = JSON.parse(r.content) as { block?: unknown; to?: unknown; deadline?: unknown };
        if (c.to !== "user") continue;
        if (typeof c.deadline !== "number" || Date.now() >= c.deadline) continue;
        const answered = db.query("SELECT content FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'user.answered' AND seq > ?").all(sectorId, m.id, r.seq) as { content: string }[];
        if (!answered.some((a) => (JSON.parse(a.content) as { block?: unknown }).block === c.block)) {
          asks_user = true;
          break;
        }
      }
      const hb = missionHeartbeat(db, m);
      return {
        id: m.id,
        state: m.state,
        orb_id,
        orb_ids,
        created_at: m.created_at,
        realized,
        by,
        realized_usd,
        unrealized_usd,
        frozen_why,
        asks_user,
        strategy_name: hb.strategy_name,
        pair: hb.pair,
      } satisfies MissionListRow;
    })
  );
}
