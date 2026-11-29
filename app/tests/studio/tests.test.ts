import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { saveTemplate, strategy } from "../../../host-old/tests/fixtures/template";
import { startTestHost, uniqueCmd, type TestHost } from "../../../host-old/tests/fixtures/test-host";
import { waitUntil } from "../../../host-old/tests/fixtures/wait";

let host: TestHost;
beforeAll(async () => {
  host = await startTestHost({ bundles: ["shipped", "parity-threads"] });
}, 30_000);
afterAll(async () => {
  await host?.stop();
});

function testInput(versionId: number) {
  const from = Date.UTC(2026, 5, 1);
  return {
    command_id: uniqueCmd("app-replay"),
    version_id: versionId,
    thread: "parity-net",
    interval: "1m",
    from,
    to: from + 300_000,
    trade: {
      spot: {
        assets: ["x:OPEN", "x:USDC"],
        side: "buy",
        qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 },
      },
    },
  };
}

describe("v2 strategy test runs", () => {
  test("a saved strategy runs to a report and the sector journal is readable", async () => {
    const { sector, orb } = await host.freshSector({ mode: "paper", network: "parity-net", extensions: [] });
    const saved = await saveTemplate(host, strategy("parity-flip"));
    expect(saved.status).toBe(201);

    const created = await host.call("POST", "/tests", {
      ...testInput(saved.body.version_id),
      orb_id: orb.id,
    });
    expect(created.body.state).toBe("queued");

    let result = created.body;
    await waitUntil(async () => {
      result = (await host.call("GET", `/tests/${created.body.id}`)).body;
      return result.state === "done" || result.state === "failed";
    }, "the strategy test to finish", { timeoutMs: 25_000 });

    expect(result.state).toBe("done");
    expect(result.report.fingerprint).toMatch(/\S/);
    expect(result.report.fills[0]?.side).toBe("buy");
    expect(result.report.fills.some((fill: { side: string }) => fill.side === "sell")).toBe(true);
    expect(result.report.cost_sources).toHaveProperty("fee_bps");

    const journal = await host.call("GET", `/sectors/${sector.id}/journal`);
    expect(journal.status).toBe(200);
    expect(journal.body.length).toBeGreaterThan(0);
    for (const row of journal.body) {
      expect(row.seq).toBeTypeOf("number");
      expect(row.at).toBeTypeOf("number");
      expect(row.type).toBeTypeOf("string");
    }
  }, 60_000);

  test("an unknown template version returns a named refusal", async () => {
    const res = await host.call("POST", "/tests", testInput(99999999));
    expect(res.status).toBe(404);
    expect(res.body.error).toMatch(/99999999|no template/);
  });
});
