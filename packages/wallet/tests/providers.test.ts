import { describe, expect, test } from "bun:test";
import { generateKeyPairSync } from "node:crypto";
import { createPublicClient, http, parseTransaction, recoverTransactionAddress } from "viem";
import { evm } from "../src/chain-types";
import {
  localProviderPlugin,
  decryptLocalExportedKey,
} from "../src/providers/local";
import { openfortProviderPlugin } from "../src/providers/openfort";
import type { SecretStore } from "../src/provider";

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
    const session = localProviderPlugin.connect({ config: {}, secrets });

    const health = await session.health();
    expect(health.ok).toBe(true);

    const acc1 = await session.createAddress({
      chainType: "eip155",
      label: "Treasury",
      idempotencyKey: "idem-local-1",
    });
    const acc2 = await session.createAddress({
      chainType: "eip155",
      label: "Treasury",
      idempotencyKey: "idem-local-1",
    });
    expect(acc1.address).toBe(acc2.address);
    expect(acc1.providerRef).toBe(acc2.providerRef);
    expect(acc1.address.startsWith("0x")).toBe(true);

    // Build + sign EIP-1559 tx
    const unsigned = await evm.build({
      account: acc1,
      network: "eip155:31337",
      payload: [
        {
          to: acc1.address,
          value: 0n,
          data: "0x",
        },
      ],
      nonce: 0,
      fees: {
        gasLimit: 21_000n,
        maxFeePerGas: 1_000_000_000n,
        maxPriorityFeePerGas: 1_000_000_000n,
      },
    });
    const signed = await session.sign!("eip155", unsigned);

    expect(signed.signedBytes).toBeDefined();
    expect(signed.id).toBeDefined();

    const parsed = parseTransaction(signed.signedBytes as `0x02${string}`);
    expect(parsed.chainId).toBe(31337);
    const recovered = await recoverTransactionAddress({
      serializedTransaction: signed.signedBytes as `0x02${string}`,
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
        serializedTransaction: signed.signedBytes,
      });
      expect(sendHash.toLowerCase()).toBe(signed.id.toLowerCase());
    } finally {
      anvil.kill();
    }

    // Export key encrypted with passphrase — never plaintext
    const exported = await session.exportKey!({
      account: acc1,
      passphrase: "super-secret-passphrase",
    });
    expect(exported.mode).toBe("passphrase");
    const rawKey = await secrets.get(`wallet:local:key:${acc1.providerRef}`);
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
      const session = openfortProviderPlugin.connect({
        config: {
          apiSecretKey: "sk_test_mock_key",
          walletSecret: walletSecretDerBase64,
          baseUrl: `http://127.0.0.1:${server.port}`,
        },
        secrets,
      });

      const health = await session.health();
      expect(health.ok).toBe(true);

      const account = await session.createAddress({
        chainType: "eip155",
        label: "Treasury",
        idempotencyKey: "idem-openfort-42",
      });
      expect(account.providerRef).toBe("acc_mock_123");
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

  test("evm.build() + local.sign() is byte-identical to prior prepare() for single, batch, and 7702-auth", async () => {
    const PK = "0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80";
    const ADDR = "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266" as const;
    const REF = `local_${ADDR.toLowerCase()}`;
    const secrets = createMemorySecretStore();
    await secrets.set(`wallet:local:key:${REF}`, PK);
    const session = localProviderPlugin.connect({ config: {}, secrets });
    const account = { providerRef: REF, address: ADDR, family: "eip155" as const, accountType: "eip7702" as const };

    const single = await session.sign!(
      "eip155",
      await evm.build({
        account,
        network: "eip155:177",
        payload: [{ to: "0x1111111111111111111111111111111111111111", data: "0x", value: 1000n }],
        nonce: 7,
      }),
    );
    expect(single.id).toBe("0x107106472e9b20977f003d326c28951c988075f41c71cfa312888fc71fd91850");
    expect(single.signedBytes).toBe(
      "0x02f86d81b107843b9aca00843b9aca008252089411111111111111111111111111111111111111118203e880c080a05fb34196c5aa6e12eb5c0428ff6fc8cbf25ab0d98417d4e4122b9665871fca0ea07aa43cbb39f9eb9c43e54cc146fb92f1c298f77ca3e00daa664c8567c17b3c5e",
    );

    const batch = await session.sign!(
      "eip155",
      await evm.build({
        account,
        network: "eip155:177",
        payload: [
          { to: "0x1111111111111111111111111111111111111111", data: "0xdeadbeef", value: 0n },
          { to: "0x2222222222222222222222222222222222222222", data: "0x", value: 5n },
        ],
        nonce: 8,
      }),
    );
    expect(batch.id).toBe("0x233a699184c289a9077825dc7471b55df435b7a811cee86ce5f36bed5a80d8db");
    expect(batch.signedBytes).toBe(
      "0x02f9027281b108843b9aca00843b9aca008307a12094f39fd6e51aad88f6f4ce6ab8827279cfffb9226680b90204e9ae5c530100000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000001a000000000000000000000000000000000000000000000000000000000000000200000000000000000000000000000000000000000000000000000000000000002000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000000e00000000000000000000000001111111111111111111111111111111111111111000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000004deadbeef000000000000000000000000000000000000000000000000000000000000000000000000000000002222222222222222222222222222222222222222000000000000000000000000000000000000000000000000000000000000000500000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000000c080a002463b2d23c72768557018d0893e7d92e955b47dfeafe44ec2b5ca43332ee83aa06b8fd0abd7dff02228ea2ea521310c4ee622880d919da462e4e28b3485b2c721",
    );

    const auth = await session.sign!(
      "eip155",
      await evm.build({
        account,
        network: "eip155:177",
        payload: [{ to: "0x1111111111111111111111111111111111111111", data: "0xdeadbeef", value: 0n }],
        nonce: 9,
        authorization: [{ chainId: 177, address: "0x4444444444444444444444444444444444444444", nonce: 10 }],
      }),
    );
    expect(auth.id).toBe("0xf30c7db8105d26e8a56c8f700e943a2bb4e7426d05842ca8778383fc4bde9edc");
    expect(auth.signedBytes).toBe(
      "0x04f9023181b109843b9aca00843b9aca008307a12094f39fd6e51aad88f6f4ce6ab8827279cfffb9226680b90164e9ae5c530100000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000004000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000000100000000000000000000000000000000000000000000000000000000000000200000000000000000000000001111111111111111111111111111111111111111000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000600000000000000000000000000000000000000000000000000000000000000004deadbeef00000000000000000000000000000000000000000000000000000000c0f85df85b81b19444444444444444444444444444444444444444440a80a08bac29baf99b0545b7fc1a8cf325deddfccd7f553f071263f7ba2d11c5ee8935a0609b6cd4a88f4f26dfa3fb70cc020b2d9bbb687835b7d7fce72bcee8321efd3180a092d5571ef7f11b05390604befb4e5b246ef6353112b698f360cb2549174d0413a04784497ffaebb2e3e6ceb46e9b3920c34b890659b74c4ef6f10cf15a99ab19c7",
    );
  });
});
