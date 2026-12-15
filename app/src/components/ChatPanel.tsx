import { useEffect, useRef, useState } from "react";
import { ArrowUp, Check, Loader2, Undo2 } from "lucide-react";

export type ChatMessage = {
  id: number;
  role: "you" | "agentix";
  text: string;
  steps?: string[];
  canUndo?: boolean;
  error?: boolean;
  source?: string;
};

export function chatHistory(messages: ChatMessage[]) {
  return messages.filter(m => !m.error).slice(-8).map(m => ({
    role: m.role === "you" ? "user" as const : "assistant" as const,
    content: m.text.slice(0, 1500),
  }));
}

interface ChatPanelProps {
  messages: ChatMessage[];
  busy: boolean;
  onSend: (text: string) => void;
  onUndo?: () => void;
  create?: boolean;
  suggestions: string[];
}

export function ChatPanel({ messages, busy, onSend, onUndo, create, suggestions }: ChatPanelProps) {
  const [text, setText] = useState("");
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [messages, busy]);

  const send = (value: string) => {
    const t = value.trim();
    if (!t || busy) return;
    onSend(t);
    setText("");
  };

  const lastUndoId = [...messages].reverse().find((m) => m.canUndo)?.id;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div aria-live="polite" className="agx-fade-y min-h-0 flex-1 space-y-3 overflow-y-auto py-2 pr-1 [overflow-wrap:anywhere]">
        {messages.length === 0 && (
          <div className="pt-1">
            <p className="text-[13px] leading-relaxed text-[var(--agx-ink-2)]">
              {create ? "Describe the strategy you want to build." : "Ask about these rules or describe a change."}
            </p>
            <div className="mt-3 flex flex-wrap gap-1.5">
              {(create ? ["Buy SOL when RSI falls below 30 and sell above 70", "Buy WIF after a 10% dip, $100 per trade"] : suggestions).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => send(s)}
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
            <div key={m.id} className="ml-6 rounded-[12px] bg-black/[0.06] px-3 py-2 text-[13px] text-[var(--agx-ink)]">
              {m.text}
            </div>
          ) : (
            <div key={m.id} className="text-[13px] leading-relaxed" style={{ color: m.error ? "var(--agx-negative)" : "var(--agx-ink)" }}>
              {m.source && <p className="mb-1 text-[11px] font-medium text-[var(--agx-ink-3)]">{m.source}</p>}
              <p className="whitespace-pre-wrap">{m.text}</p>
              {m.steps && m.steps.length > 0 && (
                <ul className="mt-1.5 space-y-1">
                  {m.steps.map((s) => (
                    <li key={s} className="flex gap-1.5 text-[12px] text-[var(--agx-ink-2)]">
                      <Check className="mt-0.5 h-3 w-3 shrink-0 text-[var(--agx-positive)]" />
                      {s}
                    </li>
                  ))}
                </ul>
              )}
              {m.canUndo && m.id === lastUndoId && (
                <button
                  type="button"
                  onClick={onUndo}
                  className="mt-1.5 inline-flex items-center gap-1 text-[12px] text-[var(--agx-ink-2)] hover:text-[var(--agx-ink)]"
                >
                  <Undo2 className="h-3 w-3" /> Undo this change
                </button>
              )}
            </div>
          ),
        )}
        {busy && (
          <div className="flex items-center gap-2 text-[12.5px] text-[var(--agx-ink-2)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin" /> Thinking…
          </div>
        )}
        <div ref={endRef} />
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          send(text);
        }}
        className="mt-3 flex items-end gap-2 rounded-[12px] bg-white/90 p-1.5 pl-3 shadow-[0_1px_2px_rgba(25,23,24,0.06)]"
      >
        <textarea
          value={text}
          rows={1}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send(text);
            }
          }}
          maxLength={1500}
          aria-label="Message agent"
          placeholder={create ? "Describe a strategy…" : "Ask a question or request a change…"}
          className="max-h-28 min-h-[30px] flex-1 resize-none bg-transparent py-1.5 text-[13px] text-[var(--agx-ink)] outline-none placeholder:text-[var(--agx-ink-3)] focus-visible:outline-none"
        />
        <button
          type="submit"
          disabled={busy || !text.trim()}
          aria-label="Send"
          className="agx-pill-dark flex h-8 w-8 shrink-0 items-center justify-center rounded-[9px]"
        >
          <ArrowUp className="h-4 w-4" />
        </button>
      </form>
    </div>
  );
}
