import { useState } from "react";
import { ArrowRight, CheckCircle2, Loader2, Sparkles, X } from "lucide-react";
import type { AgentixStrategyFile, StrategyTemplate, TimeHorizonDays } from "../types";

interface NewIdeaPanelProps {
  currentStrategy: AgentixStrategyFile;
  templates: StrategyTemplate[];
  days: TimeHorizonDays;
  authoring: boolean;
  steps: string[];
  error: string | null;
  onChangeDays: (d: TimeHorizonDays) => void;
  onBuild: (opts: { prompt: string; refineCurrent: boolean; poolQuery?: string }) => Promise<void>;
  onSelectTemplate: (tpl: StrategyTemplate) => void;
  onClose: () => void;
}

const EXAMPLE_PROMPTS = [
  {
    label: "SOL EMA Pullback",
    pool: "SOL",
    prompt: "Buy SOL on a 1h pullback above the 50 EMA when RSI drops below 42, with 8% stop loss and 18% take profit",
  },
  {
    label: "BONK RSI Reversion",
    pool: "BONK",
    prompt: "Buy $250 of BONK when 1h RSI(14) falls below 30, sell when RSI recovers above 70 with an 8% venue stop loss",
  },
  {
    label: "WIF Dip Buyer",
    pool: "WIF",
    prompt: "Buy WIF when price dips 10% below its 24h high on 1h candles, take profit at 20% with 8% stop loss",
  },
  {
    label: "JUP EMA Cross",
    pool: "JUP",
    prompt: "Buy JUP when 9 EMA crosses above 21 EMA on 1h candles, sell on cross below with 7% stop loss",
  },
];

const POOL_CHIPS = ["SOL", "BONK", "WIF", "JUP", "RAY"];

export function NewIdeaPanel({
  currentStrategy,
  templates,
  days,
  authoring,
  steps,
  error,
  onChangeDays,
  onBuild,
  onSelectTemplate,
  onClose,
}: NewIdeaPanelProps) {
  const [prompt, setPrompt] = useState("");
  const [refineCurrent, setRefineCurrent] = useState(false);
  const [poolQuery, setPoolQuery] = useState("");

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!prompt.trim() || authoring) return;
    await onBuild({
      prompt: prompt.trim(),
      refineCurrent,
      ...(poolQuery.trim() ? { poolQuery: poolQuery.trim() } : {}),
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Build Strategy"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-[6px]"
      onClick={(e) => {
        if (e.target === e.currentTarget && !authoring) onClose();
      }}
    >
      <div className="agx-sheet agx-enter w-full max-w-[660px] rounded-[22px] p-6 sm:p-7">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="text-[11.5px] font-medium uppercase tracking-[0.08em] text-[var(--agx-ink-3)]">
              Agentix Authoring Harness
            </div>
            <h2 className="mt-1 text-[26px] font-normal tracking-[-0.03em] text-[var(--agx-ink)]">
              Build a Solana Strategy
            </h2>
            <p className="mt-1 text-[13px] text-[var(--agx-ink-2)]">
              Describe your entry, exit, and risk rules in plain language. Agentix resolves the real CoinGecko Solana pool, compiles deterministic <span className="font-mono-code text-[12px]">agentix: 2</span> logic, validates via <span className="font-mono-code text-[12px]">composer.wasm</span>, and replays real candles.
            </p>
          </div>
          <button
            type="button"
            disabled={authoring}
            onClick={onClose}
            aria-label="Close"
            className="agx-pill flex h-9 w-9 shrink-0 items-center justify-center rounded-[11px] text-[var(--agx-ink-2)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode toggle: New Strategy vs Refine Current */}
        <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-[10px] bg-black/[0.05] p-1">
            <button
              type="button"
              onClick={() => setRefineCurrent(false)}
              className={`rounded-[7px] px-3 py-1.5 text-[12px] font-medium transition-colors ${
                !refineCurrent
                  ? "bg-white text-[var(--agx-ink)] shadow-xs"
                  : "text-[var(--agx-ink-2)] hover:text-[var(--agx-ink)]"
              }`}
            >
              New Strategy
            </button>
            <button
              type="button"
              onClick={() => setRefineCurrent(true)}
              className={`rounded-[7px] px-3 py-1.5 text-[12px] font-medium transition-colors ${
                refineCurrent
                  ? "bg-white text-[var(--agx-ink)] shadow-xs"
                  : "text-[var(--agx-ink-2)] hover:text-[var(--agx-ink)]"
              }`}
            >
              Refine {currentStrategy.name}
            </button>
          </div>

          <div className="inline-flex items-center gap-1 rounded-[10px] bg-black/[0.05] p-1">
            {([7, 30, 90] as TimeHorizonDays[]).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => onChangeDays(d)}
                className={`rounded-[7px] px-2.5 py-1 text-[12px] font-medium tabular-nums transition-colors ${
                  days === d
                    ? "bg-[var(--agx-ink)] text-white"
                    : "text-[var(--agx-ink-2)] hover:text-[var(--agx-ink)]"
                }`}
              >
                {d}d
              </button>
            ))}
          </div>
        </div>

        <form onSubmit={handleSubmit} className="mt-4">
          <textarea
            rows={3}
            value={prompt}
            onChange={(e) => setPrompt(e.target.value)}
            disabled={authoring}
            placeholder={
              refineCurrent
                ? "e.g., Tighten stop loss to 6%, raise take profit to 24%, or switch token to WIF..."
                : "e.g., Buy BONK when 1h RSI falls below 30, sell above 70, size $250 with 8% venue stop loss..."
            }
            className="w-full resize-none rounded-[14px] border border-black/10 bg-white/90 px-4 py-3 text-[14px] leading-relaxed text-[var(--agx-ink)] placeholder:text-[var(--agx-ink-3)] focus:border-black/30 focus:outline-none"
          />

          {/* Token pool hint chips */}
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11.5px] text-[var(--agx-ink-3)] mr-1">Pool hint:</span>
              {POOL_CHIPS.map((sym) => {
                const active = poolQuery.toUpperCase() === sym;
                return (
                  <button
                    key={sym}
                    type="button"
                    onClick={() => setPoolQuery(active ? "" : sym)}
                    className={`rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium transition-colors ${
                      active
                        ? "bg-[var(--agx-ink)] text-white"
                        : "bg-white/75 text-[var(--agx-ink-2)] hover:bg-white hover:text-[var(--agx-ink)]"
                    }`}
                  >
                    {sym}
                  </button>
                );
              })}
              <input
                type="text"
                value={poolQuery}
                onChange={(e) => setPoolQuery(e.target.value)}
                placeholder="or mint / pool address"
                className="h-7 w-36 rounded-[7px] border border-black/10 bg-white/70 px-2.5 text-[11.5px] text-[var(--agx-ink)] placeholder:text-[var(--agx-ink-3)] focus:bg-white focus:outline-none"
              />
            </div>

            <button
              type="submit"
              disabled={!prompt.trim() || authoring}
              className="agx-pill-dark inline-flex h-10 items-center gap-2 rounded-[11px] px-4 text-[13px] font-medium"
            >
              {authoring ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Building Strategy...</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>Build Strategy</span>
                  <ArrowRight className="h-3.5 w-3.5" />
                </>
              )}
            </button>
          </div>
        </form>

        {/* Bounded Progress Checklist */}
        {authoring && (
          <div className="mt-4 rounded-[12px] bg-white/75 p-3.5">
            <div className="text-[11.5px] font-medium text-[var(--agx-ink-2)] mb-2">
              Bounded Pipeline
            </div>
            <div className="space-y-1.5 text-[12px] text-[var(--agx-ink)]">
              {(steps.length
                ? steps
                : [
                    "Resolving verified Solana pool via coingecko workerd sandbox",
                    "Compiling deterministic agentix: 2 strategy tree",
                    "Validating safety & protection posture via composer.wasm",
                    "Replaying historical CoinGecko candles through Studio",
                  ]
              ).map((step, i) => (
                <div key={i} className="flex items-center gap-2">
                  <CheckCircle2 className="h-3.5 w-3.5 text-[var(--agx-positive)] shrink-0" />
                  <span>{step}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {error && (
          <div className="mt-4 rounded-[11px] bg-[var(--agx-negative-soft)] px-3.5 py-2.5 text-[12.5px] text-[var(--agx-negative)]">
            {error}
          </div>
        )}

        {/* Quick Example Prompts & Starter Templates */}
        <div className="mt-5 border-t border-black/[0.07] pt-4">
          <div className="text-[11.5px] font-medium text-[var(--agx-ink-3)] mb-2.5">
            Quick ideas &amp; verified templates
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {EXAMPLE_PROMPTS.map((ex) => (
              <button
                key={ex.label}
                type="button"
                disabled={authoring}
                onClick={() => {
                  setPrompt(ex.prompt);
                  setPoolQuery(ex.pool);
                  setRefineCurrent(false);
                }}
                className="rounded-[11px] border border-black/[0.06] bg-white/65 px-3 py-2.5 text-left transition-colors hover:bg-white"
              >
                <div className="flex items-center justify-between text-[12px] font-medium text-[var(--agx-ink)]">
                  <span>{ex.label}</span>
                  <span className="font-mono-code text-[10.5px] text-[var(--agx-ink-3)]">{ex.pool}/USDC</span>
                </div>
                <p className="mt-1 line-clamp-2 text-[11.5px] leading-snug text-[var(--agx-ink-2)]">
                  {ex.prompt}
                </p>
              </button>
            ))}
          </div>

          {templates.length > 0 && (
            <div className="mt-3 flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-[var(--agx-ink-3)] mr-1">Load starter directly:</span>
              {templates.map((tpl) => (
                <button
                  key={tpl.name}
                  type="button"
                  disabled={authoring}
                  onClick={() => {
                    onSelectTemplate(tpl);
                    onClose();
                  }}
                  className="agx-pill rounded-[7px] px-2.5 py-1 text-[11.5px] font-medium text-[var(--agx-ink)]"
                >
                  {tpl.displayName}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
