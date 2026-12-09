import { describe, expect, test } from "bun:test";
import { createBadgeGate } from "../src/badge-gate";
import {
  type PaymentPayload,
  type PaymentRequired,
  type PaymentRequirements,
  type SettleResponse,
  type SponsorFacilitator,
  TESTNET_NETWORK,
  validateSponsoredTransfer,
} from "../src/facilitator";
import { createSignalServerHandler } from "../src/server";
import { createSignalProvider } from "../src/signals";

const BUYER = "4EudPR463TiE2yBBJNLFsLHrrhCRB58K4nWjv9Vf6LyphDzYyf";
const SPONSOR = "4NRaCiFp1ErqMcDuULsBphwew13bRPrN7FrVPnxKjgLezeubLm";
const MERCHANT = "4VwX21TXy21SgFGdeKQ7n5bT1JtmfiaR9jCEsSQzP1hVKZvdRX";
const VALID_BADGE = "JyP9TtQC3HCNrTYR3sc2T";
const PROVIDER_BADGE = "Pv3rF1dG8sNq2mLk7wXzT";
// Odd spacing and a trailing newline on purpose: the route must return these exact bytes.
const AGENT_CARD_JSON = '{\n  "name":"Agentix Concordium Signal Provider",\n  "version": "0.1.0"\n}\n';
const DUMMY_SIG_HEX = "ab".repeat(64);
const DUMMY_TX_HASH = "cd".repeat(32);

function decodeB64Json<T>(value: string | null): T {
  if (!value) throw new Error("Missing header");
  return JSON.parse(Buffer.from(value, "base64").toString("utf8")) as T;
}

function encodeB64Json(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64");
}

function makeSignedPayload(overrides?: {
  amount?: string;
  toAddress?: string;
  sponsor?: string;
  expiry?: number;
  senderSig?: Record<string, Record<string, string>>;
}): PaymentPayload {
  const nowSec = Math.floor(Date.now() / 1000);
  return {
    x402Version: 2,
    payload: {
      signedTransaction: {
        version: 1,
        header: {
          sender: BUYER,
          nonce: "7",
          expiry: overrides?.expiry ?? nowSec + 115,
          executionEnergyAmount: "300",
          numSignatures: 1,
          sponsor: {
            account: overrides?.sponsor ?? SPONSOR,
            numSignatures: 1,
          },
        },
        payload: {
          type: "transfer",
          toAddress: overrides?.toAddress ?? MERCHANT,
          amount: overrides?.amount ?? "10000",
        },
        signatures: {
          sender: overrides?.senderSig ?? { "0": { "0": DUMMY_SIG_HEX } },
          sponsor: {},
        },
      },
    },
  };
}

interface TestServerOptions {
  agentCardJson?: string;
  providerBadge?: string;
  requireBuyerBadge?: boolean;
}

function createTestServer(opts: TestServerOptions = {}) {
  let badgeFetchCount = 0;
  const badgeGate = createBadgeGate({
    fetchImpl: async (input) => {
      badgeFetchCount++;
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith(`/${VALID_BADGE}`)) {
        return Response.json({
          badge_valid: true,
          token_id: 42,
          agent_uri: "https://agentixverse.tech/.well-known/agent-card.json",
          on_chain: { owner_account: BUYER },
          issues: [],
        });
      }
      return Response.json({
        badge_valid: false,
        issues: [{ severity: "error", field: "badge", message: "Badge not found on-chain" }],
      });
    },
  });

  const signals = createSignalProvider({
    fetchImpl: async () =>
      Response.json({
        error: [],
        result: {
          XETHZUSD: [
            [1700000000, "2000", "2010", "1995", "2000", "2001", "10", 5],
            [1700000300, "2000", "2015", "1998", "2005", "2004", "12", 6],
            [1700000600, "2005", "2020", "2000", "2010", "2009", "11", 7],
            [1700000900, "2010", "2025", "2005", "2015", "2014", "15", 8],
            [1700001200, "2015", "2030", "2010", "2020", "2019", "14", 9],
            [1700001500, "2020", "2050", "2018", "2045", "2040", "20", 12],
          ],
          last: 1700001500,
        },
      }),
  });

  const facilitator: SponsorFacilitator = {
    sponsorAddress: SPONSOR,
    async getNextNonce() {
      return 7n;
    },
    async verifyAndSettle(paymentPayload, requirements) {
      const check = validateSponsoredTransfer(paymentPayload, requirements, SPONSOR);
      if (!check.ok) {
        return {
          success: false,
          errorReason: check.errorReason,
          errorMessage: check.errorMessage,
          transaction: "",
          network: TESTNET_NETWORK,
        };
      }
      return {
        success: true,
        payer: check.tx.header.sender,
        transaction: DUMMY_TX_HASH,
        network: TESTNET_NETWORK,
        amount: requirements.amount,
      };
    },
  };

  const handler = createSignalServerHandler({
    badgeGate,
    signals,
    facilitator,
    payTo: MERCHANT,
    priceMicroCcd: "10000",
    agentCardJson: opts.agentCardJson,
    providerBadge: opts.providerBadge,
    requireBuyerBadge: opts.requireBuyerBadge,
  });

  return { handler, getBadgeFetchCount: () => badgeFetchCount };
}

describe("Concordium x402 Paid Signal Server (M1)", () => {
  test("GET /health returns server metadata with no provider badge or agent card configured", async () => {
    const { handler } = createTestServer();
    const res = await handler(new Request("http://localhost:8080/health"));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      network: TESTNET_NETWORK,
      sponsor: SPONSOR,
      payTo: MERCHANT,
      priceMicroCcd: "10000",
      providerBadge: null,
      agentCardUrl: null,
    });
  });

  test("GET /health advertises providerBadge and agentCardUrl once the agent card is configured", async () => {
    const { handler } = createTestServer({
      agentCardJson: AGENT_CARD_JSON,
      providerBadge: PROVIDER_BADGE,
    });
    const res = await handler(new Request("http://localhost:8080/health"));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      providerBadge: PROVIDER_BADGE,
      agentCardUrl: "http://localhost:8080/.well-known/agent-card.json",
    });
  });

  test("a blank PROVIDER_BADGE is treated as unset on /health", async () => {
    const { handler } = createTestServer({ providerBadge: "   " });
    const res = await handler(new Request("http://localhost:8080/health"));
    expect(await res.json()).toMatchObject({ providerBadge: null });
  });

  test("GET /.well-known/agent-card.json serves the configured card byte-for-byte with CORS and cache headers", async () => {
    const { handler } = createTestServer({ agentCardJson: AGENT_CARD_JSON });
    const res = await handler(new Request("http://localhost:8080/.well-known/agent-card.json"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
    expect(await res.text()).toBe(AGENT_CARD_JSON);
  });

  test("GET /.well-known/agent-card.json returns 404 JSON when no card is configured", async () => {
    const { handler } = createTestServer();
    const res = await handler(new Request("http://localhost:8080/.well-known/agent-card.json"));
    expect(res.status).toBe(404);
    expect(res.headers.get("content-type")).toBe("application/json; charset=utf-8");
    expect(res.headers.get("access-control-allow-origin")).toBe("*");
    expect(await res.json()).toMatchObject({ error: expect.stringContaining("not configured") });
  });

  test("refuses to start with an agent card that is not a JSON object", () => {
    expect(() => createTestServer({ agentCardJson: "not json" })).toThrow("not valid JSON");
    expect(() => createTestServer({ agentCardJson: "[1, 2, 3]" })).toThrow("must be a JSON object");
  });

  test("returns 403 when a supplied X-Agent-Badge is invalid, even though buyer badges are optional", async () => {
    const { handler } = createTestServer();
    const invalid = await handler(
      new Request("http://localhost:8080/v1/signal?asset=ETH", {
        headers: { "X-Agent-Badge": "BadBadge123" },
      }),
    );
    expect(invalid.status).toBe(403);
    expect(await invalid.json()).toMatchObject({
      issues: [{ message: expect.stringContaining("not found") }],
    });
  });

  test("default mode lets a buyer without a badge reach the 402 challenge", async () => {
    const { handler } = createTestServer({ providerBadge: PROVIDER_BADGE });
    const res = await handler(
      new Request("http://localhost:8080/v1/signal?asset=ETH", {
        headers: { "X-Agent-Account": BUYER },
      }),
    );
    expect(res.status).toBe(402);
    const decoded = decodeB64Json<PaymentRequired>(res.headers.get("PAYMENT-REQUIRED"));
    expect(decoded.accepts[0]?.payTo).toBe(MERCHANT);
    expect(decoded.accepts[0]?.extra).toEqual({ feePayer: SPONSOR, nonce: "7" });
  });

  test("default mode settles a badge-less buyer and reports the provider badge", async () => {
    const { handler } = createTestServer({ providerBadge: PROVIDER_BADGE });
    const res = await handler(
      new Request("http://localhost:8080/v1/signal?asset=ETH", {
        headers: {
          "X-Agent-Account": BUYER,
          "PAYMENT-SIGNATURE": encodeB64Json(makeSignedPayload()),
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      badge: PROVIDER_BADGE,
      badge_verified: false,
      provider_badge: PROVIDER_BADGE,
      payment_tx_hash: DUMMY_TX_HASH,
    });
  });

  test("an empty X-Agent-Badge counts as omitted in default mode", async () => {
    const { handler } = createTestServer();
    const res = await handler(
      new Request("http://localhost:8080/v1/signal?asset=ETH", {
        headers: { "X-Agent-Badge": "   ", "X-Agent-Account": BUYER },
      }),
    );
    expect(res.status).toBe(402);
  });

  test("requireBuyerBadge: true rejects a request without X-Agent-Badge with 403", async () => {
    const { handler } = createTestServer({
      requireBuyerBadge: true,
      providerBadge: PROVIDER_BADGE,
    });
    const res = await handler(
      new Request("http://localhost:8080/v1/signal?asset=ETH", {
        headers: {
          "X-Agent-Account": BUYER,
          "PAYMENT-SIGNATURE": encodeB64Json(makeSignedPayload()),
        },
      }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({
      error: expect.stringContaining("Verified by Concordium"),
      issues: [{ field: "X-Agent-Badge", message: "Missing X-Agent-Badge header" }],
    });
  });

  test("requireBuyerBadge: true still rejects an invalid badge and settles a valid one", async () => {
    const { handler } = createTestServer({ requireBuyerBadge: true });
    const invalid = await handler(
      new Request("http://localhost:8080/v1/signal?asset=ETH", {
        headers: { "X-Agent-Badge": "BadBadge123", "X-Agent-Account": BUYER },
      }),
    );
    expect(invalid.status).toBe(403);

    const valid = await handler(
      new Request("http://localhost:8080/v1/signal?asset=ETH", {
        headers: {
          "X-Agent-Badge": VALID_BADGE,
          "X-Agent-Account": BUYER,
          "PAYMENT-SIGNATURE": encodeB64Json(makeSignedPayload()),
        },
      }),
    );
    expect(valid.status).toBe(200);
    expect(await valid.json()).toMatchObject({ badge: VALID_BADGE, badge_verified: true });
  });

  test("a supplied buyer badge wins over the provider badge in the signal response", async () => {
    const { handler } = createTestServer({ providerBadge: PROVIDER_BADGE });
    const res = await handler(
      new Request("http://localhost:8080/v1/signal?asset=ETH", {
        headers: {
          "X-Agent-Badge": VALID_BADGE,
          "X-Agent-Account": BUYER,
          "PAYMENT-SIGNATURE": encodeB64Json(makeSignedPayload()),
        },
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      badge: VALID_BADGE,
      badge_verified: true,
      provider_badge: PROVIDER_BADGE,
    });
  });

  test("returns 400 when X-Agent-Account is missing or invalid", async () => {
    const { handler } = createTestServer();
    const res = await handler(
      new Request("http://localhost:8080/v1/signal?asset=ETH", {
        headers: { "X-Agent-Badge": VALID_BADGE },
      }),
    );
    expect(res.status).toBe(400);
  });

  test("returns 402 with v2 PAYMENT-REQUIRED header including feePayer and nonce, and caches badge", async () => {
    const { handler, getBadgeFetchCount } = createTestServer();

    const res = await handler(
      new Request("http://localhost:8080/v1/signal?asset=ETH", {
        headers: {
          "X-Agent-Badge": VALID_BADGE,
          "X-Agent-Account": BUYER,
        },
      }),
    );
    expect(res.status).toBe(402);

    const decoded = decodeB64Json<PaymentRequired>(res.headers.get("PAYMENT-REQUIRED"));
    expect(decoded.x402Version).toBe(2);
    expect(decoded.accepts).toHaveLength(1);
    expect(decoded.accepts[0]).toEqual({
      scheme: "exact",
      network: TESTNET_NETWORK,
      asset: "CCD",
      amount: "10000",
      payTo: MERCHANT,
      maxTimeoutSeconds: 120,
      extra: {
        feePayer: SPONSOR,
        nonce: "7",
      },
    });

    // Second request uses 60s badge cache
    await handler(
      new Request("http://localhost:8080/v1/signal?asset=ETH", {
        headers: {
          "X-Agent-Badge": VALID_BADGE,
          "X-Agent-Account": BUYER,
        },
      }),
    );
    expect(getBadgeFetchCount()).toBe(1);
  });

  test("returns 200 OK with PAYMENT-RESPONSE and live Kraken signal on valid sponsored tx", async () => {
    const { handler } = createTestServer();
    const sigHeader = encodeB64Json(makeSignedPayload());

    const res = await handler(
      new Request("http://localhost:8080/v1/signal?asset=ETH", {
        headers: {
          "X-Agent-Badge": VALID_BADGE,
          "X-Agent-Account": BUYER,
          "PAYMENT-SIGNATURE": sigHeader,
        },
      }),
    );
    expect(res.status).toBe(200);

    const paymentResp = decodeB64Json<SettleResponse>(res.headers.get("PAYMENT-RESPONSE"));
    expect(paymentResp.success).toBe(true);
    expect(paymentResp.transaction).toBe(DUMMY_TX_HASH);
    expect(paymentResp.payer).toBe(BUYER);

    const body = (await res.json()) as {
      asset: string;
      bias: string;
      confidence: number;
      price: number;
      badge: string;
      badge_verified: boolean;
      payment_tx_hash: string;
      explorer_url: string;
      reason: string;
    };
    expect(body.asset).toBe("ETH");
    expect(body.bias).toBe("long");
    expect(body.price).toBe(2045);
    expect(body.badge).toBe(VALID_BADGE);
    expect(body.badge_verified).toBe(true);
    expect(body.payment_tx_hash).toBe(DUMMY_TX_HASH);
    expect(body.explorer_url).toBe(
      `https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=${DUMMY_TX_HASH}`,
    );
  });

  test("rejects mismatched amount, recipient, sponsor, expiry, or missing signature with 402", async () => {
    const { handler } = createTestServer();

    const badCases: Array<{ name: string; payload: PaymentPayload; expectedReason: string }> = [
      { name: "amount", payload: makeSignedPayload({ amount: "9999" }), expectedReason: "amount_mismatch" },
      { name: "recipient", payload: makeSignedPayload({ toAddress: BUYER }), expectedReason: "recipient_mismatch" },
      { name: "sponsor", payload: makeSignedPayload({ sponsor: MERCHANT }), expectedReason: "sponsor_mismatch" },
      { name: "expired", payload: makeSignedPayload({ expiry: 1000 }), expectedReason: "invalid_expiry" },
      { name: "missing sig", payload: makeSignedPayload({ senderSig: {} }), expectedReason: "missing_sender_signature" },
    ];

    for (const tc of badCases) {
      const res = await handler(
        new Request("http://localhost:8080/v1/signal?asset=ETH", {
          headers: {
            "X-Agent-Badge": VALID_BADGE,
            "X-Agent-Account": BUYER,
            "PAYMENT-SIGNATURE": encodeB64Json(tc.payload),
          },
        }),
      );
      expect(res.status).toBe(402);
      const body = (await res.json()) as { errorReason: string };
      expect(body.errorReason).toBe(tc.expectedReason);
    }

    // Sender account mismatch between X-Agent-Account and signedTransaction.header.sender
    const mismatchRes = await handler(
      new Request("http://localhost:8080/v1/signal?asset=ETH", {
        headers: {
          "X-Agent-Badge": VALID_BADGE,
          "X-Agent-Account": MERCHANT,
          "PAYMENT-SIGNATURE": encodeB64Json(makeSignedPayload()),
        },
      }),
    );
    expect(mismatchRes.status).toBe(402);
    expect(((await mismatchRes.json()) as { errorReason: string }).errorReason).toBe(
      "sender_account_mismatch",
    );
  });

  test("signals.ts gracefully falls back to flat signal when Kraken is unreachable", async () => {
    const signals = createSignalProvider({
      fetchImpl: async () => {
        throw new Error("rate limited");
      },
    });
    const sig = await signals.computeSignal("ETH");
    expect(sig.bias).toBe("flat");
    expect(sig.price).toBe(0);
    expect(sig.reason).toContain("Fallback");
  });

  test("validateSponsoredTransfer rejects non-v2 payloads directly", () => {
    const reqs: PaymentRequirements = {
      scheme: "exact",
      network: TESTNET_NETWORK,
      asset: "CCD",
      amount: "10000",
      payTo: MERCHANT,
      maxTimeoutSeconds: 120,
      extra: { feePayer: SPONSOR },
    };
    const bad = { ...makeSignedPayload(), x402Version: 1 as unknown as 2 };
    const res = validateSponsoredTransfer(bad, reqs, SPONSOR);
    expect(res.ok).toBe(false);
  });
});
