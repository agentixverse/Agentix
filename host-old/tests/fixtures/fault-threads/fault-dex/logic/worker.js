// A venue that misbehaves on purpose, in real workerd. The pair names what goes wrong, so a test
// says "ok-lost_reply/USDC" for an entry that works and a first close whose reply is lost:
//
//   ok            does it and answers
//   partial       does half and answers
//   reject        refuses
//   lost_reply    does it, then the answer never comes
//   pushed        does it, the answer never comes, and it publishes the report on the bus
//   lost_request  never gets it, and the answer never comes
//   slow          answers only after a long pause, and does it only then
//   liar          does it, and first reports the wrong side
//   wrong_fill    does it, and first reports more than was asked
//   always_liar   does it, and reports the wrong side every time, even when asked
//   bad_fee       does it, and reports a fee with no asset, every time
//   bad_price     does it, and reports a price that isn't a number, every time
//   shrink        does all of it but rests, then says less filled when asked
//
// Only the first trade of each effect in each pair has the fault. Retries behave, or the mission
// could never finish. `blob.executed` is what really happened, for tests to compare against.
const rpc = (id, body) => Response.json({ jsonrpc: "2.0", id, ...body });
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
  const [entry = "ok", close = "ok"] = args.pair.split("/")[0].split("-");
  const key = `${args.pair}:${args.effect}`;
  if (blob.used[key]) return "ok";
  blob.used[key] = true;
  return args.effect === "open" ? entry : args.effect === "close" ? close : "ok";
}

function act(blob, args, amount) {
  const n = BigInt(amount);
  blob.executed[args.action_id] = String(BigInt(blob.executed[args.action_id] ?? "0") + n);
  const signed = args.side === "buy" ? n : -n;
  blob.positions[args.pair] = String(BigInt(blob.positions[args.pair] ?? "0") + signed);
  const report = {
    action_id: args.action_id, state: "filled", filled: { ...args.qty, amount: String(n) }, price: "100.000000", at: Date.now(), simulated: true,
    moved: [{ amount: String(signed), asset: args.qty.asset, decimals: args.qty.decimals }],
  };
  blob.reports[args.action_id] = report;
  return report;
}

// A pair's name says what this venue should do to it, so it has rules for any pair: the finest there are.
const instrument = (pair) => {
  const asset = pair.includes("btc") ? "paper:btc" : "paper:eth";
  return {
    pair, kind: "spot", base: asset, quote: "paper:usdc", settle: "paper:usdc", price_asset: "paper:usdc",
    qty_asset: asset, contract_size: "1", contract_asset: asset,
    lot_step: "0.000000000000000001", min_qty: "0.000000000000000001", tick_size: "0.000001", shortable: true,
  };
};

async function trade(id, args, env, ctx) {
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
    if (fault === "pushed") {
      await env.bus.publish(`orders.${env.SCOPE.orb_id}.report`, "order.report", report);
      return { hang: true };
    }
    if (fault === "liar") return { reply: { ...report, side: args.side === "buy" ? "sell" : "buy" } };
    if (fault === "wrong_fill") return { reply: { ...report, filled: { ...report.filled, amount: String(BigInt(args.qty.amount) * 10n) } } };
    return { reply: report };
  });
  const outcome = await decide;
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
    ctx.waitUntil(late);
    return rpc(id, { result: await late });
  }
  return rpc(id, { result: outcome.reply });
}

async function cancel(id, args, env) {
  return retry(async () => {
    const { blob, etag } = await read(env);
    if (blob.reports[args.action_id]) return rpc(id, { result: blob.reports[args.action_id] });
    if (blob.resting[args.target]) {
      blob.reports[args.target] = { ...blob.reports[args.target], state: "cancelled", at: Date.now() };
      delete blob.resting[args.target];
    } else if (!blob.reports[args.target]) {
      blob.burned[args.target] = true;
    }
    const report = { action_id: args.action_id, state: "filled", at: Date.now() };
    blob.reports[args.action_id] = report;
    await write(env, etag, blob);
    return rpc(id, { result: report });
  });
}

async function status(id, actionId, env) {
  return retry(async () => {
    const { blob, etag } = await read(env);
    const stop = blob.resting[actionId];
    // trigger_price "1" means it fires the moment it's asked about; anything else never does.
    if (stop && stop.trigger_price === "1") {
      delete blob.resting[actionId];
      const report = act(blob, stop, stop.qty.amount);
      await write(env, etag, blob);
      return rpc(id, { result: report });
    }
    const known = blob.reports[actionId];
    if (known) return rpc(id, { result: known });
    if (!blob.burned[actionId]) {
      blob.burned[actionId] = true;
      await write(env, etag, blob);
    }
    return rpc(id, { result: { action_id: actionId, state: "not_found" } });
  });
}

// A tape at any interval, the same every time: each bar's price comes from a hash of its time.
// A pair whose name starts "stale" stops ten seconds short of now, like a feed that died, and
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
function tape(id, uri) {
  const m = /^market:\/\/([^/]+)\/([^/]+)\/ohlc\?(.*)$/.exec(uri);
  if (!m) return rpc(id, { error: { message: "bad uri" } });
  const q = new URLSearchParams(m[3]);
  const step = STEP[q.get("interval")];
  const from = Number(q.get("from"));
  let to = Number(q.get("to"));
  if (!step || !q.get("from") || !q.get("to")) return rpc(id, { error: { message: "interval, from and to are required" } });
  // A timer, so workerd sees work pending and doesn't cancel it as a promise that can't settle.
  if (decodeURIComponent(m[1]).startsWith("hang")) return sleep(60_000).then(() => rpc(id, { error: { message: "too late" } }));
  if (decodeURIComponent(m[1]).startsWith("stale")) to = Math.min(to, Date.now() - 10_000);
  if (decodeURIComponent(m[1]).startsWith("future")) to = Date.now() + 30_000;
  const bars = [];
  for (let t = Math.ceil(from / step) * step; t < to; t += step) {
    const o = price(t - step), c = price(t);
    bars.push([t, o, Math.max(o, c), Math.min(o, c), c, 1]);
  }
  return rpc(id, { result: { simulated: true, provenance: "test tape", bars } });
}

export default {
  async fetch(request, env, ctx) {
    // Hearing the host's clock, it pushes the last closed hour of one pair, as a venue that pushes would.
    if (new URL(request.url).pathname === "/bus") {
      const t = Math.floor(Date.now() / 3_600_000) * 3_600_000 - 3_600_000;
      await env.bus.publish("market.fault-dex.pushed-ok-USDC.bar.1h", "market.bar.closed", [t, 100, 101, 99, 100, 1]);
      return new Response(null, { status: 204 });
    }
    const { id, method, params } = await request.json();
    if (method === "ping") return rpc(id, { result: {} });
    if (method === "resources/read" && String(params?.uri).startsWith("instruments://")) return rpc(id, { result: instrument(decodeURIComponent(params.uri.slice("instruments://".length))) });
    if (method === "resources/read" && String(params?.uri).startsWith("market://")) return tape(id, params.uri);
    if (method === "resources/read" && String(params?.uri).startsWith("status://action/")) {
      return status(id, params.uri.slice("status://action/".length), env);
    }
    if (method === "tools/call" && params?.name === "trade") return trade(id, params.arguments, env, ctx);
    if (method === "tools/call" && params?.name === "cancel") return cancel(id, params.arguments, env);
    return rpc(id, { error: { message: `no ${method}` } });
  },
};
