import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Manifest } from "@agentix/spec";
import { checkReleaseUi } from "../../src/threads/ui";
import {
  buildApiKeyTokenRequest,
  candlesToBars,
  createTokenManager,
  instrumentsFromAssets,
  orderPayloadFrom,
  parseCredentials,
  quoteFromCandles,
  reportFromOrder,
  statementFromBalances,
  whyFrom,
  // @ts-expect-error untyped JS thread module
} from "../../../threads/truemarkets-uat/logic/truemarkets.js";

const THREAD_DIR = resolve(import.meta.dir, "../../../threads/truemarkets-uat");

async function generateP256KeyPair() {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const privateJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
  return { publicKey: pair.publicKey, privateJwk };
}

function fromBase64Url(b64u: string): Uint8Array {
  const b64 = b64u.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (b64u.length % 4)) % 4);
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

describe("truemarkets-uat manifest & Thread UI v1", () => {
  test("agx.json validates against @agentix/spec Manifest", () => {
    const raw = JSON.parse(readFileSync(resolve(THREAD_DIR, "agx.json"), "utf8"));
    const parsed = Manifest.parse(raw);
    expect(parsed.name).toBe("truemarkets-uat");
    expect(parsed.network?.id).toBe("truemarkets-uat");
    expect(parsed.network?.custody).toBe("thread");
    expect(parsed.hosts).toEqual(["https://api.uat.truemarkets.co", "https://uat.truemarkets.co"]);
    expect(parsed.capabilities?.simulated).toBe(true);
    expect(parsed.capabilities?.trade?.spot?.order_types).toEqual(["market", "limit"]);
  });

  test("ui/connect.html and ui/card.html pass Thread UI v1 sanitizer", () => {
    const raw = JSON.parse(readFileSync(resolve(THREAD_DIR, "agx.json"), "utf8"));
    const manifest = Manifest.parse(raw);
    const files = {
      "ui/connect.html": readFileSync(resolve(THREAD_DIR, "ui/connect.html")),
      "ui/card.html": readFileSync(resolve(THREAD_DIR, "ui/card.html")),
      "ui/orb.html": readFileSync(resolve(THREAD_DIR, "ui/orb.html")),
    };
    expect(() => checkReleaseUi(manifest, files)).not.toThrow();
  });
});

describe("truemarkets-uat ES256 auth & token lifecycle", () => {
  test("parseCredentials supports api_key_json and key_id + private_key fallback", () => {
    const jwk = { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d" };
    const fromJson = parseCredentials({ apiKeyJson: JSON.stringify({ key_id: "k1", private_key: jwk }) });
    expect(fromJson).toEqual({ key_id: "k1", private_key: jwk });

    const fromSplit = parseCredentials({ keyId: "k2", privateKey: JSON.stringify(jwk) });
    expect(fromSplit).toEqual({ key_id: "k2", private_key: jwk });

    expect(parseCredentials({})).toBeNull();
  });

  test("signEs256 produces a valid ECDSA P-256 SHA-256 base64url signature", async () => {
    const { publicKey, privateJwk } = await generateP256KeyPair();
    const req = await buildApiKeyTokenRequest({ key_id: "tm_key_123", private_key: privateJwk }, 1795500000);
    expect(req.key_id).toBe("tm_key_123");
    expect(req.timestamp).toBe(1795500000);
    expect(req.signature).not.toMatch(/[+/=]/);

    const sigBytes = fromBase64Url(req.signature);
    const ok = await crypto.subtle.verify(
      { name: "ECDSA", hash: "SHA-256" },
      publicKey,
      sigBytes,
      new TextEncoder().encode("tm_key_123.1795500000"),
    );
    expect(ok).toBe(true);
  });

  test("createTokenManager mints, caches, proactively refreshes, and falls back to re-mint", async () => {
    const { privateJwk } = await generateP256KeyPair();
    const creds = { key_id: "tm_key_abc", private_key: privateJwk };
    let now = 1_700_000_000_000;
    const calls: string[] = [];
    let refreshFails = false;

    const mockFetch = async (url: string) => {
      calls.push(url);
      if (url.endsWith("/v1/auth/api-key/token")) {
        return new Response(
          JSON.stringify({ access_token: `mint_${calls.length}`, refresh_token: `ref_${calls.length}`, expires_in: 120 }),
          { status: 200 },
        );
      }
      if (url.endsWith("/v1/auth/token/refresh")) {
        if (refreshFails) return new Response(JSON.stringify({ error: "expired" }), { status: 401 });
        return new Response(
          JSON.stringify({ access_token: `refreshed_${calls.length}`, refresh_token: `ref_${calls.length}`, expires_in: 120 }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const tm = createTokenManager({ fetchImpl: mockFetch as typeof fetch, nowMs: () => now });

    // 1. Initial mint
    const t1 = await tm.getAccessToken(creds);
    expect(t1).toBe("mint_1");
    expect(calls).toHaveLength(1);

    // 2. Cached hit (within TTL)
    now += 30_000;
    const t2 = await tm.getAccessToken(creds);
    expect(t2).toBe("mint_1");
    expect(calls).toHaveLength(1);

    // 3. Proactive refresh within 30s of expiry
    now += 70_000; // 100s elapsed of 120s TTL
    const t3 = await tm.getAccessToken(creds);
    expect(t3).toBe("refreshed_2");
    expect(calls[1]).toContain("/v1/auth/token/refresh");

    // 4. Refresh fails -> falls back to re-mint
    refreshFails = true;
    now += 100_000;
    const t4 = await tm.getAccessToken(creds);
    expect(t4).toBe("mint_4");
    expect(calls[2]).toContain("/v1/auth/token/refresh");
    expect(calls[3]).toContain("/v1/auth/api-key/token");
  });
});

describe("truemarkets-uat wire mappers (captured UAT fixtures)", () => {
  test("instrumentsFromAssets maps captured /v1/gateway/assets rows and filters stables", () => {
    const fixture = {
      data: [
        { id: "638739a8-d606-4212-ab1b-20f27b77dd21", symbol: "BTC", chain: null, decimals: 8, tradeable: true, stable: false, venue: "cefi", type: "spot" },
        { id: "1682d536-9813-4139-b588-c4345b63f5a7", symbol: "ETH", chain: "base", decimals: 18, tradeable: true, stable: false, venue: "defi", type: "spot" },
        { id: "3088f65a-20ce-4ced-a014-de1ef4f8490f", symbol: "ETH", chain: null, decimals: 8, tradeable: true, stable: false, venue: "cefi", type: "spot" },
        { id: "738ee7fb-6793-4f03-ab58-97e3415eff98", symbol: "USDC", chain: "arbitrum", decimals: 6, tradeable: false, stable: true, venue: "defi", type: "spot" },
      ],
    };
    const inst = instrumentsFromAssets(fixture);
    expect(inst.map((i: { assets: string[] }) => i.assets)).toEqual([
      ["truemarkets:BTC", "truemarkets:USDC"],
      ["truemarkets:ETH", "truemarkets:USDC"],
    ]);
  });

  test("candlesToBars and quoteFromCandles parse captured /v1/defi/market/prices/candles", () => {
    const fixture = {
      asset_id: "505531a8-d44b-4029-ba90-85c7e74ba6ee",
      symbol: "ETH",
      window: "1h",
      resolution: "5s",
      candles: [
        { t: "2026-11-25T10:47:50Z", open: "1643.86", high: "1643.86", low: "1643.86", close: "1643.86" },
        { t: "2026-11-25T10:47:55Z", open: "1643.86", high: "1644.10", low: "1643.50", close: "1644.00" },
        { t: "2026-11-25T10:48:15Z", open: "1644.15", high: "1644.15", low: "1644.14", close: "1644.14" },
      ],
    };
    const from = Date.parse("2026-11-25T10:47:00Z");
    const to = Date.parse("2026-11-25T10:49:00Z");
    const now = Date.parse("2026-11-25T10:50:00Z");

    const bars = candlesToBars(fixture, 60_000, from, to, now);
    expect(bars).toHaveLength(2);
    // The captured candles carry no `volume`: True Markets reports no trade sizes, so volume is unknown (null), not 0 (room.bar).
    expect(bars[0]).toEqual([Date.parse("2026-11-25T10:47:00Z"), 1643.86, 1644.1, 1643.5, 1644, null]);
    expect(bars[1]).toEqual([Date.parse("2026-11-25T10:48:00Z"), 1644.15, 1644.15, 1644.14, 1644.14, null]);

    const q = quoteFromCandles(fixture, now);
    expect(q?.bid).toBe("1644.14");
    expect(q?.ask).toBe("1644.14");
    expect(q?.simulated).toBe(true);
  });

  test("statementFromBalances, orderPayloadFrom, reportFromOrder, and whyFrom", () => {
    const stmt = statementFromBalances(
      { data: [{ symbol: "USDC", total: "10000.5", decimals: 6 }, { symbol: "ETH", total: "0", decimals: 8 }] },
      [],
      1795500000000,
    );
    expect(stmt.balances).toEqual([{ asset: "truemarkets:USDC", amount: "10000500000", decimals: 6 }]);

    const req = orderPayloadFrom({
      action_id: "act_1",
      assets: ["truemarkets:ETH", "truemarkets:USDC"],
      side: "buy",
      type: "limit",
      qty: { amount: "50000000", asset: "truemarkets:ETH", decimals: 8 },
      price: "1640.00",
    });
    expect(req).toEqual({
      client_order_id: "act_1",
      base_asset: "ETH",
      quote_asset: "USDC",
      side: "buy",
      order_type: "limit",
      quantity: "0.5",
      limit_price: "1640.00",
    });

    const rep = reportFromOrder(
      "act_1",
      { status: "filled", filled_quantity: "0.5", average_price: "1640.00" },
      { amount: "50000000", asset: "truemarkets:ETH", decimals: 8 },
    );
    expect(rep.state).toBe("filled");
    expect(rep.filled.amount).toBe("50000000");

    expect(whyFrom(401)).toEqual({ kind: "unauthorized" });
    expect(whyFrom(429, 5)).toEqual({ kind: "rate_limited", retry_after: 5000 });
    expect(whyFrom(503)).toEqual({ kind: "venue_down" });
    expect(whyFrom(400, 0, { message: "bad order" })).toEqual({ kind: "refused" });
  });
});
