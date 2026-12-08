import type { Database } from "bun:sqlite";
import { isOneOf, row } from "@agentix/kernel";
import { z } from "zod";
import { Refusal } from "../tradespace/errors";
import { journalRefusal, Refused, refusalOfAsk } from "../trading/door";
import { fillsOf, type By } from "../trading/journal";
import { baseOf, Exit, MODES, readTrade, TradeRefused } from "../modes";
import { ACTION_FINAL } from "../lifecycle/machines";
import { lanesOf, targetOf } from "../reflex/lanes";
import { ExpectationTable, measureApplies, type Measure } from "../trading/expectations";
import { AssetList } from "../modes/assets";
import { filledOf, getAction, positionOf, tradeOf, type Action } from "../trading/positions";
import type { Trading } from "../trading/trading";
import { deploymentProgram, versionFileFor } from "./store";
import type { ExecutionProvenance } from "./recorded-tool";

const COMPOSER: By = { kind: "composer" };

type Status = "refused" | "sent" | "unknown" | "resting" | "done" | "failed";
export type OrderHandle = {
  handle: string;
  trade_id: string;
  state: "filled" | "resting" | "cancelled" | "rejected";
  price: number | null;
  qty: number;
  trigger_price: number | null;
  slippage: number | null;
  fee_usd: number | null;
  at: number;
};
export type AmendResult = {
  handle: string;
  state: "resting" | "filled";
  trigger_price: number | null;
  price: number | null;
  at: number;
};
export type CancelResult = {
  handle: string;
  state: "cancelled" | "filled";
  filled_qty: number;
  at: number;
};
export type CloseResult = {
  trade_id: string;
  state: "filled";
  price: number;
  qty: number;
  pnl_usd: number | null;
  slippage: number | null;
  at: number;
};
export type DoorReport = {
  ask: string;
  status: Status;
  filled?: string;
  price?: number;
  trade?: string;
  reason?: string;
  value?: OrderHandle | AmendResult | CancelResult | CloseResult;
  error?: { kind: string; message: string };
};
export type DoorAsk = { id: string; mission: number; block: string; block_id?: string; to: string; body: unknown };

export type HandleEntry = {
  handle: string;
  actionId: string;
  tradeId: string;
  missionId: number;
  orbId: number;
  scope: string;
  assets: AssetList;
  mode: string;
  triggerPrice: number | null;
  price: number | null;
  state: "filled" | "resting" | "cancelled" | "rejected";
  chain: Promise<unknown>;
};

export type HandleRegistry = {
  byHandle: Map<string, HandleEntry>;
  byActionId: Map<string, HandleEntry>;
  byAskId: Map<string, HandleEntry>;
  inFlightAsks: Set<string>;
  pendingAsks: Set<string>;
};

export function createHandleRegistry(): HandleRegistry {
  return {
    byHandle: new Map(),
    byActionId: new Map(),
    byAskId: new Map(),
    inFlightAsks: new Set(),
    pendingAsks: new Set(),
  };
}

const Price = z.union([z.number(), z.string()]);
const Bracket = z.object({ trigger_price: Price, price: Price.optional() });
const TradeInput = z.looseObject({
  side: z.string().optional(),
  type: z.string().default("market"),
  qty: Price.optional(),
  quote_qty: Price.optional(),
  price: Price.optional(),
  trigger_price: Price.optional(),
  time_in_force: z.string().optional(),
  post_only: z.boolean().optional(),
  leverage: z.number().positive().optional(),
  margin: Price.optional(),
  reduce_only: z.boolean().optional(),
  subaccount: z.number().int().min(1).max(100).optional(),
  stop_loss: Bracket.optional(),
  take_profit: Bracket.optional(),
  assets: z.unknown().optional(),
  replace: z.boolean().optional(),
  expect: z.unknown().optional(),
});
const AmendInput = z.looseObject({
  handle: z.string().min(1),
  trigger_price: Price.optional(),
  price: Price.optional(),
  qty: Price.optional(),
});
const CancelInput = z.looseObject({
  handle: z.string().min(1),
});
const CloseInput = z.looseObject({
  trade_id: z.string().optional(),
  fraction: z.number().optional(),
  qty: Price.optional(),
  assets: z.unknown().optional(),
  type: z.string().optional(),
  price: Price.optional(),
  expect: z.unknown().optional(),
});
const V2AskBody = z.looseObject({
  tool: z.string(),
  scope: z.string().optional(),
  input: z.unknown().optional(),
});
const UseEntry = z.union([
  z.string(),
  z.looseObject({
    thread: z.string().optional(),
    capability: z.string().optional(),
    mode: z.string().optional(),
    assets: z.unknown().optional(),
  }),
]);
const InputDef = z.looseObject({
  default: z.unknown().optional(),
});
const StrategyMeta = z.looseObject({
  uses: z.record(z.string(), UseEntry).optional(),
  inputs: z.record(z.string(), InputDef).optional(),
});
const MeasureName = z.enum(["slippage_bps", "fill_seconds", "unfilled_pct", "stop_resting_seconds", "bar_late_seconds"]);

class Unsendable extends Error {}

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

export function unitsOf(value: number | string, decimals: number, asset: string): bigint {
  const text = decimalText(value);
  const [whole, frac = ""] = text.split(".");
  if (frac.length > decimals) throw new Unsendable(`${text} has more places than the ${decimals} decimals of ${asset}`);
  return BigInt(`${whole}${frac.padEnd(decimals, "0")}`);
}

export function decimalOf(units: bigint, decimals: number): string {
  const text = units.toString().padStart(decimals + 1, "0");
  const whole = text.slice(0, text.length - decimals);
  const frac = text.slice(text.length - decimals).replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}

function toNumberOrNull(v: number | string | undefined): number | null {
  if (v === undefined) return null;
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : null;
}

function handleStateOf(status: Status): OrderHandle["state"] {
  if (status === "done") return "filled";
  if (status === "resting" || status === "sent" || status === "unknown") return "resting";
  if (status === "refused" || status === "failed") return "rejected";
  return "resting";
}

function reportOf(db: Database, ask: string, made: readonly Action[]): DoorReport {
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

function filterExpect(raw: unknown, orderType: string, hasBracket: boolean): Partial<Record<string, unknown>> | null {
  if (raw === undefined) return null;
  const parsed = ExpectationTable.safeParse(raw);
  if (!parsed.success) return null;
  const usable: Record<string, unknown> = {};
  for (const [m, r] of Object.entries(parsed.data)) {
    if (m === "on_miss" || m === "runs") {
      usable[m] = r;
      continue;
    }
    const name = MeasureName.safeParse(m);
    if (!name.success) continue;
    const measure: Measure = name.data;
    if (!measureApplies(measure, orderType, hasBracket)) continue;
    usable[m] = r;
  }
  return Object.keys(usable).length ? usable : null;
}

/** The `agentix: 2` Door bridge for one composer deployment: handles `<orb>.trade`, `<orb>.amend`, `<orb>.cancel`, `<orb>.close` with logical order handles. */
export function createDoorBridge(deps: { db: Database; trading: Trading; deploymentId: number; handles?: HandleRegistry }) {
  const handles = deps.handles ?? createHandleRegistry();
  const metaCache = new Map<number | null, z.infer<typeof StrategyMeta>>();

  const metaFor = (missionId: number): z.infer<typeof StrategyMeta> => {
    const m = row(z.object({ version_id: z.number().nullable() }), deps.db.query("SELECT version_id FROM missions WHERE id = ?").get(missionId));
    const vid = m?.version_id ?? null;
    const hit = metaCache.get(vid);
    if (hit) return hit;
    let file: string | null = null;
    if (vid != null) file = versionFileFor(deps.db, deps.deploymentId, vid);
    if (!file) file = deploymentProgram(deps.db, deps.deploymentId)?.file ?? "{}";
    const parsed = StrategyMeta.safeParse(JSON.parse(file));
    const meta = parsed.success ? parsed.data : {};
    metaCache.set(vid, meta);
    return meta;
  };

  const resolveScope = (missionId: number, scope: string, overrideAssets?: unknown, overrideMode?: string) => {
    const meta = metaFor(missionId);
    const use = meta.uses?.[scope];
    const useObj = use && typeof use === "object" ? use : undefined;
    const mode = overrideMode ?? useObj?.mode ?? "spot";
    const lane = lanesOf(deps.db, deps.deploymentId).find((l) => l.connection === scope);
    if (!lane) throw new Unsendable(`lane ${scope} names no orb on this deployment`);
    if (lane.stopped_at !== null) throw new Unsendable(`lane ${scope} on orb ${lane.orb_id} is stopped`);
    const rawAssets = overrideAssets ?? useObj?.assets ?? meta.inputs?.assets?.default;
    const coin = AssetList.safeParse(rawAssets);
    if (!coin.success) throw new Unsendable(`${scope} names no single coin for this order`);
    return { lane, mode, coin: coin.data };
  };

  // An order handle may only be amended or cancelled by the mission that minted it, on the orb the addressed
  // lane currently binds (resolved with `targetOf`, the same eligibility check every dispatch runs). Settled
  // handles asked by their own mission still answer from the record below; anyone else is refused before
  // anything is dispatched.
  const requireOwned = (entry: HandleEntry, ask: DoorAsk) => {
    const target = targetOf(deps.db, deps.deploymentId, ask.to);
    if (entry.missionId !== ask.mission || entry.orbId !== target.orbId) throw new Unsendable(`order handle ${entry.handle} does not belong to this mission on this orb`);
  };

  const toOrderHandle = (entry: HandleEntry, report: DoorReport): OrderHandle => {
    const state = handleStateOf(report.status);
    entry.state = state;
    if (report.price !== undefined) entry.price = report.price;
    return {
      handle: entry.handle,
      trade_id: report.trade ?? entry.tradeId,
      state,
      price: report.price ?? entry.price,
      qty: report.filled !== undefined ? Number(report.filled) : 0,
      trigger_price: entry.triggerPrice,
      slippage: null,
      fee_usd: null,
      at: Date.now(),
    };
  };

  async function handleTrade(ask: DoorAsk, rawInput: unknown): Promise<DoorReport> {
    const rawObj = z.record(z.string(), z.unknown()).safeParse(rawInput ?? {});
    const meta = metaFor(ask.mission);
    const use = meta.uses?.[ask.to];
    const modeHint = use && typeof use === "object" ? (use.mode ?? "spot") : "spot";
    const explicitMode = rawObj.success
      ? Object.keys(rawObj.data).find((k) => k in MODES && typeof rawObj.data[k] === "object" && rawObj.data[k] !== null)
      : undefined;
    const unwrapped = explicitMode && rawObj.success
      ? rawObj.data[explicitMode]
      : rawObj.success && typeof rawObj.data[modeHint] === "object" && rawObj.data[modeHint] !== null
        ? rawObj.data[modeHint]
        : rawObj.success && typeof rawObj.data.spot === "object" && rawObj.data.spot !== null
          ? rawObj.data.spot
          : rawObj.success && typeof rawObj.data.perp === "object" && rawObj.data.perp !== null
            ? rawObj.data.perp
            : (rawInput ?? {});
    const parsed = TradeInput.safeParse(unwrapped);
    if (!parsed.success) throw new Unsendable(`invalid trade input: ${parsed.error.issues[0]?.message ?? "wrong shape"}`);
    const order = parsed.data;
    const { lane, mode, coin } = resolveScope(ask.mission, ask.to, order.assets, explicitMode);
    const askExpectValid = filterExpect(order.expect, order.type, !!order.stop_loss);

    const bracket = (b: z.infer<typeof Bracket>) => ({
      trigger_price: decimalText(b.trigger_price),
      ...(b.price !== undefined ? { price: decimalText(b.price) } : {}),
    });
    const placed = {
      type: order.type,
      ...(order.price !== undefined ? { price: decimalText(order.price) } : {}),
      ...(order.trigger_price !== undefined ? { trigger_price: decimalText(order.trigger_price) } : {}),
      ...(order.time_in_force !== undefined ? { time_in_force: order.time_in_force } : {}),
      ...(order.stop_loss ? { stop_loss: bracket(order.stop_loss) } : {}),
      ...(order.take_profit ? { take_profit: bracket(order.take_profit) } : {}),
    };

    const exits = (() => {
      try {
        const probe = readTrade({
          [mode]: {
            assets: coin,
            side: order.side,
            qty: { amount: "0", asset: coin[0], decimals: 0 },
            ...placed,
            ...(order.reduce_only !== undefined ? { reduce_only: order.reduce_only } : {}),
          },
        });
        return probe.mode.openProblem(probe.ticket) !== null;
      } catch {
        return false;
      }
    })();
    const i = await deps.trading.instrumentFor(lane.orb_id, coin, mode, { urgent: exits });
    if (order.qty !== undefined && order.quote_qty !== undefined) throw new Unsendable("the order names both qty and quote_qty");
    const held = order.qty === "held";
    const amount = order.qty === undefined || held ? undefined : unitsOf(order.qty, i.qty_decimals, i.qty_asset);
    const spend = order.quote_qty === undefined ? undefined : unitsOf(order.quote_qty, i.quote_decimals, i.quote);
    const marginUnits = order.margin === undefined ? undefined : unitsOf(order.margin, i.quote_decimals, i.settle);

    const asked = {
      [mode]: {
        assets: coin,
        side: order.side,
        ...(spend !== undefined
          ? { quote_qty: { amount: String(spend), asset: i.quote, decimals: i.quote_decimals } }
          : { qty: { amount: String(amount ?? 0n), asset: i.qty_asset, decimals: i.qty_decimals } }),
        ...placed,
        ...(order.post_only !== undefined ? { post_only: order.post_only } : {}),
        ...(order.leverage !== undefined ? { leverage: order.leverage } : {}),
        ...(marginUnits !== undefined ? { margin: { amount: String(marginUnits), asset: i.settle, decimals: i.quote_decimals } } : {}),
        ...(order.reduce_only !== undefined ? { reduce_only: order.reduce_only } : {}),
        ...(order.subaccount !== undefined ? { subaccount: order.subaccount } : {}),
      },
    };
    const read = readTrade(asked);
    let made: Action[];
    if (read.mode.openProblem(read.ticket) === null) {
      if (held) throw new Unsendable("an entry can't be sized \"held\": it holds nothing yet");
      if (amount === undefined && spend === undefined) throw new Unsendable("the order names no qty");
      made = await deps.trading.enter(ask.mission, lane.orb_id, asked, COMPOSER, { id: ask.id, to: ask.to, block: ask.block, expect: askExpectValid }, i);
    } else {
      const exit = Exit.parse(placed);
      if (exit.type === "stop_loss" || exit.type === "stop_loss_limit") {
        if (exit.trigger_price === undefined) throw new Unsendable("the stop names no trigger_price");
        await deps.trading.armStop(ask.mission, exit.trigger_price, COMPOSER, {
          qty: held ? "held" : amount,
          ask: { id: ask.id, to: ask.to, block: ask.block, expect: askExpectValid },
          coin,
          orbId: lane.orb_id,
          instrument: i,
          ...(exit.price !== undefined ? { price: exit.price } : {}),
          ...(order.replace === true ? { replace: true } : {}),
        });
        made = deps.trading.actionsOfAsk(ask.mission, ask.id);
      } else {
        await deps.trading.close(ask.mission, amount === undefined ? undefined : String(amount), COMPOSER, {
          ask: { id: ask.id, to: ask.to, block: ask.block, expect: askExpectValid },
          coin,
          exit,
          orbId: lane.orb_id,
          instrument: i,
          ...(held ? { held: true } : {}),
        });
        made = deps.trading.actionsOfAsk(ask.mission, ask.id);
      }
    }

    if (!made.length) return { ask: ask.id, status: "failed", reason: "nothing to close until what is in flight settles", error: { kind: "venue", message: "nothing to close until what is in flight settles" } };
    const rep = reportOf(deps.db, ask.id, made);
    const primary = made.find((a) => a.kind !== "cancel") ?? made[0]!;
    const existing = handles.byAskId.get(ask.id);
    const entry: HandleEntry = existing ?? {
      handle: `ord_${primary.id}`,
      actionId: primary.id,
      tradeId: rep.trade ?? primary.trade_id,
      missionId: ask.mission,
      orbId: lane.orb_id,
      scope: ask.to,
      assets: coin,
      mode,
      triggerPrice: toNumberOrNull(order.trigger_price),
      price: toNumberOrNull(order.price),
      state: handleStateOf(rep.status),
      chain: Promise.resolve(),
    };
    handles.byHandle.set(entry.handle, entry);
    handles.byActionId.set(primary.id, entry);
    handles.byAskId.set(ask.id, entry);
    return { ...rep, value: toOrderHandle(entry, rep) };
  }

  async function handleAmend(ask: DoorAsk, rawInput: unknown): Promise<DoorReport> {
    const parsed = AmendInput.safeParse(rawInput ?? {});
    if (!parsed.success) throw new Unsendable(`invalid amend input: ${parsed.error.issues[0]?.message ?? "wrong shape"}`);
    const { handle, trigger_price, price, qty } = parsed.data;
    const entry = handles.byHandle.get(handle);
    if (!entry) throw new Unsendable(`unknown order handle ${handle}`);
    requireOwned(entry, ask);

    const run = async (): Promise<DoorReport> => {
      const current = getAction(deps.db, entry.actionId);
      if (entry.state === "filled" || current?.state === "done") {
        entry.state = "filled";
        const val: AmendResult = { handle: entry.handle, state: "filled", trigger_price: entry.triggerPrice, price: entry.price, at: Date.now() };
        return { ask: ask.id, status: "done", value: val };
      }
      if (trigger_price === undefined) throw new Unsendable("amend requires trigger_price");
      const i = await deps.trading.instrumentFor(entry.orbId, entry.assets, entry.mode, { urgent: true });
      const amount = qty === undefined || qty === "held" ? "held" : unitsOf(qty, i.qty_decimals, i.qty_asset);
      await deps.trading.armStop(ask.mission, decimalText(trigger_price), COMPOSER, {
        qty: amount,
        ask: { id: ask.id, to: ask.to, block: ask.block },
        coin: entry.assets,
        orbId: entry.orbId,
        instrument: i,
        ...(price !== undefined ? { price: decimalText(price) } : {}),
        replace: true,
      });
      const made = deps.trading.actionsOfAsk(ask.mission, ask.id);
      const rep = reportOf(deps.db, ask.id, made);
      const replacement = made.find((a) => a.kind !== "cancel");
      if (replacement) {
        entry.actionId = replacement.id;
        handles.byActionId.set(replacement.id, entry);
      }
      entry.triggerPrice = toNumberOrNull(trigger_price);
      if (price !== undefined) entry.price = toNumberOrNull(price);
      const nextState: AmendResult["state"] = rep.status === "done" ? "filled" : "resting";
      entry.state = nextState;
      const val: AmendResult = {
        handle: entry.handle,
        state: nextState,
        trigger_price: entry.triggerPrice,
        price: rep.price ?? entry.price,
        at: Date.now(),
      };
      return { ...rep, value: val };
    };

    const next = entry.chain.then(run, run);
    entry.chain = next.then(() => undefined, () => undefined);
    return next;
  }

  async function handleCancel(ask: DoorAsk, rawInput: unknown): Promise<DoorReport> {
    const parsed = CancelInput.safeParse(rawInput ?? {});
    if (!parsed.success) throw new Unsendable(`invalid cancel input: ${parsed.error.issues[0]?.message ?? "wrong shape"}`);
    const entry = handles.byHandle.get(parsed.data.handle);
    if (!entry) throw new Unsendable(`unknown order handle ${parsed.data.handle}`);
    requireOwned(entry, ask);

    const run = async (): Promise<DoorReport> => {
      const current = getAction(deps.db, entry.actionId);
      const decimals = current && current.trade ? baseOf(tradeOf(current).mode.moves(tradeOf(current).ticket)).decimals : 0;
      const alreadyFilled = current ? Number(decimalOf(filledOf(deps.db, current.id), decimals)) : 0;
      if (entry.state === "cancelled" || entry.state === "filled") {
        const val: CancelResult = { handle: entry.handle, state: entry.state, filled_qty: alreadyFilled, at: Date.now() };
        return { ask: ask.id, status: "done", value: val };
      }
      if (current?.state === "done") {
        entry.state = "filled";
        const val: CancelResult = { handle: entry.handle, state: "filled", filled_qty: alreadyFilled, at: Date.now() };
        return { ask: ask.id, status: "done", value: val };
      }
      await deps.trading.cancelAction(entry.actionId, COMPOSER, { id: ask.id, to: ask.to, block: ask.block });
      const after = getAction(deps.db, entry.actionId);
      const filledQty = after ? Number(decimalOf(filledOf(deps.db, after.id), decimals)) : alreadyFilled;
      const finalState: CancelResult["state"] = after?.state === "done" && filledQty > 0 ? "filled" : "cancelled";
      entry.state = finalState;
      const val: CancelResult = { handle: entry.handle, state: finalState, filled_qty: filledQty, at: Date.now() };
      return { ask: ask.id, status: "done", value: val };
    };

    const next = entry.chain.then(run, run);
    entry.chain = next.then(() => undefined, () => undefined);
    return next;
  }

  async function handleClose(ask: DoorAsk, rawInput: unknown): Promise<DoorReport> {
    const rawObj = z.record(z.string(), z.unknown()).safeParse(rawInput ?? {});
    const meta = metaFor(ask.mission);
    const use = meta.uses?.[ask.to];
    const modeHint = use && typeof use === "object" ? (use.mode ?? "spot") : "spot";
    const explicitMode = rawObj.success
      ? Object.keys(rawObj.data).find((k) => k in MODES && typeof rawObj.data[k] === "object" && rawObj.data[k] !== null)
      : undefined;
    const unwrapped = explicitMode && rawObj.success
      ? rawObj.data[explicitMode]
      : rawObj.success && typeof rawObj.data[modeHint] === "object" && rawObj.data[modeHint] !== null
        ? rawObj.data[modeHint]
        : rawObj.success && typeof rawObj.data.spot === "object" && rawObj.data.spot !== null
          ? rawObj.data.spot
          : rawObj.success && typeof rawObj.data.perp === "object" && rawObj.data.perp !== null
            ? rawObj.data.perp
            : (rawInput ?? {});
    const parsed = CloseInput.safeParse(unwrapped);
    if (!parsed.success) throw new Unsendable(`invalid close input: ${parsed.error.issues[0]?.message ?? "wrong shape"}`);
    const input = parsed.data;
    if (input.fraction !== undefined && !(input.fraction > 0 && input.fraction <= 1)) {
      throw new Unsendable("close fraction must satisfy 0 < fraction <= 1.0");
    }
    const { lane, mode, coin } = resolveScope(ask.mission, ask.to, input.assets, explicitMode);
    const i = await deps.trading.instrumentFor(lane.orb_id, coin, mode, { urgent: true });
    const askExpectValid = filterExpect(input.expect, input.type ?? "market", false);

    let amount: bigint | undefined;
    let held = false;
    if (input.qty !== undefined && input.qty !== "held") {
      amount = unitsOf(input.qty, i.qty_decimals, i.qty_asset);
    } else if (input.fraction !== undefined && input.fraction < 1) {
      const pos = positionOf(deps.db, ask.mission, i.qty_asset, lane.orb_id);
      const scaledFrac = BigInt(Math.round(input.fraction * 1_000_000));
      amount = (pos * scaledFrac) / 1_000_000n;
    } else {
      held = true;
    }

    const exit = Exit.parse({
      type: input.type ?? "market",
      ...(input.price !== undefined ? { price: decimalText(input.price) } : {}),
    });

    if (input.trade_id && held && exit.type === "market") {
      await deps.trading.closeBranch(ask.mission, [input.trade_id], COMPOSER, { id: ask.id, to: ask.to });
    } else {
      await deps.trading.close(ask.mission, amount === undefined ? undefined : String(amount), COMPOSER, {
        ask: { id: ask.id, to: ask.to, block: ask.block, expect: askExpectValid },
        coin,
        exit,
        orbId: lane.orb_id,
        instrument: i,
        ...(held ? { held: true } : {}),
      });
    }

    const made = deps.trading.actionsOfAsk(ask.mission, ask.id);
    if (!made.length) return { ask: ask.id, status: "failed", reason: "nothing to close until what is in flight settles", error: { kind: "venue", message: "nothing to close until what is in flight settles" } };
    const rep = reportOf(deps.db, ask.id, made);
    const val: CloseResult = {
      trade_id: input.trade_id ?? rep.trade ?? made[0]!.trade_id,
      state: "filled",
      price: rep.price ?? 0,
      qty: rep.filled !== undefined ? Number(rep.filled) : 0,
      pnl_usd: null,
      slippage: null,
      at: Date.now(),
    };
    return { ...rep, value: val };
  }

  return async (ask: DoorAsk): Promise<DoorReport & { provenance?: ExecutionProvenance }> => {
    const finish = (rep: DoorReport, provenance?: ExecutionProvenance): DoorReport & { provenance?: ExecutionProvenance } => {
      if (rep.status === "sent" || rep.status === "unknown") handles.pendingAsks.add(ask.id);
      else handles.pendingAsks.delete(ask.id);
      return provenance ? { ...rep, provenance } : rep;
    };
    const doorProvenance = (op: string, rep: DoorReport): ExecutionProvenance => {
      if (rep.status === "refused") {
        return { authority: "door", outcome: "host_refused", handle: ask.to, operation: op, request_id: ask.id };
      }
      const bound = deps.db
        .query<{ instance_id: number; release_hash: string; orb_id: number | null; orb_paper: string | null; mode: string }, [number, string]>(
          `SELECT b.instance_id, i.release_hash, o.id AS orb_id, o.paper AS orb_paper, s.mode
           FROM deployment_bindings b
           JOIN instances i ON i.id = b.instance_id
           JOIN sectors s ON s.id = i.sector_id
           LEFT JOIN orbs o ON o.instance_id = i.id
           WHERE b.deployment_id = ? AND b.handle = ? AND b.stopped_at IS NULL
           LIMIT 1`,
        )
        .get(deps.deploymentId, ask.to);
      if (!bound) {
        return { authority: "door", outcome: "host_refused", handle: ask.to, operation: op, request_id: ask.id };
      }
      return {
        authority: "door",
        outcome: bound.orb_paper !== null || bound.mode === "paper" ? "paper_executed" : "venue_dispatched",
        handle: ask.to,
        operation: op,
        instance_id: bound.instance_id,
        release_hash: bound.release_hash,
        orb_id: bound.orb_id,
        request_id: ask.id,
      };
    };
    let opName = "unknown";
    const made = deps.trading.actionsOfAsk(ask.mission, ask.id);
    if (made.length) {
      const rep = reportOf(deps.db, ask.id, made);
      const closed = row(z.object({ state: z.string() }), deps.db.query("SELECT state FROM missions WHERE id = ?").get(ask.mission))?.state === "closed";
      if (closed || made.some((a) => a.kind !== "cancel") || rep.status === "failed") {
        const existing = handles.byAskId.get(ask.id);
        return finish(existing ? { ...rep, value: toOrderHandle(existing, rep) } : rep);
      }
    }
    handles.inFlightAsks.add(ask.id);
    try {
      const v2 = V2AskBody.safeParse(ask.body ?? {});
      if (!v2.success) throw new Unsendable("the ask body must name a tool");
      const dot = v2.data.tool.lastIndexOf(".");
      const op = dot >= 0 ? v2.data.tool.slice(dot + 1) : v2.data.tool;
      opName = op;
      if (op === "trade") { const r = await handleTrade(ask, v2.data.input); return finish(r, doorProvenance(op, r)); }
      if (op === "amend") { const r = await handleAmend(ask, v2.data.input); return finish(r, doorProvenance(op, r)); }
      if (op === "cancel") { const r = await handleCancel(ask, v2.data.input); return finish(r, doorProvenance(op, r)); }
      if (op === "close") { const r = await handleClose(ask, v2.data.input); return finish(r, doorProvenance(op, r)); }
      throw new Unsendable(`unsupported door tool ${v2.data.tool}`);
    } catch (err) {
      if (err instanceof Unsendable || err instanceof Refused || err instanceof Refusal || err instanceof TradeRefused) {
        if (err instanceof Refused) {
          const m = row(z.object({ sector_id: z.number() }), deps.db.query("SELECT sector_id FROM missions WHERE id = ?").get(ask.mission));
          const rawInput = z.looseObject({ input: z.record(z.string(), z.unknown()).optional() }).safeParse(ask.body).data?.input;
          let side = typeof rawInput?.side === "string" ? rawInput.side : "";
          if (!side && rawInput) {
            for (const v of Object.values(rawInput)) {
              const nested = z.looseObject({ side: z.string().optional() }).safeParse(v);
              if (nested.success && nested.data.side) {
                side = nested.data.side;
                break;
              }
            }
          }
          if (m && side) {
            try {
              deps.db.transaction(() => { if (!refusalOfAsk(deps.db, ask.mission, ask.id)) journalRefusal(deps.db, m.sector_id, ask.mission, side, err, ask.id); }).immediate();
            } catch {
              // Best-effort refusal journal: never crash the door bridge if the mission/side schema rejects it.
            }
          }
        }
        return finish(
          { ask: ask.id, status: "refused", reason: err.message, error: { kind: "refused", message: err.message } },
          { authority: "door", outcome: "host_refused", handle: ask.to, operation: opName, request_id: ask.id },
        );
      }
      const message = err instanceof Error ? err.message : String(err);
      return finish({ ask: ask.id, status: "failed", reason: message, error: { kind: "venue", message } });
    } finally {
      handles.inFlightAsks.delete(ask.id);
    }
  };
}

/**
 * Later door answers: when an action settles from `sent`/`unknown`, deliver the connection reply
 * to resolve the pending `call` node; when an already-settled resting handle updates (fill, cancel),
 * deliver a live `order_update` event so Composer updates its `let`-bound `OrderHandle` immediately.
 */
export function answerLater(deps: {
  db: Database;
  trading: Trading;
  program: (missionId: number) => { deliver: (event: unknown) => Promise<void> } | undefined;
  handles?: HandleRegistry;
  log?: (event: string, detail?: Record<string, unknown>) => void;
}) {
  let seq = 0;
  const offAsk = deps.trading.onAsk((missionId, ask) => {
    if (deps.handles?.inFlightAsks.has(ask.id)) return;
    const program = deps.program(missionId);
    if (!program) return;
    const actions = deps.trading.actionsOfAsk(missionId, ask.id);
    const report = reportOf(deps.db, ask.id, actions);
    if (report.status === "sent" || report.status === "unknown") return;
    const wasPending = deps.handles?.pendingAsks.delete(ask.id) ?? false;
    const entry = deps.handles?.byAskId.get(ask.id)
      ?? actions.map((a) => deps.handles?.byActionId.get(a.id)).find((e) => e !== undefined);
    const nonCancel = actions.find((a) => a.kind !== "cancel");
    const cancelled = actions.some((a) => a.kind !== "cancel" && a.state === "failed" && (a.reason?.toLowerCase().includes("cancel") ?? false));
    const nextState: OrderHandle["state"] = cancelled ? "cancelled" : handleStateOf(report.status);
    if (wasPending || !entry) {
      if (report.status === "failed" || report.status === "refused") {
        if (entry) entry.state = "rejected";
        const errEvent = {
          kind: "connection",
          id: `door:${ask.id}:later:${++seq}`,
          connection: ask.to,
          time: Date.now(),
          error: {
            kind: report.status === "refused" ? "refused" : "venue",
            message: report.reason ?? "order failed",
            ask: ask.id,
          },
        };
        void program.deliver(errEvent).catch((error) => deps.log?.("composer.later-answer-failed", { ask: ask.id, reason: error instanceof Error ? error.message : String(error) }));
        return;
      }
      if (entry) {
        if (nonCancel && nonCancel.id !== entry.actionId) {
          entry.actionId = nonCancel.id;
          deps.handles?.byActionId.set(nonCancel.id, entry);
        }
        entry.state = nextState;
        if (report.price !== undefined) entry.price = report.price;
      }
      const orderValue: OrderHandle = {
        handle: entry?.handle ?? (nonCancel ? `ord_${nonCancel.id}` : `ord_${ask.id}`),
        trade_id: report.trade ?? entry?.tradeId ?? nonCancel?.trade_id ?? "",
        state: nextState,
        price: report.price ?? entry?.price ?? null,
        qty: report.filled !== undefined ? Number(report.filled) : 0,
        trigger_price: entry?.triggerPrice ?? null,
        slippage: null,
        fee_usd: null,
        at: Date.now(),
      };
      const event = {
        kind: "connection",
        id: `door:${ask.id}:later:${++seq}`,
        connection: ask.to,
        time: Date.now(),
        body: { ask: ask.id, value: orderValue },
      };
      void program.deliver(event).catch((error) => deps.log?.("composer.later-answer-failed", { ask: ask.id, reason: error instanceof Error ? error.message : String(error) }));
      return;
    }
    entry.state = nextState;
    if (report.price !== undefined) entry.price = report.price;
    const updateEvent = {
      kind: "order_update",
      id: `order_update:${entry.handle}:${++seq}`,
      mission: missionId,
      handle: entry.handle,
      time: Date.now(),
      order: {
        handle: entry.handle,
        trade_id: report.trade ?? entry.tradeId,
        state: nextState,
        price: report.price ?? entry.price,
        qty: report.filled !== undefined ? Number(report.filled) : 0,
        trigger_price: entry.triggerPrice,
        slippage: null,
        fee_usd: null,
        at: Date.now(),
      },
    };
    void program.deliver(updateEvent).catch((error) => deps.log?.("composer.order-update-failed", { handle: entry.handle, reason: error instanceof Error ? error.message : String(error) }));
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
