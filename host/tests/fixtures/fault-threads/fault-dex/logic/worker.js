// A venue that misbehaves on purpose, in real workerd. The pair names what goes wrong, so a test
// says "ok-lost_reply/USDC" for an entry that works and a first close whose reply is lost:
//
//   ok            does it and answers
//   partial       does half and answers
//   reject        refuses
//   lost_reply    does it, then the answer never comes
//   lost_request  never gets it, and the answer never comes
//   slow          answers only after a long pause, and does it only then
//   liar          does it, and first reports the wrong side
//   wrong_fill    does it, and first reports more than was asked
//   always_liar   does it, and reports the wrong side every time, even when asked
//
// Only the first trade of each effect in each pair has the fault. Retries behave, or the mission
// could never finish. `blob.executed` is what really happened, for tests to compare against.
const rpc = (id, body) => Response.json({ jsonrpc: "2.0", id, ...body });
const hang = () => new Promise(() => {});
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
class Conflict extends Error {}

async function read(env) {
  const res = await env.HOST.fetch("http://host/storage");
  const blob = await res.json();
  blob.executed ??= {};
  blob.reports ??= {};
  blob.burned ??= {};
  blob.resting ??= {};
  blob.positions ??= {};
  blob.used ??= {};
  return { blob, etag: res.headers.get("etag") };
}

async function write(env, etag, blob) {
  const res = await env.HOST.fetch("http://host/storage", { method: "PUT", headers: { "if-match": etag }, body: JSON.stringify(blob) });
  if (res.status === 412) throw new Conflict();
  if (!res.ok) throw new Error(`storage ${res.status}`);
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
  const report = { action_id: args.action_id, state: "filled", filled: { ...args.qty, amount: String(n) }, price: "100.000000", at: Date.now(), simulated: true };
  blob.reports[args.action_id] = report;
  return report;
}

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
    await write(env, etag, blob);
    if (fault === "always_liar") return { reply: blob.reports[args.action_id] };
    if (fault === "lost_reply") return { hang: true };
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
    const report = { action_id: args.action_id, state: "filled", filled: { amount: "0", asset: "none", decimals: 0 }, at: Date.now() };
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

export default {
  async fetch(request, env, ctx) {
    const { id, method, params } = await request.json();
    if (method === "ping") return rpc(id, { result: {} });
    if (method === "resources/read" && String(params?.uri).startsWith("status://action/")) {
      return status(id, params.uri.slice("status://action/".length), env);
    }
    if (method === "tools/call" && params?.name === "trade") return trade(id, params.arguments, env, ctx);
    if (method === "tools/call" && params?.name === "cancel") return cancel(id, params.arguments, env);
    return rpc(id, { error: { message: `no ${method}` } });
  },
};
