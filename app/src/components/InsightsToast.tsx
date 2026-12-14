import { useEffect, useState } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, Sparkles, X } from "lucide-react";

export type Insight = {
  key: string;
  title: string;
  body: string;
  action?: { label: string; run: () => void };
};

/** Floating, persistent insights. Fixed in the corner so the page never shifts; gone when there is nothing to say. */
export function InsightsToast({ insights, onDismiss }: { insights: Insight[]; onDismiss: (key: string) => void }) {
  const [i, setI] = useState(0);
  useEffect(() => {
    if (i >= insights.length) setI(Math.max(0, insights.length - 1));
  }, [insights.length, i]);
  const item = insights[i];
  if (!item) return null;

  return (
    <aside aria-live="polite" aria-label="Insights" className="agx-insights-card agx-enter fixed bottom-20 right-4 z-40 w-[300px] rounded-[18px] p-4 lg:bottom-5 lg:right-5">
      <div className="flex items-center justify-between text-[11.5px] font-medium text-white/85">
        <span className="inline-flex items-center gap-1.5">
          <Sparkles className="h-3.5 w-3.5" strokeWidth={1.7} /> Insights
        </span>
        <span className="inline-flex items-center gap-0.5">
          {insights.length > 1 && (
            <>
              <button type="button" aria-label="Previous" onClick={() => setI((i - 1 + insights.length) % insights.length)} className="rounded p-0.5 hover:bg-white/15">
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="tabular-nums">
                {i + 1}/{insights.length}
              </span>
              <button type="button" aria-label="Next" onClick={() => setI((i + 1) % insights.length)} className="rounded p-0.5 hover:bg-white/15">
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </>
          )}
          <button type="button" aria-label="Dismiss" onClick={() => onDismiss(item.key)} className="ml-1 rounded p-0.5 hover:bg-white/15">
            <X className="h-3.5 w-3.5" />
          </button>
        </span>
      </div>
      <div className="mt-2.5 text-[14px] font-medium leading-snug tracking-[-0.01em] text-white">{item.title}</div>
      <p className="mt-1 text-[12px] leading-[1.45] text-white/85">{item.body}</p>
      {item.action && (
        <button
          type="button"
          onClick={item.action.run}
          className="mt-3 inline-flex h-8 items-center gap-1 rounded-[10px] bg-white px-3 text-[12.5px] font-medium text-[#191718] hover:bg-white/92"
        >
          {item.action.label} <ArrowUpRight className="h-3.5 w-3.5" />
        </button>
      )}
    </aside>
  );
}
