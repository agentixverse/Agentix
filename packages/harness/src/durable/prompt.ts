import { z } from "zod";
import type { EntryRecord, PromptRenderContext, PromptSection, ToolDef } from "./types";

export interface SystemEntryContent {
  sections?: Record<string, string | null>;
  tools?: Array<{ name: string; version: number; description: string }>;
}

export interface SystemEntryPlan {
  sections?: Record<string, string | null>;
  tools: Array<{ name: string; version: number; description: string }>;
  systemFingerprint: string;
  toolFingerprint: string;
  isBaseline: boolean;
  timestamp: number;
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
}

function safeSchemaFingerprint(tool: ToolDef<any, any, any>): unknown {
  try {
    return z.toJSONSchema(tool.inputSchema);
  } catch {
    return { name: tool.name, version: tool.version };
  }
}

export function fingerprintTools(tools: readonly ToolDef<any, any, any>[]): string {
  const normalized = tools
    .map((t) => ({
      name: t.name,
      version: t.version,
      description: t.description,
      replay: t.replay,
      schema: safeSchemaFingerprint(t),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return stableJson(normalized);
}

export function fingerprintSections(sections: Map<string, string>): string {
  return stableJson(Object.fromEntries(sections));
}

/**
 * Replay system entries in order to compute the sections currently shown to the model:
 * set in place, `null` deletes, re-adding appends.
 */
export function replaySections(entries: readonly EntryRecord[]): Map<string, string> {
  const shown = new Map<string, string>();
  for (const entry of entries) {
    if (entry.kind !== "system") continue;
    let parsed: SystemEntryContent;
    try {
      parsed = JSON.parse(entry.contentJson) as SystemEntryContent;
    } catch {
      continue;
    }
    if (!parsed.sections) continue;
    for (const [key, value] of Object.entries(parsed.sections)) {
      if (value === null) {
        shown.delete(key);
      } else {
        shown.set(key, value);
      }
    }
  }
  return shown;
}

/**
 * Render prompt sections in order. `undefined` omits a section; tagged text is wrapped
 * as `<key>\n...\n</key>`. If a section throws and `ctx.abortSignal` is not aborted,
 * reports the error and preserves the previously shown text.
 */
export async function renderSections(
  sections: readonly PromptSection[],
  ctx: PromptRenderContext,
  shown: Map<string, string>,
  onError?: (error: unknown, section: PromptSection) => void,
): Promise<Map<string, string>> {
  const desired = new Map<string, string>();
  for (const section of sections) {
    let text: string | undefined;
    try {
      text = await section.render(ctx);
    } catch (error) {
      if (ctx.abortSignal?.aborted) throw error;
      onError?.(error, section);
      const kept = shown.get(section.key);
      if (kept !== undefined) {
        desired.set(section.key, kept);
      }
      continue;
    }
    if (text === undefined) continue;
    desired.set(
      section.key,
      section.tag === false ? text : `<${section.key}>\n${text}\n</${section.key}>`,
    );
  }
  return desired;
}

function diffSections(
  shown: Map<string, string>,
  desired: Map<string, string>,
): Record<string, string | null> | undefined {
  const patch: Record<string, string | null> = {};
  for (const [key, value] of shown) {
    const next = desired.get(key);
    if (next !== value) {
      patch[key] = next ?? null;
    }
  }
  for (const [key, value] of desired) {
    if (!shown.has(key)) {
      patch[key] = value;
    }
  }
  return Object.keys(patch).length === 0 ? undefined : patch;
}

export function composeSystemPrompt(shown: Map<string, string>): string {
  return [...shown.values()].join("\n\n");
}

/**
 * Plan a system entry only when sections or offered tools changed, OR when a compaction/reset
 * head marker has no subsequent system entry (requiring a complete baseline).
 */
export function planSystemEntry(
  view: { entries: readonly EntryRecord[]; headEntryId: number | null },
  desired: Map<string, string>,
  tools: readonly ToolDef<any, any, any>[],
  timestamp: number,
): SystemEntryPlan | undefined {
  const toolSummary = tools.map((t) => ({
    name: t.name,
    version: t.version,
    description: t.description,
  }));
  const toolFp = fingerprintTools(tools);
  const sysFp = fingerprintSections(desired);

  const hasHeadWithoutSystem =
    view.headEntryId !== null &&
    !view.entries.some((e) => e.kind === "system" && e.id > view.headEntryId!);

  if (hasHeadWithoutSystem) {
    return {
      sections: Object.fromEntries(desired),
      tools: toolSummary,
      systemFingerprint: sysFp,
      toolFingerprint: toolFp,
      isBaseline: true,
      timestamp,
    };
  }

  const lastSystem = [...view.entries].reverse().find((e) => e.kind === "system");
  const shown = replaySections(view.entries);
  const sectionPatch = diffSections(shown, desired);
  const toolsChanged = lastSystem === undefined ? tools.length > 0 : lastSystem.toolFingerprint !== toolFp;

  if (sectionPatch === undefined && !toolsChanged) {
    return undefined;
  }

  return {
    ...(sectionPatch !== undefined ? { sections: sectionPatch } : {}),
    tools: toolSummary,
    systemFingerprint: sysFp,
    toolFingerprint: toolFp,
    isBaseline: lastSystem === undefined,
    timestamp,
  };
}
