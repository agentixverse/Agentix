import * as ed from "@noble/ed25519";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BASE58_MAP = new Map<string, number>(
  BASE58_ALPHABET.split("").map((ch, idx) => [ch, idx]),
);

const V1_SIGN_PREFIX = new Uint8Array(32);
V1_SIGN_PREFIX[31] = 0x01;

const V1_HEADER_SIZE = 94; // 2 (bitmap) + 32 (sender) + 8 (nonce) + 8 (energy) + 4 (payloadSize) + 8 (expiry) + 32 (sponsor)
const TRANSFER_PAYLOAD_SIZE = 41; // 1 (type=3) + 32 (toAddress) + 8 (amount)
const TRANSFER_BASE_ENERGY = 300n;
const SPONSORED_SIGNATURE_COUNT = 2n; // sender + sponsor
const SPONSORED_TRANSFER_ENERGY =
  100n * SPONSORED_SIGNATURE_COUNT + BigInt(V1_HEADER_SIZE + TRANSFER_PAYLOAD_SIZE) + TRANSFER_BASE_ENERGY;

export interface PaymentRequirements {
  scheme: string;
  network: string;
  asset: string;
  amount: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra?: Record<string, unknown>;
}

export interface PaymentRequired {
  x402Version: number;
  error?: string;
  resource?: Record<string, unknown>;
  accepts: PaymentRequirements[];
  extensions?: Record<string, unknown>;
}

export interface SignableV1Transaction {
  version: 1;
  header: {
    sender: string;
    nonce: string;
    expiry: number;
    executionEnergyAmount: string;
    numSignatures: 1;
    sponsor: {
      account: string;
      numSignatures: 1;
    };
  };
  payload: {
    type: "transfer";
    toAddress: string;
    amount: string;
  };
  signatures: {
    sender: Record<string, Record<string, string>>;
    sponsor: Record<string, never>;
  };
}

export interface PaymentPayload {
  x402Version: 2;
  accepted: PaymentRequirements;
  payload: {
    signedTransaction: SignableV1Transaction;
  };
  resource?: Record<string, unknown>;
  extensions?: Record<string, unknown>;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i]!.toString(16).padStart(2, "0");
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().replace(/^0x/i, "");
  if (clean.length === 0 || clean.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(clean)) {
    throw new Error("invalid hex string");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  const copy = new Uint8Array(data.byteLength);
  copy.set(data);
  const hash = await crypto.subtle.digest("SHA-256", copy);
  return new Uint8Array(hash);
}

export function decodeBase58(input: string): Uint8Array {
  if (!input || input.length === 0) {
    throw new Error("empty base58 string");
  }
  let leadingZeros = 0;
  while (leadingZeros < input.length && input[leadingZeros] === "1") {
    leadingZeros++;
  }
  const bytes: number[] = [0];
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]!;
    const val = BASE58_MAP.get(ch);
    if (val === undefined) {
      throw new Error(`invalid base58 character: ${ch}`);
    }
    let carry = val;
    for (let j = 0; j < bytes.length; j++) {
      carry += bytes[j]! * 58;
      bytes[j] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) {
      bytes.push(carry & 0xff);
      carry >>= 8;
    }
  }
  let len = bytes.length;
  while (len > 0 && bytes[len - 1] === 0) {
    len--;
  }
  const out = new Uint8Array(leadingZeros + len);
  for (let i = 0; i < len; i++) {
    out[leadingZeros + i] = bytes[len - 1 - i]!;
  }
  return out;
}

/**
 * Decodes a Base58Check Concordium account address (1-byte version 0x01 + 32-byte account + 4-byte double-SHA256 checksum).
 */
export async function decodeConcordiumAddress(base58: string): Promise<Uint8Array> {
  const raw = decodeBase58(base58.trim());
  if (raw.length !== 37) {
    throw new Error(`invalid Concordium address length: expected 37 decoded bytes, got ${raw.length}`);
  }
  if (raw[0] !== 0x01) {
    throw new Error(`invalid Concordium address version byte: expected 0x01, got 0x${raw[0]!.toString(16)}`);
  }
  const payload = raw.subarray(0, 33);
  const checksum = raw.subarray(33, 37);
  const expected = await sha256(await sha256(payload));
  for (let i = 0; i < 4; i++) {
    if (checksum[i] !== expected[i]) {
      throw new Error("invalid Concordium address checksum");
    }
  }
  return raw.subarray(1, 33);
}

function writeU64BE(view: DataView, offset: number, value: bigint): void {
  if (value < 0n || value > 0xffff_ffff_ffff_ffffn) {
    throw new Error(`u64 out of range: ${value.toString()}`);
  }
  view.setBigUint64(offset, value, false);
}

function writeU32BE(view: DataView, offset: number, value: number): void {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new Error(`u32 out of range: ${value}`);
  }
  view.setUint32(offset, value, false);
}

export async function computeSponsoredTransferDigest(params: {
  sender: string;
  sponsor: string;
  toAddress: string;
  amount: bigint;
  nonce: bigint;
  expiry: bigint;
}): Promise<Uint8Array> {
  const senderBytes = await decodeConcordiumAddress(params.sender);
  const sponsorBytes = await decodeConcordiumAddress(params.sponsor);
  const toBytes = await decodeConcordiumAddress(params.toAddress);

  // Total preimage: 32 (PREFIX) + 94 (v1Header) + 41 (payload) = 167 bytes
  const buf = new Uint8Array(32 + V1_HEADER_SIZE + TRANSFER_PAYLOAD_SIZE);
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);

  let pos = 0;
  // PREFIX: 31x0x00 || 0x01
  buf.set(V1_SIGN_PREFIX, pos);
  pos += 32;

  // V1 header bitmap: 0x0001 (sponsor present)
  view.setUint16(pos, 0x0001, false);
  pos += 2;

  // sender (32)
  buf.set(senderBytes, pos);
  pos += 32;

  // nonce (u64 BE)
  writeU64BE(view, pos, params.nonce);
  pos += 8;

  // energy (u64 BE) = 100 * 2 + (94 + 41) + 300 = 635
  writeU64BE(view, pos, SPONSORED_TRANSFER_ENERGY);
  pos += 8;

  // payloadSize (u32 BE) = 41
  writeU32BE(view, pos, TRANSFER_PAYLOAD_SIZE);
  pos += 4;

  // expiry (u64 BE, epoch seconds)
  writeU64BE(view, pos, params.expiry);
  pos += 8;

  // sponsor (32)
  buf.set(sponsorBytes, pos);
  pos += 32;

  // payload: type=0x03 (simple transfer) || toAddress(32) || amount(u64 BE)
  buf[pos] = 0x03;
  pos += 1;
  buf.set(toBytes, pos);
  pos += 32;
  writeU64BE(view, pos, params.amount);

  return sha256(buf);
}

export async function signSponsoredCcdPayment(params: {
  requirements: PaymentRequirements;
  sender: string;
  privateKeyHex: string;
  nonce?: bigint;
  expiry?: bigint;
  resource?: Record<string, unknown>;
  extensions?: Record<string, unknown>;
}): Promise<PaymentPayload> {
  const { requirements, sender, privateKeyHex } = params;
  const asset = requirements.asset.trim().toUpperCase();
  if (asset !== "CCD") {
    throw new Error(`unsupported asset "${requirements.asset}": only native CCD is supported`);
  }
  const extra = requirements.extra;
  const feePayer = extra && typeof extra.feePayer === "string" ? extra.feePayer.trim() : "";
  if (!feePayer) {
    throw new Error("PaymentRequirements.extra.feePayer is required for sponsored Concordium payments");
  }
  if (!/^\d+$/.test(requirements.amount)) {
    throw new Error(`invalid amount: ${requirements.amount}`);
  }
  const amount = BigInt(requirements.amount);

  let nonce: bigint;
  if (params.nonce !== undefined) {
    nonce = params.nonce;
  } else if (extra && (typeof extra.nonce === "string" || typeof extra.nonce === "number")) {
    const rawNonce = String(extra.nonce).trim();
    if (!/^\d+$/.test(rawNonce)) {
      throw new Error(`invalid extra.nonce: ${rawNonce}`);
    }
    nonce = BigInt(rawNonce);
  } else {
    throw new Error("account nonce is required (pass params.nonce or requirements.extra.nonce)");
  }

  const nowSec = Math.floor(Date.now() / 1000);
  const timeoutSec =
    typeof requirements.maxTimeoutSeconds === "number" && requirements.maxTimeoutSeconds > 5
      ? Math.floor(requirements.maxTimeoutSeconds)
      : 60;
  const expiry = params.expiry !== undefined ? params.expiry : BigInt(nowSec + timeoutSec - 5);

  const privBytes = hexToBytes(privateKeyHex);
  if (privBytes.length !== 32) {
    throw new Error(`Ed25519 private key must be 32 bytes, got ${privBytes.length}`);
  }

  const digest = await computeSponsoredTransferDigest({
    sender,
    sponsor: feePayer,
    toAddress: requirements.payTo,
    amount,
    nonce,
    expiry,
  });

  const sigBytes = await ed.signAsync(digest, privBytes);
  const sigHex = bytesToHex(sigBytes);

  return {
    x402Version: 2,
    accepted: requirements,
    payload: {
      signedTransaction: {
        version: 1,
        header: {
          sender,
          nonce: nonce.toString(),
          expiry: Number(expiry),
          executionEnergyAmount: TRANSFER_BASE_ENERGY.toString(),
          numSignatures: 1,
          sponsor: {
            account: feePayer,
            numSignatures: 1,
          },
        },
        payload: {
          type: "transfer",
          toAddress: requirements.payTo,
          amount: requirements.amount,
        },
        signatures: {
          sender: {
            "0": {
              "0": sigHex,
            },
          },
          sponsor: {},
        },
      },
    },
    ...(params.resource ? { resource: params.resource } : {}),
    ...(params.extensions ? { extensions: params.extensions } : {}),
  };
}

/** Encodes a JSON value to standard base64 for x402 HTTP headers (pure btoa + TextEncoder, workerd-safe). */
export function encodeHeaderJson(value: unknown): string {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return btoa(binary);
}

/** Decodes a base64 or base64url x402 HTTP header value into parsed JSON (pure atob + TextDecoder, workerd-safe). */
export function decodeHeaderJson(headerValue: string): unknown {
  const normalized = headerValue.trim().replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4;
  const padded = pad === 0 ? normalized : normalized + "=".repeat(4 - pad);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return JSON.parse(new TextDecoder().decode(bytes));
}
