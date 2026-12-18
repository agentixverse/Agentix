/**
 * The Modal pause → resume chain, end to end on real bytes:
 *   Cloudflare `ModalWorkspaceRuntime.create` makes a hex master key and keeps only
 *   `sealSecret(masterKey, wrapSecret)` in runtimeState (deploy/cloudflare/src/runtime-modal.ts:87-88);
 *   `resume` unseals it (:155) and posts it to Modal `/resume`, whose `_start_host` writes it to the
 *   host's stdin → `AGENTIX_MASTER_KEY` (deploy/modal/app.py:28-29, :94-96);
 *   the host resolves it with `resolveMasterKey(dataDir, env)` (bindings/secrets.ts) — the key is never
 *   written to the data folder, so the filesystem snapshot holds only ciphertext.
 *   `env.secrets` rows live in `instance_secrets`; `env.store` rows in `thread_store` via `storeRoute`.
 * Pause = close the SQLite file (WAL checkpointed) and copy the data folder, as the snapshot image does;
 * resume = open the copy in a fresh process-like state with only the unsealed key.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import type { Database } from "bun:sqlite";
import { migrate, openDatabase } from "../../../host/src/infrastructure/database/connection";
import { randomHex, sealSecret, unsealSecret } from "../../demo-provisioner/src/core/crypto";
import { createSecrets, resolveMasterKey, SecretRefused } from "../src/bindings/secrets";
import { storeRoute } from "../src/spawner/workers";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (p: string) => {
  const d = mkdtempSync(join(tmpdir(), p));
  dirs.push(d);
  return d;
};

const THREAD = "propstream";

function seedInstances(db: Database): { a: number; b: number } {
  const now = Date.now();
  const { id: userId } = db.query("INSERT INTO users (created_at) VALUES (?) RETURNING id").get(now) as { id: number };
  const { id: sectorId } = db
    .query(
      "INSERT INTO sectors (user_id, command_id, command_hash, name, mode, state, policy, created_at) VALUES (?, ?, '', 'Live', 'live', 'active', '{}', ?) RETURNING id",
    )
    .get(userId, `cmd-${now}-${Math.random()}`, now) as { id: number };
  db.query("INSERT INTO thread_registry (hash, name, version, manifest, state, found_at) VALUES ('h1', ?, '0.1.0', '{}', 'installed', ?)").run(THREAD, now);
  const inst = () =>
    (
      db
        .query("INSERT INTO instances (sector_id, thread, release_hash, state, created_at) VALUES (?, ?, 'h1', 'attached', ?) RETURNING id")
        .get(sectorId, THREAD, now) as { id: number }
    ).id;
  return { a: inst(), b: inst() };
}

const storeReq = (method: string, key: string, body?: string) =>
  new Request(`http://host/store?key=${encodeURIComponent(key)}`, { method, ...(body !== undefined ? { body } : {}) });

/** Everything the host's restore chain does, given the env key the Modal sandbox got on stdin. */
async function openHost(dataDir: string, envMasterKey: string) {
  const db = openDatabase(join(dataDir, "agentix.db"));
  migrate(db);
  const secrets = createSecrets({ db: () => db, masterKey: () => resolveMasterKey(dataDir, envMasterKey) });
  return { db, secrets };
}

describe("Modal pause → resume restores env.secrets and env.store", () => {
  test("a 32-byte Fiber seed and store state come back byte for byte; nothing secret is on disk", async () => {
    const wrapSecret = randomHex(32);
    // create(): the CF runtime makes the key and keeps only its sealed form.
    const masterKey = randomHex(32);
    const sealedMasterKey = await sealSecret(masterKey, wrapSecret);
    const runtimeState = JSON.stringify({ sandboxId: "sb-1", snapshotImageId: null, sealedMasterKey });

    const live = tmp("agx-modal-live-");
    const first = await openHost(live, masterKey);
    const { a } = seedInstances(first.db);
    const seed = randomBytes(32);
    await first.secrets.put({ instance_id: a }, "fiber_seed", seed.toString("hex"));
    const kv = JSON.stringify({ channel: "0xabc", balance: "123456789012345678901234567890", nonce: 7 });
    expect((await storeRoute(first.db, THREAD, storeReq("PUT", "fiber/state", kv))).status).toBe(200);

    // pause(): close (checkpoints WAL), snapshot the filesystem; runtimeState keeps the sealed key only.
    first.db.close();
    const snapshot = tmp("agx-modal-snap-");
    cpSync(live, snapshot, { recursive: true });
    rmSync(live, { recursive: true, force: true });
    for (const f of readdirSync(snapshot)) {
      const bytes = readFileSync(join(snapshot, f));
      expect(bytes.includes(Buffer.from(masterKey))).toBe(false);
      expect(bytes.includes(Buffer.from(seed.toString("hex")))).toBe(false);
      expect(bytes.includes(seed)).toBe(false);
    }

    // resume(): unseal from runtimeState, hand to the fresh host via env.
    const restoredKey = await unsealSecret(JSON.parse(runtimeState).sealedMasterKey, wrapSecret);
    expect(restoredKey).toBe(masterKey);
    const second = await openHost(snapshot, restoredKey);
    try {
      const got = await second.secrets.get({ instance_id: a }, "fiber_seed");
      expect(Buffer.from(got!, "hex").equals(seed)).toBe(true);
      const res = await storeRoute(second.db, THREAD, storeReq("GET", "fiber/state"));
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(kv);
      expect(res.headers.get("etag")).toBe("1");
    } finally {
      second.db.close();
    }
  });

  test("a wrong master key refuses cleanly and never returns plaintext", async () => {
    const live = tmp("agx-modal-wrong-");
    const right = await openHost(live, randomHex(32));
    const { a } = seedInstances(right.db);
    await right.secrets.put({ instance_id: a }, "fiber_seed", randomBytes(32).toString("hex"));
    right.db.close();

    const wrong = await openHost(live, randomHex(32));
    try {
      const err = await wrong.secrets.get({ instance_id: a }, "fiber_seed").catch((e) => e);
      expect(err).toBeInstanceOf(SecretRefused);
      expect(String(err.message)).toContain("can't be decrypted");
      // A wrapSecret mismatch on the CF side fails before any key reaches the host.
      const sealed = await sealSecret(randomHex(32), randomHex(32));
      await expect(unsealSecret(sealed, randomHex(32))).rejects.toThrow();
    } finally {
      wrong.db.close();
    }
  });

  test("a row read under another instance_id refuses (AAD binds the instance)", async () => {
    const live = tmp("agx-modal-aad-");
    const key = randomHex(32);
    const h = await openHost(live, key);
    try {
      const { a, b } = seedInstances(h.db);
      await h.secrets.put({ instance_id: a }, "fiber_seed", "aa".repeat(32));
      // Copy a's sealed row to b verbatim: same key, different owner.
      h.db.query("INSERT INTO instance_secrets (instance_id, name, value, size, legacy_aad, updated_at) SELECT ?, name, value, size, NULL, updated_at FROM instance_secrets WHERE instance_id = ?").run(b, a);
      const err = await h.secrets.get({ instance_id: b }, "fiber_seed").catch((e) => e);
      expect(err).toBeInstanceOf(SecretRefused);
      expect(await h.secrets.get({ instance_id: a }, "fiber_seed")).toBe("aa".repeat(32));
    } finally {
      h.db.close();
    }
  });
});
