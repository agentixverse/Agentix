import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { createPublicClient, http, parseTransaction, recoverTransactionAddress } from "viem";
import {
  localEnginePlugin,
  decryptLocalExportedKey,
} from "../src/engines/local";
import { openfortEnginePlugin } from "../src/engines/openfort";
import type { SecretStore } from "../src/engine";

function createMemorySecretStore(): SecretStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return {
    data,
    async get(key: string) {
      return data.get(key);
    },
    async set(key: string, value: string) {
      data.set(key, value);
    },
    async delete(key: string) {
      data.delete(key);
    },
  };
}

describe("local engine", () => {
  test("health, idempotent createAccount, prepare valid signed tx, and passphrase-encrypted exportKey", async () => {
    const secrets = createMemorySecretStore();
    const session = localEnginePlugin.connect({ config: {}, secrets });

    const health = await session.health();
    expect(health.ok).toBe(true);

    const acc1 = await session.createAccount({
      family: "eip155",
      label: "Treasury",
      idempotencyKey: "idem-local-1",
    });
    const acc2 = await session.createAccount({
      family: "eip155",
      label: "Treasury",
      idempotencyKey: "idem-local-1",
    });
    expect(acc1.address).toBe(acc2.address);
    expect(acc1.engineRef).toBe(acc2.engineRef);
    expect(acc1.address.startsWith("0x")).toBe(true);

    // Prepare EIP-1559 tx
    const prepared = await session.prepare({
      account: acc1,
      chain: "eip155:31337",
      calls: [
        {
          to: acc1.address,
          value: 0n,
          data: "0x",
        },
      ],
      nonce: 0,
      gasLimit: 21_000n,
      maxFeePerGas: 1_000_000_000n,
      maxPriorityFeePerGas: 1_000_000_000n,
    });

    expect(prepared.broadcast).toBe("host");
    expect(prepared.signedBytes).toBeDefined();
    expect(prepared.id).toBe(prepared.txHash!);

    const parsed = parseTransaction(prepared.signedBytes! as `0x02${string}`);
    expect(parsed.chainId).toBe(31337);
    const recovered = await recoverTransactionAddress({
      serializedTransaction: prepared.signedBytes as `0x02${string}`,
    });
    expect(recovered.toLowerCase()).toBe(acc1.address.toLowerCase());

    // Verify against real Anvil if available
    const anvil = Bun.spawn(
      ["/Users/kelvx/.foundry/bin/anvil", "--port", "18545", "--silent"],
      { stdout: "pipe", stderr: "pipe" },
    );
    try {
      // Wait for anvil to be ready
      const rpcUrl = "http://127.0.0.1:18545";
      const client = createPublicClient({ transport: http(rpcUrl) });
      for (let i = 0; i < 30; i++) {
        try {
          await client.getChainId();
          break;
        } catch {
          await Bun.sleep(100);
        }
      }
      // Fund the local account on Anvil and broadcast the prepared signedBytes
      await fetch(rpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "anvil_setBalance",
          params: [acc1.address, "0xde0b6b3a7640000"],
        }),
      });
      const sendHash = await client.sendRawTransaction({
        serializedTransaction: prepared.signedBytes!,
      });
      expect(sendHash.toLowerCase()).toBe(prepared.txHash!.toLowerCase());
    } finally {
      anvil.kill();
    }

    // Export key encrypted with passphrase — never plaintext
    const exported = await session.exportKey!({
      account: acc1,
      passphrase: "super-secret-passphrase",
    });
    expect(exported.mode).toBe("passphrase");
    const rawKey = await secrets.get(`wallet:local:key:${acc1.engineRef}`);
    expect(rawKey).toBeDefined();
    expect(exported.ciphertext).not.toContain(rawKey!);
    expect(JSON.stringify(exported)).not.toContain(rawKey!);

    const decrypted = decryptLocalExportedKey(exported, "super-secret-passphrase");
    expect(decrypted).toBe(rawKey! as `0x${string}`);
  });
});

describe("openfort engine (HTTP-edge mocked)", () => {
  test("sends X-Idempotency-Key on createAccount, checks health, and returns browser-sealed exportKey", async () => {
    const seenHeaders: Record<string, string | null> = {};
    const seenExportBody: Record<string, unknown> = {};
    const fakeSealedCiphertext = "U0VBTEVEX0JST1dTRVJfQ0lQSEVSVEVYVA==";

    const server = Bun.serve({
      port: 0,
      async fetch(req) {
        const url = new URL(req.url);
        if (req.method === "GET" && url.pathname === "/v2/accounts") {
          return Response.json({ object: "list", data: [] });
        }
        if (req.method === "POST" && url.pathname === "/v2/accounts/backend") {
          seenHeaders["x-idempotency-key"] = req.headers.get("x-idempotency-key");
          seenHeaders["authorization"] = req.headers.get("authorization");
          return Response.json({
            object: "account",
            id: "acc_mock_123",
            address: "0x1111111111111111111111111111111111111111",
            walletId: "pla_mock_123",
            chainType: "EVM",
            createdAt: 1700000000,
          });
        }
        if (
          req.method === "POST" &&
          url.pathname === "/v2/accounts/backend/acc_mock_123/export"
        ) {
          const body = (await req.json()) as Record<string, unknown>;
          Object.assign(seenExportBody, body);
          return Response.json({
            object: "exportedKey",
            encryptedPrivateKey: fakeSealedCiphertext,
          });
        }
        return new Response(
          JSON.stringify({ error: { message: `Unhandled ${req.method} ${url.pathname}` } }),
          { status: 404, headers: { "content-type": "application/json" } },
        );
      },
    });

    try {
      const { privateKey } = generateKeyPairSync("ec", {
        namedCurve: "prime256v1",
      });
      const walletSecretDerBase64 = privateKey
        .export({ type: "pkcs8", format: "der" })
        .toString("base64");

      const secrets = createMemorySecretStore();
      const session = openfortEnginePlugin.connect({
        config: {
          apiSecretKey: "sk_test_mock_key",
          walletSecret: walletSecretDerBase64,
          baseUrl: `http://127.0.0.1:${server.port}`,
        },
        secrets,
      });

      const health = await session.health();
      expect(health.ok).toBe(true);

      const account = await session.createAccount({
        family: "eip155",
        label: "Treasury",
        idempotencyKey: "idem-openfort-42",
      });
      expect(account.engineRef).toBe("acc_mock_123");
      expect(account.address).toBe("0x1111111111111111111111111111111111111111");
      expect(seenHeaders["x-idempotency-key"]).toBe("idem-openfort-42");

      const browserPubKey = "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtest";
      const exported = await session.exportKey!({
        account,
        browserPublicKey: browserPubKey,
      });
      expect(exported.mode).toBe("browser-sealed");
      expect(exported.ciphertext).toBe(fakeSealedCiphertext);
      expect(seenExportBody["encryptionKey"]).toBe(browserPubKey);
    } finally {
      server.stop(true);
    }
  });
});
