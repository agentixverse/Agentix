import type { Database } from "bun:sqlite";
import { listReleases, trustRelease } from "../threads/releases";
import { setPriceSource } from "../trading/valuation";
import * as sectors from "../tradespace/sectors";
import * as orbs from "../tradespace/orbs";
import { approveDeployment, createDeployment, createTemplateFile } from "../reflex/commands";
import { spot } from "../modes/spot";
import { accounts, post } from "../trading/books";
import { append } from "../trading/journal";

const BUNDLED_THREADS = ["paper-net", "paper-dex", "indicators", "binance-testnet"] as const;
const OPEN_SIDE = spot.test!.fills.openSide;
const CLOSE_SIDE = spot.test!.fills.closeSide;

export const SAMPLE_STRATEGY = {
  agentix: 1,
  name: "sol-pullback",
  directions: "Buy SOL dips inside an uptrend on paper-dex. Size down when volatile. Exit on stop, target, stall, or sudden quote shock.",
  explore: { every: "1m" },
  connections: {
    bars: {
      room: "market.paper-dex.{assets}.bar.1m",
      assets: [["paper:sol", "paper:usdc"]],
      last: 100,
      wake: "each",
    },
    ema50: {
      function: "indicators.ema",
      when: "bars",
      deadline: "2s",
      input: "{'real': bars.body.map(b, b.close), 'time_period': 50}",
    },
    rsi14: {
      function: "indicators.rsi",
      when: "bars",
      deadline: "2s",
      input: "{'real': bars.body.map(b, b.close), 'time_period': 14}",
    },
    atr14: {
      function: "indicators.atr",
      when: "bars",
      deadline: "2s",
      input: "{'high': bars.body.map(b, b.high), 'low': bars.body.map(b, b.low), 'close': bars.body.map(b, b.close), 'time_period': 14}",
    },
    quotes: {
      room: "market.paper-dex.{assets}.quote",
      assets: [["paper:sol", "paper:usdc"]],
      last: 5,
      wake: "each",
      in_test: "block",
    },
    risk_atr: {
      value: { type: "number" },
      set_by: "written",
      is: 2.0,
    },
    base_qty: {
      value: { type: "number", minimum: 0.1, maximum: 10 },
      set_by: "written",
      is: 1.0,
    },
    scout_size: {
      value: { type: "number", minimum: 0.5, maximum: 5 },
      set_by: "scout",
    },
    max_hold_ms: {
      value: { type: "number", exclusiveMinimum: 0, default: 86_400_000 },
      set_by: "open",
    },
    instruments: {
      value: {
        type: "object",
        properties: {
          tick: { type: "number" },
          scale: { type: "number" },
        },
        required: ["tick", "scale"],
      },
      set_by: "written",
      is: { tick: 0.01, scale: 100.0 },
    },
    venue: {
      trade: "paper-dex",
      mode: "spot",
      assets: ["paper:sol", "paper:usdc"],
      modifiers: {
        out: [
          "data.type == 'stop_loss' ? {'side': data.side, 'type': data.type, 'qty': data.qty, 'trigger_price': double(int(double(int(data.trigger_price / instruments.tick + 0.999999999)) * instruments.tick * instruments.scale + 0.5)) / instruments.scale} : data",
        ],
      },
    },
  },
  tree: {
    id: "sp_1",
    type: "line",
    title: "sol pullback",
    children: [
      {
        id: "sp_2",
        type: "logic",
        title: "uptrend",
        pass: "bars.body[0].close > ema50.body[0]",
      },
      {
        id: "sp_3",
        type: "logic",
        title: "pullback",
        pass: "rsi14.body[0] < 45.0",
        keep: {
          low: "bars.body[0].low",
          atr: "atr14.body[0]",
          at: "bars.body[0].time",
        },
      },
      {
        id: "sp_4",
        type: "logic",
        title: "scout check",
        asks_scout: "go",
        directions: "Confirm the SOL pullback entry inside the uptrend. Hold off if volatility looks disorderly.",
        ask: { deadline: "20s", catch: "up" },
      },
      {
        id: "sp_5",
        type: "if",
        title: "position sizing",
        children: [
          {
            id: "sp_6",
            title: "calm",
            guard: "$('#pullback')[0].store.atr / bars.body[0].close < 0.03",
            children: [
              {
                id: "sp_7",
                type: "order",
                title: "buy full",
                tags: ["buys"],
                via: "venue",
                bound: "once",
                fields: {
                  side: OPEN_SIDE,
                  type: "market",
                  qty: { cel: "base_qty" },
                },
                ask: { deadline: "30s", catch: { retry: 3 } },
                no_return: true,
              },
            ],
          },
          {
            id: "sp_8",
            title: "volatile",
            children: [
              {
                id: "sp_9",
                type: "order",
                title: "buy half",
                tags: ["buys"],
                via: "venue",
                bound: "once",
                fields: {
                  side: OPEN_SIDE,
                  type: "market",
                  qty: { cel: "base_qty / 2.0" },
                },
                ask: { deadline: "30s", catch: { retry: 3 } },
                no_return: true,
              },
            ],
          },
        ],
      },
      {
        id: "sp_10",
        type: "all",
        title: "manage",
        children: [
          {
            id: "sp_11",
            type: "order",
            title: "stop",
            tags: ["exits"],
            via: "venue",
            bound: "once",
            fields: {
              side: CLOSE_SIDE,
              type: "stop_loss",
              qty: "held",
              trigger_price: {
                cel: "$('#pullback')[0].store.low - risk_atr * $('#pullback')[0].store.atr",
              },
            },
            ask: { deadline: "30s", catch: { retry: 3 } },
            on_pass: [[".exits", "active", false]],
          },
          {
            id: "sp_12",
            type: "line",
            title: "target lane",
            children: [
              {
                id: "sp_13",
                type: "logic",
                title: "target hit",
                pass: "bars.body[0].close >= $('#pullback')[0].store.low + 3.0 * risk_atr * $('#pullback')[0].store.atr",
              },
              {
                id: "sp_14",
                type: "order",
                title: "take profit",
                tags: ["exits"],
                via: "venue",
                bound: "once",
                fields: { side: CLOSE_SIDE, type: "market", qty: "held" },
                ask: { deadline: "30s", catch: { retry: 3 } },
                on_pass: [[".exits", "active", false]],
              },
            ],
          },
          {
            id: "sp_15",
            type: "line",
            title: "time lane",
            children: [
              {
                id: "sp_16",
                type: "logic",
                title: "stalled",
                pass: "bars.body[0].time - $('#pullback')[0].store.at >= max_hold_ms",
              },
              {
                id: "sp_17",
                type: "order",
                title: "time exit",
                tags: ["exits"],
                via: "venue",
                bound: "once",
                fields: { side: CLOSE_SIDE, type: "market", qty: "held" },
                ask: { deadline: "30s", catch: { retry: 3 } },
                on_pass: [[".exits", "active", false]],
              },
            ],
          },
          {
            id: "sp_18",
            type: "line",
            title: "shock lane",
            children: [
              {
                id: "sp_19",
                type: "listen",
                title: "price shock",
                on: "quotes",
                notify: true,
                pass: "has(quotes.body[0].bid) && double(quotes.body[0].bid) < $('#pullback')[0].store.low - 1.5 * risk_atr * $('#pullback')[0].store.atr",
                directions: "Explain the sudden quote drop relative to the pullback low.",
              },
              {
                id: "sp_20",
                type: "logic",
                title: "confirm exit",
                asks_user: "go",
                ask: { deadline: "15m", catch: "end_group" },
              },
              {
                id: "sp_21",
                type: "order",
                title: "shock exit",
                tags: ["exits"],
                via: "venue",
                bound: "once",
                fields: { side: CLOSE_SIDE, type: "market", qty: "held" },
                ask: { deadline: "30s", catch: { retry: 3 } },
                on_pass: [[".exits", "active", false]],
              },
            ],
          },
        ],
      },
    ],
  },
};

export type SeedResult =
  | { seeded: false }
  | { seeded: true; sectorId: number; orbId: number; templateId: number; deploymentId: number };

/**
 * Idempotent sensible-defaults bootstrap for fresh dev boots (`AGENTIX_SEED_DEFAULTS=1`).
 * Never runs unless explicitly opted in; no-op when any sector already exists.
 */
export async function seedDefaults(
  db: Database,
  opts: {
    onOrbCreated?: (orbId: number) => Promise<void>;
    log?: (event: string, detail?: Record<string, unknown>) => void;
  } = {},
): Promise<SeedResult> {
  const existing = db.query("SELECT COUNT(*) AS n FROM sectors").get() as { n: number } | null;
  if ((existing?.n ?? 0) > 0) return { seeded: false };

  const releases = listReleases(db);
  for (const name of BUNDLED_THREADS) {
    const rel = releases.find((r) => r.name === name && r.state === "scanned");
    if (rel) trustRelease(db, rel.hash);
  }

  const trusted = listReleases(db).filter((r) => r.state === "installed");
  const priceThread =
    trusted.find((r) => r.manifest.capabilities?.market_data?.quotes)?.name ??
    trusted.find((r) => r.name === "paper-net")?.name ??
    null;
  if (priceThread) setPriceSource(db, priceThread);

  const { sector } = sectors.createSector(db, {
    command_id: "seed:sector:paper",
    name: "Paper Trading",
    mode: "paper",
  });

  const installedNames = new Set(trusted.map((r) => r.name));
  const extensions = ["paper-dex"].filter((n) => installedNames.has(n));
  const starting = [
    { asset: "paper:usdc", amount: "10000000000", decimals: 6 },
    { asset: "fiat:usd", amount: "100000000000", decimals: 8 },
  ];
  const { orb } = orbs.createOrb(db, {
    command_id: "seed:orb:paper-main",
    sector_id: sector.id,
    name: "Paper Desk",
    network: "paper-net",
    ...(extensions.length ? { extensions } : {}),
    starting,
  });
  if (orb.state === "created") {
    if (opts.onOrbCreated) {
      await opts.onOrbCreated(orb.id);
    }
    if (orbs.getOrb(db, orb.id).state === "created") {
      // Headless unit test without live sandboxes: mark connected and post opening baseline directly.
      orbs.connected(db, orb.id, null);
      const seq = append(db, {
        sector_id: sector.id,
        mission_id: null,
        type: "reconcile.baseline",
        by: { kind: "host" },
        content: { orb_id: orb.id, balances: starting, as_of: Date.now(), lines: [] },
      });
      post(db, {
        sectorId: sector.id,
        orbId: orb.id,
        seq,
        entry: `opening:${orb.id}`,
        legs: starting.flatMap((m) => [
          { account: accounts.asset(m.asset), money: m },
          { account: accounts.external, money: { ...m, amount: String(-BigInt(m.amount)) } },
        ]),
      });
    }
  }

  const { template } = createTemplateFile(db, {
    command_id: "seed:template:sample",
    name: "SOL Pullback Starter",
    file: JSON.stringify(SAMPLE_STRATEGY),
  });

  const { deployment } = createDeployment(db, {
    command_id: "seed:deployment:sample",
    version_id: template.version_id,
    orb_id: orb.id,
    interval: "1m",
    values: { max_hold_ms: 1_800_000 },
  });
  approveDeployment(db, deployment.id, deployment.values_hash);

  opts.log?.("seed", {
    sector_id: sector.id,
    orb_id: orb.id,
    template_id: template.id,
    deployment_id: deployment.id,
  });

  return {
    seeded: true,
    sectorId: sector.id,
    orbId: orb.id,
    templateId: template.id,
    deploymentId: deployment.id,
  };
}
