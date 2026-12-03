import * as React from "react";

import { ResizableHandle, ResizablePanel, ResizablePanelGroup, useResizableLayout } from "@/components/atoms/resizable";
import { cn } from "@/utils";

/**
 * The app's one bottom panel (strategy drawer, mission chart, …). It exists only while it is on: the header's
 * bottom-panel toggle opens and closes it, so nothing sticks out of the page's bottom edge while it's off.
 * Every bottom panel has the same 36px header (title or tabs on the left, actions on the right) and opens at the
 * same height. It sits in a `BottomPanelSplit`, whose handle resizes it; the height you drag to is remembered.
 */
export const BOTTOM_PANEL_HEIGHT = 280;

export function BottomPanel({
  open = true,
  header,
  actions,
  children,
  className,
  testId,
  label,
}: {
  open?: boolean;
  /** The left of the header: a title, or tabs (the Tabs atom, line variant). Leave it and `actions` out when the
   *  content carries its own toolbar (the market chart): then there is no header row at all. */
  header?: React.ReactNode;
  /** The right of the header. */
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  testId?: string;
  label?: string;
}) {
  if (!open) return null;
  return (
    <section
      aria-label={label}
      data-testid={testId}
      className={cn("flex h-full min-h-0 flex-col bg-card/40", className)}
    >
      {header || actions ? (
        <div className="flex h-9 shrink-0 items-center gap-3 border-b border-border/60 px-3">
          <div className="flex h-full min-w-0 flex-1 items-center gap-2 text-xs text-muted-foreground">{header}</div>
          {actions ? <div className="flex shrink-0 items-center gap-1.5">{actions}</div> : null}
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-hidden">{children}</div>
    </section>
  );
}

/**
 * A page's main area with its bottom panel under it, split by a resize handle (shadcn Resizable). `panel` is
 * rendered only while `open`; the main area keeps its state either way. `id` names the remembered height.
 */
export function BottomPanelSplit({
  id,
  open,
  panel,
  children,
  className,
}: {
  id: string;
  open: boolean;
  panel: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  const mainId = `${id}-main`;
  const bottomId = `${id}-bottom`;
  const panelIds = open ? [mainId, bottomId] : [mainId];
  const layout = useResizableLayout(`bottom:${id}`, panelIds);
  return (
    <ResizablePanelGroup
      orientation="vertical"
      className={cn("min-h-0 flex-1", className)}
      defaultLayout={layout.defaultLayout}
      onLayoutChanged={layout.onLayoutChanged}
    >
      <ResizablePanel id={mainId} minSize={120} className="flex flex-col">
        {children}
      </ResizablePanel>
      {open ? (
        <>
          <ResizableHandle />
          <ResizablePanel
            id={bottomId}
            defaultSize={BOTTOM_PANEL_HEIGHT}
            minSize={120}
            maxSize="85%"
            groupResizeBehavior="preserve-pixel-size"
          >
            {panel}
          </ResizablePanel>
        </>
      ) : null}
    </ResizablePanelGroup>
  );
}
