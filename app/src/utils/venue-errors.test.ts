import { describe, expect, test } from "bun:test";
import { friendlyVenueError } from "./venue-errors";

describe("friendlyVenueError", () => {
  test("a 5xx from the venue reads as the venue being down", () => {
    expect(friendlyVenueError("truemarkets-uat: True Markets UAT said 521", "truemarkets-uat")).toBe(
      "truemarkets-uat isn't responding right now (error 521). Try again in a minute.",
    );
  });
  test("a timeout reads as slow, with a shorter-period hint", () => {
    expect(friendlyVenueError("truemarkets-uat didn't answer within 10000 ms", "truemarkets-uat")).toContain("took too long");
  });
  test("a missing history reads as no history", () => {
    expect(friendlyVenueError("truemarkets-uat has no 1m bars for ETH/USDC", "truemarkets-uat")).toContain("no price history");
  });
  test("anything else is kept as the venue said it", () => {
    expect(friendlyVenueError("orb 2 is created", "x")).toBe("orb 2 is created");
  });
});
