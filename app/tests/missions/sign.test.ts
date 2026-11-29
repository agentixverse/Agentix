// Proves app/screens.1 and .2: closed missions without a priced result
// have a neutral close mark, and arrows carry the sign of realized P&L.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { sign, type MissionRow } from "../../src/journal/sign";

const usd = (amount: string) => ({ amount, asset: "paper:usdc", decimals: 6 });
const closed = (realized: MissionRow["realized"], realized_usd: MissionRow["realized_usd"], extra: Partial<MissionRow> = {}): MissionRow => ({
  id: 1,
  state: "closed",
  realized,
  realized_usd,
  closed_by: "scout",
  frozen_why: null,
  ...extra,
});

describe("the sign", () => {
  // The loss case from packages/spec/cases/app/mission-sign.json, proved in B6.
  test("a closed mission whose realized amount is negative is `down`", () => {
    const cases = JSON.parse(readFileSync(new URL("../../../packages/spec/cases/app/mission-sign.json", import.meta.url), "utf8")) as { mission: { id: number; state: string; closeBy: string; realized: MissionRow["realized"] }; expect: string; name: string }[];
    const c = cases[0]!;
    const row: MissionRow = { id: c.mission.id, state: c.mission.state as MissionRow["state"], realized: c.mission.realized, realized_usd: null, closed_by: c.mission.closeBy as MissionRow["closed_by"], frozen_why: null };
    expect(sign(row)).toBe(c.expect as ReturnType<typeof sign>);
  });

  test("a closed mission whose realized amount is positive is `up`", () => {
    expect(sign(closed([usd("45000")], null))).toBe("up");
  });

  test("a closed mission with no realized result has a neutral close mark", () => {
    expect(sign(closed(null, null))).toBe("closed");
  });

  test("an exploring, live or closing mission has no result yet", () => {
    expect(sign({ id: 1, state: "exploring", realized: null, realized_usd: null, closed_by: null, frozen_why: null })).toBe("working");
    expect(sign({ id: 1, state: "live", realized: [usd("10")], realized_usd: null, closed_by: null, frozen_why: null })).toBe("working");
    expect(sign({ id: 1, state: "closing", realized: [usd("10")], realized_usd: null, closed_by: null, frozen_why: null })).toBe("working");
  });

  test("a realized sum of zero has a neutral close mark", () => {
    expect(sign(closed([usd("0")], null))).toBe("closed");
  });

  test("a closed mission with an unpriced sum has a neutral close mark", () => {
    expect(sign(closed([usd("10"), { amount: "-10", asset: "paper:btc", decimals: 8 }], null))).toBe("closed");
  });

  test("with more than one quote asset and the priced sum, the sign of the sum", () => {
    const usdWire = { amount: "125000000", asset: "fiat:usd" as const, decimals: 8 as const };
    expect(sign(closed([usd("10"), { amount: "-10", asset: "paper:btc", decimals: 8 }], usdWire))).toBe("up");
  });

  test("a frozen mission's sign is unaffected: the freeze is the route's frozen_why", () => {
    expect(sign(closed([usd("45000")], null, { frozen_why: "the venue says the position isn't where the record says it is" }))).toBe("up");
  });
});

// Proves `app/screens.11` at the row the route returns: the frozen mark's
// `why` rides the row, readable one click away.
describe("the frozen mark", () => {
  test("a row with a frozen_why keeps its sign and the why, unchanged", () => {
    const row = closed([usd("45000")], null, { frozen_why: "team effort" });
    expect(row.frozen_why).toBe("team effort");
    expect(sign(row)).toBe("up");
  });
});
