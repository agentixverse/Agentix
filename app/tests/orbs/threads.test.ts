// The orb page's thread row (9.3 C4): recorded responses only, no host boot, no DOM. Every orb is made by
// exactly one network thread, fixed for life, and it is the orb's only thread (orb.mdx).
import { describe, expect, test } from "bun:test";
import { threadLine, type Attachment } from "../../src/orbs/threads";

// Recorded shape from GET /sectors/:id/orbs (listOrbs → decode → attachmentsOf, orbs.ts): each orb carries its `threads`.
const NETWORK: Attachment = { id: 7, name: "paper-net", release_hash: "a1b2", role: "network", state: "attached" };

describe("orb threads functions", () => {
  test("the row names the thread, its role, and its state", () => {
    expect(threadLine(NETWORK)).toBe("paper-net · network · attached");
  });
});
