import { describe, expect, test } from "bun:test";
import { buildCreateOrbBody, instanceSecretsQueryFn } from "./hooks/use-orbs";
import { compareDeploymentRequest } from "./hooks/use-deployments";
import { mapSectorAnalytics } from "./adapters/portfolio-analytics";
import api from "./client";

describe("app-to-host payload wiring", () => {
  test("buildCreateOrbBody strips sectorId and non-schema keys for z.strictObject CreateOrb", () => {
    const body = buildCreateOrbBody({
      sector_id: 1,
      sectorId: 1,
      name: "Paper Desk",
      network: "paper-net",
      extensions: ["paper-dex"],
      command_id: "orb:test-1234",
      extra_field: "should-not-pass",
    } as never);

    expect(body).toEqual({
      command_id: "orb:test-1234",
      sector_id: 1,
      name: "Paper Desk",
      network: "paper-net",
    });
    expect("sectorId" in body).toBe(false);
    expect("extensions" in body).toBe(false);
    expect("extra_field" in body).toBe(false);
  });

  test("instanceSecretsQueryFn reads GET /instances/:id/secrets { instance_id, thread, secrets }", async () => {
    const origGet = api.get;
    let capturedPath = "";
    api.get = (async (path: string) => {
      capturedPath = path;
      return {
        data: {
          instance_id: 9,
          thread: "binance-testnet",
          secrets: ["API_KEY", "API_SECRET"],
        },
      };
    }) as typeof api.get;
    try {
      const result = await instanceSecretsQueryFn(9);
      expect(capturedPath).toBe("/instances/9/secrets");
      expect(result).toEqual({
        instance_id: 9,
        thread: "binance-testnet",
        secrets: ["API_KEY", "API_SECRET"],
      });
    } finally {
      api.get = origGet;
    }
  });

  test("compareDeploymentRequest sends strictly { from, to } matching host Compare schema", async () => {
    const origPost = api.post;
    let capturedPath = "";
    let capturedBody: unknown = null;
    api.post = (async (path: string, body?: unknown) => {
      capturedPath = path;
      capturedBody = body;
      return { data: { ok: true } };
    }) as typeof api.post;
    try {
      await compareDeploymentRequest(7, { from: 1_700_000_000_000, to: 1_700_086_400_000 });
      expect(capturedPath).toBe("/deployments/7/compare");
      expect(capturedBody).toEqual({ from: 1_700_000_000_000, to: 1_700_086_400_000 });
    } finally {
      api.post = origPost;
    }
  });

  test("mapSectorAnalytics scales host /sectors/:id/value usd.amount and maps figures.win_rate", () => {
    const analytics = mapSectorAnalytics(
      1,
      { win_rate: { wins: 3, losses: 1, breakeven: 1 } },
      { usd: { asset: "fiat:usd", amount: "123450000000", decimals: 8 }, as_of: 1_700_000_000_000, source: "paper-net" },
    );
    expect(analytics.equity).toEqual({ available: true, value: 1234.5 });
    expect(analytics.win_rate.all_time).toEqual({
      available: true,
      value: { rate: 0.75, wins: 3, losses: 1, breakeven: 1, decided: 4 },
    });
  });
});
