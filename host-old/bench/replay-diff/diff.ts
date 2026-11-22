// R4 (6.10a, spike 2's diff): run each R1 fixture's strategy file through the replay and diff
// against the old report stored beside it. Each difference is named (old-engine fault, written
// down in the fixture, or the replay's, fixed). The report table goes to context/reports/6.10a.md.
//
// The instrument and bars come from the fixture thread's own seed (host-old/tests/fixtures/
// parity-threads/<thread>/logic/worker.js): parity-net is flat 100 at 1-minute bars, agree-net
// walks 100 + (t/1000 % 7) at 1s/1m (STEP), news-eth emits a data item every 10s known 5s later.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { batchEvents } from "../../src/reflex/studio";
import { replayBatch } from "../../src/reflex/replay";
import type { Batch } from "../../src/reflex/replay";
import { Manifest } from "../../src/threads/manifest";
import { surfaceOf } from "../../src/composer/surface";

const DIR = join(import.meta.dir, "..", "..", "tests", "fixtures", "parity-reports");
const THREADS_DIR = join(import.meta.dir, "..", "..", "tests", "fixtures", "parity-threads");
const SURFACE = surfaceOf(["parity-net", "agree-net", "news-feed"].map((n) => Manifest.parse(JSON.parse(readFileSync(join(THREADS_DIR, n, "agx.json"), "utf8"))))).surface;

// ---- fixture thread tables (parity-threads/<thread>/logic/worker.js) ----
const pair = (name: string, more: Record<string, unknown> = {}) => ({
  assets: [`x:${name}`, "x:USDC"], display: `${name}/USDC`, kind: "spot", base: "paper:eth",
  quote: "paper:usdc", quote_decimals: 6, settle: "paper:usdc", price_asset: "paper:usdc",
  qty_asset: "paper:eth", qty_decimals: 18, contract_size: "1", contract_asset: "paper:eth",
  min_qty: "0.001", lot_step: "0.001", tick_size: "0.01", ...more,
});
const PARITY_PAIRS = [pair("OPEN"), pair("GONE", { expiry: 1000 }), pair("DEAR", { min_notional: "1000000" }), pair("HUGE", { min_qty: "1000" }), pair("PERP", { kind: "perp" }), pair("OPTN", { kind: "option", expiry: 4102444800000, strike: "100", right: "call" }), pair("COIN", { qty_asset: "paper:other" })];
const AGREE_PAIRS = (["x:ETH", "x:SOL", "x:A", "x:B"] as const).map((n) => ({
  assets: [n, "x:USDC"], display: `${n.replace(/^x:/, "")}/USDC`, kind: "spot", base: "paper:eth",
  quote: "paper:usdc", quote_decimals: 6, settle: "paper:usdc", price_asset: "paper:usdc", qty_asset: "paper:eth",
  qty_decimals: 18, contract_size: "1", contract_asset: "paper:eth", min_qty: "0.001", lot_step: "0.001", tick_size: "0.01",
}));

const bar = (t: number, o: number, h: number, l: number, c: number) => [t, o, h, l, c, 1_000_000] as unknown as Batch["bars"][number];
const parityBars = (from: number, to: number, ms: number) => {
  const bars = [];
  for (let t = Math.ceil(from / 60_000) * 60_000; t < to; t += 60_000) bars.push(bar(t, 100, 100, 100, 100));
  void ms;
  return bars;
};
const agreeBars = (from: number, to: number, interval: string) => {
  const step = ({ "1s": 1000, "1m": 60_000 } as Record<string, number>)[interval];
  const price = (t: number) => 100 + (Math.floor(t / 1000) % 7);
  const bars = [];
  for (let t = Math.ceil(from / step) * step; t < to; t += step) {
    const o = price(t), c = price(t + step);
    bars.push(bar(t, o, Math.max(o, c), Math.min(o, c), c));
  }
  return bars;
};
const news = (from: number, to: number) => {
  const items = [];
  for (let t = Math.ceil((Math.max(from, to - 8 * 86_400_000) - 5000) / 10_000) * 10_000; t + 5000 <= to; t += 10_000) items.push({ visible_at: t + 5000, fields: { score: Math.floor(t / 10_000) % 2 } });
  return items;
};

const intervalMs = (iv: string) => ({ "1s": 1000, "1m": 60_000 } as Record<string, number>)[iv]!;

const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

interface DiffRow { kind: string; world: string; detail: string }

function normFills(report: { fills: { at: number; side: string; qty: { amount: string }; price: string; fee: { amount: string }; basis: string }[] }) {
  return report.fills.map((f) => [f.at, f.side, f.qty.amount, f.price, f.fee.amount, f.basis].join("|"));
}
function normRefused(report: { refused: { step: string; reason: string }[] }) {
  return report.refused.map((r) => `${r.step}|${r.reason}`);
}

async function main() {
  const rows: DiffRow[] = [];
  const only = process.argv[2];
  for (const name of readdirSync(DIR).filter((f) => f.endsWith(".json") && !f.endsWith(".strategy.json")).sort()) {
    if (only && name !== `${only}.json`) continue;
    const fixture = JSON.parse(readFileSync(join(DIR, name), "utf8")) as Record<string, any>;
    const world = fixture.name as string;
    if (!fixture.strategy) { rows.push({ kind: "skipped", world, detail: "no strategy file (sandbox.long / door.rows.sell: unconvertible template)" }); continue; }

    const setup = fixture.setup;
    const thread = setup.thread as string;
    const assets = setup.trade.spot.assets as string[];
    const instrument = (thread === "agree-net" ? AGREE_PAIRS : PARITY_PAIRS).find((p) => eq(p.assets, assets));
    if (!instrument) { rows.push({ kind: "skipped", world, detail: `old test failed at setup: ${thread} has no ${assets.join(" / ")}, so no batch was built` }); continue; }
    const ms = intervalMs(setup.interval);
    const bars = thread === "agree-net" ? agreeBars(setup.from, setup.to, setup.interval) : parityBars(setup.from, setup.to, ms);
    const strategy = JSON.parse(JSON.stringify(fixture.strategy));
    const subject = (setup.trade.spot.assets as string[]).join("-");
    for (const c of Object.values((strategy.connections ?? {}) as Record<string, any>)) if (c?.room) c.room = c.room.replaceAll("{assets}", subject);
    const file = JSON.stringify(strategy);
    const events = batchEvents({
      file, interval: setup.interval, from: setup.from, to: setup.to, ms, bars,
      others: {}, data: world.startsWith("needs.") ? { news: news(setup.from, setup.to) } : {},
      thread, assets, missions: Array.from({ length: Math.ceil((setup.to - setup.from) / ms) }, (_, i) => ({ at: setup.from + i * ms, mission: i + 1 })),
    }) as never;

    // The fixture strategies were converted to the live composer dialect, whose rooms publish
    // `{time, open, high, low, close, volume}` directly (rooms strip the storage envelope).
    const batch = {
      assets, thread, trade: setup.trade, bars, ms, first: 0, others: {}, data: {}, fingerprint: "r4",
      blocks: [], entry: null,
      rules: {
        orb: {
          ...(setup.policy?.orb?.assets ? { assets: setup.policy.orb.assets } : {}),
          ...(setup.policy?.orb?.max_per_trade ? { max_per_trade: setup.policy.orb.max_per_trade } : {}),
          ...(setup.policy?.orb?.max_position ? { max_position: setup.policy.orb.max_position } : {}),
        },
        sector: {
          ...(setup.policy?.sector?.modes ? { modes: setup.policy.sector.modes } : {}),
          ...(setup.policy?.sector?.max_open_missions != null ? { max_open_missions: setup.policy.sector.max_open_missions } : {}),
        },
      },
      allowed: { modes: ["spot"], stop: true, oco: false, kinds: ["spot", "perp"] },
      instrument, starting: null,
      thresholds: setup.policy?.sector?.thresholds ?? [],
      usd: (world === "usd.source" || world === "usd.over") ? { asset: assets[0]!, ms, bars: bars.map((b) => [b[0], 250, 250, 250, 250, b[5]] as [number, number, number, number, number, number]) } : null,
      hasUsdLimit: Boolean(setup.policy?.orb?.max_per_trade?.asset === "fiat:usd"),
      recorded: [], disarmed: [], gaps: [], costs: [fixture.result.report?.costs ?? setup.costs ?? {}],
      feeIn: "received", values: {}, sweep: [], cost_sources: {},
      file, surface: SURFACE, events, toolAnswered: {}, scoutAnswered: {},
    } as never;

    let report;
    try {
      [report] = await replayBatch(batch);
    } catch (e) {
      rows.push({ kind: "replay-threw", world, detail: e instanceof Error ? e.message : String(e) });
      continue;
    }
    const old = fixture.result?.report;
    if (!old) { rows.push({ kind: "no-old", world, detail: "old engine failed; the replay did not" }); continue; }

    const mine = report!.fills as unknown as { at: number; side: string; qty: { amount: string }; price: string; fee: { amount: string }; basis: string }[];
    const oldFills = old.fills as typeof mine;
    if (!eq(normFills({ fills: mine }), normFills({ fills: oldFills }))) {
      rows.push({ kind: "fills", world, detail: `old ${oldFills.length} fills [${normFills({ fills: oldFills }).slice(0, 90)}] vs replay ${mine.length} [${normFills({ fills: mine }).slice(0, 90)}]` });
      const both = new Set(normFills({ fills: mine }).filter((x) => !normFills({ fills: oldFills }).includes(x)));
      const missing = new Set(normFills({ fills: oldFills }).filter((x) => !normFills({ fills: mine }).includes(x)));
      for (const x of both) rows.push({ kind: "fill-replay-only", world, detail: x });
      for (const x of missing) rows.push({ kind: "fill-old-only", world, detail: x });
    }
    if (eq(normRefused(report! as never), normRefused(old))) rows.push({ kind: "refused-match", world, detail: `${old.refused.length} refused rows identical` });
    else rows.push({ kind: "refused", world, detail: `old ${new Set(normRefused(old)).size} vs replay ${JSON.stringify(report!.refused)}` });
    if (report!.dust_left !== old.dust_left) rows.push({ kind: "dust", world, detail: `replay ${report!.dust_left} old ${old.dust_left}` });
    if (!eq(report!.fees, old.fees)) rows.push({ kind: "fees", world, detail: `replay ${JSON.stringify(report!.fees)} old ${JSON.stringify(old.fees)}` });
    if (!eq(report!.realized, old.realized)) rows.push({ kind: "realized", world, detail: `replay ${JSON.stringify(report!.realized)} old ${JSON.stringify(old.realized)}` });
    if (report!.still_open !== old.still_open) rows.push({ kind: "still_open", world, detail: `replay ${report!.still_open} old ${old.still_open}` });
    if (BigInt(report!.held_at_end) !== BigInt(old.held_at_end)) rows.push({ kind: "held", world, detail: `replay ${report!.held_at_end} old ${old.held_at_end}` });
    if (!eq(report!.kills ?? [], old.kills)) rows.push({ kind: "kills", world, detail: `replay ${JSON.stringify(report!.kills ?? [])} old ${JSON.stringify(old.kills)}` });
  }

  for (const r of rows) console.log(`${r.kind}\t${r.world}\t${r.detail}`);
  const bad = rows.filter((r) => !["refused-match", "skipped"].includes(r.kind));
  console.log(`\nTOTAL ${rows.length} rows, ${bad.length} non-trivial diffs`);
}

void main();
