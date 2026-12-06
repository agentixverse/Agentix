import { useState } from "react";
import { KILL_LEVELS } from "@/controls/kills";
import { ChevronDown, OctagonX, SlidersHorizontal, Square } from "lucide-react";

import { Button } from "@/components/atoms/button";
import { Input } from "@/components/atoms/input";
import type { ModeControlsProps } from "@/modes/types";
import { cn } from "@/utils";

/** Spot mode live controls: partial/full close %, resting stop trigger, and reduce-only halt. */
export function SpotControls({
  trade,
  closePending,
  armStopPending,
  killPending,
  onClosePosition,
  onArmStop,
  onKillEntries,
}: ModeControlsProps) {
  const [part, setPart] = useState("100");
  const [triggerPrice, setTriggerPrice] = useState("");
  const [killWhy, setKillWhy] = useState("drained by you");
  const [expandedControl, setExpandedControl] = useState<"close" | "stop" | "kill" | null>(null);

  const restingStop = trade.actions?.find((a) => a.state === "resting");
  const toggleControl = (key: "close" | "stop" | "kill") =>
    setExpandedControl((cur) => (cur === key ? null : key));

  return (
    <>
      {/* Close position expandable row */}
      <div>
        <button
          type="button"
          onClick={() => toggleControl("close")}
          className="flex h-8 w-full items-center justify-between rounded-lg px-2 text-foreground/90 transition-colors hover:bg-accent/70 cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Square className="size-3.5 text-muted-foreground shrink-0" />
            <span>Close position</span>
          </span>
          <span className="flex items-center gap-1 font-mono text-[11px] text-muted-foreground tabular-nums">
            <span>{part}%</span>
            <ChevronDown
              className={cn(
                "size-3 transition-transform duration-150",
                expandedControl === "close" && "rotate-180",
              )}
            />
          </span>
        </button>
        {expandedControl === "close" && (
          <div className="flex items-center gap-1.5 px-2 pt-1 pb-1.5">
            <Input
              value={part}
              onChange={(e) => setPart(e.target.value)}
              placeholder="%"
              inputMode="decimal"
              className="h-7 flex-1 bg-background/50 font-mono text-xs tabular-nums"
              data-testid="close-part"
            />
            <Button
              size="sm"
              variant="outline"
              className="h-7 shrink-0 text-xs cursor-pointer"
              disabled={!(Number(part) > 0 && Number(part) <= 100) || closePending}
              data-testid="close-button"
              onClick={() => {
                onClosePosition(Number(part) / 100);
                setExpandedControl(null);
              }}
            >
              Close
            </Button>
          </div>
        )}
      </div>

      {/* Tighten / Move stop expandable row */}
      <div>
        <button
          type="button"
          onClick={() => toggleControl("stop")}
          className="flex h-8 w-full items-center justify-between rounded-lg px-2 text-foreground/90 transition-colors hover:bg-accent/70 cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <SlidersHorizontal className="size-3.5 text-muted-foreground shrink-0" />
            <span>{restingStop ? "Move stop" : "Tighten stop"}</span>
          </span>
          <ChevronDown
            className={cn(
              "size-3 text-muted-foreground transition-transform duration-150",
              expandedControl === "stop" && "rotate-180",
            )}
          />
        </button>
        {expandedControl === "stop" && (
          <div className="flex items-center gap-1.5 px-2 pt-1 pb-1.5">
            <Input
              value={triggerPrice}
              onChange={(e) => setTriggerPrice(e.target.value)}
              placeholder="Trigger price"
              inputMode="decimal"
              className="h-7 flex-1 bg-background/50 font-mono text-xs tabular-nums"
              data-testid="stop-trigger-price"
            />
            <Button
              size="sm"
              variant="outline"
              className="h-7 shrink-0 text-xs cursor-pointer"
              disabled={!/^\d+(\.\d+)?$/.test(triggerPrice.trim()) || armStopPending}
              data-testid="tighten-stop-button"
              onClick={() => {
                const val = triggerPrice.trim();
                if (!val) return;
                onArmStop(val);
                setTriggerPrice("");
                setExpandedControl(null);
              }}
            >
              Set
            </Button>
          </div>
        )}
      </div>

      {/* Drain (no new entries, exits run) expandable row */}
      <div>
        <button
          type="button"
          data-testid="stop-new-entries-button"
          onClick={() => toggleControl("kill")}
          className="flex h-8 w-full items-center justify-between rounded-lg px-2 text-destructive transition-colors hover:bg-destructive/10 cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <OctagonX className="size-3.5 shrink-0" />
            <span>{KILL_LEVELS.reduce.label}</span>
          </span>
          <ChevronDown
            className={cn(
              "size-3 opacity-70 transition-transform duration-150",
              expandedControl === "kill" && "rotate-180",
            )}
          />
        </button>
        {expandedControl === "kill" && (
          <div className="space-y-1.5 px-2 pt-1 pb-1.5">
            <p className="text-[11px] leading-snug text-muted-foreground">
              Stops new entries on this mission while letting exits and closes finish.
            </p>
            <Input
              value={killWhy}
              onChange={(e) => setKillWhy(e.target.value)}
              placeholder="Reason"
              className="h-7 bg-background/50 text-xs"
              data-testid="kill-why"
            />
            <div className="flex items-center gap-1.5">
              <Button
                size="sm"
                variant="destructive"
                className="h-7 flex-1 text-xs cursor-pointer"
                disabled={killWhy.trim().length === 0 || killPending}
                data-testid="kill-confirm"
                onClick={() => {
                  onKillEntries(killWhy.trim());
                  setExpandedControl(null);
                }}
              >
                Confirm drain
              </Button>
              <Button
                size="sm"
                variant="ghost"
                className="h-7 text-xs cursor-pointer"
                data-testid="kill-cancel"
                onClick={() => setExpandedControl(null)}
              >
                Cancel
              </Button>
            </div>
          </div>
        )}
      </div>
    </>
  );
}
