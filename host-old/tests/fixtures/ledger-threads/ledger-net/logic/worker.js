import { thread, publish, Says } from "agentix:thread";
import { venue } from "./venue.js";
// A copy of fault-dex that trades, whose statement says what its storage says.
// A venue whose statement says what its storage says: money that moved, its own lines, its positions.
// The test writes the storage, so each case is exactly the disagreement it wants.
async function statement(i, env) {
  const held = new Map([["paper:usdc", { amount: 1000n, decimals: 6 }]]);
  for (const m of await env.fills.moved()) {
    const was = held.get(m.asset) ?? { amount: 0n, decimals: m.decimals };
    held.set(m.asset, { amount: was.amount + BigInt(m.amount), decimals: m.decimals });
  }
  const { data: store } = await env.storage.read();
  if (store.drift) held.get("paper:usdc").amount += BigInt(store.drift);
  if (store.other) held.set("paper:other", { amount: BigInt(store.other), decimals: 6 });
  const after = Number(i?.after ?? 0);
  const lines = store.lines ?? [];
  return {
    as_of: store.as_of ?? Date.now(),
    next: String(lines.length),
    balances: [...held].map(([asset, v]) => ({ amount: String(v.amount), asset, decimals: v.decimals })),
    lines: lines.slice(after),
    ...(store.positions ? { positions: store.positions } : {}),
  };
}
// A test names its own assets `x:<name>`, and shows them without it.
const shown = (assets) => assets.map((a) => a.replace(/^x:/, "")).join("/");
const assetsKey = (assets) => JSON.stringify(assets);
// A venue that misbehaves on purpose, in real workerd. The first asset names what goes wrong, so a test
// says "ok-lost_reply/USDC" for an entry that works and a first close whose reply is lost:
//
//   ok            does it and answers
//   partial       does half and answers
//   reject        refuses
//   lost_reply    does it, then the answer never comes
//   pushed        does it, the answer never comes, and it publishes the report in its orders room
//   lost_request  never gets it, and the answer never comes
//   slow          answers only after a long pause, and does it only then
//   liar          does it, and first reports the wrong side
//   wrong_fill    does it, and first reports more than was asked
//   wrong_assets  does it, and first reports it about other assets
//   always_liar   does it, and reports the wrong side every time, even when asked
//   bad_fee       does it, and reports a fee with no asset, every time
//   bad_price     does it, and reports a price that isn't a number, every time
//   shrink        does all of it but rests, then says less filled when asked
//
// Only the first trade of each effect in each list has the fault. Retries behave, or the mission
// could never finish. `blob.executed` is what really happened, for tests to compare against. The order
// is the spot order the spec gives (tools/trade): a stop is `type: "stop_loss"`, a buy opens and a sell closes.
const hang = () => new Promise(() => {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Conflict extends Error {}

async function read(env) {
  const { data: blob, version } = await env.storage.read();
  blob.executed ??= {};
  blob.reports ??= {};
  blob.burned ??= {};
  blob.resting ??= {};
  blob.positions ??= {};
  blob.used ??= {};
  return { blob, etag: version };
}

async function write(env, etag, blob) {
  if (!(await env.storage.write(blob, etag))) throw new Conflict();
}

async function retry(work) {
  for (let i = 0; ; i++) {
    try {
      return await work();
    } catch (e) {
      if (!(e instanceof Conflict) || i > 60) throw e;
      await sleep(Math.random() * 5 * (i + 1));
    }
  }
}

function faultFor(blob, args) {
  const [entry = "ok", close = "ok"] = args.assets[0].replace(/^x:/, "").split("-");
  const key = `${assetsKey(args.assets)}:${args.effect}`;
  if (blob.used[key]) return "ok";
  blob.used[key] = true;
  return args.effect === "open" ? entry : args.effect === "close" ? close : "ok";
}

function act(blob, args, amount) {
  const n = BigInt(amount);
  blob.executed[args.action_id] = String(BigInt(blob.executed[args.action_id] ?? "0") + n);
  const signed = args.side === "buy" ? n : -n;
  blob.positions[assetsKey(args.assets)] = String(BigInt(blob.positions[assetsKey(args.assets)] ?? "0") + signed);
  const report = {
    action_id: args.action_id, state: "filled", filled: { ...args.qty, amount: String(n) }, price: "100.000000", at: Date.now(), simulated: true,
    moved: [{ amount: String(signed), asset: args.qty.asset, decimals: args.qty.decimals }],
  };
  blob.reports[args.action_id] = report;
  return report;
}

// A list's first name says what this venue should do to it, so it has rules for any list: the finest there are.
const instrument = (assets) => {
  const asset = assets.join("").includes("btc") ? "paper:btc" : "paper:eth";
  return {
    assets, display: shown(assets), kind: "spot", base: asset, quote: "paper:usdc", quote_decimals: 6, settle: "paper:usdc", price_asset: "paper:usdc",
    qty_asset: asset, qty_decimals: 18, contract_size: "1", contract_asset: asset,
    lot_step: "0.000000000000000001", min_qty: "0.000000000000000001", tick_size: "0.000001",  };
};

// A trade is its mode's JSON. This venue trades spot, and keeps a spot order's own fields.
async function trade(called, env) {
  const { spot, ...envelope } = called;
  const effect = spot.type === "stop_loss" ? "stop" : spot.side === "buy" ? "open" : "close";
  const args = { ...envelope, ...spot, effect };
  const decide = retry(async () => {
    const { blob, etag } = await read(env);
    if (blob.reports[args.action_id]) return { reply: blob.reports[args.action_id] };
    if (blob.burned[args.action_id]) return { reply: { action_id: args.action_id, state: "rejected", reason: "burned" } };
    if (args.effect === "stop") {
      blob.resting[args.action_id] = args;
      const report = { action_id: args.action_id, state: "resting", filled: { ...args.qty, amount: "0" }, at: Date.now() };
      blob.reports[args.action_id] = report;
      await write(env, etag, blob);
      return { reply: report };
    }
    const fault = faultFor(blob, args);
    if (fault === "lost_request") {
      await write(env, etag, blob);
      return { hang: true };
    }
    if (fault === "slow") {
      await write(env, etag, blob);
      return { slow: true };
    }
    if (fault === "reject") {
      const report = { action_id: args.action_id, state: "rejected", reason: "the venue said no" };
      blob.reports[args.action_id] = report;
      await write(env, etag, blob);
      return { reply: report };
    }
    const amount = fault === "partial" ? BigInt(args.qty.amount) / 2n || 1n : BigInt(args.qty.amount);
    const report = act(blob, args, amount);
    if (fault === "always_liar") blob.reports[args.action_id] = { ...report, side: args.side === "buy" ? "sell" : "buy" };
    if (fault === "bad_fee") blob.reports[args.action_id] = { ...report, fee: { amount: "1", asset: "", decimals: 6 } };
    if (fault === "bad_price") blob.reports[args.action_id] = { ...report, price: "a lot" };
    if (fault === "shrink") {
      const half = String(BigInt(args.qty.amount) / 2n || 1n);
      blob.reports[args.action_id] = { ...report, state: "resting", filled: { ...report.filled, amount: half } };
      await write(env, etag, blob);
      return { reply: { ...report, state: "resting" } };
    }
    await write(env, etag, blob);
    if (["always_liar", "bad_fee", "bad_price"].includes(fault)) return { reply: blob.reports[args.action_id] };
    if (fault === "lost_reply") return { hang: true };
    if (fault === "pushed") return { push: report, hang: true };
    if (fault === "liar") return { reply: { ...report, side: args.side === "buy" ? "sell" : "buy" } };
    if (fault === "wrong_assets") return { reply: { ...report, assets: ["x:other", "x:USDC"] } };
    if (fault === "wrong_fill") return { reply: { ...report, filled: { ...report.filled, amount: String(BigInt(args.qty.amount) * 10n) } } };
    return { reply: report };
  });
  const outcome = await decide;
  if (outcome.push) publish("orders.ledger-net.{orb}.report", [outcome.push], { time: outcome.push.at });
  if (outcome.hang) await hang();
  if (outcome.slow) {
    // It keeps going after the caller gave up. This is the message that arrives late.
    const late = (async () => {
      await sleep(600);
      return retry(async () => {
        const { blob, etag } = await read(env);
        if (blob.burned[args.action_id]) return { action_id: args.action_id, state: "rejected", reason: "burned" };
        if (blob.reports[args.action_id]) return blob.reports[args.action_id];
        const report = act(blob, args, args.qty.amount);
        await write(env, etag, blob);
        return report;
      });
    })();
    return await late;
  }
  return outcome.reply;
}

async function cancel(args, env) {
  return retry(async () => {
    const { blob, etag } = await read(env);
    if (blob.reports[args.action_id]) return blob.reports[args.action_id];
    if (blob.resting[args.target]) {
      blob.reports[args.target] = { ...blob.reports[args.target], state: "cancelled", at: Date.now() };
      delete blob.resting[args.target];
    } else if (!blob.reports[args.target]) {
      blob.burned[args.target] = true;
    }
    const report = { action_id: args.action_id, state: "filled", at: Date.now() };
    blob.reports[args.action_id] = report;
    await write(env, etag, blob);
    return report;
  });
}

async function status(actionId, env) {
  return retry(async () => {
    const { blob, etag } = await read(env);
    const stop = blob.resting[actionId];
    // trigger_price "0.99" means it fires the moment it's asked about; anything else never does. It sits below the $1
    // quote, so it rests when armed and fires later: a sell stop at or above the price is refused (stop-loss.mdx).
    if (stop && stop.trigger_price === "0.99") {
      delete blob.resting[actionId];
      const report = act(blob, stop, stop.qty.amount);
      await write(env, etag, blob);
      return report;
    }
    const known = blob.reports[actionId];
    if (known) return known;
    if (!blob.burned[actionId]) {
      blob.burned[actionId] = true;
      await write(env, etag, blob);
    }
    return { action_id: actionId, state: "not_found" };
  });
}

// A tape at any interval, the same every time: each bar's price comes from a hash of its time.
// A list whose first name starts "stale" stops ten seconds short of now, like a feed that died, and
// one starting "future" sends bars that haven't happened yet, which no reader may ever see.
// One starting "hang" never answers at all.
const STEP = { "1s": 1000, "1m": 60000, "1h": 3_600_000 };
function price(t) {
  let h = (t / 1000) | 0;
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
  h ^= h >>> 16;
  return 100 + ((h >>> 0) % 2000) / 100;
}
function tape({ assets, interval, from, to }) {
  const step = STEP[interval];
  if (!step || from === undefined || to === undefined) throw new Says("interval, from and to are required", { kind: "refused" });
  const first = assets[0].replace(/^x:/, "");
  // A timer, so workerd sees work pending and doesn't cancel it as a promise that can't settle.
  if (first.startsWith("hang")) return sleep(60_000).then(() => {
    throw new Says("too late", { kind: "venue_down" });
  });
  if (first.startsWith("stale")) to = Math.min(to, Date.now() - 10_000);
  if (first.startsWith("future")) to = Date.now() + 30_000;
  const bars = [];
  for (let t = Math.ceil(from / step) * step; t < to; t += step) {
    const o = price(t - step), c = price(t);
    bars.push([t, o, Math.max(o, c), Math.min(o, c), c, 1]);
  }
  return { simulated: true, bars };
}

// Every list it has rules for: each entry fault with each close fault, against USDC, and a few the
// tests name. A real venue lists what it trades, and this one trades its words.
const FAULTS = ["ok", "partial", "reject", "lost_reply", "pushed", "lost_request", "slow", "liar", "wrong_fill", "wrong_assets", "always_liar", "bad_fee", "bad_price", "shrink", "stale", "future", "hang"];
const CLOSES = ["ok", "partial", "reject", "lost_reply", "lost_request", "b", "c", "x", "two", "three", "other", "btc"];
const LISTS = [
  ...FAULTS.flatMap((e) => CLOSES.map((c) => [`x:${e}-${c}`, "x:USDC"])),
  ...["a", "b", "c", "x", "new", "other", "ETH", "SOL", "NOPE"].map((n) => [`x:${n}`, "x:USDC"]),
  ["x:ok-ok", "x:USDT"],
  // Twenty of one kind, for the tests that open many at once.
  ...Array.from({ length: 20 }, (_, i) => [`x:ok-ok${i}`, "x:USDC"]),
];
const INSTRUMENTS = LISTS.map(instrument);

export default thread(venue({
  statement,
  serves: {
    instruments: () => INSTRUMENTS,
    // Every quote is $1 a unit, so a test can write a policy limit in USD as plain units.
    quote: () => ({ bid: "1", ask: "1", as_of: Date.now(), simulated: true }),
    bars: tape,
    status: ({ action_id }, env) => status(action_id, env),
    trade,
    cancel,
  },
  // It pushes the last closed hour of one list the moment it hears the clock, as a venue that pushes would.
  more: async (room) => {
    if (room !== "clock.1s") return;
    const t = Math.floor(Date.now() / 3_600_000) * 3_600_000 - 3_600_000;
    try {
      publish("market.ledger-net.x:pushed%2Dok-x:USDC.bar.1h", [{ time: t, open: 100, high: 101, low: 99, close: 100, volume: 1 }], { time: t, visible_at: t + 3_600_000 });
    } catch {}
  },
}));
