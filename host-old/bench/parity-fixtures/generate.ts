// Spike 6.10a-1 rerun + 6.10a R1: the parity "before" fixtures. Boots one
// fixture host per world (copied from parity.test.ts's world()), runs each
// parity test's POST /tests TWICE — once as-is (no entry stop), once with a
// synthetic stop `close(0) * 0.0001` added to the template — and saves both
// reports plus the converted strategy file (from the with-stop version, since
// the composer requires a stop).
//
// Why the synthetic stop: convertTemplate refuses any template without
// entry.stop (convert.ts:230), and the composer refuses stop-less open
// orders too (spike 1). The stop is positive, unreachable and on the tick:
// the fixture price is flat 100, the tick 0.01, so 100 * 0.0001 = 0.01 is
// exactly on the tick, 10,000x below any market price, never reached.
// The double run is the proof it changes nothing: the fixture test
// (tests/replay-fixtures.test.ts) asserts the two reports are byte-identical.
//
// Output: host-old/tests/fixtures/parity-reports/<name>.json and
// <name>.strategy.json, plus a manifest printed to stdout.
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { convertTemplate, ConversionRefused } from "../../src/composer/convert";

const ROOT = join(import.meta.dir, "..", "..");
const FIXTURE = join(ROOT, "tests", "fixtures", "host.ts");
const OUT = join(ROOT, "tests", "fixtures", "parity-reports");

// The synthetic stop (see header). Flat price 100, tick 0.01 => exactly 0.01.
const SYNTH_STOP = "close(0) * 0.0001";
const SYNTH_FLAG = "close(0) * 0.0001, never reached; added so the template converts (composer requires a stop, convert.ts:230)";
const PRICE = 100;
const TICK = 0.01;
if (PRICE * 0.0001 !== TICK) throw new Error(`synthetic stop off the tick: ${PRICE * 0.0001} vs tick ${TICK}`);

const USDC = { amount: "100000000000", asset: "paper:usdc", decimals: 6 };
const QTY = { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 };
const T0 = Date.UTC(2026, 5, 1);

let n = 0;
const cmd = () => `cmd-parity-${Date.now()}-${n++}`;

// Copied from parity.test.ts's world(), same spawns and waits.
async function world(network = "parity-net", env: Record<string, string> = {}, extensions: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), "agentix-par-"));
  const threads = mkdtempSync(join(tmpdir(), "agentix-part-"));
  cpSync(join(ROOT, "tests", "fixtures", "parity-threads"), threads, { recursive: true });
  cpSync(join(ROOT, "tests", "fixtures", "fault-threads"), threads, { recursive: true });
  if (extensions.includes("quote-dex")) cpSync(join(ROOT, "tests", "fixtures", "quote-threads"), threads, { recursive: true });
  const proc = Bun.spawn(["bun", "run", FIXTURE], { env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "2000", SWEEP_MS: "50", REFLEX_MS: "100", ...env }, stdout: "pipe", stderr: "ignore" });
  let port = 0;
  let tail = "";
  const reader = proc.stdout.getReader();
  while (!port) {
    const { value, done } = await reader.read();
    if (done) throw new Error("the host died");
    tail += new TextDecoder().decode(value);
    const m = /"port":(\d+)/.exec(tail);
    if (m && tail.includes('"state":"open"')) port = Number(m[1]);
  }
  void (async () => {
    while (!(await reader.read()).done);
  })();
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { authorization: `Bearer ${token}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    return { status: res.status, body: (await res.json()) as any };
  };
  const sector = (await call("POST", "/sectors", { command_id: cmd(), name: "S", mode: "paper" })).body;
  const orb = (await call("POST", "/orbs", { command_id: cmd(), sector_id: sector.id, name: "Main", network, extensions, ...(network === "fault-net" ? {} : { starting: [USDC] }) })).body;
  for (let i = 0; i < 400 && (await call("GET", `/orbs/${orb.id}`)).body.state !== "connected"; i++) await Bun.sleep(25);
  const runTest = async (version_id: number, extra: Record<string, unknown>) => {
    const { assets, side = "buy", qty = QTY, ...rest } = extra;
    const t = (await call("POST", "/tests", { command_id: cmd(), version_id, thread: network, interval: "1m", from: T0, to: T0 + 300_000, trade: { spot: { assets, side, qty } }, ...rest })).body;
    for (let i = 0; i < 4000; i++) {
      const got = (await call("GET", `/tests/${t.id}`)).body;
      if (["done", "failed"].includes(got.state)) return got;
      await Bun.sleep(25);
    }
    throw new Error("the test never ended");
  };
  return {
    call, sector, orb, runTest,
    stop: () => {
      proc.kill("SIGTERM");
      return proc.exited;
    },
  };
}

type W = Awaited<ReturnType<typeof world>>;

const template = async (w: W, extra: Record<string, unknown> = {}) =>
  (await w.call("POST", "/templates", { command_id: cmd(), name: "P", blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "false" }], ...extra })).body;

// The stored version shape convertTemplate wants: blocks, entry, needs, defaults.
const versionOf = (extra: Record<string, unknown>, withStop: boolean) => {
  const entry = (structuredClone(extra.entry as any ?? {}) ?? {});
  if (withStop && !entry.stop) entry.stop = SYNTH_STOP;
  return {
    blocks: (extra.blocks as any) ?? [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "false" }],
    entry,
    needs: (extra.needs as any) ?? {},
    defaults: (extra.defaults as any) ?? {},
  };
};

const DATA_THREADS = { "news-eth": "news-feed", "news-now": "news-feed" };

interface Fixture {
  name: string;
  strategy?: Record<string, unknown> | null;
  convertError?: string;
  synthetic_stop?: string;
  setup: Record<string, unknown>;
  result: Record<string, unknown>;
  proof_without_stop: Record<string, unknown>;
}

const fixtures: Fixture[] = [];

// One world, two old-engine runs (with/without the synthetic stop), one strategy (with-stop version).
async function saveWorld(
  w: W,
  name: string,
  extra: Record<string, unknown>,
  runExtra: Record<string, unknown>,
  setup: Record<string, unknown>,
  venue: string,
  interval: string,
  trade: any,
  values: any = {},
) {
  const needsStop = !(extra.entry as any)?.stop;
  const versionPlain = versionOf(extra, false);
  const versionSyn = versionOf(extra, true);
  const tPlain = await template(w, { ...extra, entry: versionPlain.entry });
  const tSyn = await template(w, { ...extra, entry: versionSyn.entry });
  const plain = await w.runTest(tPlain.version_id, runExtra);
  const withStop = await w.runTest(tSyn.version_id, runExtra);
  let strategy: Record<string, unknown> | null = null;
  let convertError: string | undefined;
  try {
    strategy = convertTemplate({ name: "parity", version: versionSyn, trade, interval, venue, values, dataThreads: DATA_THREADS });
  } catch (err) {
    convertError = err instanceof ConversionRefused ? err.message : (err as Error).message;
  }
  const identical = JSON.stringify({ state: withStop.state, report: withStop.report, reason: withStop.reason }) === JSON.stringify({ state: plain.state, report: plain.report, reason: plain.reason });
  fixtures.push({
    name,
    strategy,
    convertError,
    ...(needsStop ? { synthetic_stop: SYNTH_FLAG } : {}),
    ...(!identical ? { old_engine_fault: "a stop fires at the next bar's open whatever its level (backtest-impl.ts:265-271 passes order_type stop_loss; fill.js:79-87 matches only stop)" } : {}),
    setup,
    result: withStop,
    report_without_stop: { state: plain.state, report: plain.report, reason: plain.reason },
  });
  process.stdout.write(`WROTE ${name} (strategy ${strategy ? "ok" : `REFUSED: ${convertError}`}; plain-vs-stop ${identical ? "identical" : "DIFFER"})${identical ? "" : `\n  UNPROVEN ${name}: plain state ${plain.state}, stop state ${withStop.state}`}\n`);
}

const blockVariants = {
  base: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "false" }],
  trueAuto: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "true" }],
};

const spot = (assets: readonly string[], side: "buy" | "sell" = "buy") => ({ spot: { assets, side, qty: QTY } });

// --- the worlds, mirroring parity.test.ts ---

// door rows
{
  const w = await world();
  try {
    await w.call("PUT", "/price_source", { thread: "parity-net" });
    const ROWS: { slug: string; assets?: readonly string[]; side?: "buy" | "sell"; orb?: object; sector?: object; settles?: boolean }[] = [
      { slug: "no-pair-allowed", orb: { assets: [["x:OTHER", "x:USDC"]] } },
      { slug: "sell", side: "sell" },
      { slug: "no-mode", sector: { modes: ["perp::isolated"] } },
      { slug: "perp", assets: ["x:PERP", "x:USDC"] },
      { slug: "no-kind", assets: ["x:OPTN", "x:USDC"] },
      { slug: "expired", assets: ["x:GONE", "x:USDC"] },
      { slug: "under-min-value", assets: ["x:DEAR", "x:USDC"] },
      { slug: "under-min-size", assets: ["x:HUGE", "x:USDC"] },
      { slug: "counted-in", assets: ["x:COIN", "x:USDC"] },
      { slug: "usd-limit", orb: { max_per_trade: { asset: "fiat:usd", amount: "1" } } },
      { slug: "sector-open", sector: { max_open_missions: 0 } },
      { slug: "threshold", sector: { thresholds: [{ id: "one", code: "open_missions > 0", effect: "reduce" }] } },
      { slug: "threshold-cant-answer", sector: { thresholds: [{ id: "bad", code: "1 / 0 > 0", effect: "reduce" }] }, settles: true },
    ];
    for (const row of ROWS) {
      await w.call("PUT", `/orbs/${w.orb.id}/policy`, row.orb ?? {});
      await w.call("PUT", `/sectors/${w.sector.id}/policy`, row.sector ?? {});
      if (row.settles) await Bun.sleep(800);
      const assets = row.assets ?? ["x:OPEN", "x:USDC"];
      const runExtra = { assets, side: row.side ?? "buy", orb_id: w.orb.id };
      const setup = { thread: "parity-net", interval: "1m", from: T0, to: T0 + 300_000, trade: spot(assets, row.side ?? "buy"), orb_id: w.orb.id, policy: { orb: row.orb ?? {}, sector: row.sector ?? {} } };
      await saveWorld(w, `door.rows.${row.slug}`, {}, runExtra, setup, "parity-net", "1m", spot(assets, row.side ?? "buy"));
    }
  } finally {
    await w.stop();
  }
  // no pair
  {
    const w2 = await world();
    try {
      const runExtra = { assets: ["x:NOPE", "x:USDC"], orb_id: w2.orb.id };
      await saveWorld(w2, `door.no-pair`, {}, runExtra, { thread: "parity-net", interval: "1m", from: T0, to: T0 + 300_000, trade: spot(["x:NOPE", "x:USDC"]), orb_id: w2.orb.id }, "parity-net", "1m", spot(["x:NOPE", "x:USDC"]));
    } finally {
      await w2.stop();
    }
  }
}

// thresholds
{
  const w = await world();
  try {
    await w.call("PUT", `/sectors/${w.sector.id}/policy`, { thresholds: [{ id: "two", code: "fills >= 2", effect: "reduce" }] });
    await saveWorld(w, `thresholds.reduce-stops`, { blocks: blockVariants.trueAuto }, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id }, { thread: "parity-net", interval: "1m", from: T0, to: T0 + 300_000, trade: spot(["x:OPEN", "x:USDC"]), orb_id: w.orb.id, policy: { sector: { thresholds: [{ id: "two", code: "fills >= 2", effect: "reduce" }] } } }, "parity-net", "1m", spot(["x:OPEN", "x:USDC"]));
  } finally {
    await w.stop();
  }
  const w2 = await world();
  try {
    await w2.call("PUT", `/sectors/${w2.sector.id}/policy`, { thresholds: [{ id: "busy", code: "fills == 1", effect: "reduce" }] });
    await saveWorld(w2, `thresholds.lifts`, { blocks: blockVariants.trueAuto }, { assets: ["x:OPEN", "x:USDC"], orb_id: w2.orb.id }, { thread: "parity-net", interval: "1m", from: T0, to: T0 + 300_000, trade: spot(["x:OPEN", "x:USDC"]), orb_id: w2.orb.id, policy: { sector: { thresholds: [{ id: "busy", code: "fills == 1", effect: "reduce" }] } } }, "parity-net", "1m", spot(["x:OPEN", "x:USDC"]));
  } finally {
    await w2.stop();
  }
  const w3 = await world();
  try {
    await w3.call("PUT", `/sectors/${w3.sector.id}/policy`, { thresholds: [{ id: "out", code: "fills > 0", effect: "flatten" }] });
    await saveWorld(w3, `thresholds.flatten`, { blocks: blockVariants.base }, { assets: ["x:OPEN", "x:USDC"], orb_id: w3.orb.id }, { thread: "parity-net", interval: "1m", from: T0, to: T0 + 300_000, trade: spot(["x:OPEN", "x:USDC"]), orb_id: w3.orb.id, policy: { sector: { thresholds: [{ id: "out", code: "fills > 0", effect: "flatten" }] } } }, "parity-net", "1m", spot(["x:OPEN", "x:USDC"]));
  } finally {
    await w3.stop();
  }
  const w4 = await world();
  try {
    await saveWorld(w4, `thresholds.no-orb`, { blocks: blockVariants.base }, { assets: ["x:OPEN", "x:USDC"] }, { thread: "parity-net", interval: "1m", from: T0, to: T0 + 300_000, trade: spot(["x:OPEN", "x:USDC"]) }, "parity-net", "1m", spot(["x:OPEN", "x:USDC"]));
  } finally {
    await w4.stop();
  }
}

// what a close can sell
{
  const w = await world();
  try {
    await saveWorld(w, `close.lot`, { blocks: blockVariants.trueAuto }, { assets: ["x:OPEN", "x:USDC"], costs: { fee_bps: 7 }, orb_id: w.orb.id }, { thread: "parity-net", interval: "1m", from: T0, to: T0 + 300_000, trade: spot(["x:OPEN", "x:USDC"]), costs: { fee_bps: 7 }, orb_id: w.orb.id }, "parity-net", "1m", spot(["x:OPEN", "x:USDC"]));
    await saveWorld(w, `close.lot-quoted`, { blocks: blockVariants.trueAuto }, { assets: ["x:OPEN", "x:USDC"], costs: { fee_bps: 7 }, fee_in: "quote", orb_id: w.orb.id }, { thread: "parity-net", interval: "1m", from: T0, to: T0 + 300_000, trade: spot(["x:OPEN", "x:USDC"]), costs: { fee_bps: 7 }, fee_in: "quote", orb_id: w.orb.id }, "parity-net", "1m", spot(["x:OPEN", "x:USDC"]));
  } finally {
    await w.stop();
  }
}

// a limit in USD
{
  const w = await world();
  try {
    await w.call("PUT", `/orbs/${w.orb.id}/policy`, { max_per_trade: { asset: "fiat:usd", amount: "1000000000000" } });
    await saveWorld(w, `usd.none`, { blocks: blockVariants.base }, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id }, { thread: "parity-net", interval: "1m", from: T0, to: T0 + 300_000, trade: spot(["x:OPEN", "x:USDC"]), orb_id: w.orb.id, policy: { orb: { max_per_trade: { asset: "fiat:usd", amount: "1000000000000" } } } }, "parity-net", "1m", spot(["x:OPEN", "x:USDC"]));
    await w.call("PUT", "/price_source", { thread: "parity-net" });
    await saveWorld(w, `usd.source`, { blocks: blockVariants.base }, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id }, { thread: "parity-net", interval: "1m", from: T0, to: T0 + 300_000, trade: spot(["x:OPEN", "x:USDC"]), orb_id: w.orb.id, policy: { orb: { max_per_trade: { asset: "fiat:usd", amount: "1000000000000" } } } }, "parity-net", "1m", spot(["x:OPEN", "x:USDC"]));
    await w.call("PUT", `/orbs/${w.orb.id}/policy`, { max_per_trade: { asset: "fiat:usd", amount: "20000000000" } });
    await saveWorld(w, `usd.over`, { blocks: blockVariants.base }, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id }, { thread: "parity-net", interval: "1m", from: T0, to: T0 + 300_000, trade: spot(["x:OPEN", "x:USDC"]), orb_id: w.orb.id, policy: { orb: { max_per_trade: { asset: "fiat:usd", amount: "20000000000" } } } }, "parity-net", "1m", spot(["x:OPEN", "x:USDC"]));
  } finally {
    await w.stop();
  }
}

// costs: fee named as the paper orb's setting
{
  const w = await world();
  try {
    await saveWorld(w, `costs.fee-named`, { blocks: blockVariants.base }, { assets: ["x:OPEN", "x:USDC"], orb_id: w.orb.id }, { thread: "parity-net", interval: "1m", from: T0, to: T0 + 300_000, trade: spot(["x:OPEN", "x:USDC"]), orb_id: w.orb.id }, "parity-net", "1m", spot(["x:OPEN", "x:USDC"]));
  } finally {
    await w.stop();
  }
}

// what a strategy needs
{
  const blocks = (code: string) => [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "true" }, { kind: "condition", name: "gate", code }];
  const w = await world();
  try {
    await saveWorld(w, `needs.data-past`, { needs: { news: { data: "news-eth" } }, blocks: blocks('data("news", "score") >= 0.0') }, { assets: ["x:OPEN", "x:USDC"], to: T0 + 300_000 }, { thread: "parity-net", interval: "1m", from: T0, to: T0 + 300_000, trade: spot(["x:OPEN", "x:USDC"]) }, "parity-net", "1m", spot(["x:OPEN", "x:USDC"]));
    await saveWorld(w, `needs.live-only`, { needs: { now: { data: "news-now", in_test: "block" } }, blocks: blocks('data("now", "score") >= 0.0') }, { assets: ["x:OPEN", "x:USDC"] }, { thread: "parity-net", interval: "1m", from: T0, to: T0 + 300_000, trade: spot(["x:OPEN", "x:USDC"]) }, "parity-net", "1m", spot(["x:OPEN", "x:USDC"]));
    await saveWorld(w, `needs.live-stop-refused`, { needs: { now: { data: "news-now", in_test: "pass" } }, blocks: blocks("true"), entry: { stop: 'data("now", "score") * 1.0' } }, { assets: ["x:OPEN", "x:USDC"] }, { thread: "parity-net", interval: "1m", from: T0, to: T0 + 300_000, trade: spot(["x:OPEN", "x:USDC"]) }, "parity-net", "1m", spot(["x:OPEN", "x:USDC"]));
  } finally {
    await w.stop();
  }
}

// a test in its own sandbox: a year's test
{
  const w = await world();
  try {
    await saveWorld(w, `sandbox.long`, { blocks: [{ kind: "probe", name: "p", code: "true" }, { kind: "auto_exit", name: "x", code: "bars_held > 20" }] }, { assets: ["x:OPEN", "x:USDC"], interval: "1m", from: Date.UTC(2025, 0, 1), to: Date.UTC(2026, 0, 1) }, { thread: "parity-net", interval: "1m", from: Date.UTC(2025, 0, 1), to: Date.UTC(2026, 0, 1), trade: spot(["x:OPEN", "x:USDC"]) }, "parity-net", "1m", spot(["x:OPEN", "x:USDC"]));
  } finally {
    await w.stop();
  }
}

// a stop in a test
{
  const w = await world("agree-net");
  try {
    await saveWorld(w, `stop.tick`, { entry: { stop: "close(0) - 1.234567" }, blocks: blockVariants.base }, { assets: ["x:ETH", "x:USDC"], interval: "1s", from: T0, to: T0 + 30_000, costs: { slippage_bps: 0 } }, { thread: "agree-net", interval: "1s", from: T0, to: T0 + 30_000, trade: spot(["x:ETH", "x:USDC"]), costs: { slippage_bps: 0 }, orb_id: w.orb.id }, "agree-net", "1s", spot(["x:ETH", "x:USDC"]));
  } finally {
    await w.stop();
  }
}

mkdirSync(OUT, { recursive: true });
for (const f of fixtures) {
  writeFileSync(join(OUT, `${f.name}.json`), `${JSON.stringify(f, null, 1)}\n`);
  if (f.strategy) writeFileSync(join(OUT, `${f.name}.strategy.json`), `${JSON.stringify(f.strategy, null, 1)}\n`);
}
const proven = fixtures.filter((f) => JSON.stringify({ state: f.result.state, report: f.result.report, reason: f.result.reason }) === JSON.stringify(f.report_without_stop)).length;
console.log(`MANIFEST ${fixtures.length} fixtures, ${fixtures.filter((f) => f.strategy).length} converted, ${proven} byte-identical, ${fixtures.filter((f) => f.convertError).map((f) => `${f.name}: ${f.convertError}`).join("; ") || "all converted"}`);
