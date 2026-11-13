/**
 * What a paper orb adds, for a thread written against `agentix:thread` (docs/reference/threads/paper-venue.mdx;
 * build plan 6.2b). It stands in front of the real thread: it answers `trade`, `cancel`, `status` and
 * `statement`, and from the host `open_account`, `deposit` and `drill`, from the paper account in
 * `paper-core.js`; every other tool and every room goes to the thread, unchanged and not told.
 *
 * Prices come from the thread's own `serves`, in this sandbox: no trip through the host. On a paper orb the
 * host drops what the thread itself would publish in `statement.{orb}` and `orders.{orb}.report`: the
 * account here is the one that speaks for money. Publishing this account's statement and fills on the clock
 * comes with the shipped threads, in 6.2c.
 */
import { thread, Says } from "agentix:thread";
import inner from "./worker.js";
import { attempt as paperAttempt, Said } from "./paper-core.js";

const own = inner.definition;
const serves = own.serves ?? {};
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** What the thread gets: its own bindings, and no account. */
function threadsEnv(env) {
  const { PAPER, account, ...rest } = env;
  return rest;
}

/** How the core reads prices here: the thread's `serves`, mapped to what the core reads (see paper-core.js). */
function prices(env) {
  const asked = (name) => {
    const f = serves[name];
    if (!f) throw new Said(`${env.PAPER.thread} serves no ${name}`, { kind: "refused" });
    return (input) => f(input, threadsEnv(env));
  };
  return {
    market: async () => env.PAPER.market ?? null,
    quote: (_thread, assets, size) => asked("quote")({ assets, ...(size === undefined ? {} : { size }) }),
    depth: (_thread, assets) => asked("depth")({ assets }),
    bars: async (_thread, assets, interval, from, to) =>
      (await asked("bars")({ assets, interval, from, to })).items.map((i) => [i.time, i.body.open, i.body.high, i.body.low, i.body.close, i.body.volume]),
    instrument: async (_thread, assets) => (await asked("instruments")({})).find((i) => same(i.assets, assets)) ?? null,
  };
}

async function attempt(env, method, params) {
  try {
    return await paperAttempt({ ...env, prices: prices(env) }, method, params);
  } catch (error) {
    if (error instanceof Said) throw new Says(error.message, error);
    throw error;
  }
}
const mine = (handlers = {}) => Object.fromEntries(Object.entries(handlers).map(([name, f]) => [name, (input, env) => f(input, threadsEnv(env))]));
const tool = (name) => (input, env) => attempt(env, "tools/call", { name, arguments: input });

export default thread({
  tools: { ...mine(own.tools), drill: tool("drill"), open_account: tool("open_account"), deposit: tool("deposit") },
  serves: {
    ...mine(serves),
    trade: tool("trade"),
    cancel: tool("cancel"),
    status: ({ action_id }, env) => attempt(env, "resources/read", { uri: `status://action/${action_id}` }),
    statement: ({ after } = {}, env) => attempt(env, "resources/read", { uri: `statement://orb${after === undefined ? "" : `?after=${after}`}` }),
  },
  onRooms: (rooms, env) => own.onRooms?.(rooms, threadsEnv(env)),
  on: (room, items, env, error) => own.on?.(room, items, threadsEnv(env), error),
});
