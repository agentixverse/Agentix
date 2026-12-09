import { readFileSync } from "node:fs";
import { createBadgeGate, type BadgeGate } from "./badge-gate";
import {
  ConcordiumGrpcFacilitator,
  isValidConcordiumAddress,
  type PaymentPayload,
  type PaymentRequired,
  type PaymentRequirements,
  type SettleResponse,
  type SignableV1Transaction,
  type SponsorFacilitator,
  TESTNET_NETWORK,
} from "./facilitator";
import { createSignalProvider, type SignalProvider } from "./signals";
import { parseWalletExport } from "./wallet-export";

export interface SignalServerDeps {
  badgeGate: BadgeGate;
  signals: SignalProvider;
  facilitator: SponsorFacilitator;
  payTo: string;
  priceMicroCcd?: string;
  network?: string;
  /** agent-card.json text, served byte-for-byte at AGENT_CARD_ROUTE. Omit or leave blank to disable. */
  agentCardJson?: string;
  /** This Signal Provider's Concordium CIS-8004 badge: advertised on /health, default `badge` for buyers without one. */
  providerBadge?: string;
  /** When true, a request without X-Agent-Badge gets 403 (strict mutual mode). Defaults to false. */
  requireBuyerBadge?: boolean;
}

const AGENT_CARD_ROUTE = "/.well-known/agent-card.json";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function optionalAgentCard(raw: string | undefined): string | null {
  if (raw === undefined || raw.trim() === "") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("agentCardJson is not valid JSON");
  }
  if (!isRecord(parsed)) {
    throw new Error("agentCardJson must be a JSON object");
  }
  return raw;
}

function encodeBase64Json(obj: unknown): string {
  return Buffer.from(JSON.stringify(obj), "utf8").toString("base64");
}

function decodeBase64Json(headerValue: string): unknown {
  const normalized = headerValue.replace(/-/g, "+").replace(/_/g, "/");
  const jsonStr = Buffer.from(normalized, "base64").toString("utf8");
  return JSON.parse(jsonStr);
}

function parseSignatureMap(raw: unknown): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  if (!isRecord(raw)) return out;
  for (const [credIdx, inner] of Object.entries(raw)) {
    if (!isRecord(inner)) continue;
    const keyMap: Record<string, string> = {};
    for (const [keyIdx, sig] of Object.entries(inner)) {
      if (typeof sig === "string") keyMap[keyIdx] = sig;
    }
    out[credIdx] = keyMap;
  }
  return out;
}

function parsePaymentPayload(raw: unknown): PaymentPayload | null {
  if (!isRecord(raw) || raw.x402Version !== 2) return null;
  if (!isRecord(raw.payload) || !isRecord(raw.payload.signedTransaction)) return null;
  const st = raw.payload.signedTransaction;
  if (st.version !== 1 || !isRecord(st.header) || !isRecord(st.payload) || !isRecord(st.signatures)) {
    return null;
  }
  const h = st.header;
  const p = st.payload;
  if (
    typeof h.sender !== "string" ||
    (typeof h.nonce !== "number" && typeof h.nonce !== "string") ||
    typeof h.expiry !== "number" ||
    !isRecord(h.sponsor) ||
    typeof h.sponsor.account !== "string"
  ) {
    return null;
  }
  if (
    p.type !== "transfer" ||
    typeof p.toAddress !== "string" ||
    typeof p.amount !== "string"
  ) {
    return null;
  }

  const signedTransaction: SignableV1Transaction = {
    version: 1,
    header: {
      sender: h.sender,
      nonce: h.nonce,
      expiry: h.expiry,
      ...(typeof h.executionEnergyAmount === "number" ||
      typeof h.executionEnergyAmount === "string"
        ? { executionEnergyAmount: h.executionEnergyAmount }
        : {}),
      ...(typeof h.numSignatures === "number" ? { numSignatures: h.numSignatures } : {}),
      sponsor: {
        account: h.sponsor.account,
        ...(typeof h.sponsor.numSignatures === "number"
          ? { numSignatures: h.sponsor.numSignatures }
          : {}),
      },
    },
    payload: {
      type: "transfer",
      toAddress: p.toAddress,
      amount: p.amount,
    },
    signatures: {
      sender: parseSignatureMap(st.signatures.sender),
      sponsor: parseSignatureMap(st.signatures.sponsor),
    },
  };

  return {
    x402Version: 2,
    payload: { signedTransaction },
  };
}

function jsonResponse(
  data: unknown,
  status = 200,
  extraHeaders?: Record<string, string>,
): Response {
  const headers = new Headers(extraHeaders);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(data), { status, headers });
}

export function createSignalServerHandler(
  deps: SignalServerDeps,
): (req: Request) => Promise<Response> {
  const network = deps.network ?? TESTNET_NETWORK;
  const priceMicroCcd = deps.priceMicroCcd ?? "10000";
  const agentCard = optionalAgentCard(deps.agentCardJson);
  const providerBadge = deps.providerBadge?.trim() || null;
  const requireBuyerBadge = deps.requireBuyerBadge === true;

  return async function handleRequest(req: Request): Promise<Response> {
    const url = new URL(req.url);

    if (url.pathname === AGENT_CARD_ROUTE && req.method === "GET") {
      if (agentCard === null) {
        return jsonResponse(
          { error: "Agent card not configured" },
          404,
          { "access-control-allow-origin": "*" },
        );
      }
      return new Response(agentCard, {
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
          "access-control-allow-origin": "*",
          "cache-control": "public, max-age=60",
        },
      });
    }

    if (url.pathname === "/health" && req.method === "GET") {
      const proto = req.headers.get("x-forwarded-proto")?.split(",")[0]?.trim();
      const publicUrl = new URL(AGENT_CARD_ROUTE, url);
      if (proto === "https" || proto === "http") {
        publicUrl.protocol = `${proto}:`;
      }
      return jsonResponse({
        ok: true,
        network,
        sponsor: deps.facilitator.sponsorAddress,
        payTo: deps.payTo,
        priceMicroCcd,
        providerBadge,
        agentCardUrl: agentCard === null ? null : publicUrl.toString(),
      });
    }

    if (url.pathname === "/v1/signal" && req.method === "GET") {
      // 1. Buyer badge: verified whenever supplied; required only in strict mode.
      const buyerBadge = req.headers.get("x-agent-badge")?.trim() ?? "";
      let buyerBadgeVerified = false;
      if (buyerBadge) {
        const badgeCheck = await deps.badgeGate.checkBadge(buyerBadge);
        if (!badgeCheck.valid) {
          return jsonResponse(
            {
              error: "Verified by Concordium badge required",
              issues: badgeCheck.issues,
            },
            403,
          );
        }
        buyerBadgeVerified = true;
      } else if (requireBuyerBadge) {
        return jsonResponse(
          {
            error: "Verified by Concordium badge required",
            issues: [
              {
                severity: "error",
                field: "X-Agent-Badge",
                message: "Missing X-Agent-Badge header",
              },
            ],
          },
          403,
        );
      }

      // 2. Read buyer Concordium account & fetch next nonce
      const buyerAccount = req.headers.get("x-agent-account")?.trim() ?? "";
      if (!buyerAccount || !isValidConcordiumAddress(buyerAccount)) {
        return jsonResponse(
          {
            error: "Valid X-Agent-Account header (50-char Concordium base58 address) is required",
          },
          400,
        );
      }

      let nextNonce: bigint;
      try {
        nextNonce = await deps.facilitator.getNextNonce(buyerAccount);
      } catch (err) {
        return jsonResponse(
          {
            error: `Failed to fetch account nonce: ${err instanceof Error ? err.message : String(err)}`,
          },
          502,
        );
      }

      const requirements: PaymentRequirements = {
        scheme: "exact",
        network,
        asset: "CCD",
        amount: priceMicroCcd,
        payTo: deps.payTo,
        maxTimeoutSeconds: 120,
        extra: {
          feePayer: deps.facilitator.sponsorAddress,
          nonce: nextNonce.toString(),
        },
      };

      const paymentRequired: PaymentRequired = {
        x402Version: 2,
        resource: {
          url: url.toString(),
          description: "Concordium x402 Paid Market Signal",
          mimeType: "application/json",
        },
        accepts: [requirements],
      };

      // 3. Check for PAYMENT-SIGNATURE (or legacy X-PAYMENT)
      const paymentSigHeader =
        req.headers.get("payment-signature") ?? req.headers.get("x-payment");
      if (!paymentSigHeader) {
        return jsonResponse(
          {
            error: "Payment Required",
            x402Version: 2,
            accepts: paymentRequired.accepts,
          },
          402,
          {
            "PAYMENT-REQUIRED": encodeBase64Json(paymentRequired),
          },
        );
      }

      // 4. Decode & validate sender match, then settle Protocol-10 sponsored transaction
      let rawDecoded: unknown;
      try {
        rawDecoded = decodeBase64Json(paymentSigHeader);
      } catch {
        return jsonResponse(
          {
            error: "Invalid PAYMENT-SIGNATURE header encoding",
            errorReason: "malformed_payment_header",
          },
          402,
          {
            "PAYMENT-REQUIRED": encodeBase64Json(paymentRequired),
          },
        );
      }

      const decoded = parsePaymentPayload(rawDecoded);
      if (!decoded) {
        return jsonResponse(
          {
            error: "Malformed x402 v2 payment payload",
            errorReason: "invalid_transaction_format",
          },
          402,
          {
            "PAYMENT-REQUIRED": encodeBase64Json(paymentRequired),
          },
        );
      }

      if (decoded.payload.signedTransaction.header.sender !== buyerAccount) {
        return jsonResponse(
          {
            error: "Signed transaction sender does not match X-Agent-Account header",
            errorReason: "sender_account_mismatch",
          },
          402,
          {
            "PAYMENT-REQUIRED": encodeBase64Json(paymentRequired),
          },
        );
      }

      let settle: SettleResponse;
      try {
        settle = await deps.facilitator.verifyAndSettle(decoded, requirements);
      } catch (err) {
        return jsonResponse(
          {
            error: `Facilitator settlement error: ${err instanceof Error ? err.message : String(err)}`,
          },
          502,
        );
      }

      if (!settle.success) {
        return jsonResponse(
          {
            error: settle.errorMessage ?? "Payment verification or settlement failed",
            errorReason: settle.errorReason ?? "settlement_failed",
          },
          402,
          {
            "PAYMENT-REQUIRED": encodeBase64Json(paymentRequired),
          },
        );
      }

      // 5. Compute live market signal and return 200 OK + PAYMENT-RESPONSE
      const asset = url.searchParams.get("asset") ?? "ETH";
      const signal = await deps.signals.computeSignal(asset);

      return jsonResponse(
        {
          asset: signal.asset,
          bias: signal.bias,
          confidence: signal.confidence,
          price: signal.price,
          badge: buyerBadge || providerBadge || "",
          badge_verified: buyerBadgeVerified,
          provider_badge: providerBadge ?? "",
          payment_tx_hash: settle.transaction,
          explorer_url: `https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=${settle.transaction}`,
          reason: signal.reason,
        },
        200,
        {
          "PAYMENT-RESPONSE": encodeBase64Json(settle),
        },
      );
    }

    return jsonResponse({ error: "Not Found" }, 404);
  };
}

if (import.meta.main) {
  const port = Number(process.env.PORT ?? 8080);
  const hostname = process.env.HOST ?? "0.0.0.0";
  const priceMicroCcd = process.env.SIGNAL_PRICE_MICRO_CCD ?? "10000";

  let sponsorAddress = process.env.SPONSOR_ACCOUNT ?? "";
  let sponsorPrivateKeyHex = process.env.SPONSOR_PRIVATE_KEY ?? "";

  const walletExportJson = process.env.SPONSOR_WALLET_EXPORT;
  const walletExportPath = process.env.SPONSOR_WALLET_PATH;
  if (walletExportJson) {
    const parsed = parseWalletExport(walletExportJson);
    sponsorAddress = parsed.address;
    sponsorPrivateKeyHex = parsed.signKey;
  } else if (walletExportPath) {
    const parsed = parseWalletExport(readFileSync(walletExportPath, "utf8"));
    sponsorAddress = parsed.address;
    sponsorPrivateKeyHex = parsed.signKey;
  }

  const payTo = process.env.MERCHANT_ACCOUNT ?? sponsorAddress;
  if (!sponsorAddress || !sponsorPrivateKeyHex || !payTo) {
    console.error(
      "Missing sponsor credentials: set SPONSOR_WALLET_EXPORT (or SPONSOR_WALLET_PATH) and MERCHANT_ACCOUNT",
    );
    process.exit(1);
  }

  const facilitator = new ConcordiumGrpcFacilitator({
    sponsorAddress,
    sponsorPrivateKeyHex,
  });

  const inlineAgentCard = process.env.AGENT_CARD_JSON;
  const agentCardPath = process.env.AGENT_CARD_PATH?.trim();
  let agentCardJson: string | undefined;
  if (inlineAgentCard?.trim()) {
    agentCardJson = inlineAgentCard;
  } else if (agentCardPath) {
    agentCardJson = readFileSync(agentCardPath, "utf8");
  }
  const providerBadge = process.env.PROVIDER_BADGE?.trim() || undefined;
  const requireBuyerBadge = /^(1|true)$/i.test(process.env.REQUIRE_BUYER_BADGE?.trim() ?? "");

  const handler = createSignalServerHandler({
    badgeGate: createBadgeGate(),
    signals: createSignalProvider(),
    facilitator,
    payTo,
    priceMicroCcd,
    agentCardJson,
    providerBadge,
    requireBuyerBadge,
  });

  const server = Bun.serve({
    hostname,
    port,
    idleTimeout: 120,
    fetch: handler,
  });

  console.log(
    JSON.stringify({
      event: "concordium_x402.listening",
      hostname,
      port: server.port,
      network: TESTNET_NETWORK,
      sponsor: sponsorAddress,
      payTo,
      priceMicroCcd,
      providerBadge: providerBadge ?? null,
      agentCard: agentCardJson !== undefined,
      requireBuyerBadge,
    }),
  );
}
