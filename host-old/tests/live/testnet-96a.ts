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
  computeRoomGaps,
  computeSlippageAndDelay,
  formatReportTable,
  median,
  type EntrySample,
  type ReportRow,
} from "./metrics";
import { cancelFor, cancelStopGap, closedMarket, gateShuts, roomArrivals, sellStop, spikeOrders, stopBelowBid, type VenueRequest } from "./requests";

// ── keys ──────────────────────────────────────────────────────────────────────

const USAGE = `usage:
  bun host-old/tests/live/testnet-96a.ts <keys.json>
  bun host-old/tests/live/testnet-96a.ts   (reads BINANCE_TESTNET_API_KEY + BINANCE_TESTNET_API_SECRET)

  <keys.json> is a JSON file: { "api_key": "...", "api_secret": "..." }
  Create the key at Binance Spot testnet (testnet.binance.vision) — the money there is fake.
  Options: --only=entries,stop,revoke,gaps,lost-reply,rate-limit,closed-market,reset,94a-spikes
           --entries=30  --gap-seconds=60  --stop-wait-seconds=600`;

const args = process.argv.slice(2);
const keysPath = args.find((a) => !a.startsWith("--"));
const opt = (name: string): string | undefined => args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const only = new Set((opt("only") ?? "entries,stop,revoke,gaps,lost-reply,rate-limit,closed-market,reset,94a-spikes").split(","));
const ENTRIES = Number(opt("entries") ?? 30);
const GAP_SECONDS = Number(opt("gap-seconds") ?? 60);
const STOP_WAIT_SECONDS = Number(opt("stop-wait-seconds") ?? 600);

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
const send = (r: VenueRequest) => signed(r.method, r.path, r.params);
const tickSize = async (symbol: string): Promise<string> => {
  const s = (await venue(`/api/v3/exchangeInfo?symbol=${symbol}`))?.symbols?.[0];
  return s?.filters?.find((f: any) => f.filterType === "PRICE_FILTER")?.tickSize ?? "0.01";
};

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
  logs: string[];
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
  const logs: string[] = [];
  void (async () => {
    for await (const c of proc.stdout as ReadableStream<Uint8Array>) {
      tail += new TextDecoder().decode(c);
      const lines = tail.split("\n");
      tail = lines.pop()!;
      for (const l of lines) {
        logs.push(l);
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
  return { proc, port, call, until, logs, journal: async () => (Array.isArray(await journal()) ? await journal() : []) };
}

async function stopHost(h: HostHandle) {
  h.proc.kill("SIGTERM");
  await h.proc.exited;
  ctx.logs.push(...h.logs);
}

const ctx: {
  host: HostHandle | null;
  sectorId: number;
  orb: any;
  startedAt: number;
  logs: string[];
} = { host: null, sectorId: 0, orb: null, startedAt: Date.now(), logs: [] };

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
  // The thread's own requests (requests.ts spikeOrders), at the prices `agx test --orders` uses.
  const book = await venue("/api/v3/ticker/bookTicker?symbol=ETHUSDT");
  const tick = await tickSize("ETHUSDT");
  const qty = { amount: "1000000", asset: "binance:ETH", decimals: 8 }; // 0.01 ETH
  const statuses: string[] = [];
  for (const [name, req] of spikeOrders("ETHUSDT", Number(book.askPrice), tick, qty, (t) => `spk-${t}-${Date.now()}`)) {
    const r = await send(req);
    statuses.push(`${name}:${r.status}${r.status === 200 ? "" : `(${r.body?.code} ${String(r.body?.msg ?? "").slice(0, 60)})`}`);
    // The market buy stays: it is what the sells rest against. Everything that rests is cancelled.
    const cancel = name === "market" ? null : cancelFor("ETHUSDT", req, r.body);
    if (cancel) await send(cancel);
  }
  say("order types:", statuses.join(" "));
  // Spike 2: moving a stop is cancel-then-place; measure the window with no stop resting.
  const gaps: number[] = [];
  const bid = Number((await venue("/api/v3/ticker/bookTicker?symbol=ETHUSDT")).bidPrice);
  let resting = await send(sellStop("ETHUSDT", stopBelowBid(bid, tick, 2000), qty, `spk-s0-${Date.now()}`));
  for (let i = 0; i < 10 && resting.body?.orderId; i++) {
    const cancelSentAt = Date.now();
    await signed("DELETE", "/api/v3/order", { symbol: "ETHUSDT", orderId: String(resting.body.orderId) });
    const cancelAckAt = Date.now();
    resting = await send(sellStop("ETHUSDT", stopBelowBid(bid, tick, 2000 + (i + 1) * 10), qty, `spk-s${i + 1}-${Date.now()}`));
    const g = cancelStopGap({ cancelSentAt, cancelAckAt, stopAckAt: Date.now() });
    gaps.push(g.uncoveredMs);
    say(`  cancel->stop #${i + 1}: cancel ${g.cancelMs}ms, place ${g.placeMs}ms, uncovered ${g.uncoveredMs}ms (status ${resting.status})`);
  }
  if (resting.body?.orderId) await signed("DELETE", "/api/v3/order", { symbol: "ETHUSDT", orderId: String(resting.body.orderId) });
  // Sell back the market buy so the account doesn't drift between runs.
  await signed("POST", "/api/v3/order", { symbol: "ETHUSDT", side: "SELL", type: "MARKET", quantity: "0.01" });
  row("9.4a Spike 1: all 7 spot order types", "agx trade.spot.order_types (market/limit/stop*/take*/oco)", `placed each with the thread's orderRequest at agx test's prices, then cancelled; statuses ${statuses.join(", ")}`, `${statuses.filter((s) => /:200$/.test(s)).length}/7 accepted`);
  row("9.4a Spike 2: cancel-then-stop gap", "no spec number; measured for the report", `${gaps.length} moves of a resting sell stop: cancel sent -> new stop acked`, gaps.length ? `uncovered median ${median(gaps).toFixed(0)}ms max ${Math.max(...gaps)}ms` : "no stop rested");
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
  const m = await startTrade({ call }, ctx.orb, { spot: { assets: ["binance:ETH", "binance:USDT"], side: "buy", qty: QTY } });
  await until("fill", async () => (await journal()).some((e) => e.type === "fill" && e.content?.mission_id === m.body?.id), 30_000);
  // Armed through the door, so the host owns a `resting` action that boot recovery asks about.
  const bid = Number((await venue("/api/v3/ticker/bookTicker?symbol=ETHUSDT")).bidPrice);
  const trigger = stopBelowBid(bid, await tickSize("ETHUSDT"));
  const armed = await call("POST", `/missions/${m.body.id}/stop`, { trigger_price: trigger });
  say("arm stop:", armed.status, trigger);
  const mission = async () => (await call("GET", `/missions/${m.body.id}`)).body;
  const restingStop = async () => ((await mission())?.actions ?? []).find((a: any) => a.state === "resting");
  if (!(await until("the stop resting", async () => !!(await restingStop())))) {
    row("A stop that fired at the venue", "door.mdx rule 22; state-machine.mdx Host recovery", `arm answered ${armed.status}; the stop never rested`, "error");
    await call("POST", `/missions/${m.body.id}/close`, {});
    return;
  }
  const stop = await restingStop();
  await stopHost(host());
  say(`host stopped; waiting up to ${STOP_WAIT_SECONDS}s for the venue to fire stop ${stop.id} at ${trigger}…`);
  let venueState = "unknown";
  const end = Date.now() + STOP_WAIT_SECONDS * 1000;
  while (Date.now() < end) {
    venueState = (await signed("GET", "/api/v3/order", { symbol: "ETHUSDT", origClientOrderId: String(stop.id) })).body?.status ?? venueState;
    if (venueState === "FILLED") break;
    await Bun.sleep(2000);
  }
  say("venue stop state while host down:", venueState);
  ctx.host = await startHost();
  const stopState = async () => ((await mission())?.actions ?? []).find((a: any) => a.id === stop.id)?.state;
  if (venueState === "FILLED") {
    // No `/close` here: recovery alone must move the stop resting -> done and the mission live -> closed.
    const done = await until("boot recovery: stop done", async () => (await stopState()) === "done");
    const closed = await until("boot recovery: mission closed", async () => (await mission())?.state === "closed");
    row("A stop that fired at the venue", "door.mdx rule 22; state-machine.mdx Host recovery: resting -> done, mission live -> closed", `host down over the firing; venue saw FILLED; after restart the stop is ${await stopState()} and the mission ${(await mission())?.state}, with no close sent`, `stopDone ${done} missionClosed ${closed}`);
  } else {
    row("A stop that fired at the venue", "door.mdx rule 22; state-machine.mdx Host recovery", `the stop at ${trigger} did not fire in ${STOP_WAIT_SECONDS}s (venue ${venueState})`, `did not happen in ${STOP_WAIT_SECONDS}s`);
    await call("POST", `/missions/${m.body.id}/close`, {});
    await until("closed after a stop that never fired", async () => (await mission())?.state === "closed");
  }
}

// ── Row 3: revoke of a release with a real position ─────────────────────────

async function runRevokeWithPosition() {
  say("== revoke with a real position ==");
  const before = (await signed("GET", "/api/v3/account")).body?.balances?.filter((b: any) => Number(b.free) + Number(b.locked) > 0).map((b: any) => `${b.asset}:${b.free}+${b.locked}`).join(" ") ?? "";
  const m = await startTrade({ call }, ctx.orb, { spot: { assets: ["binance:ETH", "binance:USDT"], side: "buy", qty: QTY } });
  await until("its fill", async () => (await journal()).some((e) => e.type === "fill" && e.content?.mission_id === m.body?.id), 30_000);
  const orbView = (await call("GET", `/orbs/${ctx.orb.id}`)).body;
  const threadHash = orbView?.threads?.find((t: any) => t.role === "network")?.release_hash;
  if (!threadHash) throw new Error(`orb ${ctx.orb.id} shows no network release_hash`);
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
  // Per room, from `GET /bus` room_counts (requests.ts roomArrivals): one series per live room.
  const stamps = new Map<string, number[]>();
  const coalesced = new Map<string, number>();
  let prev: Record<string, number> = (await call("GET", "/bus")).body?.room_counts ?? {};
  const end = Date.now() + GAP_SECONDS * 1000;
  while (Date.now() < end) {
    await Bun.sleep(100);
    const next: Record<string, number> = (await call("GET", "/bus")).body?.room_counts ?? {};
    roomArrivals(prev, next, Date.now(), stamps, coalesced);
    prev = next;
  }
  if (stamps.size === 0) {
    row("Gaps between live room messages", "composer overview rule 10: what makes data stale, measured before any threshold", `no room published in ${GAP_SECONDS}s`, "no arrivals");
    return;
  }
  for (const [room, ts] of stamps) {
    const g = computeRoomGaps(ts);
    say(`  ${room}:`, JSON.stringify(g), "coalesced", coalesced.get(room) ?? 0);
    row(`Gaps between live room messages: ${room}`, "composer overview rule 10: what makes data stale, measured before any threshold", `${g.samples} arrivals over ${GAP_SECONDS}s, polled every 100ms; ${coalesced.get(room) ?? 0} more arrived inside one poll`, `median ${g.medianGapMs.toFixed(0)}ms p95 ${g.p95GapMs.toFixed(0)}ms max ${g.maxGapMs.toFixed(0)}ms spread ${g.spreadMs.toFixed(0)}ms outliers ${g.outliersMs.length}`);
  }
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
  // No burst of our own: the gate is the host's, so read what the host's gate did over the whole run
  // (its `gate-shut` log lines, gate.ts shutFor). The wait it chose is the venue's Retry-After, capped
  // at 5 minutes, or 1s doubling to 60s when none came (errors.mdx rules 7-10).
  const shuts = gateShuts([...ctx.logs, ...host().logs]);
  say("gate shuts:", JSON.stringify(shuts));
  if (shuts.length === 0) {
    row("The gate's waits vs Retry-After", "errors.mdx rules 7-10: the wait is the venue's, at most 5 minutes; none given -> 1s doubling to 60s", "the venue sent no 429 or 418 to the host's calls in this run", "no 429 observed");
  } else {
    const waits = shuts.map((x) => x.waitMs);
    row("The gate's waits vs Retry-After", "errors.mdx rules 7-10: the wait is the venue's, at most 5 minutes; none given -> 1s doubling to 60s", `the host's gate shut ${shuts.length} time(s) on ${[...new Set(shuts.map((x) => x.thread))].join(", ")}`, `waits ${waits.join(",")}ms; max ${Math.max(...waits)}ms (cap 300000)`);
  }
}

// ── Row 7: a closed market seen live ────────────────────────────────────────

async function runClosedMarketWatch() {
  say("== closed market ==");
  const info = await venue("/api/v3/exchangeInfo");
  const closed = closedMarket(info?.symbols ?? []);
  say("first non-TRADING symbol:", closed ? `${closed.symbol}:${closed.status}` : "none");
  if (!closed) {
    row("A closed market seen live", "door.mdx rule 6: a closed market is a refusal", "no symbol reported status !== TRADING during the run", "did not happen in this run");
    return;
  }
  // The entry is on the closed symbol's own pair; the door should refuse it.
  const m = await startTrade({ call }, ctx.orb, { spot: { assets: closed.assets, side: "buy", qty: { amount: "1000000", asset: closed.assets[0], decimals: 8 } } });
  const refused = m.status >= 400;
  if (!refused && m.body?.id) {
    // Never leave a position behind if it somehow went through.
    await call("POST", `/missions/${m.body.id}/close`, {});
    await until("closed after an unexpected entry", async () => (await call("GET", `/missions/${m.body.id}`)).body.state === "closed");
  }
  row("A closed market seen live", "door.mdx rule 6: a closed market is a refusal", `${closed.symbol} was ${closed.status}; an entry on [${closed.assets.join(", ")}] answered ${m.status} ${String(m.body?.error ?? m.body?.state ?? "").slice(0, 80)}`, refused ? "refused" : "NOT refused");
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
