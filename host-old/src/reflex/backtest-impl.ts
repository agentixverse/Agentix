import { z } from "zod";
import type { AssetList } from "../modes/assets";
import { Amounts, Money, type MoneyWire } from "@agentix/kernel";
import { decimal, e18, firedInBar, firstTouched, losesMore, notional, moneyOf, slipped, volumeCap } from "../threads/kit/fill.js";
import type { Instrument } from "../threads/market";
import { apply, type Book, decideClose, decideStart, type Kills, missionOf, NO_KILLS, orbOf, Refused, type Rules } from "../trading/engine";
import { doorQuestion, assetRules, withBuffer, atRisk } from "../trading/instruments";
import { baseAmountOf, baseOf, readTrade, type Ticket, type TradeJson } from "../modes";
import type { Block, Entry, Outcome } from "./blocks";
import type { Bar } from "./bars";
import { factVars, type Facts, type OpenTrade, refuseOverThreshold, type Says, stepBar, type Threshold, type TradeImpl } from "./step";

// The engine as a venue (docs/concepts/strategies.mdx#one-engine). It runs in a test's own sandbox,
// with no bindings: the host hands it the history in one batch and gets back a report. It can't
// reach money, the database or a thread.

export const COSTS = ["fee_bps", "slippage_bps", "delay_ms", "volume_share_bps"] as const;
export type CostName = (typeof COSTS)[number];
export type Costs = Record<CostName, number>;

export type Item = { visible_at: number; fields: Record<string, number> };

/** One recorded thing for the replay, in visible order (plan 6.10a Q1). */
export type BatchEvent =
  | { kind: "data"; id: string; room: string; time: number; visible_at: number; body: unknown[] }
  | { kind: "clock"; id: string; room: string; time: number; visible_at: number }
  | { kind: "connection"; id: string; connection: string; time: number; visible_at: number; body: unknown };
export type Batch = {
  /** The trade's list, read from it by the host. */
  assets: AssetList;
  thread: string;
  /** What each entry opens: its mode's JSON. Every close and stop is its mode's close of it. */
  trade: TradeJson;
  bars: readonly Bar[];
  ms: number;
  first: number;
  others: Record<string, { ms: number; bars: readonly Bar[] }>;
  data: Record<string, readonly Item[]>;
  fingerprint: string;
  blocks: Block[];
  entry: Entry;
  rules: Rules;
  /** What the venue's thread declares, or the paper venue's rules for a thread that only serves prices. */
  allowed: { modes: readonly string[]; stop: boolean; kinds: readonly string[] };
  instrument: Instrument;
  starting: MoneyWire[] | null;
  thresholds: Threshold[];
  /** Your price source's history of what a USD limit measures. Absent means nothing can price it. */
  usd: { asset: string; ms: number; bars: readonly Bar[] } | null;
  hasUsdLimit: boolean;
  recorded: [number, boolean][];
  /** Blocks that read what a test can't give, and how their need says they behave. */
  disarmed: { block: string; in_test: "pass" | "block"; why: string }[];
  gaps: string[];
  costs: Costs[];
  feeIn: "received" | "quote";
  values: Record<string, number>;
  sweep: Record<string, number>[];
  cost_sources: Partial<Record<CostName, string>>;
  /** The deployment's program for the replay, when the test replays a deployment (else none). */
  file: string | null;
  surface: string | null;
  /** Rooms from history, in visible_at order, plus the clock and mission connection events (Q1). */
  events: BatchEvent[];
  /** Journaled tool answers in the range, by cause. */
  toolAnswered: Record<string, { cause: string; at: number; connection: string; tool: string; answer: unknown }>; 
  /** Journaled scout answers in the range, by cause. */
  scoutAnswered: Record<string, { cause: string; at: number; seq?: number; tool: string | null; input: unknown; mission?: number }[]>;
  /** Every block that asks the scout is disarmed as pass (build plan 8.2b): each scout ask is answered go=yes at once. */
  scout_pass?: boolean;
};

/** The reflex, in this sandbox: the JSON strings cel_wasm speaks. */
export type Reflex = {
  celLoad(run: string, json: string): string;
  celUnload(run: string): string;
  celFires(run: string, kind: string, code: string, values: string): string;
  celAt(run: string, kind: string, code: string, bar: number, vars: string, values: string): string;
  celCheck(kind: string, code: string, values: string): string;
};

const GAPS = [
  "Fills happen at a bar's open, plus slippage. A live fill may be later or partial.",
  "The venue never rejects, loses a reply or goes down.",
  "No manager runs, and the scout only as far as its recorded answers go.",
  "Reads and evaluations take no time.",
  "Its rules are today's, and whether its market was closed back then isn't known.",
];

const Checked = z.object({ trade: z.boolean().optional() });
const FiresReply = z.object({ fires: z.array(z.number()), unknowns: z.number(), reasons: z.array(z.string()).optional() });
const AnswerReply = z.object({ value: z.union([z.boolean(), z.number()]).optional(), unknown: z.string().optional() });

type Said = { fires: Map<string, Set<number>>; trade: Block[]; passing: Set<string>; unknowns: string[] };

function listen(cel: Reflex, run: string, b: Batch, values: string): Said {
  const said: Said = { fires: new Map(), trade: [], passing: new Set(), unknowns: [] };
  const disarmed = new Map(b.disarmed.map((d) => [d.block, d]));
  for (const block of b.blocks) {
    const off = disarmed.get(block.name);
    if (off) {
      // A gate behaves as its need says. A probe or an exit that can't read simply never fires.
      if (block.kind === "condition" && off.in_test === "pass") said.passing.add(block.name);
      said.fires.set(block.name, new Set());
      continue;
    }
    if (block.kind === "auto_exit" && Checked.parse(JSON.parse(cel.celCheck(block.kind, block.code, values))).trade) {
      said.trade.push(block);
      continue;
    }
    const f = FiresReply.parse(JSON.parse(cel.celFires(run, block.kind, block.code, values)));
    said.fires.set(block.name, new Set(f.fires));
    if (f.unknowns && f.reasons?.some((r) => Number(/bar (\d+)/.exec(r)?.[1] ?? b.first) >= b.first)) said.unknowns.push(`${block.name} couldn't say on ${f.unknowns} bars: ${f.reasons[0]}`);
  }
  return said;
}

// Assigned inside the step's calls too, which a plain null would hide from the type checker.
const nothing = <T>(): T | null => null;

const answerOf = (json: string): Outcome => {
  const { value, unknown } = AnswerReply.parse(JSON.parse(json));
  if (value === true) return { outcome: "fired" };
  if (value === false) return { outcome: "quiet" };
  if (typeof value === "number") return { outcome: "fired", value };
  return { outcome: "unknown", reason: unknown ?? "it gave no answer" };
};

/** One run of the engine, at one set of costs. It only ever moves forward through the bars. */
async function priced(cel: Reflex, run: string, b: Batch, said: Said, costs: Costs, valuesJson: string, memo: Map<string, Outcome>) {
  const { bars, ms, first, instrument } = b;
  // What it opens, read through its mode. Closes and stops are its mode's, fitted as the door fits them.
  const trade = readTrade(b.trade);
  const { mode } = trade;
  let ticket: Ticket = trade.ticket;
  /** Which way the kit's fill sums take an order, from the side of the book it meets. */
  const toward = (t: Ticket) => (mode.meets(t) === "ask" ? "buy" : "sell");
  const quote = { asset: instrument.quote, decimals: b.starting?.find((m) => m.asset === instrument.quote)?.decimals ?? 6 };
  // Balances with their decimals, evolving with the fills: a loss or a fee reduces what the reserve floor measures.
  const balances: Map<string, { amount: bigint; decimals: number }> | null = b.starting ? new Map(b.starting.map((m) => [m.asset, { amount: BigInt(m.amount), decimals: m.decimals }])) : null;
  const recorded = new Map(b.recorded);
  const signals: number[] = [];
  const refused: { at: number; step: string; reason: string }[] = [];
  const fills: Record<string, unknown>[] = [];
  const kills: { at: number; id: string; level: string; change: "raised" | "lifted" }[] = [];
  const realized = new Amounts();
  const fees = new Amounts();
  let fillCount = 0;
  let dust = 0;
  // The engine's book, in memory: the same rules the door decides with, and no database. A test
  // trades on no orb, so its orb is 0.
  const book: Book = { orb: { id: 0, sectorId: 0, state: "connected", sectorActive: true, traders: 1, rules: b.rules, kills: NO_KILLS }, missions: new Map(), next: 0 };
  // One at a time on one list, so nothing closed needs keeping, and a year's trades stay cheap to walk.
  const openMission = () => {
    for (const [id, m] of book.missions) {
      if (m.state !== "closed") return m;
      book.missions.delete(id);
    }
    return null;
  };

  // Placed when a bar closes, filled at the first open after its delay.
  type Order = { mission: number; opens: boolean; side: "buy" | "sell"; left: bigint; notBefore: number; firstFill: boolean };
  let order = nothing<Order>();
  let spent = 0n;
  let enteredAt = 0;
  let entryPrice = 0;
  let stop = nothing<Ticket>();
  let stopTrigger: string | null = null; // The fitted stop's own trigger price: the price the tie is measured from.
  let target = nothing<string>();
  const mv = mode.moves(ticket);
  let qty: MoneyWire = { ...baseOf(mv), amount: mv.kind === "size" ? mv.qty.amount : "0" };
  const closing = (held: bigint, trigger?: string) => mode.close(ticket, { ...qty, amount: String(held) }, trigger === undefined ? undefined : { type: "stop_loss", trigger_price: trigger });

  const fill = (mission: number, opens: boolean, side: "buy" | "sell", units: bigint, price: bigint, at: number, basis: string): { refused?: string } => {
    const s = moneyOf(instrument.kind)({ units, decimals: qty.decimals, price, quoteDecimals: quote.decimals, side, feeBps: costs.fee_bps, feeIn: opens ? b.feeIn : "quote" });
    if (balances) {
      const payer = s.needsAsset === "quote" ? quote.asset : qty.asset;
      if ((balances!.get(payer)?.amount ?? 0n) < s.needs) return { refused: `not enough ${payer}: this needs ${s.needs}, and ${balances!.get(payer)?.amount ?? 0n} is free` };
      balances!.set(qty.asset, { amount: (balances!.get(qty.asset)?.amount ?? 0n) + s.base, decimals: qty.decimals });
      balances!.set(quote.asset, { amount: (balances!.get(quote.asset)?.amount ?? 0n) + s.quote, decimals: quote.decimals });
    }
    const feeAsset = s.feeAsset === "quote" ? quote : { asset: qty.asset, decimals: qty.decimals };
    const fee = { amount: String(s.fee), asset: feeAsset.asset, decimals: feeAsset.decimals };
    let pnl: MoneyWire | undefined;
    if (opens) {
      spent += s.quote;
      entryPrice = Number(decimal(price));
    } else {
      // What came in less what went out, in the quote, all fees in. A partial close takes its share.
      const position = openMission()?.position ?? units;
      const share = (spent * units) / (position > 0n ? position : units);
      pnl = { amount: String(s.quote + share), asset: quote.asset, decimals: quote.decimals };
      spent -= share;
      realized.add(Money.from(pnl));
    }
    if (s.fee !== 0n) fees.add(Money.from(fee));
    fillCount++;
    fills.push({ mission, at, assets: b.assets, side, qty: { ...qty, amount: String(units) }, price: decimal(price), fee, ...(pnl ? { pnl } : {}), basis, simulated: true });
    apply(book, { kind: "filled", mission, opens, qty: opens ? s.base : units });
    return {};
  };

  /** What is smaller than a lot can't be sold. It stays in the account, and the trade ends without it, as the door does. */
  const leaveDust = (mission: number) => {
    const m = book.missions.get(mission);
    if (!m || m.position === 0n) return;
    dust++;
    apply(book, { kind: "sent", mission, closing: true });
    apply(book, { kind: "filled", mission, opens: false, qty: m.position });
  };
  const sellable = (position: bigint) => baseAmountOf(mode.moves(mode.fit(closing(position), instrument, null, "close")));

  // Thresholds, on what this run has done. It starts from nothing, since it is a question about this strategy.
  const facts = (): Facts => ({ open_missions: book.missions.size && openMission() ? 1 : 0, fills: fillCount, realized: realized.toRecord() });
  const standing = new Map<string, { level: "reduce" | "flatten"; why: string }>();
  let factsRead = "";
  const setKills = () => {
    const held = [...standing.values()];
    const k: Kills = held.length ? { level: held.some((x) => x.level === "flatten") ? "flatten" : "reduce", why: held.map((x) => x.why) } : NO_KILLS;
    book.orb.kills = k;
  };
  const askThreshold = (t: Threshold, vars: Record<string, unknown>, i: number) => {
    const key = JSON.stringify(["threshold", t.code, vars]);
    let hit = memo.get(key);
    if (!hit) {
      hit = answerOf(cel.celAt(run, "threshold", t.code, i, JSON.stringify(vars), valuesJson));
      memo.set(key, hit);
    }
    return hit;
  };

  const says = (i: number): Says => {
    // Asked once however many costs a run prices, when more than one could ask the same thing.
    const memoized = (block: { kind: string; code: string }, vars: Record<string, unknown>) => {
      if (b.costs.length === 1) return answerOf(cel.celAt(run, block.kind, block.code, i, JSON.stringify(vars), valuesJson));
      const key = JSON.stringify([block.kind, block.code, i, vars]);
      let hit = memo.get(key);
      if (!hit) {
        hit = answerOf(cel.celAt(run, block.kind, block.code, i, JSON.stringify(vars), valuesJson));
        memo.set(key, hit);
      }
      return hit;
    };
    return async (block, vars = {}) => {
      if (block.kind === "stop" || block.kind === "target") return memoized(block, {});
      const name = block.name!;
      if (said.passing.has(name)) return { outcome: "fired" };
      const fires = said.fires.get(name);
      if (fires) return { outcome: fires.has(i) ? "fired" : "quiet" };
      return memoized(block, vars);
    };
  };

  let usdAt = 0;
  for (let i = first; i < bars.length; i++) {
    const bar = bars[i]!;
    const t = bar[0];
    const closesAt = t + ms;

    // The venue moves first. A fill lands at the open.
    if (order && t >= order.notBefore) {
      const units = volumeCap(order.left, qty.decimals, bar[5], costs.volume_share_bps);
      if (units > 0n) {
        const m = order.mission;
        const done = fill(m, order.opens, order.side, units, slipped(e18(bar[1]), costs.slippage_bps, order.side), t, "open");
        if (done.refused) {
          refused.push({ at: t, step: "venue", reason: done.refused });
          apply(book, { kind: "filled", mission: m, opens: order.opens, qty: 0n });
          order = null;
        } else {
          if (order.opens && order.firstFill) enteredAt = t;
          order.firstFill = false;
          order.left -= units;
          if (order.left === 0n) {
            if (!order.opens) leaveDust(m);
            order = null;
          }
        }
      }
    }

    // A stop rests at the venue, so it fires inside the bar, before anything that waits for the close.
    const live = openMission();
    if (live?.state === "live" && !order && stop) {
      // The resting stop reaches firedInBar in the venue's shape, as replay's venueStop passes it.
      const fired = firedInBar({ ...stop, order_type: "stop" }, bar);
      if (fired !== null) {
        // A stop and a take profit in one bar (build plan 9.4b): when the exit on the far side also
        // reached its level inside this bar, the tie is settled from smaller bars of the coin when the
        // run read any smaller than its own; with none to read, it fills whichever exit loses more
        // and says so in fidelity_gaps.
        if (target && (toward(stop) === "sell" ? e18(bar[2]) >= e18(target) : e18(bar[3]) <= e18(target))) {
          // (arising as a sell for a long, or a buy for a short).
          const trigger = stopTrigger!;
          const stopIsLow = e18(trigger) <= e18(target);
          const lo = stopIsLow ? trigger : target;
          const hi = stopIsLow ? target : trigger;
          // Walk from the coarsest smaller interval to the finest until one splits the tie: a coarse
          // bar holding both levels says nothing, a finer one may. Only 1m still straddling guesses.
          const smaller = Object.values(b.others ?? {}).filter((o) => o.ms < ms).sort((a, c) => c.ms - a.ms);
          let first: string | null = null;
          for (const o of smaller) {
            first = firstTouched(o.bars.filter((r) => r[0] >= t && r[0] < closesAt), lo, hi);
            if (first) break;
          }
          const takeStop = first === null ? losesMore(trigger, target, toward(stop)) === "a" : (first === "low") === stopIsLow;
          if (first === null) {
            const sentence = "A stop and a take profit were both inside one bar, and the engine had no smaller bars of the coin to read: it filled whichever exit loses more.";
            if (!said.unknowns.some((u) => u === sentence)) said.unknowns.push(sentence);
          }
          const units = sellable(live.position);
          const price = takeStop ? slipped(fired, costs.slippage_bps, toward(stop)) : e18(target);
          if (units > 0n) apply(book, { kind: "sent", mission: live.id, closing: true });
          if (units > 0n && fill(live.id, false, toward(stop), units, price, closesAt, takeStop ? "stop" : "target").refused) apply(book, { kind: "filled", mission: live.id, opens: false, qty: 0n });
          leaveDust(live.id);
          stop = target = stopTrigger = null;
        } else {
          // A plain stop, no take profit to tie with.
          const units = sellable(live.position);
          if (units > 0n) {
            apply(book, { kind: "sent", mission: live.id, closing: true });
            if (fill(live.id, false, toward(stop), units, slipped(fired, costs.slippage_bps, toward(stop)), closesAt, "stop").refused) apply(book, { kind: "filled", mission: live.id, opens: false, qty: 0n });
          }
          leaveDust(live.id);
          stop = target = stopTrigger = null;
        }
        }
    }

    // Thresholds run on each fill and each close, when what they read has changed.
    const seen = JSON.stringify(facts());
    if (b.thresholds.length && seen !== factsRead) {
      factsRead = seen;
      const vars = factVars(facts());
      for (const th of b.thresholds) {
        const r = askThreshold(th, vars, i);
        const violated = r.outcome !== "quiet";
        const was = standing.has(th.id);
        if (violated && !was) {
          // The words the live reflex raises it with. One that can't answer counts as violated, and names itself.
          standing.set(th.id, { level: th.effect, why: r.outcome === "unknown" ? `threshold ${th.id} can't be evaluated: ${r.reason}` : `threshold ${th.id} is violated` });
          kills.push({ at: closesAt, id: th.id, level: th.effect, change: "raised" });
        } else if (!violated && was && th.effect === "reduce") {
          standing.delete(th.id);
          kills.push({ at: closesAt, id: th.id, level: th.effect, change: "lifted" });
        }
      }
      setKills();
    }

    const impl: TradeImpl = {
      open(): OpenTrade[] {
        const m = openMission();
        if (m?.state !== "live" || order) return [];
        return [{ id: m.id, heldAs: mode.heldAs(ticket), position: m.position, decimals: qty.decimals, entryPrice, enteredAt, target, blocks: b.blocks }];
      },
      protect() {},
      close(id) {
        const m = book.missions.get(id);
        if (!m) return;
        const close = decideClose(book.orb, missionOf(m), "host");
        if ("refusal" in close) {
          refused.push({ at: t, ...close.refusal });
          return;
        }
        if (!close.send || !("close" in close.send)) return;
        const units = sellable(close.send.close);
        stop = target = stopTrigger = null;
        if (units === 0n) return leaveDust(id);
        apply(book, { kind: "sent", mission: id, closing: close.closing });
        order = { mission: id, opens: false, side: toward(closing(units)), left: units, notBefore: closesAt + costs.delay_ms, firstFill: false };
      },
      cantSay() {},
      signalled: () => false,
      signal: () => void signals.push(t),
      stale: () => null,
      blocked(reason, step) {
        if (step) refused.push({ at: t, step, reason });
      },
      async ask() {
        // The studio simulates one mission at a time per strategy (one order/stop/target slot).
        if (openMission()) return false;
        const view = () => ({ ...orbOf(book), openMissions: openMission() ? 1 : 0 });
        const refuse = (r: ReturnType<typeof decideStart>) => {
          if (r) throw new Refused(r.step, r.reason);
        };
        try {
          const start = { assets: b.assets, mode: mode.name };
          const answer = await doorQuestion({
            trade,
            now: closesAt,
            before() {
              openMission(); // drops what's closed, so the door's view holds only what is open
              refuse(decideStart({ ...view(), usd: { trade: 0n, committed: () => 0n, free: () => 2n ** 256n, tradespace: () => 0n } }, start));
              if (b.entry.stop && !b.allowed.stop) throw new Refused("kind", `${b.thread} doesn't declare stop orders`);
            },
            rules: () => assetRules(instrument, { thread: b.thread, assets: b.assets, kinds: b.allowed.kinds, modes: b.allowed.modes, mode: mode.name, simulating: true }),
            // The bar's close is all history says of the price. It has no bid and ask, and no closed market.
            venue: () => ({ bid: bar[4].toFixed(12), ask: bar[4].toFixed(12), as_of: closesAt }),
            measure(i_, held, venue) {
              if (!b.hasUsdLimit) return undefined;
              if (!b.usd) return undefined;
              const usdBars = b.usd.bars;
              while (usdAt + 1 < usdBars.length && usdBars[usdAt + 1]![0] + b.usd.ms <= closesAt) usdAt++;
              const price = usdBars[usdAt];
              if (!price || price[0] + b.usd.ms > closesAt) return undefined;
              const worth = (m: { amount: bigint; decimals: number }) => notional(m.amount, m.decimals, e18(price[4]), 8, true);
              const risk = atRisk(i_, held, venue);
              const committedSum = () => [...book.missions.values()].reduce((n, m) => n + worth({ amount: m.position, decimals: qty.decimals }), 0n);
              // Cash already in fiat:usd is the dollar, rescaled to 8 places whichever way it crosses; the base coin is priced by the series.
              const cashValue = () => balances === null ? 0n : [...balances].reduce((n, [asset, m]) => n + (asset === "fiat:usd" || asset === quote.asset ? (m.decimals <= 8 ? m.amount * 10n ** BigInt(8 - m.decimals) : m.amount / 10n ** BigInt(m.decimals - 8)) : worth({ amount: m.amount, decimals: m.decimals })), 0n);
              return { trade: withBuffer(worth({ amount: risk.amount, decimals: risk.decimals })), committed: committedSum,
                free: () => cashValue() - committedSum(),
                // A test only holds its own leg, as its door's other sectors stood at zero.
                tradespace: () => committedSum() };
            },
            async thresholds() {
              await refuseOverThreshold(b.thresholds, facts(), async (th, vars) => askThreshold(th, vars, i));
              return "";
            },
            after(_, usd) {
              refuse(decideStart({ ...view(), ...(usd ? { usd } : {}) }, start));
            },
          });
          ticket = answer.ticket;
          const mv = mode.moves(ticket);
          // A market buy by a set amount of the quote coin can't be replayed (it has no base amount to size by).
          if (mv.kind === "spend") throw new Refused("kind", "the replay can't size a spend-sized order");
          qty = mv.qty;
          return true;
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          refused.push({ at: t, step: error.step, reason: error.message });
          return false;
        }
      },
      start(levels) {
        const m = apply(book, { kind: "started", assets: b.assets });
        apply(book, { kind: "sent", mission: m.id });
        order = { mission: m.id, opens: true, side: toward(ticket), left: BigInt(qty.amount), notBefore: closesAt + costs.delay_ms, firstFill: true };
        spent = 0n;
        stop = levels.stop ? mode.fit(closing(BigInt(qty.amount), levels.stop), instrument, null, "stop") : null;
        stopTrigger = (stop as { trigger_price?: string } | null)?.trigger_price ?? levels.stop ?? null;
        target = levels.target ?? null;
      },
    };

    await stepBar({ t, close: bar[4], ms }, { blocks: b.blocks, entry: b.entry, entriesOpen: true }, says(i), impl);

    // A flatten closes what is open and stands. Reopening is yours, and nobody is here to do it.
    const open = openMission();
    if (book.orb.kills.level === "flatten" && open?.state === "live" && !order) await impl.close(open.id);
  }
  const end = openMission();
  return {
    costs,
    signals,
    fills,
    refused,
    kills,
    dust_left: dust,
    realized: realized.toRecord(),
    fees: fees.toRecord(),
    still_open: end ? 1 : 0,
    held_at_end: String(end?.position ?? 0n),
  };
}

/** A test is a calculation, not a place. Everything it reads came in the batch; everything it says goes back in the report. */
export async function runBatch(b: Batch, cel: Reflex) {
  const run = "run";
  cel.celLoad(run, JSON.stringify({ bars: b.bars, ms: b.ms, others: b.others, data: b.data }));
  const once = async (values: Record<string, number>) => {
    const json = JSON.stringify(values);
    const said = listen(cel, run, b, json);
    const memo = new Map<string, Outcome>();
    const results = [];
    for (const costs of b.costs) results.push(await priced(cel, run, b, said, costs, json, memo));
    return { said, results };
  };
  const base = await once(b.values);
  const quoteOf = (r: { realized: Record<string, string> }) => BigInt(r.realized[b.instrument.quote] ?? "0");
  let sweep: { values: Record<string, number>; realized: string; fills: number }[] | undefined;
  if (b.sweep.length) {
    const ranked: { values: Record<string, number>; made: bigint; fills: number }[] = [];
    for (const values of b.sweep) {
      const r = (await once(values)).results[0]!;
      ranked.push({ values, made: quoteOf(r), fills: r.fills.length });
    }
    ranked.sort((x, y) => (x.made === y.made ? 0 : x.made > y.made ? -1 : 1));
    sweep = ranked.map((r) => ({ values: r.values, realized: String(r.made), fills: r.fills }));
  }
  cel.celUnload(run);

  const fixed = COSTS.filter((c) => b.cost_sources[c] === "a fixed default");
  const fidelity_gaps = [
    ...GAPS,
    ...b.gaps,
    ...b.disarmed.map((d) => `${d.block} needs what a test can't give (${d.why}), so it was disarmed, and it ${d.in_test === "block" ? "blocked every entry" : "passed every time, which makes this test bolder than live"}.`),
    ...base.said.unknowns,
    ...(fixed.length ? [`These costs took a fixed default, not your own: ${fixed.join(", ")}.`] : []),
    ...(b.starting ? [] : ["It had no starting balance, so nothing limited what it could buy."]),
    ...(b.recorded.length ? ["The scout's answers are replayed only for bars where it ran live."] : []),
  ];
  // One set of costs is the report itself. A range keeps each in `results`, and only the first's sums up top: every fill is written once.
  const head = base.results[0]!;
  const top = base.results.length === 1 ? head : { costs: head.costs, realized: head.realized, fees: head.fees, still_open: head.still_open, held_at_end: head.held_at_end, dust_left: head.dust_left, results: base.results };
  return { bars: b.bars.length - b.first, fingerprint: b.fingerprint, values: b.values, ...top, cost_sources: b.cost_sources, fidelity_gaps, ...(sweep ? { sweep } : {}) };
}
