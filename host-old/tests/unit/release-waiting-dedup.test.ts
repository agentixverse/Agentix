import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, migrate } from "../../src/infrastructure/database";
import { MIGRATIONS } from "../../src/infrastructure/migrations";
import { Manifest } from "../../src/threads/manifest";
import { admit, byHash, listReleases, trustRelease } from "../../src/threads/releases";

const tempDirs: string[] = [];

function setupDb() {
  const dir = mkdtempSync(join(tmpdir(), "agentix-release-dedup-"));
  tempDirs.push(dir);
  const db = openDatabase(join(dir, "host.db"));
  migrate(db, MIGRATIONS);
  return db;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const enc = new TextEncoder();
const noopLog = () => {};

function makeManifest(version: string, extraHosts: string[] = []) {
  return Manifest.parse({
    name: "demo-thread",
    version,
    author: "agentix",
    description: "Test thread for release dedup",
    hosts: extraHosts,
    permissions: [],
  });
}

describe("release waiting dedup (retireStaleScanned)", () => {
  test("repeated edits to a waiting 2.0.0 release leave only 1 scanned row", () => {
    const db = setupDb();
    try {
      // 1.0.0 installs cleanly
      admit(db, makeManifest("1.0.0"), { "index.js": enc.encode("export default {};") }, "hash-1-0-0", noopLog);
      expect(byHash(db, "hash-1-0-0")?.state).toBe("installed");

      // 2.0.0 asks for new network_access host -> stays scanned
      admit(
        db,
        makeManifest("2.0.0", ["https://api.example.com"]),
        { "index.js": enc.encode("export default { v: 1 };") },
        "hash-2-0-0-a",
        noopLog,
      );
      expect(byHash(db, "hash-2-0-0-a")?.state).toBe("scanned");

      // Re-edit 2.0.0 -> new hash stays scanned, older 2.0.0 hash moves to declined
      admit(
        db,
        makeManifest("2.0.0", ["https://api.example.com"]),
        { "index.js": enc.encode("export default { v: 2 };") },
        "hash-2-0-0-b",
        noopLog,
      );
      expect(byHash(db, "hash-2-0-0-a")?.state).toBe("declined");
      expect(byHash(db, "hash-2-0-0-b")?.state).toBe("scanned");

      // Third edit 2.0.0 -> still only 1 scanned row
      admit(
        db,
        makeManifest("2.0.0", ["https://api.example.com"]),
        { "index.js": enc.encode("export default { v: 3 };") },
        "hash-2-0-0-c",
        noopLog,
      );
      const scanned = listReleases(db).filter((r) => r.name === "demo-thread" && r.state === "scanned");
      expect(scanned.map((r) => r.hash)).toEqual(["hash-2-0-0-c"]);
      expect(byHash(db, "hash-2-0-0-b")?.state).toBe("declined");
    } finally {
      db.close();
    }
  });

  test("trusting a 2.0.0 release retires any older scanned rows (<= 2.0.0)", () => {
    const db = setupDb();
    try {
      admit(db, makeManifest("1.0.0"), { "index.js": enc.encode("export default {};") }, "hash-1-0-0", noopLog);

      // 2.0.0 waiting (new capability)
      admit(
        db,
        makeManifest("2.0.0", ["https://api.example.com"]),
        { "index.js": enc.encode("export default { v: 2 };") },
        "hash-2-0-0",
        noopLog,
      );
      // 0.9.0 downgrade also waiting
      admit(
        db,
        makeManifest("0.9.0"),
        { "index.js": enc.encode("export default { v: 0 };") },
        "hash-0-9-0",
        noopLog,
      );
      expect(byHash(db, "hash-2-0-0")?.state).toBe("scanned");
      expect(byHash(db, "hash-0-9-0")?.state).toBe("scanned");

      // Trust 2.0.0 -> installs 2.0.0 and retires 0.9.0 (<= 2.0.0) to declined
      trustRelease(db, "hash-2-0-0");
      expect(byHash(db, "hash-2-0-0")?.state).toBe("installed");
      expect(byHash(db, "hash-0-9-0")?.state).toBe("declined");
      expect(listReleases(db).filter((r) => r.name === "demo-thread" && r.state === "scanned")).toHaveLength(0);
    } finally {
      db.close();
    }
  });

  test("a 0.9.0 downgrade stays scanned and does NOT retire a waiting 2.0.0 row", () => {
    const db = setupDb();
    try {
      admit(db, makeManifest("1.0.0"), { "index.js": enc.encode("export default {};") }, "hash-1-0-0", noopLog);

      // 2.0.0 waiting
      admit(
        db,
        makeManifest("2.0.0", ["https://api.example.com"]),
        { "index.js": enc.encode("export default { v: 2 };") },
        "hash-2-0-0",
        noopLog,
      );
      expect(byHash(db, "hash-2-0-0")?.state).toBe("scanned");

      // 0.9.0 downgrade arrives -> stays scanned, does NOT disturb 2.0.0
      admit(
        db,
        makeManifest("0.9.0"),
        { "index.js": enc.encode("export default { v: 0 };") },
        "hash-0-9-0",
        noopLog,
      );
      expect(byHash(db, "hash-0-9-0")?.state).toBe("scanned");
      expect(byHash(db, "hash-2-0-0")?.state).toBe("scanned");
    } finally {
      db.close();
    }
  });
});
