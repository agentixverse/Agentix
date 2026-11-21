// The issue screen's mission-size read (9.2-master-r1 F2): it must go through
// the host client, whose token lives at sessionStorage["agentix.token"]
// (api/token.ts). The old raw fetch read localStorage/sessionStorage
// "agentix_token" — a key nothing writes — so the request went out bearer-less
// and 401d against the bearer-protected mission route.
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const ROUTE = join(import.meta.dir, "../src/routes/_main/issues/$id.tsx");

describe("issue mission-size read", () => {
  test("uses api.get from the host client, never a hand-rolled fetch", () => {
    const src = readFileSync(ROUTE, "utf8");
    expect(src).toContain('api.get<');
    expect(src).toContain("`/missions/");
  });

  test("never reads the dead token key", () => {
    const src = readFileSync(ROUTE, "utf8");
    expect(src).not.toContain("agentix_token");
    expect(src).not.toContain("localStorage.getItem(\"agentix_token\")");
  });
});
