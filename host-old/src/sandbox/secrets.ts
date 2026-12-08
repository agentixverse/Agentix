/**
 * A thread's secure storage (docs/reference/threads/bindings/secrets.mdx): a private, encrypted key-value store
 * for one thread on one orb. What a thread does with a value is its own business. The master key is
 * in the OS keychain, by `Bun.secrets`, so the host can restart with nobody there.
 */
import type { Database } from "bun:sqlite";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { z } from "zod";
import { rows } from "@agentix/kernel";

export const MAX_NAME_CHARS = 256;
export const MAX_VALUE_BYTES = 1024 * 1024;
export const MAX_TOTAL_BYTES = 16 * 1024 * 1024;

export type Owner = { instance_id: number };

/** Says what is wrong, never what the value was. */
export class SecretRefused extends Error {}

const KEY_BYTES = 32;
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** Parse a 32-byte master key from 64 hex chars (optional 0x prefix) or base64. Throws SecretRefused if malformed. */
export function parseMasterKey(raw: string): Buffer {
  const trimmed = raw.trim();
  if (!trimmed) throw new SecretRefused("AGENTIX_MASTER_KEY must not be empty");
  const hex = /^(?:0[xX])?([0-9a-fA-F]{64})$/.exec(trimmed);
  if (hex) return Buffer.from(hex[1]!, "hex");
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) && trimmed.length % 4 === 0) {
    const buf = Buffer.from(trimmed, "base64");
    if (buf.length === KEY_BYTES && buf.toString("base64") === trimmed) return buf;
  }
  throw new SecretRefused("AGENTIX_MASTER_KEY must be a 32-byte key encoded as 64 hex chars (optional 0x prefix) or base64");
}

/** Resolve the master key: explicit env key (never written to dataDir), else OS keychain. */
export async function resolveMasterKey(dataDir: string, envMasterKey?: string | null): Promise<Buffer | null> {
  const trimmed = envMasterKey?.trim();
  if (trimmed) return parseMasterKey(trimmed);
  return keychainKey(dataDir);
}

/** The master key for this data folder, from the keychain, made on first use. Null with no keychain. */
export async function keychainKey(dataDir: string): Promise<Buffer | null> {
  const where = { service: "agentix", name: `master:${dataDir}` };
  try {
    const found = await Bun.secrets.get(where);
    if (found) return Buffer.from(found, "base64");
    const made = randomBytes(KEY_BYTES);
    await Bun.secrets.set({ ...where, value: made.toString("base64") });
    return made;
  } catch {
    return null;
  }
}

// Bound to whose it is, so a row copied to another instance or name can't be read there.
const boundTo = (o: Owner, name: string) => Buffer.from(JSON.stringify(["instance", o.instance_id, name]));

export function createSecrets(deps: { db: () => Database | null; masterKey: () => Promise<Buffer | null> }) {
  let key: Promise<Buffer | null> | null = null;
  const master = async () => {
    key ??= deps.masterKey().catch(() => null);
    const found = await key;
    if (!found || found.length !== KEY_BYTES) throw new SecretRefused("secrets are unavailable: this machine has no keychain to hold their key");
    return found;
  };
  const db = () => {
    const d = deps.db();
    if (!d) throw new SecretRefused("the database is closed");
    return d;
  };
  const checkName = (name: string) => {
    if (!name || name.length > MAX_NAME_CHARS) throw new SecretRefused(`a secret's name is 1 to ${MAX_NAME_CHARS} characters`);
  };
  const Sealed = z.object({ value: z.instanceof(Uint8Array), legacy_aad: z.string().nullable() });
  const LegacyRow = z.object({ instance_id: z.number(), name: z.string(), value: z.instanceof(Uint8Array), legacy_aad: z.string() });
  const Used = z.object({ used: z.number() });

  const seal = (k: Buffer, aad: Buffer, plaintext: string): Buffer => {
    const iv = randomBytes(IV_BYTES);
    const c = createCipheriv("aes-256-gcm", k, iv);
    c.setAAD(aad);
    const sealed = Buffer.concat([c.update(plaintext), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), sealed]);
  };

  const unseal = (k: Buffer, aad: Buffer, raw: Uint8Array): string => {
    const b = Buffer.from(raw);
    const d = createDecipheriv("aes-256-gcm", k, b.subarray(0, IV_BYTES));
    d.setAuthTag(b.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
    d.setAAD(aad);
    return Buffer.concat([d.update(b.subarray(IV_BYTES + TAG_BYTES)), d.final()]).toString();
  };

  return {
    /** Null if there is none. A row that can't be decrypted says so, rather than looking empty. */
    async get(o: Owner, name: string): Promise<string | null> {
      checkName(name);
      const k = await master();
      const row = Sealed.nullable().parse(
        db().query("SELECT value, legacy_aad FROM instance_secrets WHERE instance_id = ? AND name = ?").get(o.instance_id, name),
      );
      if (!row) return null;
      const aad = row.legacy_aad !== null ? Buffer.from(row.legacy_aad) : boundTo(o, name);
      let plaintext: string;
      try {
        plaintext = unseal(k, aad, row.value);
      } catch {
        throw new SecretRefused(`the secret ${name} can't be decrypted: its key or its row has changed`);
      }
      if (row.legacy_aad !== null) {
        const resealed = seal(k, boundTo(o, name), plaintext);
        db()
          .query("UPDATE instance_secrets SET value = ?, legacy_aad = NULL, updated_at = ? WHERE instance_id = ? AND name = ?")
          .run(resealed, Date.now(), o.instance_id, name);
      }
      return plaintext;
    },

    async put(o: Owner, name: string, value: string) {
      checkName(name);
      const bytes = Buffer.byteLength(value);
      if (bytes > MAX_VALUE_BYTES) throw new SecretRefused(`a secret's value is at most ${MAX_VALUE_BYTES} bytes, and this is ${bytes}`);
      const k = await master();
      const stored = seal(k, boundTo(o, name), value);
      const d = db();
      d.transaction(() => {
        const { used } = Used.parse(
          d.query("SELECT COALESCE(SUM(size), 0) AS used FROM instance_secrets WHERE instance_id = ? AND name != ?").get(o.instance_id, name),
        );
        if (used + bytes > MAX_TOTAL_BYTES) throw new SecretRefused(`an instance's secrets are at most ${MAX_TOTAL_BYTES} bytes, and this would be ${used + bytes}`);
        d.query(
          `INSERT INTO instance_secrets (instance_id, name, value, size, legacy_aad, updated_at) VALUES (?, ?, ?, ?, NULL, ?)
           ON CONFLICT (instance_id, name) DO UPDATE SET value = excluded.value, size = excluded.size, legacy_aad = NULL, updated_at = excluded.updated_at`
        ).run(o.instance_id, name, stored, bytes, Date.now());
      }).immediate();
    },

    delete(o: Owner, name: string) {
      checkName(name);
      db().query("DELETE FROM instance_secrets WHERE instance_id = ? AND name = ?").run(o.instance_id, name);
    },

    /** Names and when each was set. Never a value. */
    list: (o: Owner) =>
      rows(
        z.object({ name: z.string(), set_at: z.number() }),
        db().query("SELECT name, updated_at AS set_at FROM instance_secrets WHERE instance_id = ? ORDER BY name").all(o.instance_id),
      ),

    /** Re-encrypts every migrated row that still has legacy_aad under the new instance AAD. */
    async resealLegacySecrets(): Promise<{ resealed: number; failed: number }> {
      const d = db();
      const legacyRows = rows(
        LegacyRow,
        d.query("SELECT instance_id, name, value, legacy_aad FROM instance_secrets WHERE legacy_aad IS NOT NULL").all(),
      );
      if (legacyRows.length === 0) return { resealed: 0, failed: 0 };
      const k = await master();
      let resealed = 0;
      let failed = 0;
      const update = d.query("UPDATE instance_secrets SET value = ?, legacy_aad = NULL, updated_at = ? WHERE instance_id = ? AND name = ?");
      for (const r of legacyRows) {
        try {
          const plaintext = unseal(k, Buffer.from(r.legacy_aad), r.value);
          const next = seal(k, boundTo({ instance_id: r.instance_id }, r.name), plaintext);
          update.run(next, Date.now(), r.instance_id, r.name);
          resealed++;
        } catch {
          failed++;
        }
      }
      return { resealed, failed };
    },
  };
}
export type Secrets = ReturnType<typeof createSecrets>;

export type SystemSecretOwner = { scope: string; owner_id: string };

const boundSystemTo = (o: SystemSecretOwner, name: string) => Buffer.from(JSON.stringify([o.scope, o.owner_id, name]));

/**
 * Encrypted system-level secret store (e.g. scope "sys:treasury").
 * Physically separate from `secrets` (no orb_id FK) and never exposed over GET routes.
 */
export function createSystemSecrets(deps: { db: () => Database | null; masterKey: () => Promise<Buffer | null> }) {
  let key: Promise<Buffer | null> | null = null;
  const master = async () => {
    key ??= deps.masterKey().catch(() => null);
    const found = await key;
    if (!found || found.length !== KEY_BYTES) throw new SecretRefused("secrets are unavailable: this machine has no keychain to hold their key");
    return found;
  };
  const db = () => {
    const d = deps.db();
    if (!d) throw new SecretRefused("the database is closed");
    return d;
  };
  const checkName = (name: string) => {
    if (!name || name.length > MAX_NAME_CHARS) throw new SecretRefused(`a secret's name is 1 to ${MAX_NAME_CHARS} characters`);
  };
  const Sealed = z.object({ value: z.instanceof(Uint8Array) });

  return {
    async get(o: SystemSecretOwner, name: string): Promise<string | null> {
      checkName(name);
      const k = await master();
      const row = Sealed.nullable().parse(
        db().query("SELECT value FROM system_secrets WHERE scope = ? AND owner_id = ? AND name = ?").get(o.scope, o.owner_id, name)
      );
      if (!row) return null;
      try {
        const b = Buffer.from(row.value);
        const d = createDecipheriv("aes-256-gcm", k, b.subarray(0, IV_BYTES));
        d.setAuthTag(b.subarray(IV_BYTES, IV_BYTES + TAG_BYTES));
        d.setAAD(boundSystemTo(o, name));
        return Buffer.concat([d.update(b.subarray(IV_BYTES + TAG_BYTES)), d.final()]).toString();
      } catch {
        throw new SecretRefused(`the secret ${name} can't be decrypted: its key or its row has changed`);
      }
    },

    async put(o: SystemSecretOwner, name: string, value: string) {
      checkName(name);
      const bytes = Buffer.byteLength(value);
      if (bytes > MAX_VALUE_BYTES) throw new SecretRefused(`a secret's value is at most ${MAX_VALUE_BYTES} bytes, and this is ${bytes}`);
      const k = await master();
      const iv = randomBytes(IV_BYTES);
      const c = createCipheriv("aes-256-gcm", k, iv);
      c.setAAD(boundSystemTo(o, name));
      const sealed = Buffer.concat([c.update(value), c.final()]);
      const stored = Buffer.concat([iv, c.getAuthTag(), sealed]);
      db().query(
        `INSERT INTO system_secrets (scope, owner_id, name, value, set_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (scope, owner_id, name) DO UPDATE SET value = excluded.value, set_at = excluded.set_at`
      ).run(o.scope, o.owner_id, name, stored, Date.now());
    },

    delete(o: SystemSecretOwner, name: string) {
      checkName(name);
      db().query("DELETE FROM system_secrets WHERE scope = ? AND owner_id = ? AND name = ?").run(o.scope, o.owner_id, name);
    },
  };
}
export type SystemSecrets = ReturnType<typeof createSystemSecrets>;
