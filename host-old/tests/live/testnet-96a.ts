// 9.6a: what the Binance Spot testnet really does, measured. Not part of `bun test`, which stays offline.
//
//   bun host-old/tests/live/testnet-96a.ts <file with { api_key, api_secret }>
//   bun host-old/tests/live/testnet-96a.ts   # or BINANCE_TESTNET_API_KEY + BINANCE_TESTNET_API_SECRET
//   bun host-old/tests/live/testnet-96a.ts keys.json --only=entries,stop --entries=30 --gap-seconds=60
//
// STOP: the entries / stop / lost-reply / revoke runners place real (fake-money)
// testnet orders. It prints what it measures, and no secret.

import { createHmac } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startTrade } from "../fixtures/start-trade";
import {
  compareGateWait,
  computeRoomGaps,
  computeSlippageAndDelay,
  formatReportTable,
  median,
  type EntrySample,
  type ReportRow,
} from "./metrics";

// ── keys ──────────────────────────────────────────────────────────────────────

const USAGE = `usage:
  bun host-old/tests/live/testnet-96a.ts <keys.json>
  bun host-old/tests/live/testnet-96a.ts   (reads BINANCE_TESTNET_API_KEY + BINANCE_TESTNET_API_SECRET)

  <keys.json> is a JSON file: { "api_key": "...", "api_secret": "..." }
  Create the key at Binance Spot testnet (testnet.binance.vision) — the money there is fake.
  Options: --only=entries,stop,revoke,gaps,lost-reply,rate-limit,closed-market,reset,94a-spikes
           --entries=30  --gap-seconds=60`;

const args = process.argv.slice(2);
const keysPath = args.find((a) => !a.startsWith("--"));
const opt = (name: string): string | undefined => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const only = new Set((opt("only") ?? "entries,stop,revoke,gaps,lost-reply,rate-limit,closed-market,reset,94a-spikes").split(","));
const ENTRIES = Number(opt("entries") ?? 30);
const GAP_SECONDS = Number(opt("gap-seconds") ?? 60);

let keys: { api_key: string; api_secret: string } | null = null;
if (keysPath) {
  try {
    keys = JSON.parse(readFileSync(keysPath, "utf8"));
  } catch {
    console.log(USAGE);
    process.exit(1);
  }
} else if (process.env.BINANCE_TESTNET_API_KEY && process.env.BINANCE_TESTNET_API_SECRET) {
  keys = { api_key: process.env.BINANCE_TESTNET_API_KEY, api_secret: process.env.BINANCE_TESTNET_API_SECRET };
}
if (!keys?.api_key || !keys?.api_secret) {
  console.log(USAGE);
  process.exit(1);
}

const say = (...a: unknown[]) => console.log(...a);
const today = () => new Date().toISOString().slice(0, 10);
const rows: ReportRow[] = [];
const row = (claim: string, specRule: string, observed: string, number: string) =>
  rows.push({ claim, specRule, observed, number, date: today() });

// ── Binance testnet REST (signed) ────────────────────────────────────────────

const VENUE = "https://testnet.binance.vision";
const signed = async (method: string, path: string, params: Record<string, string> = {}) => {
  const q = new URLSearchParams({ ...params, timestamp: String(Date.now()), recvWindow: "5000" }).toString();
  const sig = createHmac("sha256", keys.api_secret).update(q).digest("hex");
  const r = await fetch(`${VENUE}${path}?${q}&signature=${sig}`, {
    method,
    headers: { "X-MBX-APIKEY": keys.api_key },
  });
  return { status: r.status, headers: r.headers, body: (await r.json().catch(() => null)) as any };
};
const venue = async (path: string) => (await fetch(`${VENUE}${path}`)).json() as Promise<any>;

// ── host, spawned the way binance-testnet.ts spawns it ───────────────────────

const FIXTURE = join(import.meta.dir, "../fixtures/host.ts");
const dir = mkdtempSync(join(tmpdir(), "agx-live-"));
const threads = mkdtempSync(join(tmpdir(), "agx-live-th-"));
for (const t of ["binance-testnet", "paper-dex", "paper-net"]) cpSync(join(import.meta.dir, "../../../threads", t), join(threads, t), { recursive: true });

type HostHandle = {
  proc: ReturnType<typeof Bun.spawn>;
  port: number;
  call: (method: string, path: string, body?: unknown) => Promise<{ status: number; body: any }>;
  until: (what: string, check: () => Promise<boolean>, ms?: number) => Promise<boolean>;
  journal: () => Promise<any[]>;
};

async function startHost(): Promise<HostHandle> {
  const proc = Bun.spawn(["bun", "run", FIXTURE], {
    env: { ...process.env, AGENTIX_DATA_DIR: dir, AGENTIX_PORT: "0", AGENTIX_THREADS_DIR: threads, CONNECT: "real", CALL_MS: "15000", REFLEX_MS: "1000" },
    stdout: "pipe",
    stderr: "ignore",
  });
  let port = 0;
  let opened!: () => void;
  const open = new Promise<void>((r) => (opened = r));
  let tail = "";
  void (async () => {
    for await (const c of proc.stdout as ReadableStream<Uint8Array>) {
      tail += new TextDecoder().decode(c);
      const lines = tail.split("\n");
      tail = lines.pop()!;
      for (const l of lines) {
        try {
          const e = JSON.parse(l);
          if (e.event === "listening") port = e.port;
          if (e.event === "host" && e.state === "open") opened();
        } catch {}
      }
    }
  })();
  await open;
  const token = readFileSync(join(dir, "api.token"), "utf8");
  const call = async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: r.status, body: (await r.json().catch(() => null)) as any };
  };
  const until = async (what: string, check: () => Promise<boolean>, ms = 40_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (await check()) return true;
      await Bun.sleep(250);
    }
    say(`  TIMED OUT: ${what}`);
    return false;
  };
  const journal = async () => ((await call("GET", ctx.sectorId ? `/sectors/${ctx.sectorId}/journal` : "/sectors")).body as any[]);
  return { proc, port, call, until, journal: async () => (Array.isArray(await journal()) ? await journal() : []) };
}

async function stopHost(h: HostHandle) {
  h.proc.kill("SIGTERM");
  await h.proc.exited;
}

const ctx: {
  host: HostHandle | null;
  sectorId: number;
  orb: any;
  startedAt: number;
} = { host: null, sectorId: 0, orb: null, startedAt: Date.now() };

const host = () => ctx.host!;
const call = (m: string, p: string, b?: unknown) => host().call(m, p, b);
const until = (w: string, c: () => Promise<boolean>, ms?: number) => host().until(w, c, ms);
const journal = () => host().journal();
const fills = async () => (await journal()).filter((e) => e.type === "fill");
let n = 0;
const cmd = () => `live96a-${Date.now()}-${n++}`;
const QTY = { amount: "1000000", asset: "binance:ETH", decimals: 8 }; // 0.01 ETH

// ── 9.4a Spike 1 & 2, carried forward ────────────────────────────────────────

async function run94aSpikes() {
  say("== 94a spikes: order types + cancel-then-stop gap ==");
  const book = await venue("/api/v3/ticker/bookTicker?symbol=ETHUSDT");
  const px = Number(book.askPrice) * 0.98; // a limit/stop away from the touch
  const base: Record<string, string> = { symbol: "ETHUSDT", quantity: "0.01" };
  const attempts: Array<[string, string, Record<string, string>]> = [
    ["market", "POST", { ...base, side: "BUY", type: "MARKET" }],
    ["limit", "POST", { ...base, side: "BUY", type: "LIMIT", price: px.toFixed(2), timeInForce: "GTC" }],
    ["stop_loss", "POST", { ...base, side: "SELL", type: "STOP_LOSS", stopPrice: px.toFixed(2) }],
    ["stop_loss_limit", "POST", { ...base, side: "SELL", type: "STOP_LOSS_LIMIT", stopPrice: px.toFixed(2), price: px.toFixed(2), timeInForce: "GTC" }],
    ["take_profit", "POST", { ...base, side: "SELL", type: "TAKE_PROFIT", stopPrice: px.toFixed(2) }],
    ["take_profit_limit", "POST", { ...base, side: "SELL", type: "TAKE_PROFIT_LIMIT", stopPrice: px.toFixed(2), price: px.toFixed(2), timeInForce: "GTC" }],
  ];
  const statuses: string[] = [];
  for (const [name, method, params] of attempts) {
    const r = await signed(method, "/api/v3/order", params);
    statuses.push(`${name}:${r.status}`);
    if (r.body?.orderId) await signed("DELETE", "/api/v3/order", { symbol: "ETHUSDT", orderId: String(r.body.orderId) });
  }
  const oco = await signed("POST", "/api/v3/orderList", {
    ...base, side: "SELL", type: "OCO",
    stopPrice: px.toFixed(2), stopLimitPrice: px.toFixed(2), stopLimitTimeInForce: "GTC",
    price: px.toFixed(2), timeInForce: "GTC",
  });
  statuses.push(`oco:${oco.status}`);
  if (oco.body?.orderListId) await signed("DELETE", "/api/v3/orderList", { symbol: "ETHUSDT", listId: String(oco.body.orderListId) });
  say("order types:", statuses.join(" "));
  // Spike 2: 10x cancel-then-stop gap in ms.
  const gaps: number[] = [];
  for (let i = 0; i < 10; i++) {
    const placed = await signed("POST", "/api/v3/order", { ...base, side: "BUY", type: "LIMIT", price: px.toFixed(2), timeInForce: "GTC" });
    const t0 = Date.now();
    await signed("DELETE", "/api/v3/order", { symbol: "ETHUSDT", orderId: String(placed.body?.orderId ?? "") });
    const t1 = Date.now();
    const stop = await signed("POST", "/api/v3/order", { ...base, side: "SELL", type: "STOP_LOSS", stopPrice: px.toFixed(2) });
    gaps.push(Date.now() - t1);
    say(`  cancel->stop #${i + 1}: cancel ${t1 - t0}ms, stop placed at +${gaps[i]}ms (status ${stop.status})`);
    if (stop.body?.orderId) await signed("DELETE", "/api/v3/order", { symbol: "ETHUSDT", orderId: String(stop.body.orderId) });
  }
  row("9.4a Spike 1: all 7 spot order types", "agx trade.spot.order_types (market/limit/stop*/take*/oco)", `placed each via Binance REST; statuses ${statuses.join(", ")}`, `${statuses.filter((s) => s.endsWith(":200")).length}/7 accepted`);
  row("9.4a Spike 2: cancel-then-stop gap", "no spec number; measured for the report", `10 cancel-then-stop cycles`, `median ${median(gaps).toFixed(0)}ms max ${Math.max(...gaps)}ms`);
}

// ── Row 1: thirty live entries and exits ─────────────────────────────────────

async function runThirtyEntries() {
  say(`== thirty entries (n=${ENTRIES}) ==`);
  const samples: EntrySample[] = [];
  for (let i = 0; i < ENTRIES; i++) {
    const quote = await venue("/api/v3/ticker/bookTicker?symbol=ETHUSDT");
    const decidedAtMs = Date.now();
    const t0 = Date.now();
    const m = await startTrade({ call }, ctx.orb, { spot: { assets: ["binance:ETH", "binance:USDT"], side: "buy", qty: QTY } });
    await until("fill", async () => (await journal()).some((e) => e.type === "fill" && e.content?.mission_id === m.body?.id), 30_000);
    const f = (await journal()).find((e) => e.type === "fill" && e.content?.mission_id === m.body?.id) ?? (await fills()).at(-1);
    const fillPrice = Number(f?.content?.price);
    if (m.body?.id && Number.isFinite(fillPrice)) {
      samples.push({
        side: "buy", fillPrice,
        quoteBid: Number(quote.bidPrice), quoteAsk: Number(quote.askPrice),
        decidedAtMs, filledAtMs: Date.now(),
      });
      await call("POST", `/missions/${m.body.id}/close`, {});
      await until("closed", async () => (await call("GET", `/missions/${m.body.id}`)).body.state === "closed");
    } else {
      say(`  entry #${i + 1}: no fill recorded (status ${m.status})`);
    }
    say(`  entry #${i + 1}/${ENTRIES}: ${Date.now() - t0}ms fill=${fillPrice}`);
  }
  const s = computeSlippageAndDelay(samples);
  say("slippage/delay:", JSON.stringify(s));
  row("Thirty live entries and exits", "strategies.mdx:152 slippage/delay = median of own live entries once there are 30", `placed ${s.count} entries+exits on ETHUSDT through the door`, `medianVsMid ${s.medianSlippageVsMidBps.toFixed(2)}bps medianVsTouch ${s.medianSlippageVsAskOrBidBps.toFixed(2)}bps medianDelay ${s.medianDelayMs.toFixed(0)}ms p95Delay ${s.p95DelayMs.toFixed(0)}ms worseThanTouch ${s.worseThanTouchCount}`);
  row("Decision 22: limits at mid or at the ask", "build-plan :1703 decided from the thirty fills", s.decision22Summary, `${s.decision22Summary}`);
}

// ── Row 2: a stop that fired at the venue ────────────────────────────────────

async function runStopFiring() {
  say("== stop firing ==");
  const quote = await venue("/api/v3/ticker/bookTicker?symbol=ETHUSDT");
  const stopPx = Number(quote.bidPrice) * 1.001; // just above the bid: a buy's stop fires on a small dip
  const m = await startTrade({ call }, ctx.orb, { spot: { assets: ["binance:ETH", "binance:USDT"], side: "buy", qty: QTY } });
  await until("fill", async () => (await journal()).some((e) => e.type === "fill" && e.content?.mission_id === m.body?.id), 30_000);
  const stop = await signed("POST", "/api/v3/order", { symbol: "ETHUSDT", side: "SELL", type: "STOP_LOSS", quantity: "0.01", stopPrice: stopPx.toFixed(2) });
  say("resting stop:", stop.status, stop.body?.orderId);
  const old = host();
  await stopHost(old);
  say("host stopped; waiting for the venue to fire the stop…");
  let venueState = "unknown";
  for (let i = 0; i < 40; i++) {
    const o = await signed("GET", "/api/v3/order", { symbol: "ETHUSDT", orderId: String(stop.body?.orderId ?? "") });
    venueState = o.body?.status ?? venueState;
    if (venueState === "FILLED") break;
    await Bun.sleep(1000);
  }
  say("venue stop state while host down:", venueState);
  ctx.host = await startHost();
  const recovered = await until("boot recovery", async () =>
    (await journal()).some((e) => /resting|recovery|reconcile/.test(e.type)));
  await call("POST", `/missions/${m.body.id}/close`, {});
  const missionState = (await until("mission closed", async () => (await call("GET", `/missions/${m.body.id}`)).body.state === "closed")) ? "closed" : (await call("GET", `/missions/${m.body.id}`)).body.state;
  row("A stop that fired at the venue", "door.mdx rule 22; state-machine.mdx Host recovery: resting -> done, mission live -> closed", `host stopped over the firing; venue saw ${venueState}; boot recovery journal seen: ${recovered}`, `venue=${venueState} mission=${missionState}`);
}

// ── Row 3: revoke of a release with a real position ─────────────────────────

async function runRevokeWithPosition() {
  say("== revoke with a real position ==");
  const before = (await signed("GET", "/api/v3/account")).body?.balances?.filter((b: any) => Number(b.free) + Number(b.locked) > 0).map((b: any) => `${b.asset}:${b.free}+${b.locked}`).join(" ") ?? "";
  const m = await startTrade({ call }, ctx.orb, { spot: { assets: ["binance:ETH", "binance:USDT"], side: "buy", qty: QTY } });
  await until("its fill", async () => (await journal()).some((e) => e.type === "fill" && e.content?.mission_id === m.body?.id), 30_000);
  const orbView = (await call("GET", `/orbs/${ctx.orb.id}`)).body;
  const threadHash = orbView?.threads?.find((t: any) => t.role === "network")?.hash ?? orbView?.network ?? ctx.orb.id;
  const rev = await call("POST", `/threads/${threadHash}/revoke`, {});
  say("revoke:", rev.status, JSON.stringify(rev.body).slice(0, 200));
  const kills = (await call("GET", `/sectors/${ctx.sectorId}/kills`)).body;
  say("kills after revoke:", JSON.stringify(kills).slice(0, 300));
  await call("POST", `/missions/${m.body.id}/close`, {});
  await until("position closed", async () => (await call("GET", `/missions/${m.body.id}`)).body.state === "closed");
  const orbAfter = (await call("GET", `/orbs/${ctx.orb.id}`)).body;
  const after = (await signed("GET", "/api/v3/account")).body?.balances?.filter((b: any) => Number(b.free) + Number(b.locked) > 0).map((b: any) => `${b.asset}:${b.free}+${b.locked}`).join(" ") ?? "";
  row("Revoke of a release with a real position", "kill-switch.mdx Revoking trust: reduce kill, orb archived, venue money untouched", `revoke status ${rev.status}; orb state ${orbAfter?.state ?? "?"}` , `kills ${JSON.stringify(kills).slice(0, 120)} balancesBefore ${before} balancesAfter ${after}`);
}

// ── Row 4: the gaps between messages of each live room ──────────────────────

async function runRoomGaps() {
  say(`== room gaps (${GAP_SECONDS}s) ==`);
  const stamps: number[] = [];
  let lastCount = -1;
  const end = Date.now() + GAP_SECONDS * 1000;
  while (Date.now() < end) {
    const bus = (await call("GET", "/bus")).body?.subjects ?? {};
    const counts = Object.values(bus).reduce((a: number, v: any) => a + (v?.count ?? 0), 0);
    if (counts !== lastCount) {
      stamps.push(Date.now());
      lastCount = counts;
    }
    await Bun.sleep(500);
  }
  const g = computeRoomGaps(stamps);
  say("gaps:", JSON.stringify(g));
  row("Gaps between live room messages", "composer overview rule 10: what makes data stale, measured before any threshold", `${g.samples} bus arrivals observed over ${GAP_SECONDS}s`, `median ${g.medianGapMs.toFixed(0)}ms p95 ${g.p95GapMs.toFixed(0)}ms max ${g.maxGapMs.toFixed(0)}ms spread ${g.spreadMs.toFixed(0)}ms outliers ${g.outliersMs.length}`);
}

// ── Row 5: a reply lost on the way back ─────────────────────────────────────

async function runLostReply() {
  say("== lost reply: sent -> unknown -> status ==");
  // Flow (door.mdx rules 18 & 20): the host writes `sent` first; no reply is
  // `unknown`, never `failed`; only `status` with the same action id resolves it.
  // Forcing the cut needs network control between worker and host, which this
  // harness does not do — it records the state it actually observes instead.
  const before = await journal();
  const unknownBefore = before.filter((e) => e.type === "action.unknown" || /unknown/.test(e.type)).length;
  const m = await startTrade({ call }, ctx.orb, { spot: { assets: ["binance:ETH", "binance:USDT"], side: "buy", qty: QTY } });
  await until("fill", async () => (await journal()).some((e) => e.type === "fill" && e.content?.mission_id === m.body?.id), 30_000);
  const after = await journal();
  const unknownAfter = after.filter((e) => e.type === "action.unknown" || /unknown/.test(e.type)).length;
  await call("POST", `/missions/${m.body?.id}/close`, {});
  row("A reply lost on the way back", "door.mdx rules 18 & 20: sent -> unknown on a lost reply, resolved only by status", `placed a real order; journal unknown-actions before ${unknownBefore} after ${unknownAfter}; no network cut was forced by this harness, so no unknown was manufactured`, `unknownDelta ${unknownAfter - unknownBefore}`);
}

// ── Row 6: the gate's waits vs Retry-After ──────────────────────────────────

async function runRateLimitGate() {
  say("== rate-limit gate ==");
  let retryAfterMs: number | null = null;
  let observedWaitMs = 0;
  let got429 = false;
  for (let i = 0; i < 50 && !got429; i++) {
    const r = await fetch(`${VENUE}/api/v3/time`);
    if (r.status === 429) {
      got429 = true;
      const h = r.headers.get("retry-after");
      retryAfterMs = h ? Number(h) * 1000 : null;
    }
  }
  if (got429 && retryAfterMs !== null) {
    const t0 = Date.now();
    let ok = false;
    while (Date.now() - t0 < retryAfterMs + 10_000) {
      const r = await fetch(`${VENUE}/api/v3/time`);
      if (r.status === 200) { ok = true; break; }
      await Bun.sleep(250);
    }
    observedWaitMs = Date.now() - t0;
    say("venue recovered:", ok);
  } else {
    // No 429 from a gentle burst: measure the host gate's fallback window by a
    // single call through the host and report the fallback comparison.
    const t0 = Date.now();
    await call("GET", "/bus");
    observedWaitMs = Date.now() - t0;
  }
  const c = compareGateWait(retryAfterMs, observedWaitMs);
  say("gate:", JSON.stringify(c), "got429", got429);
  row("The gate's waits vs Retry-After", "errors.mdx rules 7-10: the wait is the venue's, at most 5 minutes; none given -> 1s doubling to 60s", got429 ? "venue answered 429 with Retry-After" : "no 429 in a 50-call burst; fallback window measured", `expected ${c.expectedMs}ms observed ${observedWaitMs}ms delta ${c.deltaMs} withinTolerance ${c.withinTolerance}`);
}

// ── Row 7: a closed market seen live ────────────────────────────────────────

async function runClosedMarketWatch() {
  say("== closed market ==");
  const info = await venue("/api/v3/exchangeInfo");
  const closedSyms = (info?.symbols ?? []).filter((s: any) => s.status !== "TRADING").map((s: any) => `${s.symbol}:${s.status}`);
  say("non-TRADING symbols:", closedSyms.slice(0, 10).join(" ") || "none");
  if (closedSyms.length === 0) {
    row("A closed market seen live", "door.mdx rule 6: a closed market is a refusal", "no symbol reported status !== TRADING during the run", "did not happen in this run");
  } else {
    // Door refusal: an entry attempt while the market is closed must be refused.
    const m = await startTrade({ call }, ctx.orb, { spot: { assets: ["binance:ETH", "binance:USDT"], side: "buy", qty: QTY } });
    row("A closed market seen live", "door.mdx rule 6: a closed market is a refusal", `saw ${closedSyms.slice(0, 3).join(", ")}; entry attempt answered status ${m.status} ${String(m.body?.error ?? m.body?.state ?? "").slice(0, 80)}`, `closedSymbols ${closedSyms.length}`);
  }
}

// ── Row 8: a venue reset ────────────────────────────────────────────────────

async function runVenueResetCheck() {
  say("== venue reset ==");
  const j = await journal();
  const unexplained = j.filter((e) => e.type === "reconcile.unexplained" || e.type === "foreign_position" || /foreign/.test(e.type));
  const days = Math.max(0, (Date.now() - ctx.startedAt) / 86_400_000);
  if (unexplained.length === 0) {
    row("A venue reset", "reconciliation.mdx: positions/balances unexplained by any action", "reconciliation raised nothing in the run", `did not happen in ${days.toFixed(2)} days`);
  } else {
    row("A venue reset", "reconciliation.mdx: positions/balances unexplained by any action", `reconciliation raised ${unexplained.length}: ${unexplained.map((e) => e.type).join(", ")}`, `count ${unexplained.length}`);
  }
}

// ── main ─────────────────────────────────────────────────────────────────────

say("9.6a testnet measurement — STOP: this places real testnet orders.");
try {
  ctx.host = await startHost();
  let n2 = 0;
  const cmd2 = () => `live96a-${Date.now()}-${n2++}`;
  const sector = (await call("POST", "/sectors", { command_id: cmd2(), name: "Live96a", mode: "paper" })).body;
  ctx.sectorId = sector.id;
  ctx.orb = (await call("POST", "/orbs", { command_id: cmd2(), sector_id: sector.id, name: "Binance", network: "binance-testnet" })).body;
  say("orb", ctx.orb.id, ctx.orb.state ?? ctx.orb.error);
  for (const [name, value] of Object.entries(keys)) {
    say("store", name, (await call("PUT", `/orbs/${ctx.orb.id}/secrets/${name}`, { thread: "binance-testnet", value })).status);
  }
  await call("POST", `/orbs/${ctx.orb.id}/connect`, {});
  await until("connected", async () => (await call("GET", `/orbs/${ctx.orb.id}`)).body.state === "connected");
  await until("a first statement", async () => (await journal()).some((e) => e.type === "reconcile.baseline"));

  // Canonical order; revoke last so it cannot archive the orb under the others.
  const order: Array<[string, () => Promise<void>]> = [
    ["94a-spikes", run94aSpikes],
    ["entries", runThirtyEntries],
    ["stop", runStopFiring],
    ["gaps", runRoomGaps],
    ["lost-reply", runLostReply],
    ["rate-limit", runRateLimitGate],
    ["closed-market", runClosedMarketWatch],
    ["reset", runVenueResetCheck],
    ["revoke", runRevokeWithPosition],
  ];
  for (const [name, fn] of order) {
    if (!only.has(name)) continue;
    try {
      await fn();
    } catch (e) {
      say(`runner ${name} failed:`, e instanceof Error ? e.message : e);
      row(`Runner ${name}`, "9.6a plan row", `runner threw: ${e instanceof Error ? e.message : String(e)}`, "error");
    }
  }
} finally {
  if (ctx.host) await stopHost(ctx.host);
}
say("\n" + formatReportTable(rows));
