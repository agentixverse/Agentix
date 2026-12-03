import * as React from "react";
import { createPortal } from "react-dom";
import { create } from "zustand";

import { cn } from "@/utils";

/**
 * A page's right pane, as its own column from the top of the window to the bottom, the mirror of the left
 * sidebar. The app shell renders an empty slot beside the content column (routes/_main/route.tsx), in a
 * resizable split (shadcn Resizable): the handle between them sets the pane's width, which is remembered. A page
 * portals its pane into the slot. The pane's top bar is the header's height and carries the page's panel toggles
 * (PaneToggles) at its right end, so the toggles sit in the same top-right corner whether the pane is open
 * (in its top bar) or closed (in the header). They never move.
 */

const useRightPaneStore = create<{
  slot: HTMLElement | null;
  mounted: number;
  /** The open pane's opening width (px), before any drag. */
  width: number;
  setSlot: (el: HTMLElement | null) => void;
  mount: (width: number) => void;
  unmount: () => void;
}>((set) => ({
  slot: null,
  mounted: 0,
  width: 320,
  setSlot: (slot) => set({ slot }),
  mount: (width) => set((s) => ({ mounted: s.mounted + 1, width })),
  unmount: () => set((s) => ({ mounted: Math.max(0, s.mounted - 1) })),
}));

/** Whether a right pane is showing: the header leaves the toggles to it. */
export function useRightPaneOpen(): boolean {
  return useRightPaneStore((s) => s.mounted > 0);
}

/** The open pane's opening width (px): the shell's split opens the pane at it. */
export function useRightPaneWidth(): number {
  return useRightPaneStore((s) => s.width);
}

/** The shell's empty column the panes portal into. */
export function RightPaneSlot() {
  const setSlot = useRightPaneStore((s) => s.setSlot);
  return <div ref={setSlot} className="flex h-full w-full" data-testid="right-pane-slot" />;
}

export function RightPane({
  title,
  toggles,
  width = 320,
  className,
  children,
  testId,
  label,
}: {
  /** The left side of the top bar: the pane's title or its own controls. */
  title?: React.ReactNode;
  /** The page's panel toggles, shown at the top bar's right end. */
  toggles?: React.ReactNode;
  width?: number;
  className?: string;
  children: React.ReactNode;
  testId?: string;
  label?: string;
}) {
  const slot = useRightPaneStore((s) => s.slot);
  const mount = useRightPaneStore((s) => s.mount);
  const unmount = useRightPaneStore((s) => s.unmount);
  React.useEffect(() => {
    mount(width);
    return unmount;
  }, [mount, unmount, width]);
  if (!slot) return null;
  return createPortal(
    <aside
      aria-label={label}
      data-testid={testId}
      className={cn(
        "flex h-full w-full min-w-0 flex-col bg-sidebar text-sidebar-foreground",
        className,
      )}
    >
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-sidebar-border pr-3 pl-4">
        <div className="flex min-w-0 flex-1 items-center gap-1.5">{title}</div>
        {toggles}
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </aside>,
    slot,
  );
}
