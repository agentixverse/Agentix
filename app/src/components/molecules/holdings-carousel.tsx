import * as React from "react";
import type { EmblaCarouselType, EmblaOptionsType } from "embla-carousel";
import useEmblaCarousel from "embla-carousel-react";
import { WheelGesturesPlugin } from "embla-carousel-wheel-gestures";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { cn } from "@/utils";

const watchDrag: EmblaOptionsType["watchDrag"] = (_, evt) =>
  evt.type.startsWith("touch") || !evt.isTrusted;

const OPTIONS: EmblaOptionsType = {
  align: "start",
  skipSnaps: false,
  watchDrag,
};

const PLUGINS = [WheelGesturesPlugin({ forceWheelAxis: "x" })];

export interface HoldingsCarouselProps<T> {
  items: readonly T[];
  pageSize?: number;
  getKey: (item: T) => string;
  renderRow: (item: T) => React.ReactNode;
  header?: (controls: React.ReactNode) => React.ReactNode;
}

/**
 * Embla-powered horizontal pager for Holdings (same trackpad swipe physics as `SpaceCarousel`),
 * with WhatsApp-status-style segmented bars underneath when holdings exceed one page.
 */
export function HoldingsCarousel<T>({
  items,
  pageSize = 4,
  getKey,
  renderRow,
  header,
}: HoldingsCarouselProps<T>) {
  const pages = React.useMemo(() => {
    const result: T[][] = [];
    for (let i = 0; i < items.length; i += pageSize) {
      result.push(items.slice(i, i + pageSize));
    }
    return result;
  }, [items, pageSize]);

  const isPaged = pages.length > 1;
  const [viewportRef, embla] = useEmblaCarousel(OPTIONS, PLUGINS);
  const [activePage, setActivePage] = React.useState(0);

  React.useEffect(() => {
    if (!embla || !isPaged) return;

    const clearStalePreventClick = (api: EmblaCarouselType) => {
      api.rootNode().dispatchEvent(
        new MouseEvent("click", { bubbles: false, cancelable: true }),
      );
    };
    const sync = (api: EmblaCarouselType) => {
      setActivePage(api.selectedScrollSnap());
    };
    const onPointerUp = (api: EmblaCarouselType) => {
      clearStalePreventClick(api);
    };
    const onSettle = (api: EmblaCarouselType) => {
      clearStalePreventClick(api);
      sync(api);
    };

    embla
      .on("select", sync)
      .on("reInit", sync)
      .on("pointerUp", onPointerUp)
      .on("settle", onSettle);
    sync(embla);

    return () => {
      embla
        .off("select", sync)
        .off("reInit", sync)
        .off("pointerUp", onPointerUp)
        .off("settle", onSettle);
    };
  }, [embla, isPaged]);

  // Reset if item count shrinks past current page
  React.useEffect(() => {
    if (activePage >= pages.length && pages.length > 0) {
      setActivePage(0);
      embla?.scrollTo(0, true);
    }
  }, [activePage, pages.length, embla]);

  const navControls = isPaged ? (
    <div className="flex items-center gap-1">
      <button
        type="button"
        aria-label="Previous holdings page"
        disabled={activePage === 0}
        onClick={() => embla?.scrollPrev()}
        className="grid size-5 cursor-pointer place-items-center rounded text-muted-foreground/80 transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
      >
        <ChevronLeft className="size-3.5" />
      </button>
      <span className="font-mono text-[10px] text-muted-foreground/75 tabular-nums">
        {activePage + 1}/{pages.length}
      </span>
      <button
        type="button"
        aria-label="Next holdings page"
        disabled={activePage >= pages.length - 1}
        onClick={() => embla?.scrollNext()}
        className="grid size-5 cursor-pointer place-items-center rounded text-muted-foreground/80 transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-30"
      >
        <ChevronRight className="size-3.5" />
      </button>
    </div>
  ) : null;

  if (!isPaged) {
    return (
      <>
        {header?.(null)}
        <ul className="-mx-2 mt-2.5 flex flex-col gap-0.5">
          {items.map((item) => (
            <React.Fragment key={getKey(item)}>{renderRow(item)}</React.Fragment>
          ))}
        </ul>
      </>
    );
  }

  return (
    <>
      {header?.(navControls)}

      <div ref={viewportRef} className="-mx-2 mt-2.5 overflow-hidden">
        <div className="flex">
          {pages.map((page, pageIndex) => (
            <ul key={pageIndex} className="flex min-w-0 shrink-0 grow-0 basis-full flex-col gap-0.5">
              {page.map((item) => (
                <React.Fragment key={getKey(item)}>{renderRow(item)}</React.Fragment>
              ))}
            </ul>
          ))}
        </div>
      </div>

      {/* WhatsApp-status-style segmented progress bar */}
      <div
        role="tablist"
        aria-label="Holdings pages"
        className="mt-3 flex items-center gap-1.5"
      >
        {pages.map((_, idx) => {
          const active = idx === activePage;
          return (
            <button
              key={idx}
              type="button"
              role="tab"
              aria-selected={active}
              aria-label={`Holdings page ${idx + 1} of ${pages.length}`}
              onClick={() => embla?.scrollTo(idx)}
              className="group flex flex-1 cursor-pointer pt-1.5 pb-0 focus-visible:outline-none"
            >
              <span
                className={cn(
                  "h-[3px] w-full rounded-full transition-colors duration-200",
                  active
                    ? "bg-foreground/85"
                    : "bg-muted-foreground/25 group-hover:bg-muted-foreground/45",
                )}
              />
            </button>
          );
        })}
      </div>
    </>
  );
}
