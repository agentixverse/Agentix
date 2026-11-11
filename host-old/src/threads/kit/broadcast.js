/**
 * How a thread broadcasts (docs/concepts/rooms-and-tools.mdx#a-thread-broadcasts-and-listeners-consume). The
 * router delivers what it hears here. It answers at once and does the reading afterwards, so a slow
 * venue never delays its next message. `app` is what `serve` made: it reads what it would
 * tell anyone who asked, and says it to everyone. Threads import this as `agentix:broadcast`.
 */
// Bundled in when the kit is built: a supplied module can't import another.
import { assetsPath, assetsSubject } from "../../modes/assets";

const UNITS = { s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000, w: 604_800_000 };
const msOf = (interval) => Number(interval.slice(0, -1)) * UNITS[interval.slice(-1)];
// A statement carries its recent lines, and a line can repeat: Agentix posts each once.
const RECENT_LINES = 500;
// Each speaker's own: on a paper orb, the entry and the thread share this module.
// A venue that said wait gets none of our reads until then. With no time given, it starts small and doubles.
const speakers = new WeakMap();
const stateOf = (says) => {
  if (!speakers.has(says)) speakers.set(says, { wanted: [], speaking: false, quietUntil: 0, waitedMs: 0 });
  return speakers.get(says);
};
const LONGEST_GUESS_MS = 60_000;

// What isn't an answer is silence. A `kind` is the thread saying why.
const read = async (app, env, uri) => {
  try {
    return { result: await app.read(uri, env) };
  } catch (error) {
    return { error: { message: error.message, data: error.why ?? undefined } };
  }
};

async function sayStatement(app, env, st) {
  if (Date.now() < st.quietUntil) return;
  // A read takes time, and what it says is no newer than when it began.
  const began = Date.now();
  const { result, error } = await read(app, env, "statement://orb");
  if (error?.data?.kind === "rate_limited") {
    st.waitedMs = error.data.retry_after_ms ?? Math.min(LONGEST_GUESS_MS, st.waitedMs ? st.waitedMs * 2 : 1000);
    st.quietUntil = Date.now() + st.waitedMs;
  } else if (!error) st.waitedMs = 0;
  if (error?.data?.kind) return env.bus.publish("statement.{orb}", "statement", { error: { kind: error.data.kind, ...(error.data.retry_after_ms ? { retry_after_ms: error.data.retry_after_ms } : {}), message: error.message } });
  // A read that failed and says nothing is silence, and silence gets noticed.
  if (error || result === undefined) return;
  const lines = Array.isArray(result?.lines) ? { lines: result.lines.slice(-RECENT_LINES) } : {};
  const asOf = typeof result?.as_of === "number" ? { as_of: Math.min(result.as_of, began) } : {};
  await env.bus.publish("statement.{orb}", "statement", { ...result, ...lines, ...asOf });
}

async function sayBar(app, env, name, want, close) {
  const ms = msOf(want.interval);
  const { result } = await read(app, env, `market://${assetsPath(want.assets)}/ohlc?interval=${want.interval}&from=${close - 20 * ms}&to=${close}`);
  const closed = (result?.bars ?? []).filter((b) => b[0] + ms <= Date.now());
  const bar = closed.at(-1);
  if (!bar) return;
  await env.bus.publish(`market.${name}.${assetsSubject(want.assets)}.bar.${want.interval}`, "market.bar.closed", bar, { id: `bar:${name}:${assetsSubject(want.assets)}:${want.interval}:${bar[0]}` });
}

async function sayQuote(app, env, name, want) {
  const { result } = await read(app, env, `market://${assetsPath(want.assets)}/quote`);
  if (result?.bid !== undefined) await env.bus.publish(`market.${name}.${assetsSubject(want.assets)}.quote`, "market.quote", result);
}

/** `says` names what this thread broadcasts: `name`, and any of `statement`, `bars`, `quotes`, and `more`, for its own. */
export async function heard(request, env, ctx, app, says) {
  const m = await request.json();
  const st = stateOf(says);
  const later = (work) => ctx.waitUntil(Promise.resolve(work).catch(() => {}));
  if (m.subject === `wanted.${says.name}`) st.wanted = m.body?.wanted ?? [];
  else if (m.subject === "schedule.recheck") {
    // One at a time. If the last is still going, this one has nothing new to add.
    if (st.speaking) return new Response(null, { status: 204 });
    st.speaking = true;
    later(
      (async () => {
        if (says.statement) await sayStatement(app, env, st).catch(() => {});
        if (says.quotes) for (const want of st.wanted) if (want.quotes) await sayQuote(app, env, says.name, want).catch(() => {});
        if (says.more) await says.more(app, env, m).catch(() => {});
      })().finally(() => {
        st.speaking = false;
      })
    );
  } else if (m.subject.startsWith("bar.")) {
    const interval = m.subject.slice("bar.".length);
    if (says.bars) for (const want of st.wanted) if (want.interval === interval) later(sayBar(app, env, says.name, want, m.body?.close ?? Date.now()));
    if (says.more) later(says.more(app, env, m));
  }
  return new Response(null, { status: 204 });
}
