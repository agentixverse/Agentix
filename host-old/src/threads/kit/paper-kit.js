/**
 * What a paper orb adds in front of a thread (docs/reference/threads/paper-venue.mdx; build plan 6.2b). It stands in front of the real thread: it answers `trade`, `cancel`, `status` and
 * `statement`, and from the host `open_account`, `deposit` and `drill`, from the paper account in
 * `paper-core.js`; every other tool and every room goes to the thread, unchanged and not told.
 *
 * Prices come from the thread's own `serves`, in this sandbox: no trip through the host. What the thread
 * itself would publish in `statement.<thread>.{orb}` and `orders.<thread>.{orb}.report` is dropped: the account here speaks
 * for money. On each clock message the network's entry says its statement and every fill since it last
 * spoke (build plan 6.2c).
 */
import { thread, publish, publishError, Says } from "agentix:thread";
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
const tool = (name) => (input, env) => attempt(env, name, input);

/** How many recent reports the orders report room's list holds. The venue decides (rooms rule 5). */
const RECENT_REPORTS = 50;
let recentReports = [];
const MONEY_ROOMS = /^(statement\.|orders\.[^.]+\.[^.]+\.report$|orders\.[^.]+\.report$)/;
let speaking = false;
let busy = false;
// A venue that said wait isn't asked for its statement again until it has waited (errors rule 11): its wait, at
// most 5 minutes, or 1 second doubling to 60, starting again once one is answered. Fills are never held back.
let statementAt = 0;
let statementWaitMs = 0;

/** The account's statement and its new fills, said once a clock message, one at a time. */
async function speak(env, at) {
  if (busy || !env.PAPER.speaks) return;
  busy = true;
  // Time statement backoff from the clock tick (when the read was asked), not the answer (errors rule 11).
  const tickAt = typeof at === "number" ? at : Date.now();
  try {
    const says = (room, body, at) => {
      speaking = true;
      try {
        publish(room, body, at);
      } finally {
        speaking = false;
      }
    };
    const statementRoom = `statement.${env.PAPER.thread}.{orb}`;
    const ordersRoom = `orders.${env.PAPER.thread}.{orb}.report`;
    if (tickAt >= statementAt) try {
      const statement = await attempt(env, "statement", {});
      statementAt = 0;
      statementWaitMs = 0;
      says(statementRoom, [statement], { time: statement.as_of });
    } catch (error) {
      if (error instanceof Says && error.kind === "rate_limited") {
        statementWaitMs = error.retry_after_ms ? Math.min(error.retry_after_ms, 300_000) : statementWaitMs ? Math.min(statementWaitMs * 2, 60_000) : 1_000;
        statementAt = tickAt + statementWaitMs;
      }
      if (error instanceof Says && error.kind) {
        speaking = true;
        try {
          publishError(statementRoom, error);
        } finally {
          speaking = false;
        }
      }
    }
    const reports = await attempt(env, "reports", {});
    if (reports.length) {
      // The room's list is the recent reports, newest first (orders report rule 1).
      recentReports = [...[...reports].reverse(), ...recentReports].slice(0, RECENT_REPORTS);
      says(ordersRoom, recentReports, { time: recentReports[0].at ?? Date.now() });
    }
  } finally {
    busy = false;
  }
}

export function paperDefinition(def) {
  const defServes = def.serves ?? {};
  const fork = def.fork;
  if (fork && typeof fork === "object") {
    const forkOn = fork.on ?? def.on;
    const forkOnRooms = fork.onRooms ?? def.onRooms;
    return {
      guard: undefined,
      tools: { ...mine(def.tools), ...mine(fork.tools) },
      serves: { ...mine(defServes), ...mine(fork.serves) },
      onRooms: (rooms, env) => forkOnRooms?.(rooms, threadsEnv(env)),
      on: async (room, body, env, error, at) => forkOn?.(room, body, threadsEnv(env), error, at),
    };
  }
  return {
    guard: (room) => speaking || !MONEY_ROOMS.test(room),
    tools: { ...mine(def.tools), drill: tool("drill"), open_account: tool("open_account"), deposit: tool("deposit") },
    serves: {
      ...mine(defServes),
      trade: tool("trade"),
      cancel: tool("cancel"),
      status: tool("status"),
      statement: (input, env) => attempt(env, "statement", input ?? {}),
    },
    onRooms: (rooms, env) => def.onRooms?.(rooms, threadsEnv(env)),
    on: async (room, body, env, error, at) => {
      if (room.startsWith("clock.")) await speak(env, at).catch(() => {});
      return def.on?.(room, body, threadsEnv(env), error, at);
    },
  };
}

export default thread(paperDefinition(own));
