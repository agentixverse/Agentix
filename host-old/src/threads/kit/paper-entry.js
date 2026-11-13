/**
 * What a paper orb adds, for a thread on the old kit (docs/reference/threads/paper-venue.mdx): an entry in
 * front of the real thread that answers the spec's money routes, and passes everything else to the thread,
 * which is unchanged and isn't told. The account itself is `paper-core.js`, shared with `paper-kit.js`.
 */
import { heard } from "agentix:broadcast";
import { assetsPath, serve, Says } from "agentix:mcp";
import thread from "./worker.js";
import { attempt as paperAttempt, Said } from "./paper-core.js";

// What it says on the clock: its statement, and every fill that happened since it last spoke.
const sayFills = async (app, env) => {
  for (const report of await app.read("reports://new", env)) await env.bus.publish("orders.{orb}.report", "order.report", report);
};
const SAYS = { name: "paper", statement: true, more: sayFills };

/** How the core reads prices here: the thread's addresses, through the host, as before (build plan 6.2b moved the core). */
const prices = (env) => ({
  market: (thread) => env.orb.market(thread),
  quote: (thread, assets, size, more) => env.orb.read(thread, `market://${assetsPath(assets)}/quote${size === undefined ? "" : `?size=${size}`}`, more),
  depth: (thread, assets, more) => env.orb.read(thread, `market://${assetsPath(assets)}/depth`, more),
  bars: async (thread, assets, interval, from, to) => (await env.orb.read(thread, `market://${assetsPath(assets)}/ohlc?interval=${interval}&from=${from}&to=${to}`)).bars,
  instrument: (thread, assets, more) => env.orb.read(thread, `instruments://${assetsPath(assets)}`, more),
});

async function attempt(env, method, params) {
  try {
    return await paperAttempt({ ...env, prices: prices(env) }, method, params);
  } catch (error) {
    if (error instanceof Said) throw new Says(error.message, error);
    throw error;
  }
}
const tool = (name) => (args, env) => attempt(env, "tools/call", { name, arguments: args });

const paper = serve({
  name: "paper",
  read: (uri, env) => attempt(env, "resources/read", { uri }),
  tools: { trade: tool("trade"), cancel: tool("cancel"), drill: tool("drill"), open_account: tool("open_account"), deposit: tool("deposit") },
});

const MONEY_READ = /^(statement|status):\/\//;
const OURS = ["statement.{orb}", "orders.{orb}.report"];

/** What the thread gets: what it asked for, and no account, with what it would say about money dropped. */
function threadsEnv(env) {
  const { PAPER, account, bus, orb, ...own } = env;
  if (PAPER.asked.orb) own.orb = orb;
  if (PAPER.asked.bus) {
    own.bus = { publish: (subject, ...rest) => (OURS.includes(subject) || subject === `orders.${env.SCOPE.orb_id}.report` || subject === `statement.${env.SCOPE.orb_id}` ? undefined : bus.publish(subject, ...rest)) };
  }
  return own;
}

export default {
  async fetch(request, env, ctx) {
    const { pathname } = new URL(request.url);
    if (pathname === "/bus") {
      // Only the network's entry speaks for the account: an orb has one.
      const m = env.PAPER.speaks ? await request.clone().json() : null;
      if (m?.subject === "schedule.recheck") await heard(new Request(request.url, { method: "POST", body: JSON.stringify(m) }), env, ctx, paper, SAYS);
      return env.PAPER.asked.bus ? thread.fetch(request, threadsEnv(env), ctx) : new Response(null, { status: 204 });
    }
    const m = await request.clone().json().catch(() => null);
    // Every tool is ours, so the thread's order code is never reached, and what isn't a money route is refused.
    if (m?.method === "tools/call" || (m?.method === "resources/read" && MONEY_READ.test(String(m.params?.uri)))) return paper.fetch(request, env, ctx);
    return thread.fetch(request, threadsEnv(env), ctx);
  },
};
