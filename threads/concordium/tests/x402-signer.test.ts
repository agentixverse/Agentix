import { describe, expect, test } from "bun:test";
import * as ed from "@noble/ed25519";
import {
  bytesToHex,
  computeSponsoredTransferDigest,
  decodeBase58,
  decodeConcordiumAddress,
  decodeHeaderJson,
  encodeHeaderJson,
  hexToBytes,
  signSponsoredCcdPayment,
  type PaymentRequirements,
} from "../src/x402-signer";

const VECTOR_SENDER = "4EudPR463TiE2yBBJNLFsLHrrhCRB58K4nWjv9Vf6LyphDzYyf";
const VECTOR_SPONSOR = "4NRaCiFp1ErqMcDuULsBphwew13bRPrN7FrVPnxKjgLezeubLm";
const VECTOR_RECIPIENT = "4VwX21TXy21SgFGdeKQ7n5bT1JtmfiaR9jCEsSQzP1hVKZvdRX";
const VECTOR_AMOUNT = 1_000_000n;
const VECTOR_NONCE = 1n;
const VECTOR_EXPIRY = 1_893_456_000n;
const EXPECTED_DIGEST = "6423aa5069b5eb4ffa5766fbd17ddffccbf45689cd2448a9c65100f4895a92b5";

const TEST_PRIV_KEY_HEX = "1111111111111111111111111111111111111111111111111111111111111111";

describe("Concordium Protocol-10 x402 V1 sponsored transfer signer", () => {
  test("reproduces Worker 1 proven signing digest byte-for-byte", async () => {
    const digest = await computeSponsoredTransferDigest({
      sender: VECTOR_SENDER,
      sponsor: VECTOR_SPONSOR,
      toAddress: VECTOR_RECIPIENT,
      amount: VECTOR_AMOUNT,
      nonce: VECTOR_NONCE,
      expiry: VECTOR_EXPIRY,
    });
    expect(bytesToHex(digest)).toBe(EXPECTED_DIGEST);
  });

  test("signs sponsored CCD transfer with Ed25519 and verifies signature", async () => {
    const req: PaymentRequirements = {
      scheme: "exact",
      network: "ccd:4221332d34e1694168c2a0c0b3fd0f27",
      asset: "CCD",
      amount: "1000000",
      payTo: VECTOR_RECIPIENT,
      maxTimeoutSeconds: 60,
      extra: {
        feePayer: VECTOR_SPONSOR,
        nonce: "1",
      },
    };

    const payload = await signSponsoredCcdPayment({
      requirements: req,
      sender: VECTOR_SENDER,
      privateKeyHex: TEST_PRIV_KEY_HEX,
      nonce: VECTOR_NONCE,
      expiry: VECTOR_EXPIRY,
    });

    expect(payload.x402Version).toBe(2);
    expect(payload.accepted).toEqual(req);
    expect(payload.payload.signedTransaction.version).toBe(1);
    expect(payload.payload.signedTransaction.header.sender).toBe(VECTOR_SENDER);
    expect(payload.payload.signedTransaction.header.nonce).toBe("1");
    expect(payload.payload.signedTransaction.header.expiry).toBe(1_893_456_000);
    expect(payload.payload.signedTransaction.header.executionEnergyAmount).toBe("300");
    expect(payload.payload.signedTransaction.header.numSignatures).toBe(1);
    expect(payload.payload.signedTransaction.header.sponsor).toEqual({
      account: VECTOR_SPONSOR,
      numSignatures: 1,
    });
    expect(payload.payload.signedTransaction.payload).toEqual({
      type: "transfer",
      toAddress: VECTOR_RECIPIENT,
      amount: "1000000",
    });
    expect(payload.payload.signedTransaction.signatures.sponsor).toEqual({});

    const sigHex = payload.payload.signedTransaction.signatures.sender["0"]?.["0"];
    expect(sigHex).toBeDefined();
    expect(sigHex!.length).toBe(128);

    const pubKey = await ed.getPublicKeyAsync(hexToBytes(TEST_PRIV_KEY_HEX));
    const valid = await ed.verifyAsync(hexToBytes(sigHex!), hexToBytes(EXPECTED_DIGEST), pubKey);
    expect(valid).toBe(true);

    // Tampered amount must fail verification
    const tamperedAmountDigest = await computeSponsoredTransferDigest({
      sender: VECTOR_SENDER,
      sponsor: VECTOR_SPONSOR,
      toAddress: VECTOR_RECIPIENT,
      amount: 1_000_001n,
      nonce: VECTOR_NONCE,
      expiry: VECTOR_EXPIRY,
    });
    expect(await ed.verifyAsync(hexToBytes(sigHex!), tamperedAmountDigest, pubKey)).toBe(false);

    // Tampered recipient must fail verification
    const tamperedRecipientDigest = await computeSponsoredTransferDigest({
      sender: VECTOR_SENDER,
      sponsor: VECTOR_SPONSOR,
      toAddress: VECTOR_SENDER,
      amount: VECTOR_AMOUNT,
      nonce: VECTOR_NONCE,
      expiry: VECTOR_EXPIRY,
    });
    expect(await ed.verifyAsync(hexToBytes(sigHex!), tamperedRecipientDigest, pubKey)).toBe(false);
  });

  test("rejects invalid Base58Check Concordium addresses cleanly", async () => {
    await expect(decodeConcordiumAddress("")).rejects.toThrow();
    await expect(decodeConcordiumAddress("not-a-valid-address-0OIl")).rejects.toThrow();
    // Corrupt last character (breaks checksum)
    const badChecksum = VECTOR_SENDER.slice(0, -1) + (VECTOR_SENDER.endsWith("f") ? "g" : "f");
    await expect(decodeConcordiumAddress(badChecksum)).rejects.toThrow(/checksum/i);
  });

  test("decodes leading-'1' Base58 strings without extra zero bytes and rejects non-CCD assets", async () => {
    expect(Array.from(decodeBase58("112"))).toEqual([0, 0, 1]);
    expect(Array.from(decodeBase58("111"))).toEqual([0, 0, 0]);

    const nonCcdReq: PaymentRequirements = {
      scheme: "exact",
      network: "ccd:4221332d34e1694168c2a0c0b3fd0f27",
      asset: "USDR",
      amount: "1000000",
      payTo: VECTOR_RECIPIENT,
      maxTimeoutSeconds: 60,
      extra: { feePayer: VECTOR_SPONSOR, nonce: "1" },
    };
    await expect(
      signSponsoredCcdPayment({
        requirements: nonCcdReq,
        sender: VECTOR_SENDER,
        privateKeyHex: TEST_PRIV_KEY_HEX,
      }),
    ).rejects.toThrow(/only native CCD/i);
  });

  test("round-trips PAYMENT-REQUIRED and PAYMENT-SIGNATURE base64 headers", () => {
    const sample = {
      x402Version: 2,
      resource: { url: "https://example.com/v1/signal?asset=ETH" },
      accepts: [
        {
          scheme: "exact",
          network: "ccd:4221332d34e1694168c2a0c0b3fd0f27",
          asset: "CCD",
          amount: "1000000",
          payTo: VECTOR_RECIPIENT,
          maxTimeoutSeconds: 60,
          extra: { feePayer: VECTOR_SPONSOR, unicode: "αβγ✓" },
        },
      ],
    };

    const encoded = encodeHeaderJson(sample);
    expect(typeof encoded).toBe("string");
    expect(encoded.length).toBeGreaterThan(20);
    const decoded = decodeHeaderJson(encoded);
    expect(decoded).toEqual(sample);
  });
});
