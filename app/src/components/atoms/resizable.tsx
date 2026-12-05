import * as React from "react";
import * as ResizablePrimitive from "react-resizable-panels";

import { cn } from "@/utils";

/**
 * shadcn/ui Resizable (https://ui.shadcn.com/docs/components/base/resizable), on react-resizable-panels v4.
 * The app's split panes use it: the shell's right pane column and every bottom panel.
 */

function ResizablePanelGroup({ className, ...props }: ResizablePrimitive.GroupProps) {
  return (
    <ResizablePrimitive.Group
      data-slot="resizable-panel-group"
      className={cn("flex h-full w-full min-w-0 overflow-hidden aria-[orientation=vertical]:flex-col", className)}
      {...props}
    />
  );
}

function ResizablePanel({ ...props }: ResizablePrimitive.PanelProps) {
  return <ResizablePrimitive.Panel data-slot="resizable-panel" {...props} />;
}

function ResizableHandle({
  withHandle,
  className,
  ...props
}: ResizablePrimitive.SeparatorProps & {
  withHandle?: boolean;
}) {
  return (
    <ResizablePrimitive.Separator
      data-slot="resizable-handle"
      className={cn(
        "relative flex w-px shrink-0 items-center justify-center bg-border transition-colors",
        "after:absolute after:inset-y-0 after:left-1/2 after:w-2 after:-translate-x-1/2",
        "hover:bg-ring/60 data-[separator=active]:bg-ring focus-visible:ring-1 focus-visible:ring-ring focus-visible:outline-hidden",
        "aria-[orientation=horizontal]:h-px aria-[orientation=horizontal]:w-full",
        "aria-[orientation=horizontal]:after:left-0 aria-[orientation=horizontal]:after:h-2 aria-[orientation=horizontal]:after:w-full",
        "aria-[orientation=horizontal]:after:translate-x-0 aria-[orientation=horizontal]:after:-translate-y-1/2",
        "[&[aria-orientation=horizontal]>div]:rotate-90",
        className,
      )}
      {...props}
    >
      {withHandle && <div className="z-10 flex h-6 w-1 shrink-0 rounded-lg bg-border" />}
    </ResizablePrimitive.Separator>
  );
}

/** Remembers a group's sizes in this browser (a per-viewer convenience; the layout works without it). */
function useResizableLayout(id: string, panelIds: string[]) {
  const storage = React.useMemo<ResizablePrimitive.LayoutStorage | undefined>(() => {
    if (typeof window === "undefined") return undefined;
    return {
      getItem: (k) => {
        try {
          return window.localStorage.getItem(k);
        } catch {
          return null;
        }
      },
      setItem: (k, v) => {
        try {
          window.localStorage.setItem(k, v);
        } catch {
          /* storage blocked: sizes reset next visit */
        }
      },
    };
  }, []);
  return ResizablePrimitive.useDefaultLayout({ id: `agentix:resizable:${id}`, panelIds, storage });
}

export { ResizableHandle, ResizablePanel, ResizablePanelGroup, useResizableLayout };
