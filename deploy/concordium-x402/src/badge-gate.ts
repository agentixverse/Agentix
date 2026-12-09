export interface BadgeIssue {
  severity: string;
  field: string;
  message: string;
  expected?: string;
  actual?: string;
}

export interface BadgeCheckResult {
  valid: boolean;
  ownerAccount: string | null;
  tokenId: number | null;
  agentUri: string | null;
  issues: BadgeIssue[];
}

export interface BadgeGate {
  checkBadge(badge: string): Promise<BadgeCheckResult>;
}

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export interface BadgeGateOptions {
  baseUrl?: string;
  cacheTtlMs?: number;
  fetchImpl?: FetchLike;
  now?: () => number;
}

const DEFAULT_BASE_URL = "https://agent-registry-mcp.concordium.com";
const DEFAULT_CACHE_TTL_MS = 60_000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseIssues(raw: unknown): BadgeIssue[] {
  if (!Array.isArray(raw)) return [];
  const out: BadgeIssue[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    out.push({
      severity: typeof item.severity === "string" ? item.severity : "error",
      field: typeof item.field === "string" ? item.field : "badge",
      message: typeof item.message === "string" ? item.message : "unknown issue",
      ...(typeof item.expected === "string" ? { expected: item.expected } : {}),
      ...(typeof item.actual === "string" ? { actual: item.actual } : {}),
    });
  }
  return out;
}

export function createBadgeGate(opts: BadgeGateOptions = {}): BadgeGate {
  const baseUrl = (opts.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
  const cacheTtlMs = opts.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const now = opts.now ?? (() => Date.now());
  const cache = new Map<string, { expiresAt: number; result: BadgeCheckResult }>();

  return {
    async checkBadge(badge: string): Promise<BadgeCheckResult> {
      const trimmed = badge.trim();
      if (!trimmed) {
        return {
          valid: false,
          ownerAccount: null,
          tokenId: null,
          agentUri: null,
          issues: [{ severity: "error", field: "X-Agent-Badge", message: "badge header is empty" }],
        };
      }

      const currentMs = now();
      const cached = cache.get(trimmed);
      if (cached && cached.expiresAt > currentMs) {
        return cached.result;
      }

      const url = `${baseUrl}/v1/check-badge/${encodeURIComponent(trimmed)}`;
      let res: Response;
      try {
        res = await fetchImpl(url, {
          headers: { Accept: "application/json" },
          signal: AbortSignal.timeout(8_000),
        });
      } catch (err) {
        return {
          valid: false,
          ownerAccount: null,
          tokenId: null,
          agentUri: null,
          issues: [
            {
              severity: "error",
              field: "registry",
              message: `badge registry unreachable: ${err instanceof Error ? err.message : String(err)}`,
            },
          ],
        };
      }

      const body: unknown = await res.json().catch(() => null);
      if (!res.ok || !isRecord(body)) {
        const msg =
          isRecord(body) && typeof body.error === "string"
            ? body.error
            : `badge registry returned HTTP ${res.status}`;
        return {
          valid: false,
          ownerAccount: null,
          tokenId: null,
          agentUri: null,
          issues: [{ severity: "error", field: "badge", message: msg }],
        };
      }

      const onChain = isRecord(body.on_chain) ? body.on_chain : null;
      const result: BadgeCheckResult = {
        valid: body.badge_valid === true,
        ownerAccount:
          onChain && typeof onChain.owner_account === "string" ? onChain.owner_account : null,
        tokenId: typeof body.token_id === "number" ? body.token_id : null,
        agentUri: typeof body.agent_uri === "string" ? body.agent_uri : null,
        issues: parseIssues(body.issues),
      };

      cache.set(trimmed, { expiresAt: currentMs + cacheTtlMs, result });
      return result;
    },
  };
}
