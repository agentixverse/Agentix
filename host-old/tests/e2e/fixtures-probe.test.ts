// M1 Tier 3 probe: verifies startTestHost, threadsBundle, SectorStream SSE (: connected + event),
// and graceful stop() with zero workerd or socket folder leaks.
import { afterAll, beforeAll, describe, expect, test, setDefaultTimeout } from "bun:test";
import { startTestHost, type TestHost } from "../fixtures/test-host";

// A realistic default for a file that boots a host (testing rule 2); a test that needs longer says why.
setDefaultTimeout(30_000);

describe("M1 Tier 3 TestHost & SectorStream probe", () => {
  let h: TestHost;
  beforeAll(async () => {
    h = await startTestHost({ bundles: ["shipped", "fault-threads"] });
  }, 30_000);
  afterAll(async () => {
    await h?.stop();
  }, 30_000);

  test("boots on ephemeral port, opens SSE stream, receives journal event, and stops cleanly", async () => {
    const { sector } = await h.freshSector({ network: "fault-net", extensions: ["fault-dex"] });
    const stream = await h.stream(sector.id);
    try {
      const entry = await stream.waitFor((e) => e.type === "reconcile.baseline", 10_000, "reconcile.baseline");
      expect(entry.sector_id).toBe(sector.id);
    } finally {
      stream.close();
    }
  }, 20_000);
});
