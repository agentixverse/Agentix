import { describe, expect, test } from "bun:test";
import type { SecretStore } from "../src/provider";
import { evm } from "../src/chain-types";
import { openfortProviderPlugin } from "../src/providers/openfort";

function makeMemorySecrets(): SecretStore {
  const map = new Map<string, string>();
  return {
    async get(k) {
      return map.get(k);
    },
    async set(k, v) {
      map.set(k, v);
    },
    async delete(k) {
      map.delete(k);
    },
  };
}

async function makeP256WalletSecret(): Promise<{ walletSecret: string; publicKey: CryptoKey }> {
  const pair = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    true,
    ["sign", "verify"],
  );
  const pkcs8 = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  const walletSecret = Buffer.from(pkcs8).toString("base64");
  return { walletSecret, publicKey: pair.publicKey };
}

function base64UrlToBytes(input: string): Uint8Array {
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  return new Uint8Array(Buffer.from(padded, "base64"));
}

async function verifyEs256Jwt(jwt: string, publicKey: CryptoKey): Promise<boolean> {
  const parts = jwt.split(".");
  if (parts.length !== 3) return false;
  const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  const signature = base64UrlToBytes(parts[2]!);
  return crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    publicKey,
    signature,
    signingInput,
  );
}

const DUMMY_SIG = "0x" + "11".repeat(32) + "22".repeat(32) + "1b";

describe("OpenfortEngineSession per-connection isolation (M1, P1)", () => {
  test("concurrent prepare() with authorizationList on session A and createAccount() on session B never cross keys or wallet secrets", async () => {
    const keyA = await makeP256WalletSecret();
    const keyB = await makeP256WalletSecret();

    interface CapturedRequest {
      method: string;
      path: string;
      authorization: string | null;
      walletAuth: string | null;
    }

    const captured: CapturedRequest[] = [];
    let releaseFirstSign!: () => void;
    const firstSignReleased = new Promise<void>((resolve) => {
      releaseFirstSign = resolve;
    });
    let firstSignArrived!: () => void;
    const waitForFirstSign = new Promise<void>((resolve) => {
      firstSignArrived = resolve;
    });
    let signCount = 0;

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        captured.push({
          method: req.method,
          path: url.pathname,
          authorization: req.headers.get("authorization"),
          walletAuth: req.headers.get("x-wallet-auth"),
        });

        if (url.pathname === "/v2/accounts/backend/acc-a/sign") {
          signCount++;
          if (signCount === 1) {
            firstSignArrived();
            await firstSignReleased;
          }
          return Response.json({ signature: DUMMY_SIG });
        }

        if (url.pathname === "/v2/accounts/backend") {
          // Session B's createAccount arrived while session A's first sign was in flight;
          // release session A's first sign so session A's second sign runs right after B's configure().
          releaseFirstSign();
          return Response.json({
            id: "acc-b",
            address: "0xbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
          });
        }

        return new Response("Not found", { status: 404 });
      },
    });

    try {
      const baseUrl = `http://127.0.0.1:${server.port}`;
      const sessionA = openfortProviderPlugin.connect({
        config: {
          apiSecretKey: "sk_test_session_a",
          walletSecret: keyA.walletSecret,
          baseUrl,
        },
        secrets: makeMemorySecrets(),
      });
      const sessionB = openfortProviderPlugin.connect({
        config: {
          apiSecretKey: "sk_test_session_b",
          walletSecret: keyB.walletSecret,
          baseUrl,
        },
        secrets: makeMemorySecrets(),
      });

      // Start session A's build() + sign() with an authorizationList (triggers 2 openfortSign calls)
      const unsignedA = await evm.build({
        network: "eip155:177",
        account: {
          providerRef: "acc-a",
          address: "0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
          family: "eip155",
          accountType: "eip7702",
        },
        payload: [
          {
            to: "0x3333333333333333333333333333333333333333",
            data: "0x",
            value: 1n,
          },
        ],
        authorization: [
          {
            address: "0x4444444444444444444444444444444444444444",
            chainId: 177,
            nonce: 0,
          },
        ],
      });
      const preparePromise = sessionA.sign!("eip155", unsignedA);

      // Wait until session A's first sign is in flight, then run session B's createAccount()
      await waitForFirstSign;
      const accountB = await sessionB.createAddress({
        chainType: "eip155",
        label: "session-b-account",
        idempotencyKey: "idem-b-1",
      });
      const signedA = await preparePromise;

      expect(accountB.providerRef).toBe("acc-b");
      expect(signedA.id).toBeDefined();

      const aRequests = captured.filter((r) => r.path === "/v2/accounts/backend/acc-a/sign");
      const bRequests = captured.filter((r) => r.path === "/v2/accounts/backend");

      expect(aRequests.length).toBe(2);
      expect(bRequests.length).toBe(1);

      for (const req of aRequests) {
        expect(req.authorization).toBe("Bearer sk_test_session_a");
        expect(req.walletAuth).toBeTruthy();
        expect(await verifyEs256Jwt(req.walletAuth!, keyA.publicKey)).toBe(true);
        expect(await verifyEs256Jwt(req.walletAuth!, keyB.publicKey)).toBe(false);
      }

      for (const req of bRequests) {
        expect(req.authorization).toBe("Bearer sk_test_session_b");
        expect(req.walletAuth).toBeTruthy();
        expect(await verifyEs256Jwt(req.walletAuth!, keyB.publicKey)).toBe(true);
        expect(await verifyEs256Jwt(req.walletAuth!, keyA.publicKey)).toBe(false);
      }
    } finally {
      server.stop(true);
    }
  });
});
