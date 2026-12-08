export interface EcP256PublicJwk {
  kty: "EC";
  crv: "P-256";
  x: string;
  y: string;
}

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;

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
  // Deterministic key order for equality lookup in SQLite.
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

/**
 * Convert an ASN.1 DER-encoded ECDSA P-256 signature to 64-byte IEEE P1363 (r || s).
 * Returns null if the input is not valid DER.
 */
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

export function sha256Hex(data: string | Uint8Array): string {
  return new Bun.CryptoHasher("sha256").update(data).digest("hex");
}

export function randomBytes(length: number): Uint8Array {
  const buf = new Uint8Array(length);
  crypto.getRandomValues(buf);
  return buf;
}

export function randomHex(bytes: number): string {
  return Buffer.from(randomBytes(bytes)).toString("hex");
}

/** 16-char lowercase hex workspace ID (safe for systemd %i and filesystem paths). */
export function randomWorkspaceId(): string {
  return randomHex(8);
}

export function bytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

export function base64ToBytes(b64: string): Uint8Array {
  // Normalize base64url to standard base64 if needed.
  const normalized = b64.replace(/-/g, "+").replace(/_/g, "/");
  return new Uint8Array(Buffer.from(normalized, "base64"));
}
