import type { Database } from "bun:sqlite";
import { z } from "zod";
import { canonicalHash, isOneOf, move, rows, sqlList } from "@agentix/kernel";
import { ACTION_ASKED_ABOUT, ACTION_FINAL, ACTION_UNANSWERED, actionMachine, MISSION_CLOSABLE } from "../lifecycle/machines";
import { ThreadUnavailable, type Sandboxes, type Scope } from "../sandbox/sandboxes";
import { Refusal } from "../tradespace/errors";
import { Refused, admitClose, admitEntry, admitStop, checkStart, journalRefusal, threadFor, } from "./door";
import { FENCED, FORCE_EXIT, RECONCILE, UNHEALTHY, activeHalts, isFenced, liftHalt, raiseHalt, type HaltScope } from "./halts";
import { MoneyWire, append, type By } from "./journal";
import { ActionRow, actionsOf, closableOf, filledOf, getAction, getMission, isInFlight, positionOf, settleMission, type Action, type Mission, type Side } from "./positions";

// What a thread says about an action. Parsed, never trusted, and checked against the action. Its
// money has the journal's own shape, so nothing that passes here can fail to be written there.
const Report = z.object({
  action_id: z.string(),
  state: z.enum(["filled", "cancelled", "rejected", "resting", "not_found"]),
  filled: MoneyWire.optional(),
  price: z.string().regex(/^\d+(\.\d+)?$/).optional(),
  fee: MoneyWire.optional(),
  pnl: MoneyWire.optional(),
  moved: z.array(MoneyWire).optional(),
  simulated: z.boolean().optional(),
  at: z.number().int().positive().optional(),
  reason: z.string().optional(),
  pair: z.string().optional(),
  side: z.string().optional(),
});
type Report = z.infer<typeof Report>;

const MISMATCHES_BEFORE_HALT = 3;
const USER: By = { kind: "user" };
const HOST: By = { kind: "host" };

/**
 * A force exit is a standing order, not a call: the halt is the record of it, and the sweep keeps
 * closing what is in its scope until you lift it. A crash, or a fence, only delays it.
 */
export function raiseForceExit(d: Database, sectorId: number, scope: HaltScope, reason: string, by: By) {
  if (activeHalts(d, sectorId).some((h) => h.key === FORCE_EXIT && h.scope.kind === scope.kind && h.scope.id === scope.id)) return;
  raiseHalt(d, sectorId, scope, FORCE_EXIT, reason, by);
  append(d, { sector_id: sectorId, type: "force_exit", by, content: { scope, reason } });
}

export function createTrading(deps: {
  db: () => Database | null;
  sandboxes: Pick<Sandboxes, "call">;
  log: (event: string, detail?: Record<string, unknown>) => void;
  callTimeoutMs?: number;
  sweepMs?: number;
  drainMs: number;
}) {
  const callTimeout = deps.callTimeoutMs ?? 10_000;
  const inFlight = new Set<Promise<unknown>>();
  let sweepTimer: ReturnType<typeof setInterval> | null = null;
  let sweeping: Promise<void> | null = null;
  let closed = false;

  const db = () => {
    const d = deps.db();
    if (!d) throw new Error("the database is closed");
    return d;
  };

  function scopeFor(a: Pick<Action, "thread_id" | "orb_id" | "sector_id">): Scope {
    const t = db().query("SELECT release_hash, name FROM threads WHERE id = ?").get(a.thread_id) as { release_hash: string; name: string };
    return { release_hash: t.release_hash, thread: t.name, orb_id: a.orb_id, sector_id: a.sector_id };
  }

  const track = <T,>(work: Promise<T>): Promise<T> => {
    inFlight.add(work);
    return work.finally(() => inFlight.delete(work));
  };

  // ── what a thread said ─────────────────────────────────────────────────────
  function notApplied(d: Database, a: Action, reason: string, said: unknown) {
    append(d, { sector_id: a.sector_id, type: "fill.not_applied", by: { kind: "thread" }, cause: a.id, content: { action_id: a.id, reason, said } });
  }

  function mismatch(a: Action, reason: string, said: unknown) {
    const d = db();
    d.transaction(() => {
      notApplied(d, a, reason, said);
      const fresh = getAction(d, a.id)!;
      d.query("UPDATE actions SET mismatches = mismatches + 1 WHERE id = ?").run(a.id);
      if (fresh.state === "sent") move(d, actionMachine, "actions", a.id, "sent", "unknown");
      if (fresh.mismatches + 1 >= MISMATCHES_BEFORE_HALT) {
        raiseHalt(d, a.sector_id, { kind: "orb", id: a.orb_id }, `mismatch:${a.id}`, `the thread keeps reporting ${a.id} wrongly: ${reason}`, HOST);
      }
    }).immediate();
  }

  function apply(actionId: string, raw: unknown) {
    const d = db();
    const parsed = Report.safeParse(raw);
    const a = getAction(d, actionId)!;
    if (!parsed.success) return mismatch(a, "the report is in the wrong shape", raw);
    const r = parsed.data;
    if (r.action_id !== a.id) return mismatch(a, `the report names ${r.action_id}`, raw);
    if (r.pair && r.pair !== a.pair) return mismatch(a, `the report names ${r.pair}`, raw);
    if (r.side && r.side !== a.side) return mismatch(a, `the report says ${r.side}`, raw);
    if (r.filled && r.filled.amount !== "0" && (r.filled.asset !== a.qty_asset || r.filled.decimals !== a.qty_decimals)) {
      return mismatch(a, `the fill is in ${r.filled.asset}, not ${a.qty_asset}`, raw);
    }
    const total = r.filled ? BigInt(r.filled.amount) : 0n;
    if (total < 0n || total > BigInt(a.qty_amount)) return mismatch(a, `the fill of ${total} is outside what was asked`, raw);
    if (total > 0n && !r.price) return mismatch(a, "a fill with no price isn't a fill", raw);
    // Fills are only ever added, so a report of less than the record holds contradicts it.
    if (total < filledOf(d, a.id)) return mismatch(a, `the report says ${total} filled, and the record holds ${filledOf(d, a.id)}`, raw);

    try {
      record(d, a, r, total, raw);
    } catch (error) {
      // Nothing a thread says may throw out of here, or an action would stay in `sent`, and the
      // same report asked about at boot would stop the host from starting.
      mismatch(a, `the record can't hold this report: ${(error as Error).message.slice(0, 200)}`, raw);
    }
  }

  function record(d: Database, a: Action, r: Report, total: bigint, raw: unknown) {
    d.transaction(() => {
      const fresh = getAction(d, a.id)!;
      if (isOneOf(ACTION_FINAL, fresh.state)) {
        // Final stays final. Money may still have moved, so it's on the record and the orb stops.
        if (total > filledOf(d, a.id)) {
          notApplied(d, a, `this action is already ${fresh.state}`, raw);
          raiseHalt(d, a.sector_id, { kind: "orb", id: a.orb_id }, `late:${a.id}`, `a fill arrived for ${a.id}, already ${fresh.state}`, HOST);
        }
        return;
      }
      const delta = total - filledOf(d, a.id);
      if (delta > 0n && a.mission_id !== null) {
        append(d, {
          sector_id: a.sector_id,
          type: "fill",
          by: { kind: "thread", id: String(a.thread_id) },
          cause: a.id,
          at: r.at,
          content: {
            action_id: a.id,
            mission_id: a.mission_id,
            pair: a.pair!,
            side: a.side!,
            qty: { amount: String(delta), asset: a.qty_asset, decimals: a.qty_decimals },
            price: r.price!,
            ...(r.fee ? { fee: r.fee } : {}),
            ...(r.pnl ? { pnl: r.pnl } : {}),
            ...(r.moved ? { moved: r.moved } : {}),
            simulated: r.simulated === true,
          },
        });
      }
      const to =
        r.state === "filled" || r.state === "cancelled" ? "done" : r.state === "resting" ? "resting" : "failed";
      if (fresh.state !== to) move(d, actionMachine, "actions", a.id, fresh.state, to, { reason: r.reason ?? (r.state === "not_found" ? "the thread says it never arrived" : null) });
      if (a.mission_id !== null) settleMission(d, a.mission_id, { kind: "thread", id: String(a.thread_id) });
      liftResolved(d, a.sector_id, a.orb_id, a.id);
    }).immediate();
  }

  function liftResolved(d: Database, sectorId: number, orbId: number, actionId: string) {
    liftHalt(d, sectorId, { kind: "orb", id: orbId }, `mismatch:${actionId}`, "it answered correctly", HOST);
    const unresolved = d.query(`SELECT 1 FROM actions WHERE orb_id = ? AND state IN ${sqlList(ACTION_UNANSWERED)} LIMIT 1`).get(orbId);
    if (!unresolved) liftHalt(d, sectorId, { kind: "orb", id: orbId }, FENCED, "its actions are resolved", HOST);
  }

  // ── sending ────────────────────────────────────────────────────────────────
  // `sent` is written first, so a crash can never hide something that already left. After that,
  // only a report can say what happened: no reply is `unknown`, never `failed`.
  async function send(actionId: string) {
    const d = db();
    const a = getAction(d, actionId)!;
    if (a.state !== "requested") return;
    move(d, actionMachine, "actions", a.id, "requested", "sent");
    try {
      const result = await deps.sandboxes.call(scopeFor(a), "tools/call", { name: a.kind, arguments: toThread(a) }, callTimeout);
      apply(a.id, result);
      // A cancel only says the venue was told. Ask about the stop itself now, so a close waiting
      // on it can go, instead of waiting for the next sweep.
      if (a.effect === "cancel" && a.target_id) {
        const target = getAction(d, a.target_id);
        if (target && isInFlight(target) && target.state !== "requested") await ask(target);
        if (a.mission_id !== null) await driveClosing(a.mission_id, { kind: a.started_by });
      }
    } catch (error) {
      if (!(error instanceof ThreadUnavailable)) throw error;
      const dd = deps.db();
      if (!dd) return; // shutting down: the next boot asks about it
      dd.transaction(() => {
        if (getAction(dd, a.id)!.state === "sent") move(dd, actionMachine, "actions", a.id, "sent", "unknown");
      }).immediate();
      deps.log("action-unknown", { action: a.id, reason: error.message });
    }
  }

  const toThread = (a: Action) =>
    a.effect === "cancel"
      ? { action_id: a.id, target: a.target_id }
      : {
          action_id: a.id,
          effect: a.effect,
          pair: a.pair,
          side: a.side,
          qty: { amount: a.qty_amount, asset: a.qty_asset, decimals: a.qty_decimals },
          ...(a.trigger_price ? { trigger_price: a.trigger_price } : {}),
        };

  /** Asks about the same id. This is the only way out of `unknown`. */
  async function ask(a: Action, timeoutMs = callTimeout) {
    const result = await deps.sandboxes.call(scopeFor(a), "resources/read", { uri: `status://action/${a.id}` }, timeoutMs);
    apply(a.id, result);
  }

  // ── closing ────────────────────────────────────────────────────────────────
  // A mission that is closing keeps trying, with growing gaps, until its fills are flat.
  function shouldRetryClose(d: Database, m: Mission): boolean {
    const closes = actionsOf(d, m.id).filter((a) => a.effect === "close" || a.effect === "cancel");
    const failures = closes.filter((a) => a.state === "failed").length;
    if (!failures) return true;
    const last = Math.max(...closes.map((a) => a.created_at));
    const wait = Math.min(100 * 2 ** failures, 300_000);
    return Date.now() - last >= wait;
  }

  async function driveClosing(missionId: number, by: By = HOST) {
    const d = db();
    const m = getMission(d, missionId);
    if (!m || m.state !== "closing" || !shouldRetryClose(d, m)) return;
    let action: Action | null = null;
    d.transaction(() => {
      try {
        action = admitClose(d, missionId, by);
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
      }
    }).immediate();
    if (action) await track(send((action as Action).id));
  }

  /**
   * Closes what is open in a scope. Missions already closing are driven by the sweep. As a
   * standing order it waits quietly on a fenced orb, rather than journaling a refusal each sweep.
   */
  async function exitScope(scope: HaltScope, by: By, standing = false) {
    const d = db();
    const sectorId = scope.kind === "sector" ? scope.id : (d.query("SELECT sector_id FROM orbs WHERE id = ?").get(scope.id) as { sector_id: number }).sector_id;
    const col = scope.kind === "sector" ? "sector_id" : "orb_id";
    const open = d.query(`SELECT id FROM missions WHERE ${col} = ? AND state != 'closed'`).all(scope.id) as { id: number }[];
    await Promise.all(
      open.map(async ({ id }) => {
        let action: Action | null = null;
        d.transaction(() => {
          const m = getMission(d, id)!;
          if (!isOneOf(MISSION_CLOSABLE, m.state)) return;
          if (standing && isFenced(d, m.sector_id, m.orb_id)) return;
          try {
            action = admitClose(d, id, by);
          } catch (error) {
            if (!(error instanceof Refused)) throw error;
            journalRefusal(d, sectorId, id, "close", error, by);
          }
        }).immediate();
        if (action) await track(send((action as Action).id));
        await driveClosing(id, by);
      })
    );
  }

  // ── the sweep ──────────────────────────────────────────────────────────────
  async function sweep() {
    const d = deps.db();
    if (!d) return;
    const asks = rows(ActionRow, d.query(`SELECT * FROM actions WHERE state IN ${sqlList(ACTION_ASKED_ABOUT)}`).all());
    for (const a of asks) {
      try {
        await ask(a);
      } catch (error) {
        // One action's trouble is that action's: the rest of the sweep still runs.
        if (!(error instanceof ThreadUnavailable)) deps.log("sweep-ask-failed", { action: a.id, reason: (error as Error).message });
      }
      if (!deps.db()) return;
    }
    if (!deps.db()) return;
    const closing = d.query("SELECT id FROM missions WHERE state = 'closing'").all() as { id: number }[];
    for (const { id } of closing) await driveClosing(id);
    const sectors = d.query("SELECT id FROM sectors").all() as { id: number }[];
    // Standing orders: whatever a force exit covers keeps closing until you lift it.
    for (const s of sectors) {
      for (const h of activeHalts(d, s.id)) if (h.key === FORCE_EXIT) await exitScope(h.scope, HOST, true);
    }
    if (!deps.db()) return;
    // Fences lift once the thread has answered for everything.
    for (const s of sectors) {
      for (const h of activeHalts(d, s.id)) {
        if (h.key !== FENCED || h.scope.kind !== "orb") continue;
        const unresolved = d.query(`SELECT 1 FROM actions WHERE orb_id = ? AND state IN ${sqlList(ACTION_UNANSWERED)} LIMIT 1`).get(h.scope.id);
        if (!unresolved) d.transaction(() => liftHalt(d, s.id, h.scope, FENCED, "its actions are resolved", HOST)).immediate();
      }
    }
  }

  return {
    /** Boot recovery. The door isn't open yet, so nothing races this. */
    async recover() {
      const d = db();
      d.transaction(() => {
        // No worker survives a restart, so no worker is unhealthy now. A halt about one that is
        // gone could never lift, and it isn't yours to lift.
        for (const { id } of d.query("SELECT id FROM sectors").all() as { id: number }[]) {
          for (const h of activeHalts(d, id)) {
            if (h.key.startsWith(UNHEALTHY)) liftHalt(d, id, h.scope, h.key, "its worker is gone: the host restarted", HOST);
          }
        }
        for (const a of d.query("SELECT * FROM actions WHERE state = 'requested'").all() as Action[]) {
          // `sent` is written before sending, so this one never left.
          move(d, actionMachine, "actions", a.id, "requested", "failed", { reason: "found at boot: it never left" });
        }
        for (const a of d.query("SELECT * FROM actions WHERE state = 'sent'").all() as Action[]) {
          move(d, actionMachine, "actions", a.id, "sent", "unknown");
        }
        // A mission that never tried its entry has missed its moment.
        d.query("UPDATE missions SET entry_tried = 1 WHERE state = 'opening' AND entry_tried = 0").run();
        for (const { id } of d.query("SELECT id FROM missions WHERE state != 'closed'").all() as { id: number }[]) settleMission(d, id, HOST);
      }).immediate();

      const fenced = new Set<number>();
      const open = rows(ActionRow, d.query(`SELECT * FROM actions WHERE state IN ${sqlList(ACTION_ASKED_ABOUT)} ORDER BY state DESC`).all());
      for (const a of open) {
        if (fenced.has(a.orb_id)) continue;
        try {
          await ask(a, Math.min(callTimeout, 3000));
        } catch (error) {
          // Whatever went wrong, it stops this orb, never the boot.
          const reason = (error as Error).message;
          if (!(error instanceof ThreadUnavailable)) deps.log("recover-ask-failed", { action: a.id, reason });
          if (getAction(d, a.id)!.state !== "unknown") continue;
          // One dead thread stops its own orb, not everyone else's.
          fenced.add(a.orb_id);
          d.transaction(() => raiseHalt(d, a.sector_id, { kind: "orb", id: a.orb_id }, FENCED, `its thread can't answer: ${reason}`, HOST)).immediate();
          deps.log("orb-fenced", { orb: a.orb_id, reason });
        }
      }
    },

    startSweep(ms = deps.sweepMs ?? 5000) {
      sweepTimer = setInterval(() => {
        if (sweeping) return;
        sweeping = sweep()
          .catch((e) => deps.log("sweep-failed", { reason: (e as Error).message }))
          .finally(() => {
            sweeping = null;
          });
      }, ms);
    },

    /** From here nothing new opens. Closes, stops and asks still go: they only take risk off. */
    closeDoor() {
      closed = true;
    },

    /** Stops the sweep and lets what's in flight finish. What doesn't is asked about next boot. */
    async stop() {
      closed = true;
      if (sweepTimer) clearInterval(sweepTimer);
      sweepTimer = null;
      const work = [...inFlight, ...(sweeping ? [sweeping] : [])];
      await Promise.race([Promise.allSettled(work), Bun.sleep(deps.drainMs)]);
    },

    // ── commands ──────────────────────────────────────────────────────────────
    sweepOnce: () => sweep(),

    async startMission(c: { command_id: string; orb_id: number; pair: string; side: Side; qty: MoneyWire; started_by?: By["kind"]; deployment_id?: number }) {
      if (closed) throw new Refusal(503, "the host is stopping, so nothing new opens");
      const d = db();
      const by: By = { kind: c.started_by ?? "user" };
      const hash = canonicalHash({ orb_id: c.orb_id, pair: c.pair, side: c.side, qty: c.qty });
      const seen = d.query("SELECT id, command_hash FROM missions WHERE command_id = ?").get(c.command_id) as { id: number; command_hash: string } | null;
      if (seen) {
        if (seen.command_hash !== hash) throw new Refusal(409, `command ${c.command_id} already started a different mission`);
        return { mission: getMission(d, seen.id)!, created: false };
      }

      const sectorRow = d.query("SELECT sector_id FROM orbs WHERE id = ?").get(c.orb_id) as { sector_id: number } | null;
      if (!sectorRow) throw new Refusal(404, `no orb ${c.orb_id}`);

      let missionId = 0;
      try {
        d.transaction(() => {
          const orb = checkStart(d, c);
          const thread = threadFor(d, c.orb_id, "trade");
          const row = d
            .query(
              `INSERT INTO missions (sector_id, orb_id, thread_id, deployment_id, pair, side, started_by, state, entry_tried, command_id, command_hash, created_at)
               VALUES (?, ?, ?, ?, ?, ?, ?, 'opening', 0, ?, ?, ?) RETURNING id`
            )
            .get(orb.sector_id, c.orb_id, thread.id, c.deployment_id ?? null, c.pair, c.side, by.kind, c.command_id, hash, Date.now()) as { id: number };
          missionId = row.id;
          append(d, { sector_id: orb.sector_id, type: "mission.started", by, cause: c.command_id, content: { mission_id: row.id, orb_id: c.orb_id, pair: c.pair, side: c.side } });
        }).immediate();
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        d.transaction(() => append(d, { sector_id: sectorRow.sector_id, type: "blocked", by, cause: c.command_id, content: { orb_id: c.orb_id, pair: c.pair, reason: error.message } })).immediate();
        throw new Refusal(409, error.message);
      }

      // The door checks everything again. If it says no now, the mission ends with no fills.
      let entry: Action | null = null;
      d.transaction(() => {
        try {
          entry = admitEntry(d, missionId, c.qty, by);
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          journalRefusal(d, sectorRow.sector_id, missionId, "open", error, by);
          settleMission(d, missionId, by);
        }
      }).immediate();
      if (entry) await track(send((entry as Action).id));
      return { mission: getMission(d, missionId)!, created: true };
    },

    async close(missionId: number, qty?: string, by: By = USER) {
      const d = db();
      const m = getMission(d, missionId);
      if (!m) throw new Refusal(404, `no mission ${missionId}`);
      let action: Action | null = null;
      d.transaction(() => {
        action = admitClose(d, missionId, by, qty === undefined ? undefined : BigInt(qty));
      }).immediate();
      if (action) await track(send((action as Action).id));
      else await driveClosing(missionId, by);
      await driveClosing(missionId, by);
      return getMission(d, missionId)!;
    },

    async armStop(missionId: number, triggerPrice: string, by: By = USER) {
      const d = db();
      if (!getMission(d, missionId)) throw new Refusal(404, `no mission ${missionId}`);
      let action: Action | null = null;
      d.transaction(() => {
        action = admitStop(d, missionId, triggerPrice, by);
      }).immediate();
      if (action) await track(send((action as Action).id));
      return getMission(d, missionId)!;
    },

    /** Halts the scope first, then closes everything in it, so nothing opens behind it. */
    async forceExit(scope: HaltScope, reason: string, by: By = USER) {
      const d = db();
      const sectorId = scope.kind === "sector" ? scope.id : (d.query("SELECT sector_id FROM orbs WHERE id = ?").get(scope.id) as { sector_id: number } | null)?.sector_id;
      if (!sectorId) throw new Refusal(404, `no ${scope.kind} ${scope.id}`);
      d.transaction(() => raiseForceExit(d, sectorId, scope, reason, by)).immediate();
      await exitScope(scope, by);
    },

    /** For a force exit already on the record, raised in the caller's own transaction. */
    exitScope: (scope: HaltScope, by: By) => exitScope(scope, by),

    /** You, on the record. For a thread that will never answer again. */
    writeOff(actionId: string, note: string) {
      const d = db();
      return d.transaction(() => {
        const a = getAction(d, actionId);
        if (!a) throw new Refusal(404, `no action ${actionId}`);
        if (a.state !== "unknown") throw new Refusal(409, `${actionId} is ${a.state}; only unknown can be written off`);
        move(d, actionMachine, "actions", a.id, "unknown", "failed", { reason: `written off: ${note}` });
        append(d, { sector_id: a.sector_id, type: "action.written_off", by: USER, cause: a.id, content: { action_id: a.id, note } });
        if (a.mission_id !== null) settleMission(d, a.mission_id, USER);
        liftResolved(d, a.sector_id, a.orb_id, a.id);
        return getAction(d, a.id)!;
      }).immediate();
    },

    halt(scope: HaltScope, reason: string) {
      const d = db();
      const sectorId = scope.kind === "sector" ? scope.id : (d.query("SELECT sector_id FROM orbs WHERE id = ?").get(scope.id) as { sector_id: number } | null)?.sector_id;
      if (!sectorId) throw new Refusal(404, `no ${scope.kind} ${scope.id}`);
      d.transaction(() => raiseHalt(d, sectorId, scope, `user:${crypto.randomUUID()}`, reason, USER)).immediate();
      return activeHalts(d, sectorId);
    },

    liftHalt(sectorId: number, scope: HaltScope, key: string) {
      const d = db();
      if (key === FENCED || key.startsWith(UNHEALTHY)) throw new Refusal(409, "this one lifts when its thread answers");
      // Lifting it by hand would leave the drift unexplained and silence it for good.
      if (key === RECONCILE) throw new Refusal(409, "this one lifts when you accept the balance: POST /orbs/:id/accept_balances");
      d.transaction(() => liftHalt(d, sectorId, scope, key, "you lifted it", USER)).immediate();
      return activeHalts(d, sectorId);
    },

    healthChanged(s: Scope, unhealthy: boolean) {
      const d = deps.db();
      if (!d) return;
      const scope: HaltScope = { kind: "orb", id: s.orb_id };
      const key = `unhealthy:${s.thread}`;
      d.transaction(() => {
        if (unhealthy) raiseHalt(d, s.sector_id, scope, key, `${s.thread} isn't answering`, HOST);
        else liftHalt(d, s.sector_id, scope, key, `${s.thread} is answering again`, HOST);
      }).immediate();
    },

    view(m: Mission) {
      const d = db();
      return {
        id: m.id, sector_id: m.sector_id, orb_id: m.orb_id, pair: m.pair, side: m.side, state: m.state, started_by: m.started_by,
        position: String(positionOf(d, m.id)),
        closable: String(closableOf(d, m.id)),
        pending: actionsOf(d, m.id).some(isInFlight),
        actions: actionsOf(d, m.id).map((a) => ({ id: a.id, effect: a.effect, state: a.state, qty: a.qty_amount, started_by: a.started_by, reason: a.reason, filled: String(filledOf(d, a.id)) })),
      };
    },
  };
}
export type Trading = ReturnType<typeof createTrading>;
export { Refused };
