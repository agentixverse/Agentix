import { useEffect, useRef, useState } from "react";
import { AlertCircle, ArrowUp, Check, Clock, Loader2, RotateCcw, Square, Undo2 } from "lucide-react";
import type { AgentDisplayMessage } from "../lib/useAgentConversation";
import type { AgentRunFailure, AgentToolSlot, SubmissionMode } from "../types";

export type ChatMessage = AgentDisplayMessage;

interface ChatPanelProps {
  messages: AgentDisplayMessage[];
  partialText?: string;
  tools?: AgentToolSlot[];
  busy: boolean;
  configured?: boolean;
  runFailure?: AgentRunFailure | null;
  error?: string | null;
  canUndo?: boolean;
  onSend: (text: string, mode?: SubmissionMode) => void | Promise<void>;
  onAbort?: () => void | Promise<void>;
  onContinue?: () => void | Promise<void>;
  onUndo?: () => void;
  create?: boolean;
  suggestions: string[];
}

function formatToolLabel(name: string): string {
  return name.replace(/_/g, " ");
}

function ToolChip({ slot }: { slot: AgentToolSlot }) {
  const isRunning = slot.status === "pending" || slot.status === "running";
  const isDone = slot.status === "done";
  const isError = slot.status === "error" || slot.status === "cancelled";

  return (
    <span
      className="inline-flex items-center gap-1.5 rounded-full border border-[var(--agx-hairline)] bg-white/80 px-2.5 py-0.5 text-[11px] font-medium text-[var(--agx-ink-2)]"
      title={slot.output ? slot.output.slice(0, 240) : slot.toolName}
    >
      {isRunning && <Loader2 className="h-3 w-3 animate-spin text-[var(--agx-ink-2)]" />}
      {isDone && <Check className="h-3 w-3 text-[var(--agx-positive)]" />}
      {isError && <AlertCircle className="h-3 w-3 text-[var(--agx-negative)]" />}
      {slot.status === "parked" && <Clock className="h-3 w-3 text-[var(--agx-warning)]" />}
      <span>{formatToolLabel(slot.toolName)}</span>
    </span>
  );
}

export function ChatPanel({
  messages,
  partialText = "",
  tools = [],
  busy,
  configured = true,
  runFailure = null,
  error = null,
  canUndo = false,
  onSend,
  onAbort,
  onContinue,
  onUndo,
  create,
  suggestions,
}: ChatPanelProps) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [busyMode, setBusyMode] = useState<"steer" | "followUp">("steer");
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const list = listRef.current;
    if (!list || (messages.length === 0 && !busy && !partialText && tools.length === 0)) return;
    list.scrollTop = list.scrollHeight;
  }, [messages, busy, partialText, tools]);

  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 224)}px`;
  }, [text]);

  const send = async (value: string, explicitMode?: SubmissionMode) => {
    const t = value.trim();
    if (!t || sending) return;
    const mode: SubmissionMode = explicitMode ?? (busy ? busyMode : "input");
    setSending(true);
    try {
      await onSend(t, mode);
      setText("");
    } catch {
      // Keep the user's typed text intact when submission fails
    } finally {
      setSending(false);
    }
  };

  const showUnconfiguredBanner = !configured || runFailure?.reason === "no_model";

  return (
    <div className="flex h-full min-h-0 flex-col">
      {showUnconfiguredBanner && (
        <div
          role="status"
          className="mb-2 rounded-[10px] border border-[var(--agx-hairline)] bg-amber-50/90 px-3 py-2 text-[12px] leading-snug text-amber-950"
        >
          <p className="font-medium">No language model configured</p>
          <p className="mt-0.5 text-[11.5px] opacity-85">
            Set <code className="font-mono">AGENTIX_MODEL</code> and <code className="font-mono">OPENAI_API_KEY</code>{" "}
            (or <code className="font-mono">AGENTIX_MODEL_URL</code> and <code className="font-mono">AGENTIX_MODEL_KEY</code>) to enable live agent authoring.
          </p>
        </div>
      )}

      <div
        ref={listRef}
        aria-live="polite"
        className="agx-fade-y min-h-0 flex-1 space-y-3 overflow-y-auto py-2 pr-1 [overflow-wrap:anywhere]"
      >
        {messages.length === 0 && !busy && !partialText && (
          <div className="pt-1">
            <p className="text-[13px] leading-relaxed text-[var(--agx-ink-2)]">
              {create ? "Describe the strategy you want to build." : "Ask about these rules or describe a change."}
            </p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {(create
                ? ["Buy SOL when RSI falls below 30 and sell above 70", "Buy WIF after a 10% dip, $100 per trade"]
                : suggestions
              ).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => send(s, "input")}
                  className="rounded-full bg-black/[0.05] px-2.5 py-1 text-[12px] text-[var(--agx-ink)] hover:bg-black/[0.09]"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {messages.map((m) =>
          m.role === "you" ? (
            <div
              key={m.id}
              className="ml-6 whitespace-pre-wrap rounded-[12px] bg-black/[0.06] px-3 py-2 text-[13px] text-[var(--agx-ink)]"
            >
              {m.text}
            </div>
          ) : (
            <div key={m.id} className="text-[13px] leading-relaxed text-[var(--agx-ink)]">
              {m.toolNames && m.toolNames.length > 0 && (
                <div className="mb-1.5 flex flex-wrap gap-1">
                  {m.toolNames.map((name, i) => (
                    <span
                      key={`${m.id}-${name}-${i}`}
                      className="inline-flex items-center gap-1 rounded-full bg-black/[0.04] px-2 py-0.5 text-[10.5px] text-[var(--agx-ink-2)]"
                    >
                      <Check className="h-2.5 w-2.5 text-[var(--agx-positive)]" />
                      {formatToolLabel(name)}
                    </span>
                  ))}
                </div>
              )}
              <p className="whitespace-pre-wrap">{m.text}</p>
            </div>
          ),
        )}

        {(tools.length > 0 || partialText || busy) && (
          <div className="space-y-2">
            {tools.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {tools.map((slot) => (
                  <ToolChip key={slot.callId || slot.taskId} slot={slot} />
                ))}
              </div>
            )}
            {partialText ? (
              <div className="whitespace-pre-wrap text-[13px] leading-relaxed text-[var(--agx-ink)]">
                {partialText}
                {busy && <span className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse bg-[var(--agx-ink-3)] align-middle" />}
              </div>
            ) : (
              busy && (
                <div className="flex items-center gap-2 text-[12.5px] text-[var(--agx-ink-2)]">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" /> Working…
                </div>
              )
            )}
          </div>
        )}

        {runFailure && runFailure.reason !== "no_model" && (
          <div
            role="alert"
            className="rounded-[10px] border border-red-200/80 bg-red-50/80 px-3 py-2 text-[12px] text-[var(--agx-negative)]"
          >
            <p className="font-medium">
              {runFailure.reason === "aborted" ? "Run stopped." : `Run failed (${runFailure.reason}).`}
            </p>
            {runFailure.detail && <p className="mt-0.5 text-[11.5px] opacity-90">{runFailure.detail}</p>}
            {runFailure.retryable && onContinue && !busy && (
              <button
                type="button"
                onClick={() => void onContinue()}
                className="mt-2 inline-flex items-center gap-1 rounded-full bg-white px-2.5 py-1 text-[11.5px] font-medium text-[var(--agx-ink)] shadow-[0_0_0_1px_var(--agx-hairline)] hover:bg-black/[0.03]"
              >
                <RotateCcw className="h-3 w-3" /> Continue / Retry
              </button>
            )}
          </div>
        )}

        {error && (
          <p role="alert" className="text-[12px] text-[var(--agx-negative)]">
            {error}
          </p>
        )}

        {canUndo && onUndo && !busy && (
          <div>
            <button
              type="button"
              onClick={onUndo}
              className="inline-flex items-center gap-1 text-[12px] text-[var(--agx-ink-2)] hover:text-[var(--agx-ink)]"
            >
              <Undo2 className="h-3 w-3" /> Undo last draft change
            </button>
          </div>
        )}
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
        className="mt-3 flex flex-col gap-1.5 rounded-[14px] border border-[var(--agx-hairline)] bg-white/90 px-3 pb-2 pt-2.5 shadow-[0_1px_2px_rgba(25,23,24,0.06)] focus-within:border-[var(--agx-hairline-strong)]"
      >
        <textarea
          ref={inputRef}
          value={text}
          rows={3}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send(text);
            }
          }}
          aria-label="Message agent"
          placeholder={
            busy
              ? busyMode === "steer"
                ? "Steer the active run…"
                : "Queue a follow-up message…"
              : create
                ? "Describe a strategy…"
                : "Ask a question or request a change…"
          }
          className="block max-h-56 min-h-[72px] w-full resize-none overflow-y-auto bg-transparent text-[13px] leading-[1.5] text-[var(--agx-ink)] outline-none placeholder:text-[var(--agx-ink-3)] focus-visible:outline-none"
        />
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            {busy ? (
              <>
                <button
                  type="button"
                  onClick={() => setBusyMode("steer")}
                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    busyMode === "steer"
                      ? "bg-black/[0.09] text-[var(--agx-ink)]"
                      : "text-[var(--agx-ink-3)] hover:text-[var(--agx-ink)]"
                  }`}
                >
                  Steer
                </button>
                <button
                  type="button"
                  onClick={() => setBusyMode("followUp")}
                  className={`rounded-full px-2 py-0.5 text-[11px] font-medium transition-colors ${
                    busyMode === "followUp"
                      ? "bg-black/[0.09] text-[var(--agx-ink)]"
                      : "text-[var(--agx-ink-3)] hover:text-[var(--agx-ink)]"
                  }`}
                >
                  Follow-up
                </button>
              </>
            ) : (
              <span className="text-[11px] text-[var(--agx-ink-3)]">Shift+Enter for new line</span>
            )}
          </div>
          <div className="flex items-center gap-1.5">
            {busy && onAbort && (
              <button
                type="button"
                onClick={() => void onAbort()}
                aria-label="Stop"
                title="Stop active run"
                className="flex h-8 items-center gap-1 rounded-[9px] border border-[var(--agx-hairline-strong)] bg-white px-2.5 text-[12px] font-medium text-[var(--agx-ink)] hover:bg-black/[0.04]"
              >
                <Square className="h-3 w-3 fill-current" /> Stop
              </button>
            )}
            <button
              type="submit"
              disabled={!text.trim()}
              aria-label={busy ? (busyMode === "steer" ? "Steer" : "Queue follow-up") : "Send"}
              className="agx-pill-dark flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px] disabled:opacity-40"
            >
              <ArrowUp className="h-4 w-4" />
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
