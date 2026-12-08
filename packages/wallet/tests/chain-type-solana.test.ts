import { describe, expect, test } from "bun:test";
import {
  address,
  appendTransactionMessageInstructions,
  blockhash,
  compileTransaction,
  createTransactionMessage,
  getBase64EncodedWireTransaction,
  pipe,
  setTransactionMessageFeePayer,
  setTransactionMessageLifetimeUsingBlockhash,
} from "@solana/kit";
import {
  chainTypeOf,
  decryptLocalExportedKey,
  inspectSolanaWireTransaction,
  listChainTypes,
  localProviderPlugin,
  openfortProviderPlugin,
  solana,
  SOLANA_COMPUTE_BUDGET_PROGRAM,
  SOLANA_NATIVE_MINT,
  SOLANA_SYSTEM_PROGRAM,
  SOLANA_TOKEN_PROGRAM,
  WalletSignRefused,
  zerodevProviderPlugin,
  type Caip2,
  type SecretStore,
  type UnsignedEvmTx,
} from "../src";

const MAINNET_GENESIS = "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp";
const SOLANA_MAINNET: Caip2 = `solana:${MAINNET_GENESIS}`;
const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SAMPLE_PROGRAM = "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr";
const SAMPLE_BLOCKHASH = "11111111111111111111111111111111";

function makeMemorySecrets(): SecretStore {
  const map = new Map<string, string>();
  return {
    async get(k) { return map.get(k); },
    async set(k, v) { map.set(k, v); },
    async delete(k) { map.delete(k); },
  };
}

function buildWireTxBase64(payer: string, programAddress: string, extraSigner?: string): string {
  const msg = pipe(
    createTransactionMessage({ version: 0 }),
    (m) => setTransactionMessageFeePayer(address(payer), m),
    (m) =>
      setTransactionMessageLifetimeUsingBlockhash(
        { blockhash: blockhash(SAMPLE_BLOCKHASH), lastValidBlockHeight: 100n },
        m,
      ),
    (m) =>
      appendTransactionMessageInstructions(
        [
          {
            programAddress: address(programAddress),
            accounts: extraSigner
              ? [{ address: address(extraSigner), role: 2 }] // READONLY_SIGNER
              : [],
            data: new Uint8Array([1, 2, 3]),
          },
        ],
        m,
      ),
  );
  return getBase64EncodedWireTransaction(compileTransaction(msg));
}

describe("12.9: chain-types/solana (Decision 84, Wallet Standard) & local ed25519 signing", () => {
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

    expect(solana.assetOf("native:eip155:177")).toBeNull();
  });

  test("check refuses unallowed programs and ALTs; guard is a no-op (Lighthouse removed)", () => {
    const limits = {
      inAsset: SOLANA_NATIVE_MINT,
      outAsset: USDC_MINT,
      maxIn: 1_000_000_000n,
      minOut: 100_000_000n,
    };

    expect(() =>
      solana.check({
        payload: [{ programAddress: SOLANA_SYSTEM_PROGRAM, accounts: [], data: new Uint8Array() }],
        limits,
        allowedContracts: [SAMPLE_PROGRAM],
      }),
    ).toThrow(WalletSignRefused);

    expect(() =>
      solana.check({
        payload: [
          {
            programAddress: SAMPLE_PROGRAM,
            accounts: [],
            data: new Uint8Array(),
            usesAddressLookupTable: true,
          },
        ],
        limits,
        allowedContracts: [SAMPLE_PROGRAM],
      }),
    ).toThrow("Address Lookup Tables");

    const checked = solana.check({
      payload: [{ programAddress: SAMPLE_PROGRAM, accounts: [], data: new Uint8Array([1, 2, 3]) }],
      limits,
      allowedContracts: [SAMPLE_PROGRAM],
    });
    const guarded = solana.guard({
      payload: checked.payload,
      limits,
      checked,
      settings: {},
    });
    expect(guarded).toHaveLength(1);
    expect(guarded[0]!.programAddress).toBe(SAMPLE_PROGRAM);
  });

  test("inspectSolanaWireTransaction validates program allowlist, signer membership, and refuses ALTs", async () => {
    const local = localProviderPlugin.connect({ config: {}, secrets: makeMemorySecrets() });
    const orb = await local.createAddress({ chainType: "solana", idempotencyKey: "inspect-1", label: "orb" });
    const other = await local.createAddress({ chainType: "solana", idempotencyKey: "inspect-2", label: "other" });

    const wireB64 = buildWireTxBase64(orb.address, SAMPLE_PROGRAM);
    const inspected = inspectSolanaWireTransaction({
      txBase64: wireB64,
      expectedSigner: orb.address,
      allowedContracts: [SAMPLE_PROGRAM],
    });
    expect(inspected.programAddresses).toEqual([SAMPLE_PROGRAM]);
    expect(inspected.signerIndex).toBe(0);
    expect(inspected.numRequiredSignatures).toBe(1);

    // Program outside sign.contracts -> refused
    expect(() =>
      inspectSolanaWireTransaction({
        txBase64: wireB64,
        expectedSigner: orb.address,
        allowedContracts: [SOLANA_COMPUTE_BUDGET_PROGRAM],
      }),
    ).toThrow(/outside sign\.contracts/);

    // Orb not a required signer -> refused
    expect(() =>
      inspectSolanaWireTransaction({
        txBase64: wireB64,
        expectedSigner: other.address,
        allowedContracts: [SAMPLE_PROGRAM],
      }),
    ).toThrow(/not a required signer/);

    // Multi-signer: orb as second required signer (signerIndex = 1)
    const coSignWire = buildWireTxBase64(other.address, SAMPLE_PROGRAM, orb.address);
    const coInspected = inspectSolanaWireTransaction({
      txBase64: coSignWire,
      expectedSigner: orb.address,
      allowedContracts: [SAMPLE_PROGRAM],
    });
    expect(coInspected.numRequiredSignatures).toBe(2);
    expect(coInspected.signerIndex).toBe(1);

    // Crafted v0 wire transaction with 1 Address Lookup Table -> alt_not_supported
    const baseWire = Buffer.from(wireB64, "base64");
    // Replace trailing byte (0 lookups) with 1 lookup (32-byte key + 1 writable index + 0 readonly indices)
    const altLookup = Buffer.concat([
      Buffer.from([1]), // 1 lookup table
      Buffer.alloc(32, 7), // table address
      Buffer.from([1, 0]), // 1 writable index: [0]
      Buffer.from([0]), // 0 readonly indices
    ]);
    const withAlt = Buffer.concat([baseWire.subarray(0, baseWire.length - 1), altLookup]);
    expect(() =>
      inspectSolanaWireTransaction({
        txBase64: withAlt.toString("base64"),
        expectedSigner: orb.address,
        allowedContracts: [SAMPLE_PROGRAM],
      }),
    ).toThrow(/Address Lookup Tables/);
  });

  test("verify refuses failed simulation and permits successful simulation without swap-only locks", () => {
    const limits = {
      inAsset: USDC_MINT,
      outAsset: SOLANA_NATIVE_MINT,
      maxIn: 100n,
      minOut: 500n,
    };

    expect(() =>
      solana.verify({
        sim: { ok: false, revertReason: "InstructionError", outflows: {}, inflows: {} },
        limits,
        allowedContracts: [SAMPLE_PROGRAM],
      }),
    ).toThrow(WalletSignRefused);

    expect(() =>
      solana.verify({
        sim: { ok: true, outflows: {}, inflows: {} },
        limits,
        allowedContracts: [SAMPLE_PROGRAM],
      }),
    ).not.toThrow();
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
      to: SAMPLE_PROGRAM,
      amount: 500_000n,
    });
    expect(splIxs).toHaveLength(2);
    expect(splIxs[1]!.programAddress).toBe(SOLANA_TOKEN_PROGRAM);
  });

  test("provider handles standard:connect, read RPC, signAndSendTransaction, signTransaction, and refuses signMessage", async () => {
    const provider = solana.provider!({
      network: SOLANA_MAINNET,
      deps: {
        isTrustedRelease: () => true,
        getAccount: () => ({ address: USDC_MINT }),
        rpcCall: async (_net, method, params) => ({ method, params }),
        signAndSend: async (_ctx, txBase64) => ({ signature: `sig:${txBase64.slice(0, 6)}` }),
        signTransaction: async (_ctx, txBase64) => ({
          signedTransaction: txBase64,
          signature: `cosig:${txBase64.slice(0, 6)}`,
        }),
      },
    });
    const scope = { orb_id: 1, release_hash: "sha256:abc", thread: "sample-sol" };

    // standard:connect works outside an invocation
    const connected = await provider.handle(scope, { method: "standard:connect", params: [] }, null);
    expect("result" in connected).toBe(true);
    if ("result" in connected) {
      const accounts = (connected.result as { accounts: Array<{ address: string; features: string[] }> }).accounts;
      expect(accounts[0]!.address).toBe(USDC_MINT);
      expect(accounts[0]!.features).toContain("solana:signAndSendTransaction");
      expect(accounts[0]!.features).toContain("solana:signTransaction");
    }

    // Read RPC works outside an invocation
    const readRes = await provider.handle(scope, { method: "getLatestBlockhash", params: [] }, null);
    expect("result" in readRes && (readRes.result as { method: string }).method).toBe("getLatestBlockhash");

    // Raw sendTransaction and signMessage are refused with 4200
    const refusedMsg = await provider.handle(scope, { method: "solana:signMessage", params: [] }, "inv-1");
    expect("error" in refusedMsg && refusedMsg.error.code).toBe(4200);
    const refusedSend = await provider.handle(scope, { method: "sendTransaction", params: ["AQ=="] }, "inv-1");
    expect("error" in refusedSend && refusedSend.error.code).toBe(4200);

    // Signing without an invocation is refused with 4100
    const noInv = await provider.handle(
      scope,
      { method: "solana:signAndSendTransaction", params: [{ transaction: "AQIDBA==" }] },
      null,
    );
    expect("error" in noInv && noInv.error.code).toBe(4100);

    // Signing inside an invocation succeeds for both signAndSend and signTransaction
    const ok = await provider.handle(
      scope,
      { method: "solana:signAndSendTransaction", params: [{ transaction: "AQIDBA==" }] },
      "inv-1",
    );
    expect("result" in ok && (ok.result as { signature: string }).signature).toBe("sig:AQIDBA");

    const okSign = await provider.handle(
      scope,
      { method: "solana:signTransaction", params: [{ transaction: "AQIDBA==" }] },
      "inv-1",
    );
    expect("result" in okSign && (okSign.result as { signature: string }).signature).toBe("cosig:AQIDBA");
  });

  test("local engine holds Solana ed25519 keys, refuses empty messageBytes, and preserves multi-signer slots", async () => {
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

    // Refuses fake EVM object without messageBytes (no fallback to unsigned.data!)
    await expect(
      local.sign!("solana", {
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
      } as UnsignedEvmTx),
    ).rejects.toThrow(/non-empty serialized messageBytes/);

    // Signs real compiled messageBytes and preserves co-signer signature in slot 0 when orb is signerIndex 1
    const other = await local.createAddress({ chainType: "solana", idempotencyKey: "sol-other", label: "other" });
    const coWireB64 = buildWireTxBase64(other.address, SAMPLE_PROGRAM, acc.address);
    const inspected = inspectSolanaWireTransaction({
      txBase64: coWireB64,
      expectedSigner: acc.address,
      allowedContracts: [SAMPLE_PROGRAM],
    });
    // Put a synthetic 64-byte co-signer signature in slot 0
    const preSignedWire = new Uint8Array(inspected.wireBytes);
    preSignedWire.fill(0xab, 1, 65);

    const signed = await local.sign!("solana", {
      account: acc,
      network: SOLANA_MAINNET,
      messageBytes: inspected.messageBytes,
      wireTransactionBytes: preSignedWire,
      signerIndex: 1,
      numRequiredSignatures: 2,
    });
    const outWire = Buffer.from(signed.signedBytes.slice(2), "hex");
    expect(outWire[0]).toBe(2); // 2 signature slots
    expect(outWire.subarray(1, 65).every((b) => b === 0xab)).toBe(true); // slot 0 co-signer preserved!
    expect(outWire.subarray(65, 129).some((b) => b !== 0)).toBe(true); // slot 1 orb signed!
    expect(Buffer.compare(outWire.subarray(129), Buffer.from(inspected.messageBytes))).toBe(0);

    // Export sealed under passphrase
    const exported = await local.exportKey!({ account: acc, passphrase: "strong-passphrase-123" });
    expect(exported.mode).toBe("passphrase");
    const decrypted = decryptLocalExportedKey(exported, "strong-passphrase-123");
    expect(decrypted.length).toBe(2 + 128);
  });
});
