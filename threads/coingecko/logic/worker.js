import { thread, publish, Says, barItem, keep, keptBars, marketRooms } from "agentix:thread";
import {
  INTERVAL_SPECS,
  assetsPageFromRegistry,
  buildInstrument,
  fetchPoolBars,
  fetchPoolQuote,
  fetchSolBenchmarkTool,
  lookupPoolForAssets,
  readPoolRegistry,
  resolvePoolTool,
} from "./coingecko-core.js";

async function instrumentsOf(input, env) {
  const registry = await readPoolRegistry(env?.store);
  const list = [...registry.values()].map(buildInstrument);
  if (input && Array.isArray(input.assets)) {
    if (input.assets.length !== 2) return null;
    const [a, b] = input.assets.map((x) => String(x).toLowerCase());
    return list.find((i) => i.assets[0] === a && i.assets[1] === b) ?? null;
  }
  return list;
}

async function quoteOf({ assets }, env) {
  let pool;
  try {
    pool = await lookupPoolForAssets(assets, env);
  } catch (err) {
    throw new Says(err instanceof Error ? err.message : String(err), { kind: "refused" });
  }
  try {
    return await fetchPoolQuote(pool.pool_address, { threadEnv: env?.THREAD_ENV });
  } catch (err) {
    throw new Says(err instanceof Error ? err.message : String(err), { kind: "venue_down" });
  }
}

async function barsOldestFirst({ assets, interval, from, to }, env) {
  const spec = INTERVAL_SPECS[interval];
  if (!spec) {
    throw new Says(`coingecko has no ${interval} bars`, { kind: "refused" });
  }
  if (!(to > from)) {
    throw new Says("from and to are required, in epoch ms, with to after from", { kind: "refused" });
  }

  let pool;
  try {
    pool = await lookupPoolForAssets(assets, env);
  } catch (err) {
    throw new Says(err instanceof Error ? err.message : String(err), { kind: "refused" });
  }

  return keptBars(
    env?.store,
    { source: "coingecko", assets, interval, from, to },
    async (lo, hi) => {
      try {
        const rows = await fetchPoolBars(pool.pool_address, { interval, from: lo, to: hi }, { threadEnv: env?.THREAD_ENV });
        return rows.map((b) =>
          barItem(b.time, spec.stepMs, {
            open: b.open,
            high: b.high,
            low: b.low,
            close: b.close,
            volume: b.volume,
          }),
        );
      } catch (err) {
        throw new Says(err instanceof Error ? err.message : String(err), { kind: "venue_down" });
      }
    },
    { keepFetched: true },
  );
}

const market = marketRooms({
  name: "coingecko",
  bars: async (want, env) => {
    const items = await barsOldestFirst(want, env);
    await keep(env?.store, { source: "coingecko", ...want }, items);
    return items;
  },
  quote: async ({ assets }, env) => quoteOf({ assets }, env),
  quoteClock: "15s",
});

export default thread({
  serves: {
    assets: async (input, env) => assetsPageFromRegistry(await readPoolRegistry(env?.store), input),
    instruments: (input, env) => instrumentsOf(input, env),
    quote: (input, env) => quoteOf(input, env),
    bars: async (input, env) => {
      const items = await barsOldestFirst(input, env);
      return {
        items: items
          .map(({ time, visible_at, body }) => ({
            time,
            ...(visible_at !== undefined ? { visible_at } : {}),
            body,
          }))
          .reverse(),
      };
    },
  },
  tools: {
    resolve_pool: async (input, env) => {
      try {
        return await resolvePoolTool(input, env);
      } catch (err) {
        throw new Says(err instanceof Error ? err.message : String(err), { kind: "refused" });
      }
    },
    benchmark: async (input, env) => {
      try {
        return await fetchSolBenchmarkTool(input, env);
      } catch (err) {
        throw new Says(err instanceof Error ? err.message : String(err), { kind: "venue_down" });
      }
    },
  },
  onRooms: (rooms, env) => market.onRooms(rooms, env, publish),
  on: (room, body, env) => market.on(room, body, env, publish),
});
