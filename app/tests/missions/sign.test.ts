// The sign of a mission in the sidebar (9.2a, plan §5). Proves `app/screens.1`
// and `.2`: an arrow is the sign of realized profit, a closed mission with no
// number stays the chart glyph. A frozen mission's sign is the same sign: the
// freeze is the route's `frozen_why`, never this function's concern.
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

  test("a closed mission with `realized: null` is the chart glyph, never an arrow", () => {
    expect(sign(closed(null, null))).toBe("working");
  });

  test("an exploring, live or closing mission has no result yet", () => {
    expect(sign({ id: 1, state: "exploring", realized: null, realized_usd: null, closed_by: null, frozen_why: null })).toBe("working");
    expect(sign({ id: 1, state: "live", realized: [usd("10")], realized_usd: null, closed_by: null, frozen_why: null })).toBe("working");
    expect(sign({ id: 1, state: "closing", realized: [usd("10")], realized_usd: null, closed_by: null, frozen_why: null })).toBe("working");
  });

  test("a sum of exactly zero stays the chart glyph (the old icon never drew an arrow for zero)", () => {
    expect(sign(closed([usd("0")], null))).toBe("working");
  });

  test("with more than one quote asset and no price, the chart glyph — a missing price is not a failed sidebar", () => {
    expect(sign(closed([usd("10"), { amount: "-10", asset: "paper:btc", decimals: 8 }], null))).toBe("working");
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
