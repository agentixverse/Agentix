// The fitting scout (build plan 7.2a): one per deployment, whose only memory is that deployment's
// journal. It wakes while the deployment is fitting, proposes the missing trade, interval and values
// through `agentix.deploy` (at most two turns per wake), and stops at the 120s limit (decision 33).
import type { Database } from "bun:sqlite";
import { z } from "zod";
import { rows as rowsOf, singleFlight } from "@agentix/kernel";
import { budgetLeft } from "../reflex/adjustments";
import type { Cel, Values } from "../reflex/blocks";
import { FITTING_MS, fittingDeployments, fittingSinceMs, openValuesOfFile, proposeDeploy, readDeployment, refuseFitting, stopFittingIfTimedOut } from "../reflex/commands";
import { append, deploymentWindow, type By, type Entry } from "../trading/journal";
import { TradeJson } from "../modes";
import { Refusal } from "../tradespace/errors";
import { tool, type Runner } from "./runner";
import type { Tools } from "../infrastructure/tools";
import type { Rooms } from "../infrastructure/rooms";
import { readTools } from "./reads";

const SCOUT_BY: By = { kind: "scout" };

/** What wakes it: your words, and the entry the deployment began with. */
const FITTING_LISTENS = ["chat", "deployment.fitting"] as const;

const DeployInput = z.strictObject({
  trade: TradeJson.optional(),
  interval: z.string().trim().min(1).optional(),
  values: z.record(z.string(), z.number()).optional(),
  reason: z.string().trim().min(1).max(2000),
});

const FITTING_INSTRUCTIONS = `You are the scout for one trading deployment that is still being fitted: its values are being chosen before you approve them. Nothing runs until you say so.

Propose the missing trade, the interval and any named values through agentix.deploy, naming in the reason where each came from. If a proposal is refused, read the refusal and try again in the same turn. You may propose one thing at a time and keep the rest for later.

You have no direct door call: you read only, and you never approve anything.`;

const RecordShape = z.record(z.string(), z.unknown());

function toMessages(entries: Entry[]): { role: "user" | "assistant"; content: string }[] {
  const out: { role: "user" | "assistant"; content: string }[] = [];
  for (const e of entries) {
    const parsed = RecordShape.safeParse(e.content);
    const c = parsed.success ? parsed.data : {};
    if (e.type === "chat") out.push({ role: "user", content: `You wrote: ${String(c.text ?? "")}` });
    else if (e.type === "scout.said") out.push({ role: "assistant", content: String(c.text ?? "") });
  }
  return out;
}

export function createFittingScout(deps: {
  db: () => Database | null;
  cel?: Pick<Cel, "checked" | "checkedEntry">;
  runner?: Runner | null;
  tools?: () => Pick<Tools, "call"> | null;
  rooms?: () => Pick<Rooms, "newest"> | null;
  log: (event: string, detail?: Record<string, unknown>) => void;
  timeoutMs?: number;
  now?: () => number;
}) {
  const timeoutMs = deps.timeoutMs ?? FITTING_MS;
  const flights = singleFlight(deps.log);
  const seenSeq = new Map<number, number>();

  function lastSeen(d: Database, deploymentId: number): number {
    const cached = seenSeq.get(deploymentId);
    if (cached !== undefined) return cached;
    const row = rowsOf(
      z.object({ seq: z.number().nullable() }),
      d.query("SELECT MAX(seq) AS seq FROM journal WHERE deployment_id = ? AND type IN ('scout.said', 'scout.failed')").all(deploymentId)
    )[0];
    if (row?.seq !== null && row?.seq !== undefined) {
      seenSeq.set(deploymentId, row.seq);
      return row.seq;
    }
    // Untouched so far: the deployment's own opening entry counts as new.
    const fitted = rowsOf(
      z.object({ seq: z.number().nullable() }),
      d.query("SELECT seq FROM journal WHERE deployment_id = ? AND type = 'deployment.fitting' ORDER BY seq DESC LIMIT 1").all(deploymentId)
    )[0];
    const s = (fitted?.seq ?? 1) - 1;
    seenSeq.set(deploymentId, s);
    return s;
  }

  function pending(d: Database, sectorId: number, deploymentId: number) {
    const since = lastSeen(d, deploymentId);
    const list = rowsOf(
      z.object({ seq: z.number(), type: z.string(), content: z.string() }),
      d
        .query(`SELECT seq, type, content FROM journal WHERE sector_id = ? AND deployment_id = ? AND seq > ? AND type IN (${FITTING_LISTENS.map(() => "?").join(", ")}) ORDER BY seq`)
        .all(sectorId, deploymentId, since, ...FITTING_LISTENS)
    );
    return {
      events: list.map((r) => ({ seq: r.seq, type: r.type, content: RecordShape.parse(JSON.parse(r.content)) })),
      through: list.length ? list[list.length - 1]!.seq : since,
    };
  }

  async function turn(deploymentId: number) {
    const d = deps.db();
    const runner = deps.runner;
    const cel = deps.cel;
    if (!d || !runner || !cel) return;
    const dep = (() => {
      try {
        return readDeployment(d, deploymentId);
      } catch {
        return null;
      }
    })();
    if (!dep || dep.state !== "fitting") return;
    const sectorId = dep.sector_id;
    const t0 = deps.now ? deps.now() : Date.now();
    if (stopFittingIfTimedOut(d, deploymentId, t0, timeoutMs)) return;
    const { events, through } = pending(d, sectorId, deploymentId);
    if (!events.length) {
      if (through > lastSeen(d, deploymentId)) seenSeq.set(deploymentId, through);
      return;
    }
    if (budgetLeft(d, "scout", sectorId) <= 0) return;

    // What's missing: the legacy lanes, and a strategy file's `open` values not yet proposed (7.2a).
    const openConns = dep.file ? openValuesOfFile(dep.file) : [];
    const fittedValues: Record<string, number> = (() => {
      if (!dep.fitted) return {};
      try { return (JSON.parse(dep.fitted) as { values?: Record<string, number> }).values ?? {}; } catch { return {}; }
    })();
    const missing = [dep.trade === null && !dep.file ? "trade" : null, dep.interval === null && !dep.file ? "interval" : null, ...openConns.filter((o) => fittedValues[o.name] === undefined).map((o) => o.name)].filter((m) => m);
    const orbRow = d.query("SELECT network, name, context FROM orbs WHERE id = ?").get(dep.orb_id) as { network: string; name: string; context: string } | null;
    const venue = (() => {
      if (!dep.file) return null;
      try {
        const conns = (JSON.parse(dep.file) as { connections?: Record<string, unknown> }).connections ?? {};
        for (const c of Object.values(conns)) if (c && typeof c === "object" && "trade" in c) return c as { trade: string; mode?: string; assets?: unknown };
      } catch { /* the file was checked when stored; an unreadable one names no venue */ }
      return null;
    })();
    const context = [
      `Deployment ${deploymentId} is still fitting. Missing: ${missing.length ? missing.join(", ") : "nothing"}.`,
      orbRow ? `Orb: ${orbRow.name} (network ${orbRow.network})${orbRow.context ? `. ${orbRow.context}` : ""}` : null,
      venue ? `Venue: ${venue.trade}${venue.mode ? ` ${venue.mode}` : ""}${venue.assets ? `, assets ${JSON.stringify(venue.assets)}` : ""}.` : null,
      openConns.length ? `Open values (propose each through agentix.deploy, inside its range): ${openConns.map((o) => `${o.name} ${JSON.stringify(o.schema)}`).join("; ")}.` : null,
    ].filter((l) => l);
    const prompt = [
      ...context,
      ...events.map((e) => (e.type === "chat" ? `You wrote: ${String(e.content.text ?? "")}` : "This deployment began fitting.")),
    ].join("\n");
    const history = toMessages(deploymentWindow(d, { sector_id: sectorId, deployment_id: deploymentId }).filter((e) => e.seq < (events[0]?.seq ?? Infinity)));

    const answer = await runner.run({
      role: "scout",
      sectorId,
      instructions: FITTING_INSTRUCTIONS,
      messages: [...history, { role: "user", content: prompt }],
      tools: {
        // The read-only reads, like every scout's: no door calls (7.2a F6), alongside the one write.
        ...readTools({ db: deps.db, tools: deps.tools ?? (() => null), ...(deps.rooms ? { rooms: deps.rooms } : {}) }, { by: SCOUT_BY, sectorId, orbId: dep.orb_id }),
        agentix_deploy: tool({
          description: "Propose the missing trade, interval and named values with a reason, for a deployment that is fitting.",
          inputSchema: DeployInput,
          execute: async (input: unknown) => {
            const cmd = DeployInput.parse(input);
            // A late proposal never slips past the deadline (review finding 2): the deployment
            // is stopped here, and the refusal below is what the model reads in its next turn.
            const tNow = deps.now ? deps.now() : Date.now();
            if (stopFittingIfTimedOut(d, deploymentId, tNow, timeoutMs)) return { refused: "the deployment timed out" };
            try {
              const values = cmd.values as Values | undefined;
              await proposeDeploy(d, cel, { deployment_id: deploymentId, trade: cmd.trade, interval: cmd.interval, values, reason: cmd.reason });
              return {};
            } catch (error) {
              if (error instanceof Refusal) return { refused: error.message };
              throw error;
            }
          },
        }),
      },
      // At most two turns: if the first proposal is refused, the refusal goes back for the second.
      steps: 2,
    });

    d.transaction(() => {
      const now = deps.now ? deps.now() : Date.now();
      if (!answer || "reason" in answer) {
        if (answer) {
          append(d, { sector_id: sectorId, mission_id: null, deployment_id: deploymentId, type: "scout.failed", by: SCOUT_BY, cause: String(deploymentId), content: { reason: answer.reason, through_seq: through } });
          seenSeq.set(deploymentId, through);
          refuseFitting(d, deploymentId, answer.reason);
        }
        return;
      }
      if (answer.toolCalls?.length) {
        for (const call of answer.toolCalls) {
          append(d, { sector_id: sectorId, mission_id: null, deployment_id: deploymentId, type: "scout.answered", by: SCOUT_BY, cause: String(deploymentId), content: { tool: call.toolName, input: (call as { input?: unknown }).input ?? null, changed: [], refused: [] } });
        }
      }
      const kind = events.some((e) => e.type === "chat") ? "reply" : "analysis";
      append(d, { sector_id: sectorId, mission_id: null, deployment_id: deploymentId, type: "scout.said", by: SCOUT_BY, cause: String(deploymentId), content: { kind, text: answer.text } });
      seenSeq.set(deploymentId, through);
      // A scout that answers after the deadline leaves the deployment stopped, naming what's missing.
      if (stillLate(d, deploymentId, now)) {
        append(d, { sector_id: sectorId, mission_id: null, deployment_id: deploymentId, type: "scout.failed", by: SCOUT_BY, cause: String(deploymentId), content: { reason: "answered after the 120s deadline", through_seq: through } });
        stopFittingIfTimedOut(d, deploymentId, now, timeoutMs);
      }
    }).immediate();
  }

  function stillLate(d: Database, id: number, now: number): boolean {
    try {
      const dep = readDeployment(d, id);
      const since = fittingSinceMs(d, id);
      return dep.state === "fitting" && since !== null && now - since >= timeoutMs;
    } catch {
      return false;
    }
  }

  return {
    tick() {
      const d = deps.db();
      if (!d) return;
      const now = deps.now ? deps.now() : Date.now();
      for (const dep of fittingDeployments(d)) {
        const since = fittingSinceMs(d, dep.id);
        if (since !== null && now - since >= timeoutMs) {
          stopFittingIfTimedOut(d, dep.id, now, timeoutMs);
          continue;
        }
        flights.run(`fitting:${dep.id}`, () => turn(dep.id));
      }
    },
    available: () => deps.runner?.available() ?? false,
    drain: () => flights.drain(),
  };
}
