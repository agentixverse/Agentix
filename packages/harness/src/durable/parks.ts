import type { Park, ToolDef, ToolExecuteContext, ToolResult } from "./types";

const BASE_PARKS = Symbol("agentix.tool.baseParks");

const RESULT_FIELDS = [
  "output",
  "structuredOutput",
  "isError",
  "details",
  "diagnostics",
  "usage",
  "control",
] as const;

const composites = new WeakSet<ToolDef<any, any, any>>();

type ContextWithBaseParks = ToolExecuteContext & { [BASE_PARKS]?: Set<Park> };

export function isPark<TStructured, TDetails>(
  returned: ToolResult<TStructured, TDetails> | Park,
): returned is Park {
  return typeof returned === "object" && returned !== null && "kind" in returned && returned.kind !== undefined;
}

export function attachBaseParkTracker(ctx: ToolExecuteContext): ToolExecuteContext {
  const tracked: ContextWithBaseParks = Object.assign(ctx, { [BASE_PARKS]: new Set<Park>() });
  return tracked;
}

export function parkError(
  tool: ToolDef<any, any, any>,
  park: Park,
  ctx?: ToolExecuteContext,
): string | undefined {
  const raw = park as unknown as Record<string, unknown>;
  const kind = raw.kind;
  if (kind !== "sleep" && kind !== "wait") {
    return `a park's kind must be sleep or wait, not ${String(kind)}`;
  }
  const forbidden = RESULT_FIELDS.find((field) => field in raw);
  if (forbidden !== undefined) {
    return `a park cannot carry result field ${forbidden}`;
  }
  if (composites.has(tool)) {
    const tracked = ctx as ContextWithBaseParks | undefined;
    if (tracked?.[BASE_PARKS]?.has(park) !== true) {
      return "a wrapper returned a park its base did not return";
    }
  }
  return undefined;
}

export function wrapComposite<TInput, TStructured, TDetails>(
  tool: ToolDef<TInput, TStructured, TDetails>,
  wrap: (base: ToolDef<TInput, TStructured, TDetails>) => ToolDef<TInput, TStructured, TDetails>,
): ToolDef<TInput, TStructured, TDetails> {
  const base: ToolDef<TInput, TStructured, TDetails> = composites.has(tool)
    ? tool
    : {
        ...tool,
        execute: async (args, ctx) => {
          const returned = await tool.execute(args, ctx);
          if (isPark(returned)) {
            const tracked = ctx as ContextWithBaseParks;
            tracked[BASE_PARKS]?.add(returned);
          }
          return returned;
        },
      };
  const composite = wrap(base);
  composites.add(composite);
  return composite;
}
