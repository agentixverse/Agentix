import type { Database } from "bun:sqlite";
import { move } from "@agentix/kernel";
import { orbMachine } from "../lifecycle/machines";
import { listReleases, trustRelease } from "../threads/releases";
import { setPriceSource } from "../trading/valuation";
import * as sectors from "../tradespace/sectors";
import * as orbs from "../tradespace/orbs";
import { approveDeployment, createDeployment, createTemplateFile } from "../reflex/commands";

const BUNDLED_THREADS = ["paper-net", "paper-dex", "indicators", "binance-testnet"] as const;

const SAMPLE_STRATEGY = {
  agentix: 1,
  name: "paper-spot-starter",
  directions: "Sample paper spot strategy seeded on first dev boot.",
  explore: { every: "1m" },
  connections: {
    bars: {
      room: "market.paper-dex.{assets}.bar.1m",
      assets: [["x:ETH", "x:USDC"]],
      last: 1,
      wake: "each",
    },
    venue: {
      trade: "paper-dex",
      mode: "spot",
      assets: ["x:ETH", "x:USDC"],
    },
  },
  tree: {
    id: "t_root",
    type: "line",
    title: "top",
    children: [
      { id: "t_entry", type: "logic", title: "entry", pass: "true" },
      {
        id: "t_buy",
        type: "order",
        title: "entry order",
        via: "venue",
        bound: "once",
        fields: { side: "buy", type: "market", qty: { cel: "0.1" } },
        ask: { deadline: "30s", catch: { retry: 3 } },
      },
      {
        id: "t_guard",
        type: "all",
        title: "guard",
        children: [
          {
            id: "t_stop",
            type: "order",
            title: "stop",
            via: "venue",
            bound: "once",
            fields: {
              side: "sell",
              type: "stop_loss",
              qty: "held",
              trigger_price: { cel: "bars.body[0].close * 0.95" },
            },
            ask: { deadline: "30s", catch: { retry: 3 } },
          },
          {
            id: "t_exit_line",
            type: "line",
            title: "exit line",
            children: [
              { id: "t_exit", type: "logic", title: "exit", pass: "true" },
              {
                id: "t_sell",
                type: "order",
                title: "exit order",
                via: "venue",
                bound: "once",
                fields: { side: "sell", type: "market", qty: "held" },
                ask: { deadline: "30s", catch: { retry: 3 } },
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
  const { orb } = orbs.createOrb(db, {
    command_id: "seed:orb:paper-main",
    sector_id: sector.id,
    name: "Paper Desk",
    network: "paper-net",
    ...(extensions.length ? { extensions } : {}),
    starting: [
      { asset: "x:USDC", amount: "100000000000", decimals: 8 },
      { asset: "fiat:usd", amount: "100000000000", decimals: 8 },
    ],
  });
  if (orb.state === "created") {
    move(db, orbMachine, "orbs", orb.id, "created", "connected");
    await opts.onOrbCreated?.(orb.id).catch((e) => opts.log?.("seed-orb-connect-error", { message: (e as Error).message }));
  }

  const { template } = createTemplateFile(db, {
    command_id: "seed:template:sample",
    name: "Paper Spot Starter",
    file: JSON.stringify(SAMPLE_STRATEGY),
  });

  const { deployment } = createDeployment(db, {
    command_id: "seed:deployment:sample",
    version_id: template.version_id,
    orb_id: orb.id,
    interval: "1m",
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
