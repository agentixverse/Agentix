import { isRecord } from "./mcp";

/** One paid signal as the dossier lists it: the stored body with its time. Never a key. */
export interface AuditReceipt {
  time: number;
  asset: string;
  bias: string;
  confidence: number;
  price: number;
  badge: string;
  badge_verified: boolean;
  payment_tx_hash: string;
  explorer_url: string;
  reason: string;
}

/** The provider badge checked live, at export time, against the Concordium Agent Registry. */
export interface AuditLiveCheck {
  status: "verified" | "rejected" | "unreachable" | "no_badge";
  checked_at: number;
  owner_account: string;
  issues: string[];
  detail: string;
}

export interface AuditInput {
  exportedAt: number;
  providerBadge: string;
  providerCheck: AuditLiveCheck;
  buyerAccount: string;
  receipts: AuditReceipt[];
}

export interface AuditFile {
  filename: string;
  mime: string;
  content: string;
}

export const AUDIT_FILENAME = "concordium-eu-ai-act-audit.json";

/** Canonical JSON: object keys sorted at every depth, no whitespace, so one value always gives one text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (isRecord(value)) {
    const members = Object.keys(value)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`);
    return `{${members.join(",")}}`;
  }
  return JSON.stringify(value);
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * The dossier: its fields, then `dossier_sha256`, the SHA-256 of the canonical JSON of those fields.
 * Anyone can recompute the hash from the file, by removing `dossier_sha256` and canonicalising the rest.
 */
export async function buildAuditDossier(input: AuditInput): Promise<AuditFile> {
  const body = {
    dossier: "EU AI Act Article 12 Compliance Dossier",
    schema_version: 1,
    exported_at: new Date(input.exportedAt).toISOString(),
    hash_method:
      "SHA-256 over canonical JSON (object keys sorted at every depth, no whitespace) of every field except dossier_sha256",
    provider: {
      badge: input.providerBadge,
      live_check: input.providerCheck,
    },
    buyer: { account: input.buyerAccount },
    receipt_count: input.receipts.length,
    receipts: input.receipts,
  };
  const dossier = { ...body, dossier_sha256: await sha256Hex(canonicalJson(body)) };
  return {
    filename: AUDIT_FILENAME,
    mime: "application/json",
    content: `${JSON.stringify(dossier, null, 2)}\n`,
  };
}
