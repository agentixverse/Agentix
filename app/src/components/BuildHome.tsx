import { useState } from "react";
import { ArrowUp, Check, Loader2 } from "lucide-react";
import type { StrategyTemplate } from "../types";
import { strategyTitle } from "../lib/plain";

const IDEAS = [
  "Buy BONK when RSI is oversold and sell when it recovers",
  "Buy SOL when the fast moving average crosses above the slow one",
  "Buy WIF after a 10% dip, $100 per trade",
];

const EXAMPLE_WORDS: Record<string, string> = {
  "bonk-rsi-reversion": "Buy BONK after a sharp sell-off, sell when it bounces back.",
  "sol-ema-pullback": "Buy SOL on dips while it is trending up.",
  "wif-dip-buyer": "Buy WIF when it falls below its 24-hour high, sell on the recovery.",
};

export type BuildPhase = "idle" | "writing" | "testing";

interface BuildHomeProps {
  templates: StrategyTemplate[];
  days: number;
  phase: BuildPhase;
  error: string | null;
  onBuild: (prompt: string) => void;
  onOpenExample: (tpl: StrategyTemplate) => void;
}

export function BuildHome({ templates, days, phase, error, onBuild, onOpenExample }: BuildHomeProps) {
  const [prompt, setPrompt] = useState("");
  const [sent, setSent] = useState("");
  const busy = phase !== "idle";

  const submit = (value: string) => {
    const t = value.trim();
    if (!t || busy) return;
    setSent(t);
    onBuild(t);
  };

  return (
    <div className="mx-auto max-w-[760px] pt-[8vh] agx-enter">
      <h1 className="text-[34px] font-normal leading-tight tracking-[-0.03em] text-[var(--agx-ink)] sm:text-[42px]">
        Describe a trade idea.
      </h1>
      <p className="mt-2 text-[15px] leading-relaxed text-[var(--agx-ink-2)]">
        Composer turns it into rules you can read, replays them on real prices from sandboxed threads, and runs them on paper with every order checked at the Door.
      </p>

      {busy ? (
        <div className="mt-7 rounded-[16px] bg-white/80 p-4 shadow-[var(--agx-shadow-soft)]">
          <p className="rounded-[10px] bg-black/[0.04] px-3 py-2 text-[14px] text-[var(--agx-ink)]">{sent}</p>
          <ul className="mt-3 space-y-2 px-1">
            <Step done={phase === "testing"} active={phase === "writing"} text="Reading your idea and finding the market" />
            <Step done={phase === "testing"} active={phase === "writing"} text="Writing the buy and sell rules" />
            <Step done={false} active={phase === "testing"} text={`Testing on the last ${days} days of prices`} />
          </ul>
        </div>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submit(prompt);
          }}
          className="mt-7 flex items-end gap-2 rounded-[16px] bg-white/85 p-2 pl-4 shadow-[var(--agx-shadow-soft)] ring-[var(--agx-ink)]/25 focus-within:ring-2"
        >
          <textarea
            autoFocus
            rows={2}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit(prompt);
              }
            }}
            placeholder="e.g. Buy SOL when it dips 10%, sell at +20%"
            className="min-h-[52px] flex-1 resize-none bg-transparent py-2 text-[15px] text-[var(--agx-ink)] outline-none placeholder:text-[var(--agx-ink-3)] focus-visible:outline-none"
          />
          <button type="submit" disabled={!prompt.trim()} aria-label="Build" className="agx-pill-dark flex h-10 w-10 shrink-0 items-center justify-center rounded-[11px]">
            <ArrowUp className="h-[18px] w-[18px]" />
          </button>
        </form>
      )}

      {error && <p className="mt-3 text-[13px] text-[var(--agx-negative)]">{error}</p>}

      {!busy && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {IDEAS.map((idea) => (
            <button
              key={idea}
              type="button"
              onClick={() => submit(idea)}
              className="rounded-full bg-white/55 px-3 py-1.5 text-[12.5px] text-[var(--agx-ink-2)] transition-colors hover:bg-white hover:text-[var(--agx-ink)]"
            >
              {idea}
            </button>
          ))}
        </div>
      )}

      <ol className="mt-12 grid gap-3 sm:grid-cols-3">
        {[
          ["Describe", "Say what you want in plain words. Composer writes the rules."],
          ["Replay", "See how the rules would have done on real past prices."],
          ["Deploy to paper", "Composer runs it on paper. Guardrails can stop it at any time."],
        ].map(([title, body], i) => (
          <li key={title} className="agx-tile rounded-[14px] p-3.5">
            <div className="text-[11.5px] tabular-nums text-[var(--agx-ink-3)]">Step {i + 1}</div>
            <div className="mt-0.5 text-[14px] font-medium text-[var(--agx-ink)]">{title}</div>
            <div className="mt-0.5 text-[12.5px] leading-relaxed text-[var(--agx-ink-2)]">{body}</div>
          </li>
        ))}
      </ol>

      {templates.length > 0 && (
        <section className="mt-10 pb-10">
          <h2 className="text-[13px] font-medium text-[var(--agx-ink-2)]">Or start from an example</h2>
          <div className="mt-2.5 grid gap-3 sm:grid-cols-3">
            {templates.map((tpl) => (
              <button
                key={tpl.name}
                type="button"
                disabled={busy}
                onClick={() => onOpenExample(tpl)}
                className="agx-tile agx-tile-interactive rounded-[14px] p-3.5 text-left"
              >
                <div className="text-[14px] font-medium text-[var(--agx-ink)]">{strategyTitle(tpl.strategy)}</div>
                <div className="mt-1 text-[12.5px] leading-relaxed text-[var(--agx-ink-2)]">
                  {EXAMPLE_WORDS[tpl.name] ?? tpl.description.split(". ")[0]}
                </div>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

function Step({ done, active, text }: { done: boolean; active: boolean; text: string }) {
  return (
    <li className={`flex items-center gap-2.5 text-[13.5px] ${done || active ? "text-[var(--agx-ink)]" : "text-[var(--agx-ink-3)]"}`}>
      {done ? (
        <Check className="h-4 w-4 text-[var(--agx-positive)]" />
      ) : active ? (
        <Loader2 className="h-4 w-4 animate-spin text-[var(--agx-ink-2)]" />
      ) : (
        <span className="mx-[5px] h-1.5 w-1.5 rounded-full bg-[var(--agx-ink-3)]" />
      )}
      {text}
    </li>
  );
}
