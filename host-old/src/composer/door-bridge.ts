import type { Database } from "bun:sqlite";
import { isOneOf, row } from "@agentix/kernel";
import { z } from "zod";
import { Refusal } from "../tradespace/errors";
import { journalRefusal, Refused, refusalOfAsk } from "../trading/door";
import { fillsOf, type By } from "../trading/journal";
import { baseOf, Exit, readTrade, TradeRefused } from "../modes";
import { ACTION_FINAL } from "../lifecycle/machines";
import { lanesOf } from "../reflex/lanes";
import { ExpectationTable, measureApplies, type Measure } from "../trading/expectations";
import { AssetList } from "../modes/assets";
import { filledOf, tradeOf, type Action } from "../trading/positions";
import type { Trading } from "../trading/trading";
import { deploymentProgram, versionFileFor } from "./store";

// The composer's ask to a trade connection, turned into exactly one call on the door (order rules 7, 9 and 11; door,
// Fields). The ask's `to` connection picks its lane's orb: a missing or stopped lane is refused by name (6.9, Q9). The ask's fields choose the call: a buy is an entry; a sell names no trade, so it is split first-in,
// first-out over the trades on its coin; a sell `stop_loss` rests at the venue; a branch close sells the trades it names.
// The answer is what that call made, found by the ask's id (runtime rule 8), so a resent ask makes nothing new. Each
// later state or fill of what it made is answered again on the same connection (`answerLater`; order rule 10).

const COMPOSER: By = { kind: "composer" };

type Status = "refused" | "sent" | "unknown" | "resting" | "done" | "failed";
export type DoorReport = { ask: string; status: Status; filled?: string; price?: number; trade?: string; reason?: string };
export type DoorAsk = { id: string; mission: number; block: string; block_id?: string; to: string; body: unknown };

const Price = z.union([z.number(), z.string()]);
const Bracket = z.object({ trigger_price: Price, price: Price.optional() });
// composer.order.schema.json: the resolved order, its sizes and prices numbers in the coin's own units.
const Order = z.object({
  side: z.string().optional(),
  type: z.string(),
  qty: Price.optional(),
  quote_qty: Price.optional(),
  price: Price.optional(),
  trigger_price: Price.optional(),
  time_in_force: z.string().optional(),
  post_only: z.boolean().optional(),
  stop_loss: Bracket.optional(),
  take_profit: Bracket.optional(),
});
const Body = z.object({
  order: Order.optional(),
  close: z.string().optional(),
  trades: z.array(z.string()).optional(),
  coin: z.unknown().optional(),
  // Build plan 8.2a: expectation ranges ride outside the strict venue schema so a valid one
  // survives order runtime (blocks/order.12); validated as a table here, never refused on.
  expect: z.unknown().optional(),
});
const Connection = z.object({ mode: z.string().optional(), assets: z.unknown().optional() });

class Unsendable extends Error {}

/**
 * A number exactly as the composer wrote it. JSON gives it as a double, whose shortest text is the composer's own
 * (both print the shortest round trip); only an exponent is spelled out, by moving the point in the text.
 */
export function decimalText(value: number | string): string {
  const text = typeof value === "number" ? String(value) : value.trim();
  const m = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!m || (typeof value === "number" && !Number.isFinite(value))) throw new Unsendable(`${text} isn't a number the door can send`);
  const digits = `${m[1]}${m[2] ?? ""}`;
  const point = m[1]!.length + Number(m[3] ?? 0);
  const whole = point <= 0 ? "0" : digits.slice(0, point).padEnd(point, "0");
  const frac = point <= 0 ? "0".repeat(-point) + digits : digits.slice(point);
  const w = whole.replace(/^0+(?=\d)/, "");
  const f = frac.replace(/0+$/, "");
  return f ? `${w}.${f}` : w;
}

/** A plain number in whole units of `decimals`, exactly. One with more places than that is refused, never rounded. */
export function unitsOf(value: number | string, decimals: number, asset: string): bigint {
  const text = decimalText(value);
  const [whole, frac = ""] = text.split(".");
  if (frac.length > decimals) throw new Unsendable(`${text} has more places than the ${decimals} decimals of ${asset}`);
  return BigInt(`${whole}${frac.padEnd(decimals, "0")}`);
}

/** Whole units back as the plain number the composer reads (shapes `DoorEvent.filled`). */
export function decimalOf(units: bigint, decimals: number): string {
  const text = units.toString().padStart(decimals + 1, "0");
  const whole = text.slice(0, text.length - decimals);
  const frac = text.slice(text.length - decimals).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

/**
 * What the ask's call made, as one answer. Several actions (a sell split over trades) answer as one: still in flight
 * while any is, done once any filled, failed only when all failed.
 */
function reportOf(db: Database, ask: string, made: readonly Action[]): DoorReport {
  // A resting stop's cancel goes first under a sell's or move's ask; the ask is answered by the trade once placed.
  // If every cancel is final and nothing is still owed (`ask_stop`/`ask_sell` cleared), the ask failed.
  const actions = made.filter((a) => a.kind !== "cancel");
  if (!actions.length) {
    const cancels = made.filter((a) => a.kind === "cancel");
    const allFinal = cancels.length > 0 && cancels.every((c) => isOneOf(ACTION_FINAL, c.state));
    const missionClosed = cancels.length > 0 && (row(z.object({ state: z.string() }), db.query("SELECT state FROM missions WHERE id = ?").get(cancels[0]!.mission_id))?.state === "closed");
    const stillOwed = !missionClosed && cancels.some((c) => {
      const r = row(z.object({ ask_sell: z.string().nullable(), ask_stop: z.string().nullable() }), db.query("SELECT ask_sell, ask_stop FROM actions WHERE id = ?").get(c.id));
      return !!(r?.ask_sell || r?.ask_stop);
    });
    if ((allFinal && !stillOwed) || missionClosed) {
      const reason = cancels.map((c) => c.reason).filter(Boolean).join("; ") || (missionClosed ? "mission is closed; follow-up order is moot" : "the cancel settled without placing the owed order");
      return { ask, status: "failed", filled: "0", reason };
    }
    return { ask, status: "sent", filled: "0" };
  }
  const trades = new Set(actions.map((a) => a.trade_id));
  const trade = trades.size === 1 ? { trade: [...trades][0]! } : {};
  const states = new Set(actions.map((a) => a.state));
  const sold = actions.filter((a) => a.kind === "trade" && a.trade !== null);
  const fills = sold.flatMap((a) => fillsOf(db, a.id));
  const decimals = sold[0] ? baseOf(tradeOf(sold[0]).mode.moves(tradeOf(sold[0]).ticket)).decimals : 0;
  // Report net received base quantity on buy fills when fees are taken in the base asset (`fee_in: "received"`),
  // so Composer's holdings match actual held balance (no phantom 0.001 SOL left after selling "held").
  const netFilled = sold.reduce((n, a) => {
    const t = tradeOf(a);
    const baseAsset = baseOf(t.mode.moves(t.ticket)).asset;
    const isEntry = t.mode.openProblem(t.ticket) === null;
    const aFills = fillsOf(db, a.id);
    if (!aFills.length) return n + filledOf(db, a.id);
    return n + aFills.reduce((sum, f) => {
      const gross = BigInt(f.qty.amount);
      const feeInBase = isEntry && f.fee && f.fee.asset === baseAsset ? BigInt(f.fee.amount) : 0n;
      const net = gross > feeInBase ? gross - feeInBase : 0n;
      return sum + net;
    }, 0n);
  }, 0n);
  const fill = sold.length ? { filled: decimalOf(netFilled, decimals) } : {};
  const avgPrice = (() => {
    let wq = 0;
    let wp = 0;
    for (const f of fills) {
      const q = Number(f.qty.amount);
      const p = Number(f.price);
      if (q > 0 && Number.isFinite(p)) {
        wq += q;
        wp += q * p;
      }
    }
    return wq > 0 ? wp / wq : undefined;
  })();
  const price = avgPrice !== undefined && Number.isFinite(avgPrice) ? { price: avgPrice } : {};
  if (states.has("unknown")) return { ask, status: "unknown", ...fill, ...price, ...trade };
  if (states.has("requested") || states.has("sent")) return { ask, status: "sent", ...fill, ...price, ...trade };
  if (states.has("resting")) return { ask, status: "resting", ...fill, ...price, ...trade };
  if (states.has("done")) return { ask, status: "done", ...fill, ...price, ...trade };
  const reason = actions.map((a) => a.reason).filter(Boolean).join("; ") || "the venue failed it";
  return { ask, status: "failed", reason, ...fill, ...price, ...trade };
}

/** The door bridge for one composer deployment: each door ask in its outbox becomes one call on `trading`. */
export function createDoorBridge(deps: { db: Database; trading: Trading; deploymentId: number }) {
  // Connections are read per mission, from the file of the version that mission started under (F1): after an
  // upgrade a later mission's renamed trade connection isn't a trade connection of the older file, and the
  // reverse too. Cached by version id; a missing mission reads the deployment's current file.
  // Lanes (6.9) are read per ask, not once at construction: a lane stopped mid-mission must be refused by name.
  const cache = new Map<number | null, Record<string, unknown>>();
  const connectionsFor = (missionId: number): Record<string, unknown> => {
    const m = row(z.object({ version_id: z.number().nullable() }), deps.db.query("SELECT version_id FROM missions WHERE id = ?").get(missionId));
    const vid = m?.version_id ?? null;
    const hit = cache.get(vid);
    if (hit) return hit;
    let file: string | null = null;
    // The deployment's current version runs the deployment's own file; an older one, its own (store.ts versionFileFor).
    if (vid != null) file = versionFileFor(deps.db, deps.deploymentId, vid);
    if (!file) file = deploymentProgram(deps.db, deps.deploymentId)?.file ?? "{}";
    const parsed = z.object({ connections: z.record(z.string(), z.unknown()).optional() }).safeParse(JSON.parse(file));
    const connections = parsed.success ? (parsed.data.connections ?? {}) : {};
    cache.set(vid, connections);
    return connections;
  };

  async function call(ask: DoorAsk): Promise<Action[] | DoorReport> {
    const body = Body.safeParse(ask.body ?? {});
    if (!body.success) throw new Unsendable(`the ask's body isn't an order or a close: ${body.error.issues[0]?.message ?? "wrong shape"}`);
    const { order, close, trades } = body.data;
    const bodyExpect = (body.data as { expect?: unknown }).expect;
    // Build plan 8.2a (composer/expectations.2, blocks/order.12): the block's own expectation,
    // validated at save time (rule 9): known measures, normal at most limit, measure applies to
    // the order type. At order time an expectation never refuses the order (rule 12): a
    // malformed one is ignored here; save-time check() refuses it by name.
    const askExpect = bodyExpect !== undefined ? ExpectationTable.safeParse(bodyExpect) : null;
    // Null-prototype-safe measure filter: drops (never refuses on) measures that don't apply
    // to this order's type (rule 9); the door measures only what applies from what remains.
    let askExpectValid: Partial<Record<string, unknown>> | null = null;
    if (askExpect?.success && order) {
      const usable: Record<string, unknown> = {};
      for (const [m, r] of Object.entries(askExpect.data)) {
        if (m !== "on_miss" && m !== "runs" && !measureApplies(m as Measure, order.type, !!(order as { stop_loss?: unknown }).stop_loss)) continue;
        usable[m] = r;
      }
      askExpectValid = Object.keys(usable).length ? usable : null;
    }
    // A branch close sells the trades the branch opened (if rule 4). It is never refused, and never guessed.
    if (close !== undefined) {
      if (!trades?.length) return { ask: ask.id, status: "failed", reason: "the branch close names no trades" };
      return deps.trading.closeBranch(ask.mission, trades, COMPOSER, { id: ask.id, to: ask.to });
    }
    if (!order) throw new Unsendable("the ask has no order and no close");

    const conn = Connection.safeParse(connectionsFor(ask.mission)[ask.to]);
    if (!conn.success) throw new Unsendable(`${ask.to} isn't a trade connection of this strategy`);
    const lane = lanesOf(deps.db, deps.deploymentId).find((l) => l.connection === ask.to);
    if (!lane) throw new Unsendable(`lane ${ask.to} names no orb on this deployment`);
    if (lane.stopped_at !== null) throw new Unsendable(`lane ${ask.to} on orb ${lane.orb_id} is stopped`);
    const coin = AssetList.safeParse(body.data.coin ?? conn.data.assets);
    if (!coin.success) throw new Unsendable(`${ask.to} names no single coin for this order`);
    // Universal mode-agnostic `type: "close"` translates through the mode's `close` contract at the Door.
    if (order.type === "close") {
      const i = await deps.trading.instrumentFor(lane.orb_id, coin.data, conn.data.mode, { urgent: true });
      const held = order.qty === "held" || order.qty === undefined;
      const amount = held ? undefined : unitsOf(order.qty!, i.qty_decimals, i.qty_asset);
      const exit = Exit.parse({ type: "market" });
      await deps.trading.close(ask.mission, amount === undefined ? undefined : String(amount), COMPOSER, {
        ask: { id: ask.id, to: ask.to, block: ask.block, expect: askExpectValid },
        coin: coin.data,
        exit,
        orbId: lane.orb_id,
        instrument: i,
        ...(held ? { held: true } : {}),
      });
      return deps.trading.actionsOfAsk(ask.mission, ask.id);
    }

    // Whether it opens is the mode's to say (`openProblem`), never a side's name: one that can open is an entry, and
    // anything else gets out of what is held. An order with no size is asked about at none, and can't open.
    const bracket = (b: z.infer<typeof Bracket>) => ({ trigger_price: decimalText(b.trigger_price), ...(b.price !== undefined ? { price: decimalText(b.price) } : {}) });
    // How it is placed, as written: the same words for an entry and for an exit (order rule 4).
    const placed = {
      type: order.type,
      ...(order.price !== undefined ? { price: decimalText(order.price) } : {}),
      ...(order.trigger_price !== undefined ? { trigger_price: decimalText(order.trigger_price) } : {}),
      ...(order.time_in_force !== undefined ? { time_in_force: order.time_in_force } : {}),
      ...(order.stop_loss ? { stop_loss: bracket(order.stop_loss) } : {}),
      ...(order.take_profit ? { take_profit: bracket(order.take_profit) } : {}),
    };

    // Whether it opens is known from the ask alone, placed as written (the mode reads its side, type, prices and
    // brackets; no size is needed), so the one instrument read is decided here: an exit or a stop goes past a shut gate,
    // an entry never reaches the thread behind one (threads/errors.mdx, the gate). An ask the mode can't read is an entry.
    const exits = (() => {
      try {
        const probe = readTrade({ [conn.data.mode ?? "spot"]: { assets: coin.data, side: order.side, qty: { amount: "0", asset: coin.data[0], decimals: 0 }, ...placed } });
        return probe.mode.openProblem(probe.ticket) !== null;
      } catch {
        return false;
      }
    })();
    const i = await deps.trading.instrumentFor(lane.orb_id, coin.data, conn.data.mode, { urgent: exits });
    if (order.qty !== undefined && order.quote_qty !== undefined) throw new Unsendable("the order names both qty and quote_qty");
    // `"held"` (spot rule 8) is a sell's size the door works out at placing time: no amount is sent from here.
    const held = order.qty === "held";
    const amount = order.qty === undefined || held ? undefined : unitsOf(order.qty, i.qty_decimals, i.qty_asset);
    const spend = order.quote_qty === undefined ? undefined : unitsOf(order.quote_qty, i.quote_decimals, i.quote);

    const asked = {
      [conn.data.mode ?? "spot"]: {
        assets: coin.data,
        side: order.side,
        ...(spend !== undefined ? { quote_qty: { amount: String(spend), asset: i.quote, decimals: i.quote_decimals } } : { qty: { amount: String(amount ?? 0n), asset: i.qty_asset, decimals: i.qty_decimals } }),
        ...placed,
        ...(order.post_only !== undefined ? { post_only: order.post_only } : {}),
      },
    };
    const read = readTrade(asked);
    if (read.mode.openProblem(read.ticket) === null) {
      if (held) throw new Unsendable("a buy can't be sized \"held\": it holds nothing yet");
      if (amount === undefined && spend === undefined) throw new Unsendable("the order names no qty");
      // The read above is the door's too: it is handed on, never made twice.
      return deps.trading.enter(ask.mission, lane.orb_id, asked, COMPOSER, { id: ask.id, to: ask.to, block: ask.block, expect: askExpectValid }, i);
    }
    // An exit: a stop rests over the trade it guards (`admitStop`); any other type sells what is held, first-in,
    // first-out, placed as asked. Both are the one close path in the door (`closingTrade`).
    const exit = Exit.parse(placed);
    if (exit.type === "stop_loss" || exit.type === "stop_loss_limit") {
      if (exit.trigger_price === undefined) throw new Unsendable("the stop names no trigger_price");
      const parsedReplace = z.object({ replace: z.boolean().optional() }).safeParse(ask.body);
      const replace = parsedReplace.success && parsedReplace.data.replace === true;
      await deps.trading.armStop(ask.mission, exit.trigger_price, COMPOSER, { qty: held ? "held" : amount, ask: { id: ask.id, to: ask.to, block: ask.block, expect: askExpectValid }, coin: coin.data, orbId: lane.orb_id, instrument: i, ...(exit.price !== undefined ? { price: exit.price } : {}), ...(replace ? { replace: true } : {}) });
      return deps.trading.actionsOfAsk(ask.mission, ask.id);
    }
    await deps.trading.close(ask.mission, amount === undefined ? undefined : String(amount), COMPOSER, { ask: { id: ask.id, to: ask.to, block: ask.block, expect: askExpectValid }, coin: coin.data, exit, orbId: lane.orb_id, instrument: i, ...(held ? { held: true } : {}) });
    return deps.trading.actionsOfAsk(ask.mission, ask.id);
  }

  return async (ask: DoorAsk): Promise<DoorReport> => {
    // A resent ask finds what it made the first time (runtime rule 8).
    // If the mission is already closed, always answer from the recorded actions and never dispatch again (F14).
    const made = deps.trading.actionsOfAsk(ask.mission, ask.id);
    if (made.length) {
      const rep = reportOf(deps.db, ask.id, made);
      const closed = row(z.object({ state: z.string() }), deps.db.query("SELECT state FROM missions WHERE id = ?").get(ask.mission))?.state === "closed";
      if (closed || made.some((a) => a.kind !== "cancel") || rep.status === "failed") return rep;
    }
    try {
      const out = await call(ask);
      if (!Array.isArray(out)) return out;
      if (!out.length) return { ask: ask.id, status: "failed", reason: "nothing to sell until what is in flight settles" };
      // While only a stop's cancel exists (it didn't settle in time), the answer is `sent`, filled 0 (`reportOf`).
      return reportOf(deps.db, ask.id, out);
    } catch (err) {
      if (err instanceof Unsendable || err instanceof Refused || err instanceof Refusal || err instanceof TradeRefused) {
        // A door refusal raised before `enter` (the instrument lookup) is journaled here; `enter` journals its own.
        if (err instanceof Refused) {
          const m = deps.db.query("SELECT sector_id FROM missions WHERE id = ?").get(ask.mission) as { sector_id: number } | null;
          if (m) deps.db.transaction(() => { if (!refusalOfAsk(deps.db, ask.mission, ask.id)) journalRefusal(deps.db, m.sector_id, ask.mission, String((ask.body as { order?: { side?: unknown } } | null)?.order?.side ?? ""), err, ask.id); }).immediate();
        }
        return { ask: ask.id, status: "refused", reason: err.message };
      }
      return { ask: ask.id, status: "failed", reason: err instanceof Error ? err.message : String(err) };
    }
  };
}

/**
 * Later door answers (order rule 10): each time an action a composer ask made is recorded, a new state or a fill, the
 * mission's program takes the ask's answer again on the connection the ask went to, built by the same `reportOf` as the
 * first answer, so the two can't disagree. An ask the program no longer waits on is dropped by the composer itself.
 * It never waits on the program: the record that tells it may be inside that program's own door call.
 */
export function answerLater(deps: { db: Database; trading: Trading; program: (missionId: number) => { deliver: (event: unknown) => Promise<void> } | undefined; log?: (event: string, detail?: Record<string, unknown>) => void }) {
  let seq = 0;
  const offAsk = deps.trading.onAsk((missionId, ask) => {
    const program = deps.program(missionId);
    if (!program) return;
    const report = reportOf(deps.db, ask.id, deps.trading.actionsOfAsk(missionId, ask.id));
    const event = { kind: "connection", id: `door:${ask.id}:later:${++seq}`, connection: ask.to, time: Date.now(), body: report };
    void program.deliver(event).catch((error) => deps.log?.("composer.later-answer-failed", { ask: ask.id, reason: error instanceof Error ? error.message : String(error) }));
  });
  const offGone = deps.trading.onGone((missionId, gone) => {
    const program = deps.program(missionId);
    if (!program) return;
    const event = { kind: "venue_gone", id: `gone:${gone.ask}:${++seq}`, gone: [gone] };
    void program.deliver(event).catch((error) => deps.log?.("composer.venue-gone-failed", { ask: gone.ask, reason: error instanceof Error ? error.message : String(error) }));
  });
  return () => {
    offAsk();
    offGone();
  };
}
