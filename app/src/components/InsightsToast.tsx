import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ArrowUpRight, ChevronLeft, ChevronRight, Sparkles } from "lucide-react";

export type Insight = {
  key: string;
  title: string;
  body: string;
  action?: { label: string; run: () => void };
};

/**
 * Insights, fixed in the corner. The card has one fixed size, so moving between insights never
 * changes its shape, and it floats over the page, so the page never moves either. It is gone when
 * there is nothing to say.
 */
export function InsightsToast({ insights, onDismiss }: { insights: Insight[]; onDismiss: (key: string) => void }) {
  const [i, setI] = useState(0);
  const cardRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (i >= insights.length) setI(Math.max(0, insights.length - 1));
  }, [insights.length, i]);
  const item = insights[i];
  const visible = Boolean(item);
  useLayoutEffect(() => {
    const root = document.documentElement;
    const el = cardRef.current;
    if (!visible || !el) {
      root.style.setProperty("--agx-insights-space", "0px");
      return;
    }
    const measure = () => {
      const h = Math.ceil(el.getBoundingClientRect().height);
      root.style.setProperty("--agx-insights-space", h > 0 ? `${h + 12}px` : "0px");
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    window.addEventListener("resize", measure);
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
      root.style.setProperty("--agx-insights-space", "0px");
    };
  }, [visible]);
  if (!item) return null;

  return (
    <aside
      ref={cardRef}
      aria-live="polite"
      aria-label="Insights"
      className="agx-insights-card fixed inset-x-3 bottom-20 z-40 flex flex-col rounded-[16px] p-3.5 sm:inset-x-auto sm:right-4 sm:h-[184px] sm:w-[320px] sm:rounded-[18px] sm:p-4 lg:bottom-5 lg:right-5"
    >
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
        </span>
      </div>
      <div key={item.key} className="agx-fade mt-2 min-h-0 flex-1 sm:mt-2.5">
        <div className="line-clamp-1 text-[13.5px] font-medium leading-snug tracking-[-0.01em] text-white sm:line-clamp-2 sm:text-[14px]" title={item.title}>
          {item.title}
        </div>
        <p className="mt-0.5 line-clamp-1 text-[12px] leading-[1.45] text-white/85 sm:mt-1 sm:line-clamp-2" title={item.body}>
          {item.body}
        </p>
      </div>
      <div className="mt-2.5 flex h-8 items-center gap-2 sm:mt-0">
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
          Dismiss
        </button>
      </div>
    </aside>
  );
}
