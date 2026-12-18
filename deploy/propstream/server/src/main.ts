// Propstream Arena Server: `bun run src/main.ts`.
//
// Environment:
//   PORT                   HTTP port (default 4949, the thread's DEFAULT_ARENA)
//   ARENA_DB               SQLite path (default ./arena.sqlite)
//   FIBER_RPC_URL          the arena's fnn JSON-RPC endpoint (required)
//   FIBER_RPC_TOKEN        bearer token for it, if the node asks for one
//   FIBER_CURRENCY         Fibb | Fibt | Fibd (default Fibt)
//   COINGECKO_API_KEY      optional; COINGECKO_PLAN demo | pro
//   ARENA_PAIRS            comma-separated CoinGecko ids (default solana,bitcoin,ethereum)
//   ARENA_BUY_IN_CKB       buy-in per player in CKB (default 100)
//   TAPE_POLL_MS           price poll interval (default 10000)
import { Arena } from "./arena";
import { openDb } from "./db";
import { JsonRpcFiberClient } from "./fiber-rpc";
import { createHandler, Ed25519Auth } from "./http";
import { CoinGeckoTape } from "./tape";
import { ckbToShannons, DEFAULT_CONFIG, type RoundConfig } from "./types";

const env = process.env;
const fiberUrl = env.FIBER_RPC_URL;
if (!fiberUrl) throw new Error("FIBER_RPC_URL is required: the arena's Fiber node JSON-RPC endpoint");

const config: RoundConfig = {
  ...DEFAULT_CONFIG,
  ...(env.ARENA_PAIRS ? { pairs: env.ARENA_PAIRS.split(",").map((p) => p.trim()).filter(Boolean) } : {}),
  ...(env.ARENA_BUY_IN_CKB ? { buy_in_shannons: ckbToShannons(env.ARENA_BUY_IN_CKB) } : {}),
};

const db = openDb(env.ARENA_DB ?? "arena.sqlite");
const fiber = new JsonRpcFiberClient(fiberUrl, { currency: env.FIBER_CURRENCY ?? "Fibt", ...(env.FIBER_RPC_TOKEN ? { token: env.FIBER_RPC_TOKEN } : {}) });
const tape = new CoinGeckoTape({ pairs: config.pairs, ...(env.COINGECKO_API_KEY ? { apiKey: env.COINGECKO_API_KEY } : {}), plan: env.COINGECKO_PLAN === "pro" ? "pro" : "demo" });
const arena = new Arena({ db, fiber, tape, config, now: () => Date.now() });

await fiber.nodeInfo(); // fail fast if the node isn't there
await arena.start();

let busy = false;
const loop = async () => {
  if (busy) return; // one pass at a time: settlement must never overlap itself
  busy = true;
  try {
    for (const tick of await tape.poll().catch((error) => (console.error("tape", String(error)), []))) arena.onTick(tick);
    await arena.advance();
    await arena.reconcilePending();
  } catch (error) {
    console.error("arena loop", error);
  } finally {
    busy = false;
  }
};
setInterval(loop, Number(env.TAPE_POLL_MS ?? 10_000));
await loop();

const server = Bun.serve({ port: Number(env.PORT ?? 4949), fetch: createHandler(arena, new Ed25519Auth()) });
console.log(`propstream arena on :${server.port}, round ${arena.round().id} (${arena.round().phase})`);
