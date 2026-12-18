import type { ThreadManifest, ThreadToolSchema } from "./ports";

/**
 * Explicit deny-list of stateful/panel thread tools verified against threads/propstream/agx.json.
 * Propstream's five panel tools perform wallet initialization, settlement, auto-claim, buy-in
 * payment, renewal, and pause mutations, so they MUST NEVER be exposed to the model or invoked
 * from any strategy tree/CEL expression.
 */
export const DENIED_THREAD_TOOLS = {
  propstream: new Set<string>([
    "arena_status",
    "join_round",
    "toggle_auto_renew",
    "claim_winnings",
    "pause_participation",
  ]) as ReadonlySet<string>,
} as const satisfies Record<string, ReadonlySet<string>>;

const DENIED_THREAD_TOOLS_MAP: Readonly<Record<string, ReadonlySet<string> | undefined>> =
  DENIED_THREAD_TOOLS;

/**
 * Threads whose non-pure tools are denied by default even if a future manifest adds new panel tools.
 */
export const STATEFUL_PANEL_THREADS: ReadonlySet<string> = new Set(["propstream"]);

/**
 * Agent harness tool names/patterns that MUST NEVER be registered on the Agentix harness registry.
 */
const FORBIDDEN_REGISTRY_TOOL_PATTERNS: readonly RegExp[] = [
  /^deploy/i,
  /kill_switch/i,
  /^policy/i,
  /^secrets?$/i,
  /^(bash|shell|sh|exec|spawn|run_command)$/i,
  /^(fs|read_file|write_file|edit_file|delete_file|list_dir)$/i,
  /^(arena_status|join_round|toggle_auto_renew|claim_winnings|pause_participation)$/i,
];

export function assertSafeRegistryToolName(toolName: string): void {
  for (const pattern of FORBIDDEN_REGISTRY_TOOL_PATTERNS) {
    if (pattern.test(toolName)) {
      throw new Error(`Security violation: forbidden tool "${toolName}" cannot be registered`);
    }
  }
}

export function isToolDenied(
  threadName: string,
  toolName: string,
  toolSchema?: ThreadToolSchema,
): boolean {
  const normalizedThread = threadName.trim().toLowerCase();
  const normalizedTool = toolName.trim();
  const explicitSet = DENIED_THREAD_TOOLS_MAP[normalizedThread];
  if (explicitSet?.has(normalizedTool)) {
    return true;
  }
  if (STATEFUL_PANEL_THREADS.has(normalizedThread) && toolSchema?.pure !== true) {
    return true;
  }
  return false;
}

export interface FilteredThreadTools {
  allowed: Record<string, ThreadToolSchema>;
  denied: string[];
}

/**
 * Filter a thread manifest's declared tools through the security allowlist/denylist.
 */
export function filterAllowedThreadTools(
  threadName: string,
  manifest: ThreadManifest,
): FilteredThreadTools {
  const allowed: Record<string, ThreadToolSchema> = {};
  const denied: string[] = [];
  const tools = manifest.tools ?? {};
  for (const [toolName, schema] of Object.entries(tools)) {
    if (isToolDenied(threadName, toolName, schema)) {
      denied.push(toolName);
    } else {
      allowed[toolName] = schema;
    }
  }
  return { allowed, denied };
}

export interface DeniedToolViolation {
  nodeId?: string;
  location: string;
  alias: string;
  thread: string;
  tool: string;
  reason: string;
}

export interface DeniedToolInspectionResult {
  ok: boolean;
  violations: DeniedToolViolation[];
}

const MAX_WALK_NODES = 500;
const MAX_WALK_DEPTH = 16;

// Matches `<alias>.<toolName>(` in CEL expressions, including whitespace/newlines around `.`
const CEL_TOOL_CALL_RE = /\b([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;

function extractAliasMap(strategy: Record<string, unknown>): Map<string, string> {
  const aliasToThread = new Map<string, string>();
  const uses = strategy.uses;
  if (uses && typeof uses === "object" && !Array.isArray(uses)) {
    for (const [alias, spec] of Object.entries(uses as Record<string, unknown>)) {
      if (!spec || typeof spec !== "object" || Array.isArray(spec)) continue;
      const rec = spec as Record<string, unknown>;
      if (typeof rec.orb === "string" && rec.orb.trim()) {
        aliasToThread.set(alias, rec.orb.trim().toLowerCase());
      } else if (typeof rec.thread === "string" && rec.thread.trim()) {
        aliasToThread.set(alias, rec.thread.trim().toLowerCase());
      }
    }
  }
  return aliasToThread;
}

function resolveThreadForAlias(alias: string, aliasToThread: Map<string, string>): string | undefined {
  const mapped = aliasToThread.get(alias);
  if (mapped) return mapped;
  const lower = alias.toLowerCase();
  if (DENIED_THREAD_TOOLS_MAP[lower] || STATEFUL_PANEL_THREADS.has(lower)) {
    return lower;
  }
  return undefined;
}

function checkToolRef(
  alias: string,
  toolName: string,
  aliasToThread: Map<string, string>,
  manifestByName: Map<string, ThreadManifest>,
  nodeId: string | undefined,
  location: string,
  violations: DeniedToolViolation[],
): void {
  const threadName = resolveThreadForAlias(alias, aliasToThread);
  if (!threadName) return;

  const manifest = manifestByName.get(threadName);
  const schema = manifest?.tools?.[toolName];

  // Built-in standard exchange door verbs (trade/cancel/amend/close) are not panel tools;
  // only check denied tools or non-pure declared panel tools on stateful panel threads.
  const isExplicitlyDenied = DENIED_THREAD_TOOLS_MAP[threadName]?.has(toolName) === true;
  const isDeclaredNonPurePanelTool =
    STATEFUL_PANEL_THREADS.has(threadName) && schema !== undefined && schema.pure !== true;

  if (isExplicitlyDenied || isDeclaredNonPurePanelTool) {
    violations.push({
      nodeId,
      location,
      alias,
      thread: threadName,
      tool: toolName,
      reason: `Tool "${threadName}.${toolName}" (called via "${alias}.${toolName}") is a denied stateful panel tool and cannot be invoked from a strategy.`,
    });
  }
}

function scanCelExpression(
  expr: string,
  aliasToThread: Map<string, string>,
  manifestByName: Map<string, ThreadManifest>,
  nodeId: string | undefined,
  location: string,
  violations: DeniedToolViolation[],
): void {
  CEL_TOOL_CALL_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CEL_TOOL_CALL_RE.exec(expr)) !== null) {
    const alias = match[1];
    const toolName = match[2];
    if (alias && toolName) {
      checkToolRef(alias, toolName, aliasToThread, manifestByName, nodeId, location, violations);
    }
  }
}

function scanInputValueForCel(
  value: unknown,
  aliasToThread: Map<string, string>,
  manifestByName: Map<string, ThreadManifest>,
  nodeId: string | undefined,
  location: string,
  violations: DeniedToolViolation[],
  depth: number,
): void {
  if (depth > MAX_WALK_DEPTH || value === null || value === undefined) return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      scanInputValueForCel(
        value[i],
        aliasToThread,
        manifestByName,
        nodeId,
        `${location}[${i}]`,
        violations,
        depth + 1,
      );
    }
    return;
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    if (typeof rec.cel === "string") {
      scanCelExpression(rec.cel, aliasToThread, manifestByName, nodeId, `${location}.cel`, violations);
    }
    for (const [k, v] of Object.entries(rec)) {
      if (k === "cel") continue;
      scanInputValueForCel(
        v,
        aliasToThread,
        manifestByName,
        nodeId,
        `${location}.${k}`,
        violations,
        depth + 1,
      );
    }
  }
}

/**
 * Inspect an `agentix: 2` strategy object for any reference to denied thread/panel tools
 * in both `call` nodes and CEL expressions (`if`, `values`, `state`, `input.*.cel`),
 * resolving all `uses` aliases against installed thread manifests.
 */
export function inspectStrategyForDeniedTools(
  strategy: unknown,
  installedThreadManifests: readonly ThreadManifest[],
): DeniedToolInspectionResult {
  const violations: DeniedToolViolation[] = [];
  if (!strategy || typeof strategy !== "object" || Array.isArray(strategy)) {
    return { ok: true, violations };
  }

  const root = strategy as Record<string, unknown>;
  const aliasToThread = extractAliasMap(root);
  const manifestByName = new Map<string, ThreadManifest>();
  for (const manifest of installedThreadManifests) {
    manifestByName.set(manifest.name.toLowerCase(), manifest);
  }

  let visitedNodes = 0;
  let limitExceeded = false;

  const walkNode = (node: unknown, depth: number, path: string): void => {
    if (!node || typeof node !== "object" || Array.isArray(node)) return;
    visitedNodes += 1;
    if (visitedNodes > MAX_WALK_NODES || depth > MAX_WALK_DEPTH) {
      if (!limitExceeded) {
        limitExceeded = true;
        violations.push({
          location: path,
          alias: "",
          thread: "",
          tool: "",
          reason: `Strategy tree exceeded security inspection bounds (max ${MAX_WALK_NODES} nodes, max depth ${MAX_WALK_DEPTH}); failing closed.`,
        });
      }
      return;
    }

    const rec = node as Record<string, unknown>;
    const nodeId = typeof rec.id === "string" ? rec.id : undefined;

    // 1. Direct tool call on `kind: "call"` (or any node carrying a `tool` string)
    if (typeof rec.tool === "string") {
      const dotIdx = rec.tool.indexOf(".");
      if (dotIdx > 0 && dotIdx < rec.tool.length - 1) {
        const alias = rec.tool.slice(0, dotIdx).trim();
        const toolName = rec.tool.slice(dotIdx + 1).trim();
        checkToolRef(alias, toolName, aliasToThread, manifestByName, nodeId, `${path}.tool`, violations);
      }
    }

    // 2. CEL expressions in `if`
    if (typeof rec.if === "string") {
      scanCelExpression(rec.if, aliasToThread, manifestByName, nodeId, `${path}.if`, violations);
    }

    // 3. CEL expressions in `values` (`let`/`set`) and `state`
    for (const field of ["values", "state"] as const) {
      const map = rec[field];
      if (map && typeof map === "object" && !Array.isArray(map)) {
        for (const [k, v] of Object.entries(map as Record<string, unknown>)) {
          if (typeof v === "string") {
            scanCelExpression(
              v,
              aliasToThread,
              manifestByName,
              nodeId,
              `${path}.${field}.${k}`,
              violations,
            );
          }
        }
      }
    }

    // 4. CEL expressions in `input`
    if (rec.input !== undefined) {
      scanInputValueForCel(
        rec.input,
        aliasToThread,
        manifestByName,
        nodeId,
        `${path}.input`,
        violations,
        0,
      );
    }

    // 5. Recurse into branch arrays (`children`, `then`, `else`)
    for (const branch of ["children", "then", "else"] as const) {
      const list = rec[branch];
      if (Array.isArray(list)) {
        for (let i = 0; i < list.length; i++) {
          walkNode(list[i], depth + 1, `${path}.${branch}[${i}]`);
        }
      }
    }
  };

  if (root.tree !== undefined) {
    walkNode(root.tree, 1, "tree");
  }

  return {
    ok: violations.length === 0,
    violations,
  };
}
