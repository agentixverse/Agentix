export interface EcP256PublicJwk {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
}

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const HEX_64_RE = /^[0-9a-fA-F]{64}$/;

export function isRecord(input: unknown): input is Record<string, unknown> {
  return typeof input === "object" && input !== null && !Array.isArray(input);
}

export function canonicalizePublicKeyJwk(input: unknown): {
  jwk: EcP256PublicJwk;
  canonical: string;
} {
  if (!isRecord(input)) {
    throw new Error("publicKeyJwk must be an object");
  }
  const rec = input;
  if (rec.kty !== "EC" || rec.crv !== "P-256") {
    throw new Error("publicKeyJwk must be an EC P-256 key");
  }
  if (
    typeof rec.x !== "string" ||
    typeof rec.y !== "string" ||
    rec.x.length < 32 ||
    rec.y.length < 32 ||
    !BASE64URL_RE.test(rec.x) ||
    !BASE64URL_RE.test(rec.y)
  ) {
    throw new Error("publicKeyJwk must contain valid base64url x and y coordinates");
  }
  const jwk: EcP256PublicJwk = {
    kty: "EC",
    crv: "P-256",
    x: rec.x,
    y: rec.y,
  };
  const canonical = JSON.stringify({
    crv: jwk.crv,
    kty: jwk.kty,
    x: jwk.x,
    y: jwk.y,
  });
  return { jwk, canonical };
}

export async function importVerifyKey(jwk: EcP256PublicJwk): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    "jwk",
    jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
}

function derToP1363(der: Uint8Array): Uint8Array | null {
  if (der.length < 8 || der[0] !== 0x30) return null;
  let offset = 2;
  if ((der[1] ?? 0) & 0x80) {
    const lenBytes = (der[1] ?? 0) & 0x7f;
    offset = 2 + lenBytes;
  }
  if (der[offset] !== 0x02) return null;
  const rLen = der[offset + 1] ?? 0;
  const rStart = offset + 2;
  const rEnd = rStart + rLen;
  if (rEnd >= der.length || der[rEnd] !== 0x02) return null;
  const sLen = der[rEnd + 1] ?? 0;
  const sStart = rEnd + 2;
  const sEnd = sStart + sLen;
  if (sEnd !== der.length) return null;

  const out = new Uint8Array(64);
  const copyInt = (src: Uint8Array, destOffset: number): boolean => {
    let start = 0;
    while (start < src.length && src[start] === 0) start++;
    const trimmed = src.subarray(start);
    if (trimmed.length > 32) return false;
    out.set(trimmed, destOffset + (32 - trimmed.length));
    return true;
  };
  if (!copyInt(der.subarray(rStart, rEnd), 0)) return null;
  if (!copyInt(der.subarray(sStart, sEnd), 32)) return null;
  return out;
}

export async function verifyEcdsaP256(
  jwk: EcP256PublicJwk,
  message: Uint8Array,
  signatureBytes: Uint8Array,
): Promise<boolean> {
  let sig = signatureBytes;
  if (sig.length !== 64) {
    const converted = derToP1363(sig);
    if (!converted) return false;
    sig = converted;
  }
  const key = await importVerifyKey(jwk);
  return crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    new Uint8Array(sig),
    new Uint8Array(message),
  );
}

export function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (let i = 0; i < bytes.length; i++) {
    hex += (bytes[i] ?? 0).toString(16).padStart(2, "0");
  }
  return hex;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim();
  if (clean.length % 2 !== 0) {
    throw new Error("invalid hex string length");
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    const byte = Number.parseInt(clean.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(byte)) {
      throw new Error("invalid hex character");
    }
    out[i] = byte;
  }
  return out;
}

export async function sha256Hex(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return bytesToHex(new Uint8Array(digest));
}

export function randomBytes(length: number): Uint8Array {
  const buf = new Uint8Array(length);
  crypto.getRandomValues(buf);
  return buf;
}

export function randomHex(bytes: number): string {
  return bytesToHex(randomBytes(bytes));
}

/** 16-char lowercase hex workspace ID (safe for systemd %i and filesystem paths). */
export function randomWorkspaceId(): string {
  return randomHex(8);
}

export function bytesToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i] ?? 0);
  }
  return btoa(bin);
}

export function base64ToBytes(b64: string): Uint8Array {
  let normalized = b64.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4;
  if (pad === 2) normalized += "==";
  else if (pad === 3) normalized += "=";
  const bin = atob(normalized);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function constantTimeEqual(a: string, b: string): boolean {
  const aBytes = new TextEncoder().encode(a);
  const bBytes = new TextEncoder().encode(b);
  if (aBytes.length !== bBytes.length) return false;
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

async function importWrapKey(wrapSecret: string): Promise<CryptoKey> {
  const trimmed = wrapSecret.trim();
  if (!trimmed) {
    throw new Error("wrapSecret must not be empty");
  }
  let rawKey: Uint8Array<ArrayBuffer>;
  if (HEX_64_RE.test(trimmed)) {
    rawKey = new Uint8Array(hexToBytes(trimmed));
  } else {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(trimmed));
    rawKey = new Uint8Array(digest);
  }
  return crypto.subtle.importKey("raw", rawKey, { name: "AES-GCM" }, false, [
    "encrypt",
    "decrypt",
  ]);
}

export async function sealSecret(plaintext: string, wrapSecret: string): Promise<string> {
  const key = await importWrapKey(wrapSecret);
  const iv = new Uint8Array(randomBytes(12));
  const pt = new TextEncoder().encode(plaintext);
  const ctBuf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, pt);
  return `v1.${bytesToBase64(iv)}.${bytesToBase64(new Uint8Array(ctBuf))}`;
}

export async function unsealSecret(sealed: string, wrapSecret: string): Promise<string> {
  const parts = sealed.split(".");
  if (parts.length !== 3 || parts[0] !== "v1" || !parts[1] || !parts[2]) {
    throw new Error("invalid sealed secret format");
  }
  const key = await importWrapKey(wrapSecret);
  const iv = new Uint8Array(base64ToBytes(parts[1]));
  if (iv.length !== 12) {
    throw new Error("invalid sealed secret IV length");
  }
  const ct = new Uint8Array(base64ToBytes(parts[2]));
  const ptBuf = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, ct);
  return new TextDecoder().decode(ptBuf);
}
