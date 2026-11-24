import type { Database } from "bun:sqlite";
import { rows } from "@agentix/kernel";
import { baseOf, readTrade, type TradeJson } from "../modes";
import { openConversionIssue } from "../reflex/adjustments";
import type { Block, Entry, Read, Values } from "../reflex/reflex";
import { declineDeployment, fittedOf, installedThreads, readVersion } from "../reflex/commands";
import type { Needs } from "../reflex/needs";
import { DeploymentRow, type Defaults } from "../reflex/reflex";
import { lanesOf } from "../reflex/lanes";
import { openMissionsOf, windDown } from "../reflex/winding";
import { threadFor } from "../trading/door";
import { storeProgram, TICK, TICK_PLACES } from "./store";
import { installedSurface } from "./surface";
import { CheckAnswer, composerCheck } from "./wasm";

export class ConversionRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConversionRefused";
  }
}

export type ConvertInput = {
  name?: string;
  version: { blocks: readonly Block[]; entry: Entry; needs: Needs; defaults: Defaults };
  trade: TradeJson;
  interval: string;
  venue: string;
  values?: Values;
  dataThreads?: Record<string, string>;
  /** How a take profit is expressed. "exit_line" (default) keeps the live close-triggered market
   * exit, which is what stop_loss-only threads deploy; "take_profit" emits a standing resting order
   * (only valid where the thread declares that order type) so replay can settle intra-bar ties. */
  targetKind?: "take_profit" | "exit_line";
  /** Test-only: templates with no stop convert without one (the composer doesn't need to replay a
   * stop that isn't there). Production deploys still require a stop. */
  allowNoStop?: boolean;
  /** A test's conversion: a gate that reads a quote, which no thread serves from the past, follows its need's
   * `in_test` (connections.mdx: it decides what a block that reads it does in a test), `pass` or `block`. */
  inTest?: boolean;
};

/**
 * The `out` modifier that puts a converted exit's trigger on the tick (docs/tutorials/snap-to-the-tick.mdx), toward the
 * side that triggers sooner: a sell stop's up, a sell take profit's down; the entry, a market buy, passes as written.
 * The tick and its decimal places are `open` values the host fits from the instrument when the strategy runs (manager
 * ruling 2026-11-23, (B)); nothing of the instrument is written here. A whole number of ticks times the tick is a double
 * that can miss the tick (`3 * 0.07` is `0.21000000000000002`), and the door checks the tick exactly, so the snapped
 * price is rounded again to the tick's own decimal places.
 */
function snapToTick(exitSide: string): string {
  const scale = `[${Array.from({ length: 13 }, (_, k) => `1.0e${k}`).join(", ")}][int(${TICK_PLACES})]`;
  const onTick = (steps: string) => `double(int(double(${steps}) * ${TICK} * ${scale} + 0.5)) / ${scale}`;
  const up = (x: string) => onTick(`int(${x} / ${TICK} + 0.999999999)`);
  const down = (x: string) => onTick(`int(${x} / ${TICK} + 0.000000001)`);
  const sell = `data.side == '${exitSide}'`;
  return `${sell} && data.type == 'stop_loss' ? {'side': data.side, 'type': data.type, 'qty': data.qty, 'trigger_price': ${up("data.trigger_price")}}`
    + ` : ${sell} && data.type == 'take_profit' ? {'side': data.side, 'type': data.type, 'qty': data.qty, 'trigger_price': ${down("data.trigger_price")}} : data`;
}

const INDICATORS = new Set(["sma", "ema", "rsi", "atr", "highest", "lowest"]);
const TRADE_VARS = new Set(["position", "entry_price", "bars_held"]);
const BAR_FIELDS: Record<string, string> = {
  close: "close",
  open: "open",
  high: "high",
  low: "low",
  volume: "volume",
  bar_t: "time",
};

/** Formats an integer string and decimal count as an exact CEL decimal string (e.g. "500000000000000000", 18 -> "0.5"). */
export function formatAmount(amount: string, decimals: number): string {
  const neg = amount.startsWith("-");
  const digits = (neg ? amount.slice(1) : amount).replace(/^0+/, "") || "0";
  if (decimals === 0) return `${neg ? "-" : ""}${digits}.0`;
  const padded = digits.padStart(decimals + 1, "0");
  const whole = padded.slice(0, -decimals);
  const frac = padded.slice(-decimals).replace(/0+$/, "") || "0";
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

function sanitizeName(raw?: string): string {
  const s = (raw ?? "converted").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
  return s || "converted";
}

type ScanCtx = {
  kind: "probe" | "condition" | "auto_exit" | "stop" | "target";
  defaultInterval: string;
  values: Values;
  valueConnName: (k: string) => string;
  useBars: (interval: string, index: number) => string;
  useData: (role: string) => string;
  useQuote: () => string;
};

/**
 * What a block's formula reads, found by the same scan that converts it: quotes and data topics, so the save can
 * check each against what the strategy declared (concepts/strategies.mdx: every name a formula reads exists, before
 * it is saved). A formula the converter would refuse reads what it read up to there; converting it is the deploy's.
 */
export function readsOfCode(code: string, kind: ScanCtx["kind"], values: Values, interval = "1m"): Read[] {
  const reads: Read[] = [];
  const ctx: ScanCtx = {
    kind,
    defaultInterval: interval,
    values,
    valueConnName: (k) => k,
    useBars: (interval) => { reads.push({ kind: "bars", interval }); return "bars"; },
    useData: (role) => { reads.push({ kind: "data", role }); return "data"; },
    useQuote: () => { reads.push({ kind: "quote" }); return "quote"; },
  };
  try {
    translateCel(code, ctx);
  } catch (error) {
    if (!(error instanceof ConversionRefused)) throw error;
  }
  return reads;
}

/**
 * Translates an old reflex Go-CEL expression into composer CEL.
 * Refuses indicators and auto_exit trade variables by name; never approximates.
 */
function translateCel(src: string, ctx: ScanCtx): string {
  let out = "";
  let i = 0;

  const readString = (quote: string) => {
    let s = quote;
    i++;
    while (i < src.length) {
      const ch = src[i]!;
      s += ch;
      i++;
      if (ch === "\\" && i < src.length) {
        s += src[i]!;
        i++;
      } else if (ch === quote) {
        break;
      }
    }
    return s;
  };

  const skipWs = () => {
    while (i < src.length && /\s/.test(src[i]!)) i++;
  };

  while (i < src.length) {
    const ch = src[i]!;

    if (ch === '"' || ch === "'") {
      out += readString(ch);
      continue;
    }

    // Numbers: convert bare integer literals to decimals so CEL rule 9 (no int+double mixing) holds.
    if (/[0-9]/.test(ch) && (i === 0 || !/[a-zA-Z0-9_.]/.test(src[i - 1]!))) {
      let num = "";
      while (i < src.length && /[0-9]/.test(src[i]!)) {
        num += src[i]!;
        i++;
      }
      if (src[i] === "." && /[0-9]/.test(src[i + 1] ?? "")) {
        num += ".";
        i++;
        while (i < src.length && /[0-9]/.test(src[i]!)) {
          num += src[i]!;
          i++;
        }
        out += num;
      } else {
        out += `${num}.0`;
      }
      continue;
    }

    // Identifiers and function calls.
    if (/[a-zA-Z_]/.test(ch) && (i === 0 || src[i - 1] !== ".")) {
      let ident = "";
      while (i < src.length && /[a-zA-Z0-9_]/.test(src[i]!)) {
        ident += src[i]!;
        i++;
      }
      const saved = i;
      skipWs();
      const isCall = src[i] === "(";

      if (isCall) {
        if (INDICATORS.has(ident)) {
          throw new ConversionRefused(`indicator ${ident} has no composer equivalent`);
        }

        if (ident in BAR_FIELDS) {
          i++; // skip '('
          skipWs();
          let interval = ctx.defaultInterval;
          if (src[i] === '"' || src[i] === "'") {
            const rawIv = readString(src[i]!);
            interval = rawIv.slice(1, -1);
            skipWs();
            if (src[i] !== ",") throw new ConversionRefused(`unsupported ${ident}(...) arguments`);
            i++; // skip ','
            skipWs();
          }
          let idxStr = "";
          while (i < src.length && /[0-9]/.test(src[i]!)) {
            idxStr += src[i]!;
            i++;
          }
          skipWs();
          if (!idxStr || src[i] !== ")") throw new ConversionRefused(`unsupported ${ident}(...) index`);
          i++; // skip ')'
          const idx = Number(idxStr);
          const conn = ctx.useBars(interval, idx);
          out += `${conn}.body[${idx}].${BAR_FIELDS[ident]}`;
          continue;
        }

        if (ident === "data") {
          i++; // skip '('
          skipWs();
          if (src[i] !== '"' && src[i] !== "'") throw new ConversionRefused("unsupported data(...) role");
          const role = readString(src[i]!).slice(1, -1);
          skipWs();
          if (src[i] !== ",") throw new ConversionRefused("unsupported data(...) arguments");
          i++;
          skipWs();
          if (src[i] !== '"' && src[i] !== "'") throw new ConversionRefused("unsupported data(...) field");
          const field = readString(src[i]!).slice(1, -1);
          skipWs();
          if (src[i] !== ")") throw new ConversionRefused("unsupported data(...) syntax");
          i++;
          const conn = ctx.useData(role);
          out += `${conn}.body[0].${field}`;
          continue;
        }

        if (ident === "quote") {
          i++; // skip '('
          skipWs();
          if (src[i] !== '"' && src[i] !== "'") throw new ConversionRefused("unsupported quote(...) side");
          const side = readString(src[i]!).slice(1, -1);
          skipWs();
          if (src[i] !== ")") throw new ConversionRefused("unsupported quote(...) syntax");
          i++;
          const conn = ctx.useQuote();
          // A quote's sides are text (room.quote: bid and ask are strings), and the old quote("bid") was a number.
          out += `double(${conn}.body[0].${side})`;
          continue;
        }
      } else {
        i = saved;
        if (ctx.kind === "auto_exit" && TRADE_VARS.has(ident)) {
          throw new ConversionRefused(`trade variable ${ident} has no composer equivalent`);
        }
        if (Object.hasOwn(ctx.values, ident)) {
          out += ctx.valueConnName(ident);
          continue;
        }
      }

      out += ident;
      continue;
    }

    out += ch;
    i++;
  }

  return out;
}

/**
 * Converts a pre-6.8b template version + deployment configuration into a composer strategy file
 * of one `line`. Refuses by name any template feature with no composer equivalent.
 */
export function convertTemplate(input: ConvertInput): Record<string, unknown> {
  const { version, interval, venue } = input;
  const { blocks, entry, needs, defaults } = version;

  if (!entry.stop && !input.allowNoStop) {
    throw new ConversionRefused("no stop: entry has no stop, which the composer requires");
  }

  const parsedTrade = readTrade(input.trade);
  const openErr = parsedTrade.mode.openProblem(parsedTrade.ticket);
  if (openErr) {
    throw new ConversionRefused(openErr);
  }
  const moved = parsedTrade.mode.moves(parsedTrade.ticket);
  // A spend-sized trade's base amount is unknown until a fill, so one cel can't size its entry and its exits alike.
  if (moved.kind === "spend") throw new ConversionRefused("a spend-sized trade can't convert by a quantity");
  const closeTicket = parsedTrade.mode.close(parsedTrade.ticket, { ...baseOf(moved), amount: moved.kind === "size" ? moved.qty.amount : "0" });
  const ENTRY_SIDE = parsedTrade.ticket.side;
  const EXIT_SIDE = closeTicket.side;
  if (!ENTRY_SIDE || !EXIT_SIDE) {
    throw new ConversionRefused(`trade mode ${parsedTrade.mode.name} has no converter support`);
  }
  const qtyCel = formatAmount(moved.qty.amount, moved.qty.decimals);

  // Merge template defaults' named numbers with deployment-fitted values.
  const values: Values = {};
  for (const [k, v] of Object.entries(defaults)) {
    if (typeof v === "number") values[k] = v;
  }
  for (const [k, v] of Object.entries(input.values ?? {})) {
    values[k] = v;
  }

  const connections: Record<string, unknown> = {};
  const barMaxIndex = new Map<string, number>();

  const barConnName = (iv: string) => (iv === interval ? "bars" : `bars_${iv.replace(/[^a-z0-9]/g, "_")}`);
  const useBars = (iv: string, index: number) => {
    const prev = barMaxIndex.get(iv) ?? -1;
    if (index > prev) barMaxIndex.set(iv, index);
    return barConnName(iv);
  };

  let quoteUsed = false;
  const useQuote = () => {
    quoteUsed = true;
    return "quote";
  };

  const dataRolesUsed = new Set<string>();
  const useData = (role: string) => {
    dataRolesUsed.add(role);
    return `data_${role}`;
  };

  const valueConnName = (k: string) => `val_${k.toLowerCase().replace(/[^a-z0-9_]/g, "_")}`;

  const translate = (code: string, kind: ScanCtx["kind"]) => {
    const out = translateCel(code, { kind, defaultInterval: interval, values, valueConnName, useBars, useData, useQuote });
    // A quote's sides may be absent (room.quote: bid and ask are string | null), and the composer reads an optional
    // name only behind its has() (cel.mdx). A gate with no quote says no: that blocks an entry and holds an exit, as a
    // formula that can't say does (composer/overview.11). A stop or target has no price without one, so it is refused.
    const read = [...new Set([...out.matchAll(/double\(([a-z_]+\.body\[0\]\.(?:bid|ask))\)/g)].map((m) => m[1]!))];
    if (!read.length) return out;
    if (kind === "stop" || kind === "target") throw new ConversionRefused(`a ${kind} that reads a quote has no price when the venue gives none`);
    // In a test, the block is disarmed the way its need says (strategies.mdx, a test's table).
    const inTest = input.inTest ? Object.values(needs).find((n) => n.quotes)?.in_test : undefined;
    if (inTest) return inTest === "pass" ? "true" : "false";
    return `${read.map((r) => `has(${r})`).join(" && ")} && (${out})`;
  };

  const probes = blocks.filter((b) => b.kind === "probe").map((b) => translate(b.code, "probe"));
  if (!probes.length) {
    throw new ConversionRefused("template has no probe block");
  }
  const conditions = blocks.filter((b) => b.kind === "condition").map((b) => translate(b.code, "condition"));
  const autoExits = blocks.filter((b) => b.kind === "auto_exit").map((b) => translate(b.code, "auto_exit"));

  // A test with no stop still converts (in a deploy it won't). The composer requires a stop
  // on any trade, so the test carries one that can never be reached instead: close(0) * 0.0001.
  const stopCel = entry.stop ? translate(entry.stop, "stop") : translate("close(0) * 0.0001", "stop");
  const targetCel = entry.target ? translate(entry.target, "target") : null;

  // Ensure the primary bar room is always present so `bars.body[0].close` is available if needed (e.g. target).
  if (!barMaxIndex.has(interval)) barMaxIndex.set(interval, 0);

  for (const [iv, maxIdx] of barMaxIndex) {
    const inTest = Object.values(needs).find((n) => n.bars === iv)?.in_test;
    connections[barConnName(iv)] = {
      room: `market.${venue}.{assets}.bar.${iv}`,
      assets: [parsedTrade.ticket.assets],
      last: maxIdx + 1,
      wake: "each",
      ...(inTest ? { in_test: inTest } : {}),
    };
  }

  if (quoteUsed) {
    const inTest = Object.values(needs).find((n) => n.quotes)?.in_test;
    connections.quote = {
      room: `market.${venue}.{assets}.quote`,
      assets: [parsedTrade.ticket.assets],
      last: 1,
      wake: "each",
      ...(inTest ? { in_test: inTest } : {}),
    };
  }

  for (const role of dataRolesUsed) {
    const need = needs[role];
    if (!need?.data) throw new ConversionRefused(`data role ${role} has no topic in needs`);
    const thread = input.dataThreads?.[need.data];
    if (!thread) throw new ConversionRefused(`data topic ${need.data} has no installed thread`);
    connections[`data_${role}`] = {
      room: `data.${thread}.${need.data}`,
      last: 1,
      wake: "each",
      ...(need.in_test ? { in_test: need.in_test } : {}),
    };
  }

  for (const [k, v] of Object.entries(values)) {
    connections[valueConnName(k)] = {
      value: { type: "number" },
      set_by: "written",
      is: v,
    };
  }

  connections.venue = {
    trade: venue,
    mode: parsedTrade.mode.name,
    assets: parsedTrade.ticket.assets,
    modifiers: { out: [snapToTick(EXIT_SIDE)] },
  };
  // The instrument's tick, fitted by whoever runs the strategy: the composer manager at each start, a test from its batch.
  connections[TICK] = { value: { type: "number", exclusiveMinimum: 0 }, set_by: "open" };
  connections[TICK_PLACES] = { value: { type: "number", minimum: 0, maximum: 12 }, set_by: "open" };

  const probeExpr = probes.length === 1 ? probes[0]! : probes.map((p) => `(${p})`).join(" || ");
  const entryExpr = conditions.length === 0 ? probeExpr : `(${probeExpr}) && ${conditions.map((c) => `(${c})`).join(" && ")}`;

  const children: Record<string, unknown>[] = [
    { id: "t_entry", type: "logic", title: "entry", pass: entryExpr },
  ];

  if (targetCel && input.targetKind !== "take_profit") {
    children.push({
      id: "t_levels",
      type: "logic",
      title: "levels",
      bound: "once",
      // It passes once the target can be worked out, not before: a kept value its formula can't say isn't written
      // (blocks/overview, Store), and a once-bound block that passed early would leave the exit line reading nothing.
      pass: `${targetCel} > 0.0`,
      keep: { target: targetCel },
    });
  }

  const buyBlock = {
    id: "t_buy",
    type: "order",
    title: "entry order",
    via: "venue",
    bound: "once",
    fields: { side: ENTRY_SIDE, type: "market", qty: { cel: qtyCel } },
    ask: { deadline: "30s", catch: { retry: 3 } },
  };

  const stopBlock = stopCel === null ? null : {
    id: "t_stop",
    type: "order",
    title: "stop",
    via: "venue",
    bound: "once",
    fields: {
      side: EXIT_SIDE,
      type: "stop_loss",
      // An exit sells what the trade holds, worked out by the door at placing time (spot rule 8): a fee taken in the
      // coin bought leaves less than the entry's qty.
      qty: "held",
      trigger_price: { cel: stopCel },
    },
    ask: { deadline: "30s", catch: { retry: 3 } },
  };

  const activeAutoExits = autoExits.filter((e) => e !== "false");
  const exitParts: string[] = [...activeAutoExits];

  // The take profit exits on the close that reaches its level (a market exit line): the venues
  // these conversions check against only declare market and stop_loss order types, so a standing
  // take_profit order would be refused as unsupported — the live close-exit is what the venues run.
  const guardChildren: Record<string, unknown>[] = [];
  if (stopBlock) guardChildren.push(stopBlock);
  // The studio's standing target keeps its numeric size beside the "held" stop, so the 9.4b tie can rest both
  // (manager ruling 2026-11-23, round 3 (B)): one order holding both legs is an oco, build plan 9.4f.
  if (targetCel && input.targetKind === "take_profit") {
    guardChildren.push({
      id: "t_target",
      type: "order",
      title: "take profit",
      via: "venue",
      bound: "once",
      fields: {
        side: EXIT_SIDE,
        type: "take_profit",
        qty: { cel: qtyCel },
        trigger_price: { cel: targetCel },
      },
      ask: { deadline: "30s", catch: { retry: 3 } },
    });
  }
  if (targetCel && input.targetKind !== "take_profit") {
    exitParts.push('bars.body[0].close >= $("#levels")[0].store.target');
  }
  if (exitParts.length > 0) {
    const exitExpr = exitParts.length === 1 ? exitParts[0]! : exitParts.map((e) => `(${e})`).join(" || ");
    guardChildren.push({
      id: "t_exit_line",
      type: "line",
      title: "exit line",
      children: [
        { id: "t_exit", type: "logic", title: "exit", pass: exitExpr },
        {
          id: "t_sell",
          type: "order",
          title: "exit order",
          via: "venue",
          bound: "once",
          fields: { side: EXIT_SIDE, type: "market", qty: "held" },
          ask: { deadline: "30s", catch: { retry: 3 } },
        },
      ],
    });
  }

  children.push(buyBlock);
  if (guardChildren.length) children.push({
    id: "t_guard",
    type: "all",
    title: "guard",
    children: guardChildren,
  });

  return {
    agentix: 1,
    name: sanitizeName(input.name),
    directions: "Converted from template.",
    explore: { every: interval },
    connections,
    tree: {
      id: "t_root",
      type: "line",
      title: "top",
      children,
    },
  };
}

/** Collects all unsupported features in a template version without stopping at the first. */
function unsupportedFeatures(version: { blocks: readonly Block[]; entry: Entry }): string[] {
  const features: string[] = [];
  if (!version.entry.stop) features.push("no stop");
  for (const b of version.blocks) {
    for (const ind of INDICATORS) {
      if (new RegExp(`\\b${ind}\\s*\\(`).test(b.code)) features.push(`indicator ${ind}`);
    }
    if (b.kind === "auto_exit") {
      for (const tv of TRADE_VARS) {
        if (new RegExp(`\\b${tv}\\b`).test(b.code)) features.push(`trade variable ${tv}`);
      }
    }
  }
  return [...new Set(features)];
}

/**
 * Converts every pre-6.8b deployment (`file IS NULL` and not `stopped`) at boot through the
 * same check-and-store path as `createDeployment`. Idempotent: already-converted (`file IS NOT NULL`)
 * and `stopped` deployments are skipped. Refused deployments are wound down at `reduce` (no
 * flattening) and an issue is opened.
 */
export async function convertOldDeployments(
  db: Database,
  _trading?: unknown,
  log?: (event: string, detail?: Record<string, unknown>) => void
) {
  const pending = rows(DeploymentRow, db.query("SELECT * FROM deployments WHERE file IS NULL AND state != 'stopped' ORDER BY id").all());
  if (!pending.length) return;

  const dataThreads: Record<string, string> = {};
  for (const r of installedThreads(db)) {
    for (const topic of r.manifest.capabilities.data?.topics ?? []) {
      dataThreads[topic.name] = r.manifest.name;
    }
  }

  for (const dep of pending) {
    const version = readVersion(db, dep.version_id);
    if (dep.state === "fitting") continue; // nothing to convert against: no trade or interval yet (7.2a)
    try {
      if (!version) throw new ConversionRefused(`no template version ${dep.version_id}`);
      const unsupported = unsupportedFeatures(version);
      if (unsupported.length) throw new ConversionRefused(unsupported.join("; "));
      let venue: string;
      const laneOrb = lanesOf(db, dep.id)[0]?.orb_id ?? 0;
      try {
        venue = threadFor(db, laneOrb, "trade").name;
      } catch (err) {
        throw new ConversionRefused(err instanceof Error ? err.message : String(err));
      }
      const fitted = fittedOf(dep);
      // Live deployments keep the close-triggered exit line even where the venue declares
      // take_profit: the door routes a sized target through `close`, and `decideClose` refuses it
      // while the stop rests, so a standing target would lose the profit exit. Only the studio's
      // template replay models the intrabar target (studio.ts passes targetKind explicitly).
      const strategy = convertTemplate({
        name: `dep-${dep.id}`,
        version,
        trade: dep.trade!,
        interval: dep.interval!,
        venue,
        values: fitted.values,
        dataThreads,
      });
      const file = JSON.stringify(strategy);
      const { surface, surface_hash } = installedSurface(db);
      const answer = CheckAnswer.parse(composerCheck(file, surface));
      if (answer.passed !== true) {
        throw new ConversionRefused(answer.refusals?.[0]?.reason ?? "the strategy file failed its check");
      }
      storeProgram(db, dep.id, file, surface, surface_hash);
      // The converted strategy trades via `venue`; the strict ask bridge names lanes from
      // deployment_lanes, whose 0034 backfill only wrote the legacy `trade` key.
      db.query("INSERT OR IGNORE INTO deployment_lanes (deployment_id, connection, orb_id, stopped_at) VALUES (?, 'venue', ?, NULL)").run(dep.id, laneOrb);
      log?.("deployment.converted", { deployment: dep.id });
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      const features = version ? unsupportedFeatures(version) : [];
      if (!features.length) features.push(reason);
      const openCount = openMissionsOf(db, dep.id).length;
      if (dep.state === "awaiting_approval") {
        declineDeployment(db, dep.id);
      } else {
        const why = `deployment ${dep.id} could not be converted (${reason}). Redeploy it as a strategy file.`;
        windDown(db, dep.id, "reduce", why, { kind: "user" });
      }
      openConversionIssue(db, dep, features, version ?? null, openCount);
      log?.("deployment.convert_refused", { deployment: dep.id, reason });
    }
  }
}
