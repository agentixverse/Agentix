/**
 * Canonical JSON and its sha256: how a command, a release, a read of bars, a brief or a report is named by what it is.
 *
 * Owns:    —
 * Offers:  canonical, sha256, canonicalHash
 * Asks:    —
 * Was:     utils/threads.ts (createConfigHash)
 * Status:  built
 */
// One way to hash anything (RC6). The old hash sorted only top-level keys, so two configs that
// differed in a nested value hashed the same, and one orb's worker got reused for another.
export function canonical(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`can't hash ${value}`);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (typeof value === "object") {
    const o = value as Record<string, unknown>;
    const body = Object.keys(o)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`);
    return `{${body.join(",")}}`;
  }
  throw new Error(`can't hash a ${typeof value}`);
}

export const sha256 = (bytes: string | Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
export const canonicalHash = (value: unknown) => sha256(canonical(value));
