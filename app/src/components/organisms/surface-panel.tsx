import * as React from "react";
import { ArrowLeft, type LucideIcon } from "lucide-react";

import { cn } from "@/utils";
import { RightPane } from "@/components/molecules/right-pane";
import { PaneToggles } from "@/components/molecules/header";

export interface Surface {
  id: string;
  title: string;
  icon: LucideIcon;
  keyHint?: string;
  render: () => React.ReactNode;
}

export interface SurfacePanelProps {
  surfaces: Surface[];
  open: boolean;
  active: string | null;
  onOpen: (id: string) => void;
  onBack: () => void;
  onClose: () => void;
}

/** The right panel that lists surfaces and fills itself with the open one.
 *  One component for the orb page and the mission page; the page decides
 *  which surfaces exist and owns the store behind `open`/`active`. */
export function SurfacePanel({ surfaces, open, active, onOpen, onBack }: SurfacePanelProps) {
  if (!open) return null;
  // A persisted `active` may name a surface this page no longer lists:
  // fall back to the list rather than render nothing.
  const current = surfaces.find((s) => s.id === active);

  return (
    <RightPane
      label="Surfaces"
      testId="surface-panel"
      width={380}
      toggles={<PaneToggles />}
      title={
        current ? (
          <>
            <button
              type="button"
              onClick={onBack}
              title="Back to surfaces"
              aria-label="Back to surfaces"
              data-testid="surface-back"
              className="-ml-1.5 grid size-7 shrink-0 cursor-pointer place-items-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
            >
              <ArrowLeft className="size-3.5" />
            </button>
            <span className="truncate text-[13px] font-medium text-foreground">{current.title}</span>
          </>
        ) : (
          <span className="text-[13px] font-medium text-foreground">Surfaces</span>
        )
      }
    >
      {current ? (
        <div className="flex flex-1 flex-col overflow-y-auto">{current.render()}</div>
      ) : (
        <div className="flex flex-1 flex-col gap-1 overflow-y-auto p-2">
          {surfaces.length === 0 ? (
            <p className="px-2 py-1.5 text-xs text-muted-foreground">No surfaces available.</p>
          ) : null}
          {surfaces.map((surface) => {
            const Icon = surface.icon;
            return (
              <button
                key={surface.id}
                type="button"
                onClick={() => onOpen(surface.id)}
                data-testid={`surface-row-${surface.id}`}
                className={cn(
                  "flex cursor-pointer items-center gap-2.5 rounded-md px-2.5 py-2 text-left transition-colors",
                  "text-muted-foreground hover:bg-sidebar-accent/60 hover:text-foreground",
                )}
              >
                <Icon className="size-4 shrink-0" strokeWidth={1.75} />
                <span className="min-w-0 flex-1 truncate text-[13px]">{surface.title}</span>
                {surface.keyHint ? (
                  <kbd className="shrink-0 rounded border border-border/60 px-1 font-mono text-[10px] text-muted-foreground">
                    {surface.keyHint}
                  </kbd>
                ) : null}
              </button>
            );
          })}
        </div>
      )}
    </RightPane>
  );
}
