import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type {
  AgentEntryRecord,
  AgentHarnessEvent,
  AgentLiveState,
  AgentRole,
  AgentRunFailure,
  AgentToolSlot,
  SubmissionMode,
} from "../types";

type AgentEventListener = (event: AgentHarnessEvent) => void;
type ReconnectListener = () => void;

const eventListeners = new Set<AgentEventListener>();
const reconnectListeners = new Set<ReconnectListener>();

/**
 * Dispatch an incoming SSE `agent.event` from App.tsx's single EventSource
 * to all mounted `useAgentConversation` hooks.
 */
export function dispatchAgentEvent(event: AgentHarnessEvent): void {
  for (const fn of eventListeners) {
    try {
      fn(event);
    } catch {
      // ignore individual subscriber failure
    }
  }
}

/**
 * Notify mounted `useAgentConversation` hooks to re-hydrate after an SSE reconnect.
 */
export function notifyAgentStreamReconnect(): void {
  for (const fn of reconnectListeners) {
    try {
      fn();
    } catch {
      // ignore individual subscriber failure
    }
  }
}

export function newAgentRequestId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `req-${crypto.randomUUID()}`;
  }
  return `req-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface AgentDisplayMessage {
  id: string;
  role: "you" | "agentix";
  text: string;
  toolNames?: string[];
  createdAt: number;
}

function extractEntryText(entry: AgentEntryRecord): { text: string; toolNames: string[] } {
  try {
    const parsed = JSON.parse(entry.contentJson) as {
      text?: unknown;
      toolCalls?: Array<{ name?: unknown }>;
    };
    const text = typeof parsed.text === "string" ? parsed.text : "";
    const toolNames = Array.isArray(parsed.toolCalls)
      ? parsed.toolCalls
          .map((c) => (typeof c?.name === "string" ? c.name : ""))
          .filter(Boolean)
      : [];
    return { text, toolNames };
  } catch {
    return { text: "", toolNames: [] };
  }
}

export function entriesToDisplayMessages(entries: AgentEntryRecord[]): AgentDisplayMessage[] {
  const out: AgentDisplayMessage[] = [];
  for (const entry of entries) {
    if (entry.kind === "user") {
      const { text } = extractEntryText(entry);
      if (text.trim()) {
        out.push({
          id: `e-${entry.id}`,
          role: "you",
          text,
          createdAt: entry.createdAt,
        });
      }
    } else if (entry.kind === "assistant") {
      const { text, toolNames } = extractEntryText(entry);
      if (text.trim()) {
        out.push({
          id: `e-${entry.id}`,
          role: "agentix",
          text,
          ...(toolNames.length > 0 ? { toolNames } : {}),
          createdAt: entry.createdAt,
        });
      }
    }
  }
  return out;
}

export interface UseAgentConversationOptions {
  enabled?: boolean;
  onIdle?: (runId?: string) => void;
}

export interface UseAgentConversationResult {
  conversationId: string | null;
  entries: AgentEntryRecord[];
  messages: AgentDisplayMessage[];
  partialText: string;
  tools: AgentToolSlot[];
  activeRunId: string | null;
  busy: boolean;
  runFailure: AgentRunFailure | null;
  configured: boolean;
  loading: boolean;
  error: string | null;
  submit: (text: string, mode?: SubmissionMode, metadata?: Record<string, unknown>) => Promise<void>;
  abort: () => Promise<void>;
  continueRun: () => Promise<void>;
  refresh: () => Promise<void>;
}

/**
 * Durable conversation hook:
 * - Hydrates from `GET /api/agent/conversations/:role/:targetId` on mount, target change, and SSE reconnect.
 * - Subscribes to SSE `agent.event` and enforces monotone `streamVersion` (drops stale `live` frames).
 * - Generates a fresh stable `requestId` per user send and supports Stop (`abort`), Steer/Follow-up while busy, and Continue.
 */
export function useAgentConversation(
  role: AgentRole,
  targetId: string | null,
  options?: UseAgentConversationOptions,
): UseAgentConversationResult {
  const enabled = options?.enabled !== false && Boolean(targetId && targetId.trim().length > 0);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [entries, setEntries] = useState<AgentEntryRecord[]>([]);
  const [liveState, setLiveState] = useState<AgentLiveState>({});
  const [activeRunId, setActiveRunId] = useState<string | null>(null);
  const [configured, setConfigured] = useState<boolean>(true);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const convIdRef = useRef<string | null>(null);
  const lastAppliedVersionRef = useRef<number>(-1);
  const hydrateSeqRef = useRef<number>(0);
  const prevScopeRef = useRef<{ role: AgentRole; targetId: string | null }>({ role, targetId: null });
  const onIdleRef = useRef(options?.onIdle);
  onIdleRef.current = options?.onIdle;

  const hydrate = useCallback(async (silent = false) => {
    if (!enabled || !targetId) return;
    const seq = ++hydrateSeqRef.current;
    if (!silent) setLoading(true);
    setError(null);
    try {
      const res = await api.getAgentConversation(role, targetId);
      if (hydrateSeqRef.current !== seq) return;
      const isSameConv = convIdRef.current === res.conversation.id;
      convIdRef.current = res.conversation.id;
      setConversationId(res.conversation.id);
      setConfigured(res.configured);
      // Merge entries by id without dropping newer SSE entries delivered while GET was in flight
      setEntries((prev) => {
        if (!isSameConv || prev.length === 0) return res.entries;
        const byId = new Map<number, AgentEntryRecord>();
        for (const e of prev) byId.set(e.id, e);
        for (const e of res.entries) byId.set(e.id, e);
        return Array.from(byId.values()).sort((a, b) => a.id - b.id);
      });
      // Guard against clobbering newer SSE liveState/activeRunId with a stale HTTP snapshot
      if (!isSameConv || res.conversation.streamVersion >= lastAppliedVersionRef.current) {
        lastAppliedVersionRef.current = res.conversation.streamVersion;
        setLiveState(res.conversation.liveState ?? {});
        setActiveRunId(res.conversation.activeRunId ?? null);
      }
    } catch (err) {
      if (hydrateSeqRef.current !== seq) return;
      setError(err instanceof Error ? err.message : "Could not load conversation.");
    } finally {
      if (!silent && hydrateSeqRef.current === seq) {
        setLoading(false);
      }
    }
  }, [enabled, role, targetId]);

  useEffect(() => {
    const prev = prevScopeRef.current;
    const isDraftPromotion =
      prev.role === "studio" &&
      role === "studio" &&
      Boolean(prev.targetId?.startsWith("draft-")) &&
      Boolean(targetId?.startsWith("saved-"));
    prevScopeRef.current = { role, targetId };

    if (!isDraftPromotion) {
      convIdRef.current = null;
      lastAppliedVersionRef.current = -1;
      setConversationId(null);
      setEntries([]);
      setLiveState({});
      setActiveRunId(null);
    }
    setError(null);
    if (enabled && targetId) {
      void hydrate(isDraftPromotion);
    }
  }, [enabled, role, targetId, hydrate]);

  useEffect(() => {
    if (!enabled) return;
    const onEvent: AgentEventListener = (event) => {
      if (!convIdRef.current || event.conversationId !== convIdRef.current) return;

      if (event.type === "live") {
        // Monotone streamVersion guard: drop stale or duplicate live frames
        if (event.streamVersion <= lastAppliedVersionRef.current) return;
        lastAppliedVersionRef.current = event.streamVersion;
        setLiveState(event.liveState ?? {});
        setActiveRunId(event.liveState?.run?.runId ?? null);
        return;
      }

      if (event.type === "entry") {
        setEntries((prev) => {
          if (prev.some((e) => e.id === event.entry.id)) return prev;
          return [...prev, event.entry].sort((a, b) => a.id - b.id);
        });
        return;
      }

      if (event.type === "idle") {
        setActiveRunId(null);
        setLiveState((prev) => {
          if (!prev.run && !prev.generation) return prev;
          const next = { ...prev };
          delete next.run;
          delete next.generation;
          return next;
        });
        onIdleRef.current?.(event.runId);
        void hydrate(true);
      }
    };

    const onReconnect: ReconnectListener = () => {
      void hydrate(true);
    };

    eventListeners.add(onEvent);
    reconnectListeners.add(onReconnect);
    return () => {
      eventListeners.delete(onEvent);
      reconnectListeners.delete(onReconnect);
    };
  }, [enabled, hydrate]);

  const busy = Boolean(activeRunId || liveState.run);
  const partialText = liveState.generation?.partialText ?? "";
  const tools = liveState.tools ?? [];
  const runFailure = liveState.runFailure ?? null;

  const submit = useCallback(
    async (text: string, mode?: SubmissionMode, metadata?: Record<string, unknown>) => {
      if (!enabled || !targetId) return;
      const clean = text.trim();
      const effectiveMode: SubmissionMode = mode ?? (busy ? "steer" : "input");
      if (effectiveMode !== "continue" && !clean) return;
      setError(null);
      try {
        const res = await api.submitAgentConversation(role, targetId, {
          requestId: newAgentRequestId(),
          mode: effectiveMode,
          ...(effectiveMode !== "continue" ? { text: clean } : {}),
          ...(metadata ? { metadata } : {}),
        });
        convIdRef.current = res.conversationId;
        setConversationId(res.conversationId);
        if (res.runId) {
          setActiveRunId(res.runId);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not send message.");
        throw err;
      }
    },
    [enabled, role, targetId, busy],
  );

  const abort = useCallback(async () => {
    if (!enabled || !targetId) return;
    setError(null);
    try {
      await api.abortAgentConversation(role, targetId, activeRunId ?? undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not stop the active run.");
    }
  }, [enabled, role, targetId, activeRunId]);

  const continueRun = useCallback(async () => {
    await submit("", "continue");
  }, [submit]);

  const messages = useMemo(() => entriesToDisplayMessages(entries), [entries]);

  return {
    conversationId,
    entries,
    messages,
    partialText,
    tools,
    activeRunId,
    busy,
    runFailure,
    configured,
    loading,
    error,
    submit,
    abort,
    continueRun,
    refresh: hydrate,
  };
}
