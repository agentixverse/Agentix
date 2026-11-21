import { Plus } from "lucide-react";
import * as React from "react";

import { Badge } from "@/components/atoms/badge";
import { Button } from "@/components/atoms/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/atoms/dialog";
import { ScrollArea } from "@/components/atoms/scroll-area";
import {
  WIDGET_CATEGORY_LABEL,
  WIDGET_REGISTRY,
} from "@/constants/widget-registry";
import type { WidgetCategory } from "@/types/dashboard";
import { cn } from "@/utils";

/**
 * Add-a-card surface.
 *
 * It renders the registry, not a hand-written menu — so a new registry entry
 * appears here with no edit to this file. Categories are derived from the
 * table too, which is what proves the `thread` category end-to-end: the
 * reserved thread entry shows up under its own heading without this component
 * knowing threads exist.
 */
export function WidgetPicker({
  onAdd,
  trigger,
  hasOrbs = true,
}: {
  onAdd: (widgetId: string) => void;
  trigger?: React.ReactNode;
  /**
   * Whether the active sector has any orbs.
   *
   * `requiresOrb` has been declared by every widget in the registry since R1
   * and read by NOTHING (rotation #5 finding) — `true` and `false` were
   * behaviourally identical. This is its consumer: a card that needs an orb is
   * still offered, because forbidding it would be worse, but it says what it
   * needs instead of being added and rendering empty.
   *
   * Defaults to `true` so a caller that has not wired it warns about nothing
   * rather than warning about everything.
   */
  hasOrbs?: boolean;
}) {
  const [open, setOpen] = React.useState(false);

  const grouped = React.useMemo(() => {
    const map = new Map<WidgetCategory, typeof WIDGET_REGISTRY>();
    for (const widget of WIDGET_REGISTRY) {
      const bucket = map.get(widget.category) ?? [];
      map.set(widget.category, [...bucket, widget]);
    }
    return [...map.entries()];
  }, []);

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {trigger ?? (
          <Button size="sm" variant="outline">
            <Plus className="size-4" /> Add card
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add a card</DialogTitle>
          <DialogDescription>
            Cards are placed on the rail you added from. Drag to reorder or move
            them between rails.
          </DialogDescription>
        </DialogHeader>

        <ScrollArea className="max-h-[24rem] pr-3">
          <div className="flex flex-col gap-5">
            {grouped.map(([category, widgets]) => (
              <section key={category} className="flex flex-col gap-2">
                <h4 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">
                  {WIDGET_CATEGORY_LABEL[category]}
                </h4>
                {widgets.map((widget) => (
                  <button
                    key={widget.id}
                    type="button"
                    onClick={() => {
                      onAdd(widget.id);
                      setOpen(false);
                    }}
                    className={cn(
                      "hover:bg-accent focus-visible:ring-ring flex flex-col items-start gap-1 rounded-lg border p-3 text-left transition-colors focus-visible:ring-2 focus-visible:outline-none",
                      category === "thread" && "border-dashed"
                    )}
                  >
                    <span className="flex w-full items-center justify-between gap-2">
                      <span className="text-sm font-medium">{widget.name}</span>
                      <Badge variant="outline" className="text-[10px]">
                        {widget.size}
                      </Badge>
                    </span>
                    <span className="text-muted-foreground text-xs">
                      {widget.description}
                    </span>
                    {/*
                      Offered, not blocked — with the reason it will look empty.
                      A disabled card would imply the widget is unavailable;
                      it is available, the sector just has nothing for it to
                      read yet.
                    */}
                    {widget.requiresOrb && !hasOrbs && (
                      <span
                        className="text-xs text-amber-600"
                        data-testid="widget-needs-orb"
                      >
                        Needs an orb — this sector has none, so the card will be
                        empty until you add one.
                      </span>
                    )}
                  </button>
                ))}
              </section>
            ))}
          </div>
        </ScrollArea>
      </DialogContent>
    </Dialog>
  );
}
