import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as realKit from "../../../packages/sandbox/src/kit/thread.js";
import { schemaCheck } from "../../../host-old/src/infrastructure/declared";
import { checkPanelHtml, checkReleaseUi } from "../../../host-old/src/threads/ui";
import { decodeHeaderJson, encodeHeaderJson } from "../src/x402-signer";

const published: Array<{ room: string; items: unknown[]; opts?: Record<string, unknown> }> = [];

mock.module("agentix:thread", () => ({
  ...realKit,
  publish: (room: string, items: unknown[], opts?: Record<string, unknown>) => {
    published.push({ room, items, opts });
  },
}));

const worker = await import("../src/worker");
const { handleItems, handleLatestSignal, pollSignalOnce, readCredentials, SIGNAL_ROOM, SIGNAL_SERVER_URL } = worker;
const { checkBadge, verifyAgentCard } = await import("../src/mcp");
const { canonicalJson, sha256Hex } = await import("../src/audit");

const BUYER = "4EudPR463TiE2yBBJNLFsLHrrhCRB58K4nWjv9Vf6LyphDzYyf";
const SPONSOR = "4NRaCiFp1ErqMcDuULsBphwew13bRPrN7FrVPnxKjgLezeubLm";
const PAYTO = "4VwX21TXy21SgFGdeKQ7n5bT1JtmfiaR9jCEsSQzP1hVKZvdRX";
const PROVIDER_BADGE = "Pv3rF1dG8sNq2mLk7wXzT";
const PROVIDER_OWNER = "3ProviderOwnerTestAccount000000000000000000000000000";
const BUYER_BADGE = "JyP9TtQC3HCNrTYR3sc2T";
const TEST_PRIV_KEY = "1111111111111111111111111111111111111111111111111111111111111111";
const NETWORK = "ccd:4221332d34e1694168c2a0c0b3fd0f27";
const TX = "abcd1234txhash";
const NOW = 1_760_000_000_000;

const manifest = JSON.parse(readFileSync(join(import.meta.dir, "../agx.json"), "utf8"));

function makeStore() {
  const data = new Map<string, { value: string; version: number }>();
  return {
    async read(key: string) {
      const hit = data.get(key);
      return hit ? { value: hit.value, version: hit.version } : { value: null, version: 0 };
    },
    async put(key: string, value: string, expectedVersion?: number) {
      const prev = data.get(key)?.version ?? 0;
      if (expectedVersion !== undefined && expectedVersion !== prev) return false;
      data.set(key, { value, version: prev + 1 });
      return true;
    },
  };
}

function makeSecrets(map: Record<string, string>) {
  return {
    async get(name: string) {
      return map[name] ?? null;
    },
  };
}

/** A fake Concordium Agent Registry and a fake Modal signal server, recording what the thread asked of each. */
interface Net {
  healthBadge: string | null;
  healthCalls: number;
  valid: string[];
  checked: string[];
  owner: string;
  registryDown: boolean;
  signalCalls: number;
  signalHeaders: Array<Record<string, string>>;
  paymentSignatures: string[];
  unexpected: string[];
}

function newNet(over: Partial<Net> = {}): Net {
  return {
    healthBadge: PROVIDER_BADGE,
    healthCalls: 0,
    valid: [PROVIDER_BADGE],
    checked: [],
    owner: PROVIDER_OWNER,
    registryDown: false,
    signalCalls: 0,
    signalHeaders: [],
    paymentSignatures: [],
    unexpected: [],
    ...over,
  };
}

function installNet(net: Net): void {
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url === `${SIGNAL_SERVER_URL}/health`) {
      net.healthCalls++;
      return Response.json({ ok: true, providerBadge: net.healthBadge });
    }
    const check = /\/v1\/check-badge\/([^?]+)/.exec(url);
    if (check) {
      if (net.registryDown) throw new Error("registry offline");
      const badge = decodeURIComponent(check[1] ?? "");
      net.checked.push(badge);
      if (net.valid.includes(badge)) {
        return Response.json({ badge_valid: true, network: "testnet", on_chain: { owner_account: net.owner }, issues: [] });
      }
      return Response.json({ badge_valid: false, network: "testnet", issues: [{ severity: "error", message: "revoked" }] });
    }
    if (url.startsWith(`${SIGNAL_SERVER_URL}/v1/signal`)) {
      net.signalCalls++;
      const headers: Record<string, string> = Object.fromEntries(new Headers(init?.headers).entries());
      net.signalHeaders.push(headers);
      const paymentSig = headers["payment-signature"];
      if (!paymentSig) {
        return new Response("Payment Required", {
          status: 402,
          headers: {
            "PAYMENT-REQUIRED": encodeHeaderJson({
              x402Version: 2,
              resource: { url },
              accepts: [
                {
                  scheme: "exact",
                  network: NETWORK,
                  asset: "CCD",
                  amount: "10000",
                  payTo: PAYTO,
                  maxTimeoutSeconds: 60,
                  extra: { feePayer: SPONSOR, nonce: "1" },
                },
              ],
            }),
          },
        });
      }
      net.paymentSignatures.push(paymentSig);
      const decodedSig = decodeHeaderJson(paymentSig);
      if (!isSignedFromBuyer(decodedSig)) {
        return new Response("bad signature", { status: 402 });
      }
      return new Response(
        JSON.stringify({
          asset: "ETH",
          bias: "long",
          confidence: 0.87,
          price: 2045.5,
          // The server's own badge claim: the thread must replace it with the provider badge it verified itself.
          badge: "ServerChosenBadge",
          badge_verified: false,
          payment_tx_hash: TX,
          explorer_url: `https://testnet.ccdscan.io/?dcount=1&dentity=transaction&dhash=${TX}`,
          reason: "Momentum breakout confirmed",
        }),
        {
          status: 200,
          headers: {
            "content-type": "application/json",
            "PAYMENT-RESPONSE": encodeHeaderJson({ success: true, transaction: TX, network: NETWORK, payer: BUYER }),
          },
        },
      );
    }
    net.unexpected.push(url);
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;
}

function isSignedFromBuyer(decoded: unknown): boolean {
  if (typeof decoded !== "object" || decoded === null || !("payload" in decoded)) return false;
  const payload = decoded.payload;
  if (typeof payload !== "object" || payload === null || !("signedTransaction" in payload)) return false;
  const tx = payload.signedTransaction;
  if (typeof tx !== "object" || tx === null || !("header" in tx)) return false;
  const header = tx.header;
  return typeof header === "object" && header !== null && "sender" in header && header.sender === BUYER;
}

const originalFetch = globalThis.fetch;

beforeEach(() => {
  published.length = 0;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("Concordium Data Thread worker", () => {
  test("verifies the provider badge on Concordium before paying, then stamps and publishes the paid signal", async () => {
    const net = newNet();
    installNet(net);
    const store = makeStore();
    const env = {
      store,
      secrets: makeSecrets({ buyer_account: BUYER, buyer_private_key: TEST_PRIV_KEY, signal_asset: "ETH" }),
    };

    const entry = await pollSignalOnce(env, NOW);
    expect(entry).not.toBeNull();
    expect(net.healthCalls).toBe(1);
    expect(net.checked).toEqual([PROVIDER_BADGE]);
    expect(net.signalCalls).toBe(2);
    expect(net.paymentSignatures).toHaveLength(1);
    expect(net.signalHeaders[0]?.["x-agent-account"]).toBe(BUYER);
    expect(net.signalHeaders[0]?.["x-agent-badge"]).toBeUndefined();
    expect(net.unexpected).toEqual([]);

    expect(entry!.body.badge).toBe(PROVIDER_BADGE);
    expect(entry!.body.badge_verified).toBe(true);
    expect(entry!.body.payment_tx_hash).toBe(TX);

    expect(published).toHaveLength(1);
    expect(published[0]!.room).toBe(SIGNAL_ROOM);
    expect(published[0]!.items).toEqual([entry!.body]);
    expect(published[0]!.opts).toEqual({ time: NOW });

    const itemsRes = await handleItems({ topic: "signal", from: NOW - 1000, to: NOW + 1000 }, env);
    expect(itemsRes.items).toEqual([entry!]);
    expect(await handleLatestSignal({ asset: "ETH" }, env)).toEqual({ found: true, time: NOW, signal: entry!.body });
  });

  test("sends the buyer's own badge only when the buyer_badge secret is set", async () => {
    const net = newNet();
    installNet(net);
    const env = {
      store: makeStore(),
      secrets: makeSecrets({ buyer_account: BUYER, buyer_private_key: TEST_PRIV_KEY, buyer_badge: BUYER_BADGE }),
    };

    const entry = await pollSignalOnce(env, NOW);
    expect(entry).not.toBeNull();
    expect(net.signalHeaders[0]?.["x-agent-badge"]).toBe(BUYER_BADGE);
    expect(net.checked).toEqual([PROVIDER_BADGE]);
  });

  test("buys nothing and publishes nothing when the provider badge is not valid on Concordium", async () => {
    const net = newNet({ valid: [] });
    installNet(net);
    const store = makeStore();
    const env = { store, secrets: makeSecrets({ buyer_account: BUYER, buyer_private_key: TEST_PRIV_KEY }) };

    expect(await pollSignalOnce(env, NOW)).toBeNull();
    expect(net.signalCalls).toBe(0);
    expect(published).toHaveLength(0);

    const view = await statusViewOf(env);
    expect(view.badge_state).toBe("rejected");
    expect(view.status_note).toContain("not valid");
  });

  test("the provider_badge secret replaces /health discovery", async () => {
    const override = "OverrideBadgeXyz123456";
    const net = newNet({ healthBadge: "SomethingElse", valid: [override] });
    installNet(net);
    const env = {
      store: makeStore(),
      secrets: makeSecrets({ buyer_account: BUYER, buyer_private_key: TEST_PRIV_KEY, provider_badge: override }),
    };

    const entry = await pollSignalOnce(env, NOW);
    expect(entry?.body.badge).toBe(override);
    expect(net.healthCalls).toBe(0);
    expect(net.checked).toEqual([override]);
  });

  test("a signal server that advertises no badge is never paid", async () => {
    const net = newNet({ healthBadge: null });
    installNet(net);
    const env = { store: makeStore(), secrets: makeSecrets({ buyer_account: BUYER, buyer_private_key: TEST_PRIV_KEY }) };

    expect(await worker.resolveProviderBadge("")).toBeNull();
    expect(await pollSignalOnce(env, NOW)).toBeNull();
    expect(net.signalCalls).toBe(0);
    const view = await worker.buySignalView(env, NOW);
    expect(view.status_note).toBe("The signal server advertises no provider badge");
  });

  test("guards a sector without secrets and a wallet that is not connected", async () => {
    await expect(readCredentials({})).rejects.toMatchObject({ kind: "unauthorized" });
    expect(await pollSignalOnce({})).toBeNull();

    const net = newNet();
    installNet(net);
    expect(await pollSignalOnce({ store: makeStore(), secrets: makeSecrets({}) }, NOW)).toBeNull();
    expect(net.signalCalls).toBe(0);

    const bare = await worker.statusView({});
    expect(bare.wallet_label).toBe("Platform wallet unavailable here");
    expect(published).toHaveLength(0);
  });

  test("handles HTTP 400 from check-badge as badge_valid: false and recognizes match: true from verify_agent_card", async () => {
    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/v1/check-badge/")) {
        return new Response(JSON.stringify({ error: "bad_request", message: "invalid badge address" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/mcp")) {
        return Response.json({
          jsonrpc: "2.0",
          id: 1,
          result: {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  match: true,
                  on_chain_uri: "https://example.com/agent-card.json",
                  fetched: { http_status: 200 },
                }),
              },
            ],
          },
        });
      }
      throw new Error(`unexpected URL: ${url}`);
    }) as typeof fetch;

    const bad = await checkBadge("BadBadge123", "testnet");
    expect(bad).toEqual({
      badge: "BadBadge123",
      badge_valid: false,
      network: "testnet",
      issues: ["invalid badge address"],
    });

    const card = await verifyAgentCard({ token_id: "42", network: "testnet" });
    expect(card.verified).toBe(true);
    expect(card.token_id).toBe("42");
    expect(card.detail).toContain("uri=https://example.com/agent-card.json");
    expect(card.detail).toContain("http_status=200");
  });

  test("status, verify_provider and buy_signal all return the flat view-model the manifest declares", async () => {
    const net = newNet();
    installNet(net);
    const env = {
      store: makeStore(),
      secrets: makeSecrets({ buyer_account: BUYER, buyer_private_key: TEST_PRIV_KEY, signal_asset: "ETH" }),
    };
    const schema = manifest.tools.signal_status.output;
    const check = schemaCheck(schema);
    const declared = [...schema.required].sort();

    const fresh = await worker.statusView(env);
    expect(Object.keys(fresh).sort()).toEqual(declared);
    expect(check(fresh)).toBeNull();

    const verified = await worker.verifyProviderView(env, NOW);
    expect(Object.keys(verified).sort()).toEqual(declared);
    expect(check(verified)).toBeNull();

    const bought = await worker.buySignalView(env, NOW);
    expect(Object.keys(bought).sort()).toEqual(declared);
    expect(check(bought)).toBeNull();
    expect(bought.signal_count).toBe(1);
    expect(bought.has_signal).toBe(true);
    expect(bought.latest_asset).toBe("ETH");
    expect(bought.latest_bias).toBe("long");
    expect(bought.latest_price).toBe("2045.50");
    expect(bought.latest_confidence).toBe("87%");
    expect(bought.badge_state).toBe("verified");
    expect(bought.wallet_state).toBe("connected");
    expect(bought.buyer_account).toBe(BUYER);
    expect(bought.status_note).toContain("Bought a ETH long signal");
  });

  test("verify_provider checks the provider live, caches the verdict, and pays nothing", async () => {
    const net = newNet();
    installNet(net);
    const store = makeStore();
    const env = { store, secrets: makeSecrets({}) };

    const view = await worker.verifyProviderView(env, NOW);
    expect(view.badge_state).toBe("verified");
    expect(view.provider_badge).toBe(PROVIDER_BADGE);
    expect(view.owner_account).toBe(PROVIDER_OWNER);
    expect(view.status_note).toContain("verified on Concordium");
    expect(net.signalCalls).toBe(0);

    // The cached verdict answers a status call with no network at all.
    net.registryDown = true;
    const later = await statusViewOf(env);
    expect(later.badge_state).toBe("verified");
    expect(later.owner_account).toBe(PROVIDER_OWNER);
  });

  test("buy_signal without a connected wallet explains why and never calls the signal server", async () => {
    const net = newNet();
    installNet(net);
    const view = await worker.buySignalView({ store: makeStore(), secrets: makeSecrets({}) }, NOW);
    expect(view.status_note).toBe("Connect your platform wallet first");
    expect(view.wallet_state).toBe("disconnected");
    expect(net.healthCalls).toBe(0);
    expect(net.signalCalls).toBe(0);
  });

  test("export_audit returns a dossier whose SHA-256 checks out, lists the paid receipts, and never contains the private key", async () => {
    const net = newNet();
    installNet(net);
    const env = {
      store: makeStore(),
      secrets: makeSecrets({ buyer_account: BUYER, buyer_private_key: TEST_PRIV_KEY }),
    };
    expect(await pollSignalOnce(env, NOW)).not.toBeNull();

    const file = await worker.exportAudit(env, NOW + 60_000);
    expect(file.filename).toBe("concordium-eu-ai-act-audit.json");
    expect(file.mime).toBe("application/json");
    expect(file.content).not.toContain(TEST_PRIV_KEY);

    const dossier = JSON.parse(file.content);
    const { dossier_sha256: digest, ...body } = dossier;
    expect(digest).toBe(await sha256Hex(canonicalJson(body)));
    expect(dossier.receipt_count).toBe(1);
    expect(dossier.receipts[0].payment_tx_hash).toBe(TX);
    expect(dossier.receipts[0].badge).toBe(PROVIDER_BADGE);
    expect(dossier.provider.badge).toBe(PROVIDER_BADGE);
    expect(dossier.provider.live_check.status).toBe("verified");
    expect(dossier.provider.live_check.owner_account).toBe(PROVIDER_OWNER);
    expect(dossier.buyer.account).toBe(BUYER);
  });

  test("export_audit records an unreachable registry instead of hiding it", async () => {
    const net = newNet({ registryDown: true });
    installNet(net);
    const file = await worker.exportAudit({ store: makeStore(), secrets: makeSecrets({}) }, NOW);
    const dossier = JSON.parse(file.content);
    expect(dossier.provider.live_check.status).toBe("unreachable");
    expect(dossier.receipt_count).toBe(0);
  });

  test("ui/main.html and ui/connect.html pass the host's panel checker, and the checker refuses bad panels", () => {
    const files = {
      "ui/main.html": new Uint8Array(readFileSync(join(import.meta.dir, "../ui/main.html"))),
      "ui/connect.html": new Uint8Array(readFileSync(join(import.meta.dir, "../ui/connect.html"))),
    };
    expect(() => checkReleaseUi(manifest, files)).not.toThrow();
    expect(() => checkPanelHtml("<script>alert(1)</script>")).toThrow();
    expect(() => checkPanelHtml('<p onclick="x()">no</p>')).toThrow();
    expect(() => checkPanelHtml("<style>@media (min-width: 1px) { p { color: red } }</style><p>x</p>")).toThrow();
  });

  test("main.html binds only keys the view-model has, and its asks name declared tools", async () => {
    // Only the markup binds: the <style> block selects on data-state values, which are not keys.
    const html = readFileSync(join(import.meta.dir, "../ui/main.html"), "utf8").replace(/<style>[\s\S]*?<\/style>/, "");
    const viewKeys = new Set(Object.keys(await worker.statusView(undefined)));
    const bound = [...html.matchAll(/data-(?:bind|state|if)="([^"]+)"/g)].map((m) => m[1] ?? "");
    expect(bound.length).toBeGreaterThan(10);
    for (const key of bound) expect(viewKeys.has(key)).toBe(true);

    const asks = [...html.matchAll(/data-ask="([^"]+)"/g)].map((m) => m[1] ?? "").sort();
    expect(asks).toEqual(["connect", "download:export_audit", "tool:buy_signal", "tool:verify_provider"]);
    for (const ask of asks) {
      const tool = /^(?:tool|download):(.+)$/.exec(ask)?.[1];
      if (tool) expect(Object.keys(manifest.tools)).toContain(tool);
    }
    expect(manifest.ui.main.init).toBe("signal_status");
    expect(Object.keys(manifest.tools)).toContain(manifest.ui.main.init);

    const connect = readFileSync(join(import.meta.dir, "../ui/connect.html"), "utf8");
    expect([...connect.matchAll(/data-ask="([^"]+)"/g)].map((m) => m[1])).toEqual(["connect"]);
  });
});

/** The status view for a store and secrets, with no network: what the panel shows when it opens. */
async function statusViewOf(env: Parameters<typeof worker.statusView>[0]) {
  return worker.statusView(env);
}
