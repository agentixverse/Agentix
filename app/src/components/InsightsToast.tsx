import { useEffect, useState } from "react";
import { ArrowUpRight, ChevronDown, ChevronLeft, ChevronRight, Sparkles } from "lucide-react";

export type Insight = {
  key: string;
  title: string;
  body: string;
  action?: { label: string; run: () => void };
};

/**
 * Insights, fixed in the corner. The card has one fixed size, so moving between insights never
 * changes its shape, and it floats over the page, so the page never moves either. It folds into a
 * small pill when you want it out of the way, and is gone when there is nothing to say.
 */
export function InsightsToast({ insights, onDismiss }: { insights: Insight[]; onDismiss: (key: string) => void }) {
  const [i, setI] = useState(0);
  const [folded, setFolded] = useState(() => {
    try {
      return localStorage.getItem("agx.insights.folded") === "1";
    } catch {
      return false;
    }
  });
  useEffect(() => {
    if (i >= insights.length) setI(Math.max(0, insights.length - 1));
  }, [insights.length, i]);
  const fold = (v: boolean) => {
    setFolded(v);
    try {
      localStorage.setItem("agx.insights.folded", v ? "1" : "0");
    } catch {
      /* folding still works for this visit */
    }
  };
  const item = insights[i];
  if (!item) return null;

  if (folded) {
    return (
      <button
        type="button"
        onClick={() => fold(false)}
        aria-label={`Show ${insights.length} insights`}
        className="agx-insights-card fixed bottom-20 right-4 z-40 inline-flex h-9 items-center gap-1.5 rounded-full px-3.5 text-[12.5px] font-medium transition-transform duration-150 active:scale-[0.97] lg:bottom-5 lg:right-5"
      >
        <Sparkles className="h-3.5 w-3.5" strokeWidth={1.8} />
        {insights.length} {insights.length === 1 ? "insight" : "insights"}
      </button>
    );
  }

  return (
    <aside aria-live="polite" aria-label="Insights" className="agx-insights-card fixed bottom-20 right-4 z-40 flex h-[184px] w-[320px] flex-col rounded-[18px] p-4 lg:bottom-5 lg:right-5">
      <div className="flex h-5 items-center justify-between text-[11.5px] font-medium text-white/85">
        <span className="inline-flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5" strokeWidth={1.7} /> Insights
        </span>
        <span className="inline-flex items-center gap-0.5">
          {insights.length > 1 && (
            <>
              <button type="button" aria-label="Previous" onClick={() => setI((i - 1 + insights.length) % insights.length)} className="rounded p-0.5 hover:bg-white/15">
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="w-7 text-center tabular-nums">
                {i + 1}/{insights.length}
              </span>
              <button type="button" aria-label="Next" onClick={() => setI((i + 1) % insights.length)} className="rounded p-0.5 hover:bg-white/15">
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </>
          )}
          <button type="button" aria-label="Fold insights away" title="Fold away" onClick={() => fold(true)} className="ml-1 rounded p-0.5 hover:bg-white/15">
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </span>
      </div>
      <div key={item.key} className="agx-fade mt-2.5 min-h-0 flex-1">
        <div className="line-clamp-2 text-[14px] font-medium leading-snug tracking-[-0.01em] text-white">{item.title}</div>
        <p className="mt-1 line-clamp-2 text-[12px] leading-[1.45] text-white/85" title={item.body}>
          {item.body}
        </p>
      </div>
      <div className="flex h-8 items-center gap-2">
        {item.action && (
          <button
            type="button"
            onClick={item.action.run}
            className="inline-flex h-8 items-center gap-1 rounded-[10px] bg-white px-3 text-[12.5px] font-medium text-[#191718] hover:bg-white/92"
          >
            {item.action.label} <ArrowUpRight className="h-3.5 w-3.5" />
          </button>
        )}
        <button type="button" onClick={() => onDismiss(item.key)} className="h-8 rounded-[10px] px-2.5 text-[12.5px] text-white/85 hover:bg-white/15 hover:text-white">
          Got it
        </button>
      </div>
    </aside>
  );
}
