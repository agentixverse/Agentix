/**
 * In-app sector creation.
 *
 * ── WHY THIS EXISTS AS A MODAL AND NOT A ROUTE ────────────────────────────
 * "New Sector" already appeared twice in the sidebar switcher and both copies
 * called `router.push("/onboarding/sector")` — a path that is not in the route
 * tree. Creating a second sector has been advertised and impossible. The
 * operator's flow is "onboarding creates ONE sector, everything else happens
 * in-app", so the fix is not to add the missing onboarding route: it is to stop
 * sending an existing user back through onboarding at all.
 *
 * ── WHAT THE WIRE ACTUALLY ACCEPTS ────────────────────────────────────────
 * `POST /api/sectors` validates `{ name, type: "live"|"simulated" }`, verified
 * against the running host rather than assumed. So this form offers two kinds.
 * Live is shown disabled — it is a real value the enum accepts, and hiding it
 * would misrepresent what the system does; the disabled reason says what is
 * true rather than "coming soon".
 *
 * ── THE EXPERIMENTAL ROW, AND WHY IT IS GONE (R24) ────────────────────────
 * A third disabled row read "Experimental — this kind does not exist yet". It
 * was added in R9 as honesty about a DOCUMENTED gap: CLAUDE.md named three
 * sector kinds, the enum had two, and showing the third disabled put that
 * disagreement on screen instead of only in a report.
 *
 * The operator has now ruled the disagreement the other way: experimental was
 * never a kind, and the master has purged it from CLAUDE.md. With nothing left
 * to be honest ABOUT, the row became a UI that invents a taxonomy — the exact
 * defect it was built to expose, one round after the thing it was exposing
 * stopped existing.
 *
 * Worth keeping in view: a control justified by a document is only as true as
 * the document. When the doc was fixed, this went from honest to false without
 * a line of it changing.
 *
 * (`policy_prompt` was also once required by the validator and discarded by
 * the controller; A deleted the field in `1a5df31`, and R23 deleted the last
 * declaration of it from `types/sector.ts` after the column was dropped.)
 */

import { Loader2 } from "lucide-react";
import * as React from "react";

import { Button } from "@/components/atoms/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/atoms/dialog";
import { Input } from "@/components/atoms/input";
import { Label } from "@/components/atoms/label";
import { cn } from "@/utils";
import type { SectorType } from "@/types/sector";

interface SectorKindOption {
  type: SectorType;
  title: string;
  blurb: string;
  enabled: boolean;
  /** Shown when disabled. Says what is true, not "coming soon". */
  why?: string;
}

/** The kinds. `SectorType` is the whole vocabulary — the list cannot drift. */
const KINDS: SectorKindOption[] = [
  {
    type: "simulated",
    title: "Paper trading",
    blurb: "Real market data, no real money. Strategies run exactly as they would live.",
    enabled: true,
  },
  {
    type: "live",
    title: "Live trading",
    blurb: "Real money.",
    enabled: false,
    why: "Live sectors need funded wallets and a custody provider — neither is wired yet.",
  },
];

export function SectorCreateModal({
  open,
  onOpenChange,
  onSubmit,
  isCreating = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSubmit: (input: { name: string; type: SectorType }) => void;
  isCreating?: boolean;
}) {
  const [name, setName] = React.useState("");
  const [type, setType] = React.useState<SectorType>("simulated");

  // Reset on open so a cancelled attempt does not haunt the next one.
  React.useEffect(() => {
    if (open) {
      setName("");
      setType("simulated");
    }
  }, [open]);

  const canSubmit = name.trim().length > 0 && !isCreating;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="sector-create-modal">
        <DialogHeader>
          <DialogTitle>New sector</DialogTitle>
          <DialogDescription>
            A sector is a trading environment. Orbs, strategies and analytics all
            belong to one.
          </DialogDescription>
        </DialogHeader>

        <div className="flex flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor="sector-name">Name</Label>
            <Input
              id="sector-name"
              value={name}
              placeholder="Conservative DeFi"
              onChange={(event) => setName(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && canSubmit) {
                  onSubmit({ name: name.trim(), type });
                }
              }}
              data-testid="sector-name-input"
            />
          </div>

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-2 text-sm font-medium">Kind</legend>
            {KINDS.map((kind) => (
              <button
                key={kind.type}
                type="button"
                disabled={!kind.enabled}
                aria-pressed={kind.enabled && type === kind.type}
                onClick={() => kind.enabled && setType(kind.type as SectorType)}
                data-testid={`sector-kind-${kind.type}`}
                data-enabled={kind.enabled}
                className={cn(
                  "rounded-lg border p-3 text-left text-sm transition-colors",
                  kind.enabled
                    ? type === kind.type
                      ? "border-primary bg-primary/5"
                      : "hover:bg-muted/50"
                    : "cursor-not-allowed opacity-60"
                )}
              >
                <span className="font-medium">{kind.title}</span>
                <span className="text-muted-foreground block text-xs">
                  {kind.blurb}
                </span>
                {/*
                  Disabled controls that say nothing are the reason people file
                  bugs against working software. Each one states the actual
                  blocker instead of "coming soon".
                */}
                {!kind.enabled && kind.why && (
                  <span className="mt-1 block text-xs text-amber-600">{kind.why}</span>
                )}
              </button>
            ))}
          </fieldset>
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button
            disabled={!canSubmit}
            onClick={() => onSubmit({ name: name.trim(), type })}
            data-testid="sector-create-submit"
          >
            {isCreating && <Loader2 className="size-3.5 animate-spin" />}
            Create sector
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
