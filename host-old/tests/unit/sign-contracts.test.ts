// proves: threads/capabilities/sign.5
import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { migrate } from "../../src/infrastructure/database";
import { Manifest, asksForNothingNew, signContractSummary } from "../../src/threads/manifest";
import { admit, byHash, installedRelease } from "../../src/threads/releases";

function makeWalletManifest(overrides?: {
  version?: string;
  chains?: string[];
  contracts?: string[];
}) {
  return {
    name: "hsk-dex",
    version: overrides?.version ?? "1.0.0",
    author: "agentix",
    description: "HashKey Chain DEX thread",
    network: { id: "hsk-dex", custody: "wallet" as const },
    account: "HSK wallet",
    hosts: ["https://api.hsk.example"],
    permissions: ["wallet"],
    capabilities: {
      statement: { positions: true },
      sign: {
        chains: overrides?.chains ?? ["eip155:177"],
        standards: ["eip1559"],
        ...(overrides?.contracts ? { contracts: overrides.contracts } : {}),
      },
    },
  };
}

describe("12.3f sign.contracts manifest validation, summary, and trust gate", () => {
  test("accepts valid sign.contracts matching sign.chains", () => {
    const m = Manifest.parse(
      makeWalletManifest({
        chains: ["eip155:177"],
        contracts: ["eip155:177:0x1111111111111111111111111111111111111111"],
      })
    );
    expect(m.capabilities.sign?.contracts).toEqual([
      "eip155:177:0x1111111111111111111111111111111111111111",
    ]);
  });

  test("refuses sign.contracts on a chain not declared in sign.chains", () => {
    const result = Manifest.safeParse(
      makeWalletManifest({
        chains: ["eip155:177"],
        contracts: ["eip155:1:0x1111111111111111111111111111111111111111"],
      })
    );
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((i) => i.message.includes("eip155:1"))).toBe(true);
    }
  });

  test("formats install permission summary for sign.contracts", () => {
    const m = Manifest.parse(
      makeWalletManifest({
        chains: ["eip155:177"],
        contracts: [
          "eip155:177:0x1111111111111111111111111111111111111111",
          "eip155:177:0x2222222222222222222222222222222222222222",
        ],
      })
    );
    const lines = signContractSummary(m);
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain("Calls these contracts on eip155:177");
    expect(lines[0]).toContain("0x1111111111111111111111111111111111111111");
  });

  test("asksForNothingNew returns false when sign.contracts adds or changes a contract", () => {
    const v1 = Manifest.parse(
      makeWalletManifest({
        version: "1.0.0",
        chains: ["eip155:177"],
        contracts: ["eip155:177:0x1111111111111111111111111111111111111111"],
      })
    );
    const v2 = Manifest.parse(
      makeWalletManifest({
        version: "1.1.0",
        chains: ["eip155:177"],
        contracts: [
          "eip155:177:0x1111111111111111111111111111111111111111",
          "eip155:177:0x2222222222222222222222222222222222222222",
        ],
      })
    );
    expect(asksForNothingNew(v2, v1)).toBe(false);
  });

  test("a release that adds a contract waits for user trust in admit()", () => {
    const db = new Database(":memory:");
    migrate(db);
    const events: string[] = [];
    const log = (event: string) => events.push(event);
    const files = {
      "logic/worker.js": new TextEncoder().encode("export default {};"),
    };

    const v1 = Manifest.parse(
      makeWalletManifest({
        version: "1.0.0",
        chains: ["eip155:177"],
        contracts: ["eip155:177:0x1111111111111111111111111111111111111111"],
      })
    );
    admit(db, v1, files, "hash-v1", log);
    expect(installedRelease(db, "hsk-dex")?.hash).toBe("hash-v1");

    const v2 = Manifest.parse(
      makeWalletManifest({
        version: "1.1.0",
        chains: ["eip155:177"],
        contracts: [
          "eip155:177:0x1111111111111111111111111111111111111111",
          "eip155:177:0x2222222222222222222222222222222222222222",
        ],
      })
    );
    admit(db, v2, files, "hash-v2", log);

    // v2 must stay in 'scanned' waiting for user trust; v1 stays installed.
    expect(byHash(db, "hash-v2")?.state).toBe("scanned");
    expect(installedRelease(db, "hsk-dex")?.hash).toBe("hash-v1");
    expect(events).toContain("thread-waiting");
  });

  test("a release that adds a chain in sign.chains waits for user trust in admit()", () => {
    const db = new Database(":memory:");
    migrate(db);
    const files = {
      "logic/worker.js": new TextEncoder().encode("export default {};"),
    };

    const v1 = Manifest.parse(makeWalletManifest({ version: "1.0.0", chains: ["eip155:177"] }));
    admit(db, v1, files, "hash-c1", () => {});
    expect(installedRelease(db, "hsk-dex")?.hash).toBe("hash-c1");

    const v2 = Manifest.parse(makeWalletManifest({ version: "1.1.0", chains: ["eip155:177", "eip155:133"] }));
    admit(db, v2, files, "hash-c2", () => {});
    expect(byHash(db, "hash-c2")?.state).toBe("scanned");
    expect(installedRelease(db, "hsk-dex")?.hash).toBe("hash-c1");
  });
});
