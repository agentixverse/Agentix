// Attach/detach on the orb page (9.3 C4): recorded responses only, no host
// boot, no DOM. Every orb is made by exactly one network thread, fixed for
// life (orb.mdx:12); an extension goes only on orbs its network made (:15).
import { describe, expect, test } from "bun:test";
import { attachBody, detachPath, detachable, threadLine, type Attachment } from "../../src/orbs/threads";

// Recorded shapes from GET /sectors/:id/orbs (listOrbs → decode →
// attachmentsOf, orbs.ts:44-50): each orb carries its `threads`.
const NETWORK: Attachment = { id: 7, name: "paper-net", release_hash: "a1b2", role: "network", state: "attached" };
const EXTENSION: Attachment = { id: 8, name: "depeg-watcher", release_hash: "c3d4", role: "extension", state: "attached" };

describe("orb threads functions", () => {
  test("a network thread is fixed for the orb's life — no detach button (orb.mdx:12)", () => {
    expect(detachable(NETWORK)).toBe(false);
  });

  test("an attached extension can detach", () => {
    expect(detachable(EXTENSION)).toBe(true);
  });

  test("a detached extension stays listed, with no detach button", () => {
    expect(detachable({ ...EXTENSION, state: "detached" })).toBe(false);
  });

  test("detach posts the attachment id (orbs.ts:182)", () => {
    expect(detachPath(3, EXTENSION.id)).toBe("/orbs/3/threads/8");
  });

  test("attach posts the thread's workspace name (server.ts:72)", () => {
    expect(attachBody("depeg-watcher")).toEqual({ thread: "depeg-watcher" });
  });

  test("the row names the thread, its role, and its state", () => {
    expect(threadLine(EXTENSION)).toBe("depeg-watcher · extension · attached");
  });
});
