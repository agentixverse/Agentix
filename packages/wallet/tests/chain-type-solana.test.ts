import { describe, expect, test } from "bun:test";
import {
  chainTypeOf,
  decryptLocalExportedKey,
  listChainTypes,
  localProviderPlugin,
  openfortProviderPlugin,
  solana,
  SOLANA_LIGHTHOUSE_PROGRAM,
  SOLANA_NATIVE_MINT,
  SOLANA_SYSTEM_PROGRAM,
  SOLANA_TOKEN_PROGRAM,
  WalletSignRefused,
  zerodevProviderPlugin,
  type Caip2,
  type Hex,
  type SecretStore,
  type UnsignedEvmTx,
} from "../src";

const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const SOLANA_MAINNET: Caip2 = `solana:${MAINNET_GENESIS}`;
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const ORCA_PROGRAM = "whirLbMiicVdio4qvUfM5KAg6Ct8VwpYzGff3uctyCc";

function makeMemorySecrets(): SecretStore {
  const map = new Map<string, string>();
  return {
    async get(k) { return map.get(k); },
    async set(k, v) { map.set(k, v); },
    async delete(k) { map.delete(k); },
  };
}

describe("12.3l M2–M3: chain-types/solana & local engine ed25519 keys", () => {
  test("registry registers solana alongside eip155", () => {
    const namespaces = listChainTypes().map((c) => c.namespace);
    expect(namespaces).toContain("eip155");
    expect(namespaces).toContain("solana");
    expect(chainTypeOf(SOLANA_MAINNET).namespace).toBe("solana");
  });

  test("base58 addresses are validated and never re-cased; native: and spl: round-trip", () => {
    expect(solana.parseAddress(USDC_MINT)).toBe(USDC_MINT);
    expect(solana.formatAddress(USDC_MINT)).toBe(USDC_MINT);
    expect(() => solana.parseAddress("0x1111111111111111111111111111111111111111")).toThrow();

    const nativeAsset = solana.assetOf(`native:${SOLANA_MAINNET}`);
    expect(nativeAsset).toEqual({ network: SOLANA_MAINNET, kind: "native" });
    expect(solana.assetName(nativeAsset!)).toBe(`native:${SOLANA_MAINNET}`);

    const splAsset = solana.assetOf(`spl:${SOLANA_MAINNET}:${USDC_MINT}`);
    expect(splAsset).toEqual({ network: SOLANA_MAINNET, kind: "token", address: USDC_MINT });
    expect(solana.assetName(splAsset!)).toBe(`spl:${SOLANA_MAINNET}:${USDC_MINT}`);

    // Foreign namespace returns null
    expect(solana.assetOf("native:eip155:177")).toBeNull();
  });

  test("check refuses unallowed programs and ALTs; guard appends Lighthouse assertion", () => {
    const limits = {
      inAsset: SOLANA_NATIVE_MINT as Hex,
      outAsset: USDC_MINT as Hex,
      maxIn: 1_000_000_000n,
      minOut: 100_000_000n,
    };

    // Unallowed program -> contract_not_allowed
    expect(() =>
      solana.check({
        payload: [{ programAddress: SOLANA_SYSTEM_PROGRAM, accounts: [], data: new Uint8Array() }],
        limits,
        allowedContracts: [ORCA_PROGRAM],
      }),
    ).toThrow(WalletSignRefused);

    // ALT -> alt_not_supported
    expect(() =>
      solana.check({
        payload: [
          {
            programAddress: ORCA_PROGRAM,
            accounts: [],
            data: new Uint8Array(),
            usesAddressLookupTable: true,
          },
        ],
        limits,
        allowedContracts: [ORCA_PROGRAM],
      }),
    ).toThrow("Address Lookup Tables");

    // Allowed program -> guard appends Lighthouse instruction
    const checked = solana.check({
      payload: [{ programAddress: ORCA_PROGRAM, accounts: [], data: new Uint8Array([1, 2, 3]) }],
      limits,
      allowedContracts: [ORCA_PROGRAM],
    });
    const guarded = solana.guard({
      payload: checked.payload,
      limits,
      checked,
      settings: { outTokenAccount: USDC_MINT, beforeBalance: 50_000_000n } as any,
    });
    expect(guarded).toHaveLength(2);
    expect(guarded[1]!.programAddress).toBe(SOLANA_LIGHTHOUSE_PROGRAM);
  });

  test("verify counts ATA rent as allowed outflow (P10) and refuses drain beyond max_in (P11)", () => {
    const limits = {
      inAsset: USDC_MINT as Hex,
      outAsset: SOLANA_NATIVE_MINT as Hex,
      maxIn: 100_000_000n,
      minOut: 500_000_000n,
    };

    // P10: rent outflow of 2_039_280 lamports is allowed
    expect(() =>
      solana.verify({
        sim: {
          ok: true,
          outflows: { [USDC_MINT]: 100_000_000n, [SOLANA_NATIVE_MINT]: 2_039_280n },
          inflows: { [SOLANA_NATIVE_MINT]: 500_000_000n },
          rentLamports: 2_039_280n,
        },
        limits,
        allowedContracts: [ORCA_PROGRAM],
      }),
    ).not.toThrow();

    // P11: extra SOL drain beyond rent is refused
    expect(() =>
      solana.verify({
        sim: {
          ok: true,
          outflows: { [USDC_MINT]: 100_000_000n, [SOLANA_NATIVE_MINT]: 50_000_000n },
          inflows: { [SOLANA_NATIVE_MINT]: 500_000_000n },
          rentLamports: 2_039_280n,
        },
        limits,
        allowedContracts: [ORCA_PROGRAM],
      }),
    ).toThrow(WalletSignRefused);
  });

  test("buildTransfer builds SOL transfer and SPL transfer + ATA creation", () => {
    const solIxs = solana.buildTransfer({
      asset: { network: SOLANA_MAINNET, kind: "native" },
      to: USDC_MINT,
      amount: 1_000_000n,
    });
    expect(solIxs).toHaveLength(1);
    expect(solIxs[0]!.programAddress).toBe(SOLANA_SYSTEM_PROGRAM);

    const splIxs = solana.buildTransfer({
      asset: { network: SOLANA_MAINNET, kind: "token", address: USDC_MINT },
      to: ORCA_PROGRAM,
      amount: 500_000n,
    });
    expect(splIxs).toHaveLength(2);
    expect(splIxs[1]!.programAddress).toBe(SOLANA_TOKEN_PROGRAM);
  });

  test("provider handles solana:signAndSendTransaction and refuses solana:signMessage", async () => {
    const provider = solana.provider!({
      network: SOLANA_MAINNET,
      deps: {
        isTrustedRelease: () => true,
        getAccount: () => ({ address: USDC_MINT }),
        signAndSend: async (_ctx, txBase64) => ({ signature: `sig:${txBase64.slice(0, 6)}` }),
      },
    });
    const scope = { orb_id: 1, release_hash: "sha256:abc", thread: "orca-sol" };

    const refused = await provider.handle(scope, { method: "solana:signMessage", params: [] }, "inv-1");
    expect("error" in refused && refused.error.code).toBe(4200);

    const ok = await provider.handle(
      scope,
      { method: "solana:signAndSendTransaction", params: [{ transaction: "AQIDBA==" }] },
      "inv-1",
    );
    expect("result" in ok && (ok.result as { signature: string }).signature).toBe("sig:AQIDBA");
  });

  test("local engine holds Solana ed25519 keys (createAddress, sign, exportKey); Openfort/ZeroDev do not declare solana", async () => {
    expect(openfortProviderPlugin.descriptor.chainTypes.solana).toBeUndefined();
    expect(zerodevProviderPlugin.descriptor.chainTypes.solana).toBeUndefined();
    expect(localProviderPlugin.descriptor.chainTypes.solana).toEqual({ accounts: ["keypair"] });

    const local = localProviderPlugin.connect({ config: {}, secrets: makeMemorySecrets() });
    expect(await local.covers("solana", SOLANA_MAINNET)).toEqual({ ok: true });

    const acc = await local.createAddress({
      chainType: "solana",
      idempotencyKey: "sol-orb-1",
      label: "sol-orb-1",
    });
    expect(acc.family).toBe("solana");
    expect(acc.accountType).toBe("keypair");
    expect(solana.parseAddress(acc.address)).toBe(acc.address);

    // Idempotent
    const acc2 = await local.createAddress({
      chainType: "solana",
      idempotencyKey: "sol-orb-1",
      label: "sol-orb-1",
    });
    expect(acc2.address).toBe(acc.address);

    // Sign a Solana message payload
    const signed = await local.sign!("solana", {
      account: acc,
      type: "eip1559",
      chainId: 0,
      to: "0x0000000000000000000000000000000000000000",
      data: "0xdeadbeef",
      value: 0n,
      nonce: 0,
      gas: 0n,
      maxFeePerGas: 0n,
      maxPriorityFeePerGas: 0n,
    } as UnsignedEvmTx);
    expect(signed.signedBytes.length).toBe(2 + 128); // 64-byte ed25519 signature

    // Export sealed under passphrase
    const exported = await local.exportKey!({ account: acc, passphrase: "strong-passphrase-123" });
    expect(exported.mode).toBe("passphrase");
    const decrypted = decryptLocalExportedKey(exported, "strong-passphrase-123");
    expect(decrypted.length).toBe(2 + 128); // 64-byte ed25519 keypair hex
  });
});
