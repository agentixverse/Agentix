// One mission as the sidebar lists it (9.2a, plan Q2/Q3): id, state, the close
// fields from Q1 (`realized`, `by`) and a freeze's `why`. The read for the
// close is the journal. Priced at read time when the close has more than one
// quote asset, priced the same way the host prices (server.ts:386's
// `valuation.value`); a price the host can't read leaves `realized_usd` null
// and the app draws the chart glyph — a missing price is never a failed
// sidebar.

import type { Database } from "bun:sqlite";
import { Money, type MoneyWire } from "@agentix/kernel";
import { killsOver, levelOf, missionTarget } from "./kills";
import { NoValue, type Valuation } from "./valuation";
import { getSector } from "../tradespace/sectors";

export type MissionListRow = {
  id: number;
  state: string;
  realized: MoneyWire[] | null;
  by: string | null;
  realized_usd: MoneyWire | null;
  frozen_why: string | null;
};

type Mission = {
  id: number;
  sector_id: number;
  orb_id: number;
  deployment_id: number | null;
  state: string;
};

export async function missionsOfSector(db: Database, sectorId: number, valuation: Valuation | null) {
  const sector = getSector(db, sectorId);
  const missions = db.query("SELECT id, sector_id, orb_id, deployment_id, state FROM missions WHERE sector_id = ? ORDER BY id DESC").all(sectorId) as Mission[];
  return Promise.all(
    missions.map(async (m) => {
      let realized: MoneyWire[] | null = null;
      let by: string | null = null;
      if (m.state === "closed") {
        const rows = db.query("SELECT content FROM journal WHERE sector_id = ? AND mission_id = ? AND type = 'mission.closed' ORDER BY seq DESC LIMIT 1").all(sectorId, m.id) as { content: string }[];
        const content = rows[0] ? (JSON.parse(rows[0].content) as { realized?: MoneyWire[] | null; by?: string }) : null;
        realized = content?.realized ?? null;
        by = content?.by ?? null;
      }
      let realized_usd: MoneyWire | null = null;
      if (realized !== null && realized.length > 1 && valuation) {
        try {
          let total = 0n;
          for (const wire of realized) {
            const v = await valuation.value(Money.from(wire), { mode: sector.mode === "paper" ? "sector" : "live", sectorId });
            total += v.usd.amount;
          }
          realized_usd = { amount: String(total), asset: "fiat:usd", decimals: 8 };
        } catch (error) {
          if (!(error instanceof NoValue)) throw error;
          realized_usd = null;
        }
      }
      const over = killsOver(db, missionTarget(db, m));
      const frozen = over.find((k) => k.level === "freeze");
      const frozen_why = levelOf(over) === "freeze" ? (frozen?.why ?? null) : null;
      return { id: m.id, state: m.state, realized, by, realized_usd, frozen_why } satisfies MissionListRow;
    })
  );
}
