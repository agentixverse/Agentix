import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { installedSurface } from "../../../host-old/src/composer/surface";
import { CheckAnswer, composerCheck } from "../../../host-old/src/composer/wasm";
import { migrate } from "../../../host-old/src/infrastructure/database";

const REPO_ROOT = join(import.meta.dir, "../../..");

describe("templates/concordium-signal-trader.json", () => {
  test("passes real composerCheck against installed surface with concordium + uniswap", () => {
    const db = new Database(":memory:", { strict: true });
    migrate(db);
    const now = Date.now();

    const concordiumManifest = readFileSync(join(REPO_ROOT, "threads/concordium/agx.json"), "utf8");
    const uniswapManifest = readFileSync(join(REPO_ROOT, "threads/uniswap/agx.json"), "utf8");

    db.run(
      "INSERT INTO thread_registry (id, hash, name, version, manifest, state, found_at) VALUES (1, 'h-concordium', 'concordium', '1.0.0', ?, 'installed', ?)",
      [concordiumManifest, now],
    );
    db.run(
      "INSERT INTO thread_registry (id, hash, name, version, manifest, state, found_at) VALUES (2, 'h-uniswap', 'uniswap', '1.0.0', ?, 'installed', ?)",
      [uniswapManifest, now],
    );

    const surface = installedSurface(db);
    const templateRaw = readFileSync(join(REPO_ROOT, "templates/concordium-signal-trader.json"), "utf8");

    const parsed = CheckAnswer.parse(composerCheck(templateRaw, JSON.stringify(surface)));
    expect(parsed.refusals ?? []).toEqual([]);
    expect(parsed.passed).toBeTruthy();
  });
});
