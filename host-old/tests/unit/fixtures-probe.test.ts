// M1 fixture probes: verifies Tier 2a in-process host, fake-venue, rooms.watch waiter,
// threads-bundle symlinks, and model-server without starting any subprocess or workerd.
import { afterAll, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { append } from "../../src/trading/journal";
import { createInProcessHost } from "../fixtures/in-process";
import { completion, startModelServer } from "../fixtures/model-server";
import { threadsBundle } from "../fixtures/threads-bundle";
import { waitForJournalRoom } from "../fixtures/wait";

describe("M1 fixture probes", () => {
  const host = createInProcessHost({ http: true });
  const model = startModelServer();
  afterAll(async () => {
    model.stop();
    await host.close();
  });

  test("in-process HTTP serve() answers authenticated routes on an ephemeral port", async () => {
    const unauth = await host.call("GET", "/sectors", undefined, false);
    expect(unauth.status).toBe(401);
    const ok = await host.call("GET", "/sectors");
    expect(ok.status).toBe(200);
    expect(Array.isArray(ok.body)).toBe(true);
  });

  test("waitForJournalRoom wakes via rooms.watch without overwriting relayJournal's onAppended", async () => {
    const { sector } = host.freshSector();
    const pending = waitForJournalRoom(host.rooms, host.db, sector.id, (e) => e.type === "chat", 2_000, "chat");
    append(host.db, {
      sector_id: sector.id,
      mission_id: null,
      type: "chat",
      by: { kind: "user" },
      content: { text: "ping" },
    });
    const hit = await pending;
    expect(hit.type).toBe("chat");
    expect(hit.content.text).toBe("ping");
  });

  test("threadsBundle returns a cached symlinked directory containing shipped + fixture threads", () => {
    const a = threadsBundle(["shipped", "fault-threads"]);
    const b = threadsBundle(["shipped", "fault-threads"]);
    expect(a).toBe(b);
    expect(existsSync(join(a, "paper-net/agx.json"))).toBe(true);
    expect(existsSync(join(a, "fault-dex/agx.json"))).toBe(true);
  });

  test("model-server serves scripted completions on an ephemeral port", async () => {
    model.setHandler(() => completion({ content: "ok-probe" }));
    const res = await fetch(`${model.url}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "hi" }] }),
    });
    expect(res.status).toBe(200);
    expect(((await res.json()) as any).choices[0].message.content).toBe("ok-probe");
    expect(model.asked).toHaveLength(1);
  });
});
