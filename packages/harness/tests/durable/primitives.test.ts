import { describe, expect, it } from "bun:test";
import { z } from "zod";
import {
  HarnessRegistry,
  checkSleep,
  createSummaryEntry,
  defineSignal,
  deliverSignal,
  deriveActiveContext,
  isPark,
  isStaleHead,
  parkError,
  planSystemEntry,
  readSignal,
  renderSections,
  replaySections,
  selectCut,
  sleepDue,
  sleepWake,
  truncateToolOutput,
  wrapComposite,
  type EntryRecord,
  type PromptSection,
  type TaskRecord,
  type ToolDef,
} from "../../src/durable";

describe("durable/truncate", () => {
  it("passes through small outputs unchanged", () => {
    const res = truncateToolOutput("hello\nworld", { maxBytes: 1024, maxLines: 100 });
    expect(res.truncated).toBe(false);
    expect(res.text).toBe("hello\nworld");
    expect(res.droppedBytes).toBe(0);
    expect(res.droppedLines).toBe(0);
  });

  it("truncates by line limit with head/tail notice", () => {
    const lines = Array.from({ length: 50 }, (_, i) => `line-${i + 1}`).join("\n");
    const res = truncateToolOutput(lines, { maxBytes: 64 * 1024, maxLines: 10 });
    expect(res.truncated).toBe(true);
    expect(res.droppedLines).toBeGreaterThan(0);
    expect(res.text).toContain("line-1");
    expect(res.text).toContain("line-50");
    expect(res.text).toContain("truncated");
  });

  it("truncates by UTF-8 byte limit without exceeding cap", () => {
    const big = "é".repeat(500); // 1000 UTF-8 bytes
    const res = truncateToolOutput(big, { maxBytes: 200, maxLines: 1000 });
    expect(res.truncated).toBe(true);
    expect(res.droppedBytes).toBeGreaterThan(0);
    expect(new TextEncoder().encode(res.text).byteLength).toBeLessThanOrEqual(200);
  });
});

describe("durable/signals", () => {
  const ApprovalSignal = defineSignal({
    name: "approval",
    version: 1,
    schema: z.object({ approved: z.boolean(), note: z.string().optional() }),
  });

  function makeTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
    return {
      id: "task-1",
      conversationId: "conv-1",
      runId: "run-1",
      kind: "tool",
      status: "sleeping",
      epoch: 1,
      attempt: 1,
      restarts: 0,
      turnCount: 1,
      abortRequested: false,
      runKind: "draft",
      createdAt: 1000,
      updatedAt: 1000,
      ...overrides,
    };
  }

  it("handles not_found, invalid payload, early delivery, duplicate, and closed", () => {
    expect(deliverSignal(null, ApprovalSignal, "k1", { approved: true }, 1000).result).toBe("not_found");

    const running = makeTask({ status: "running" });
    expect(deliverSignal(running, ApprovalSignal, "", { approved: true }, 1000).result).toBe("invalid");
    expect(deliverSignal(running, ApprovalSignal, "k1", { approved: "yes" }, 1000).result).toBe("invalid");

    // Early delivery while running
    const first = deliverSignal(running, ApprovalSignal, "k1", { approved: true }, 1000);
    expect(first.result).toBe("delivered");
    expect(first.nextMemos).toBeDefined();

    // Duplicate delivery
    const withMemo = makeTask({ status: "running", signalMemos: first.nextMemos });
    expect(deliverSignal(withMemo, ApprovalSignal, "k1", { approved: false }, 1001).result).toBe("duplicate");
    expect(readSignal(withMemo.signalMemos, ApprovalSignal, "k1")).toEqual({
      kind: "value",
      value: { approved: true },
    });

    // Closed on terminal or abortRequested
    expect(deliverSignal(makeTask({ status: "terminal" }), ApprovalSignal, "k2", { approved: true }, 1000).result).toBe("closed");
    expect(deliverSignal(makeTask({ abortRequested: true }), ApprovalSignal, "k2", { approved: true }, 1000).result).toBe("closed");
  });

  it("handles deadline expiry and enforces one-wait-per-key consumption", () => {
    const sleeping = makeTask({
      status: "sleeping",
      wakeAt: 2000,
      signalKeys: [ApprovalSignal.key("k1"), ApprovalSignal.key("k2")],
    });

    // Delivering past deadline closes the key
    const late = deliverSignal(sleeping, ApprovalSignal, "k1", { approved: true }, 2500);
    expect(late.result).toBe("closed");
    expect(readSignal(late.nextMemos, ApprovalSignal, "k1")).toEqual({ kind: "expired" });

    // Ready signal wins over deadline expiry
    const delivered = deliverSignal(sleeping, ApprovalSignal, "k2", { approved: true }, 1500);
    expect(delivered.result).toBe("delivered");
    const wake = sleepWake({ until: 2000, signals: sleeping.signalKeys }, delivered.nextMemos, 2500);
    expect(wake?.wake).toEqual({ reason: "signal", signal: "approval", key: "k2" });

    // Consumed key cannot be slept on again
    expect(() =>
      checkSleep({ until: 5000, signals: [ApprovalSignal.key("k2")] }, wake?.nextMemos, "task-1"),
    ).toThrow(/already woke/i);

    // Pure expiry marks unsatisfied keys expired
    expect(sleepDue({ until: 2000, signals: sleeping.signalKeys }, {}, 1999)).toBe(false);
    expect(sleepDue({ until: 2000, signals: sleeping.signalKeys }, {}, 2000)).toBe(true);
    const expiredWake = sleepWake({ until: 2000, signals: sleeping.signalKeys }, {}, 2000);
    expect(expiredWake?.wake).toEqual({ reason: "expired" });
    expect(readSignal(expiredWake?.nextMemos, ApprovalSignal, "k1")).toEqual({ kind: "expired" });
  });
});

describe("durable/parks", () => {
  const baseTool: ToolDef<{ x: number }> = {
    name: "t",
    version: 1,
    description: "test",
    inputSchema: z.object({ x: z.number() }),
    replay: "safe",
    roles: ["studio"],
    execute: async () => ({ kind: "sleep", until: 5000 }),
  };

  it("validates park shapes and rejects mixed result fields or wrapper-invented parks", async () => {
    expect(isPark({ kind: "sleep", until: 1000 })).toBe(true);
    expect(isPark({ output: "ok" })).toBe(false);

    expect(parkError(baseTool, { kind: "sleep", until: 1000 })).toBeUndefined();
    expect(parkError(baseTool, { kind: "invalid" } as never)).toContain("sleep or wait");
    expect(parkError(baseTool, { kind: "sleep", output: "bad" } as never)).toContain("output");

    const badWrapper = wrapComposite(baseTool, (inner) => ({
      ...inner,
      execute: async () => ({ kind: "sleep", until: 9999 }),
    }));
    const ctx = {} as Parameters<ToolDef["execute"]>[1];
    const park = await badWrapper.execute({ x: 1 }, ctx);
    expect(isPark(park)).toBe(true);
    if (isPark(park)) {
      expect(parkError(badWrapper, park, ctx)).toContain("wrapper");
    }
  });
});

describe("durable/prompt", () => {
  it("only emits system entry when sections or offered tools actually change, and emits full baseline after head", async () => {
    const sections: PromptSection[] = [
      { key: "role", render: () => "You are Studio." },
      { key: "rules", render: () => "Stay bounded." },
    ];
    const tools: ToolDef[] = [
      {
        name: "read_draft",
        version: 1,
        description: "Read draft",
        inputSchema: z.object({}),
        replay: "safe",
        roles: ["studio"],
        execute: async () => ({ output: "{}" }),
      },
    ];

    const desired1 = await renderSections(sections, { role: "studio", scope: { workspaceId: "w", principalId: "p", sectorId: 1, role: "studio", targetId: "d" } }, new Map());
    const plan1 = planSystemEntry({ entries: [], headEntryId: null }, desired1, tools, 1000);
    expect(plan1).toBeDefined();
    expect(plan1?.sections).toEqual({
      role: "<role>\nYou are Studio.\n</role>",
      rules: "<rules>\nStay bounded.\n</rules>",
    });

    const sysEntry: EntryRecord = {
      id: 1,
      conversationId: "c1",
      seq: 1,
      kind: "system",
      role: "system",
      contentJson: JSON.stringify({ sections: plan1!.sections, tools: plan1!.tools }),
      systemFingerprint: plan1!.systemFingerprint,
      toolFingerprint: plan1!.toolFingerprint,
      createdAt: 1000,
    };

    // Identical sections & tools -> no new system entry
    const plan2 = planSystemEntry({ entries: [sysEntry], headEntryId: null }, desired1, tools, 1001);
    expect(plan2).toBeUndefined();

    // Changed section -> minimal patch only
    const desired2 = new Map(desired1);
    desired2.set("rules", "<rules>\nUpdated rule.\n</rules>");
    const plan3 = planSystemEntry({ entries: [sysEntry], headEntryId: null }, desired2, tools, 1002);
    expect(plan3).toBeDefined();
    expect(plan3?.sections).toEqual({ rules: "<rules>\nUpdated rule.\n</rules>" });

    // After compaction head marker with no subsequent system entry -> full baseline
    const compactionEntry: EntryRecord = {
      id: 2,
      conversationId: "c1",
      seq: 2,
      kind: "compaction",
      role: "user",
      contentJson: JSON.stringify({ text: "summary" }),
      headEntryId: 2,
      createdAt: 1003,
    };
    const plan4 = planSystemEntry({ entries: [sysEntry, compactionEntry], headEntryId: 2 }, desired2, tools, 1004);
    expect(plan4).toBeDefined();
    expect(Object.keys(plan4!.sections ?? {})).toEqual(["role", "rules"]);
    expect(replaySections([sysEntry]).get("role")).toBe("<role>\nYou are Studio.\n</role>");
  });
});

describe("durable/compaction", () => {
  function entry(id: number, kind: EntryRecord["kind"], content: Record<string, unknown>, headEntryId?: number): EntryRecord {
    return {
      id,
      conversationId: "c1",
      seq: id,
      kind,
      role: kind === "user" ? "user" : kind === "assistant" ? "assistant" : kind === "tool-result" ? "tool" : "system",
      contentJson: JSON.stringify(content),
      headEntryId,
      createdAt: 1000 + id,
    };
  }

  it("never splits an assistant tool-call from its tool-results and never splits a user entry from an outstanding result", () => {
    const entries: EntryRecord[] = [
      entry(1, "user", { text: "First prompt " + "a".repeat(200) }),
      entry(2, "assistant", { text: "Calling tool", toolCalls: [{ id: "tc1", name: "t", args: {} }] }),
      entry(3, "tool-result", { toolCallId: "tc1", toolName: "t", output: "result " + "b".repeat(200) }),
      entry(4, "assistant", { text: "Final answer 1" }),
      entry(5, "user", { text: "Second prompt" }),
      entry(6, "assistant", { text: "Final answer 2" }),
    ];

    // Keep recent ~20 tokens -> should cut at entry 4 or 5, NEVER at entry 3 (tool-result)
    const cut = selectCut(entries, 20);
    expect(cut).toBeDefined();
    expect(entries[cut!]!.kind).not.toBe("tool-result");
    expect(cut!).toBeGreaterThanOrEqual(3);

    // User entry interleaved before outstanding tool result of preceding assistant
    const interleaved: EntryRecord[] = [
      entry(1, "user", { text: "Old " + "x".repeat(200) }),
      entry(2, "assistant", { text: "Calling", toolCalls: [{ id: "tc2", name: "t", args: {} }] }),
      entry(3, "user", { text: "Interleaved note" }),
      entry(4, "tool-result", { toolCallId: "tc2", toolName: "t", output: "done" }),
      entry(5, "assistant", { text: "All done" }),
    ];
    const cut2 = selectCut(interleaved, 10);
    expect(cut2).toBeDefined();
    // Must not cut at index 2 (user before outstanding tool result tc2) or index 3 (tool-result)
    expect(cut2).toBe(4);
  });

  it("rejects stale head markers and builds compaction summary entry", () => {
    expect(isStaleHead(10, 5)).toBe(true);
    expect(isStaleHead(10, 10)).toBe(false);
    expect(isStaleHead(null, 5)).toBe(false);

    const summary = createSummaryEntry("c1", 5, "User asked about SOL.", 2000);
    expect(summary.kind).toBe("compaction");
    expect(summary.headEntryId).toBe(5);
    expect(summary.contentJson).toContain("User asked about SOL.");
  });

  it("derives active context with newest head marker H first and drops pre-H system entries", () => {
    const entries: EntryRecord[] = [
      entry(1, "user", { text: "old user" }),
      entry(2, "system", { sections: { role: "r1" } }),
      entry(3, "assistant", { text: "old assistant" }),
      entry(4, "user", { text: "kept user" }),
      entry(5, "system", { sections: { rules: "r2" } }),
      entry(6, "assistant", { text: "kept assistant" }),
      entry(7, "compaction", { text: "[Conversation summary]\nEarlier summary" }, 4),
    ];

    const active = deriveActiveContext(entries, 4);
    expect(active.map((e) => e.id)).toEqual([7, 4, 6]);
    expect(active[0]!.kind).toBe("compaction");

    // Once a post-H baseline system entry (id 8) is appended, it IS retained
    const withBaseline = [
      ...entries,
      entry(8, "system", { sections: { role: "r1", rules: "r2" } }),
      entry(9, "user", { text: "newest user" }),
    ];
    const activeAfterBaseline = deriveActiveContext(withBaseline, 4);
    expect(activeAfterBaseline.map((e) => e.id)).toEqual([7, 4, 6, 8, 9]);
  });
});

describe("durable/registry", () => {
  it("enforces positive role allowlist on BOTH declaration and invocation", () => {
    const registry = new HarnessRegistry();
    registry.registerTool({
      name: "set_draft",
      version: 1,
      description: "Edit draft",
      inputSchema: z.object({}),
      replay: "unsafe",
      roles: ["studio"],
      execute: async () => ({ output: "ok" }),
    });
    registry.registerTool({
      name: "read_mission",
      version: 1,
      description: "Read mission",
      inputSchema: z.object({}),
      replay: "safe",
      roles: ["mission", "sector"],
      execute: async () => ({ output: "ok" }),
    });

    expect(registry.getToolsForRole("studio").map((t) => t.name)).toEqual(["set_draft"]);
    expect(registry.getToolsForRole("mission").map((t) => t.name)).toEqual(["read_mission"]);

    expect(registry.resolveTool("studio", "set_draft")).toBeDefined();
    expect(registry.resolveTool("mission", "set_draft")).toBeUndefined();
    expect(registry.resolveTool("sector", "set_draft")).toBeUndefined();
    expect(registry.resolveTool("studio", "read_mission")).toBeUndefined();
  });
});
