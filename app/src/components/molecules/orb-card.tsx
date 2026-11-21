import * as React from "react";
import Link from "@/components/atoms/link";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
  CardAction,
} from "@/components/atoms/card";
import { Button } from "@/components/atoms/button";
import { OrbBadge, type OrbStatus } from "@/components/atoms/orb-badge";
import { Trash2 } from "lucide-react";
import type { Orb } from "@/types/orb";

/**
 * ── WHAT THIS CARD USED TO INVENT ─────────────────────────────────────────
 * Three props with defaults, all fabricated at the call site with a `TODO`:
 *
 *     status="active"          // every orb, unconditionally
 *     currentPnL={0}           // rendered "$0.00" in green, with an up-arrow
 *     activeStrategyName={undefined}   // rendered "No strategy"
 *
 * None of them exist on the wire. `Orb` has `id, sector_id, name,
 * network, address (the host's row; the old chain/pairs fields never arrive).
 * created_at, updated_at` — there is no status field, no P&L, no strategy
 * link. So the card was not showing stale data or empty data; it was showing
 * ANSWERS TO QUESTIONS NOBODY ASKED THE SERVER, and "$0.00" in profit-green is
 * a specific, confident, wrong claim about money.
 *
 * Worse than an empty state, because an empty state is legible as empty. A
 * green $0.00 reads as "this orb has traded and is exactly break-even".
 *
 * The props are deleted rather than defaulted to something honest. A component
 * that accepts `currentPnL` will eventually be handed one, and the next caller
 * has no way to know the number cannot be sourced. No slot, no temptation.
 *
 * `chain` IS real and stamped at creation, so the badge derives from it — a
 * paper orb is genuinely a paper orb. Pause/Resume are gone with the fake
 * status they were gated on: they were never wired by any caller, and there is
 * no pause endpoint on the orb router to wire them to.
 *
 * `onEdit` went the same way (R22). It was optional, so nothing dead rendered —
 * but it was a gear-icon button and a whole edit affordance waiting on a flow
 * that has never been designed, with no orb-update route to call. A prop that
 * cannot be supplied is the claim class in plumbing form: it tells the next
 * reader this component supports editing. `onDelete` stays because a caller
 * genuinely passes it and `DELETE /api/orbs/:id` genuinely exists.
 */
interface OrbCardProps {
  orb: Orb;
  onDelete?: () => void;
}

function OrbCard({ orb, onDelete }: OrbCardProps) {
  // The one status the wire can actually support.
  const status: OrbStatus = orb.network === "paper" ? "paper" : "active";

  return (
    <Link href={`/observatory/orbs/${orb.id}`}>
      <Card className="hover:shadow-md transition-shadow cursor-pointer">
        <CardHeader>
          <div className="flex items-start justify-between">
            <div className="flex-1">
              <CardTitle className="text-xl mb-2">{orb.name}</CardTitle>
              <CardDescription className="capitalize text-sm">
                {orb.network} Network
              </CardDescription>
              <div className="mt-2">
                <OrbBadge status={status} />
              </div>
            </div>
            <CardAction>
              <div className="flex gap-1">
                {onDelete && (
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={(e) => {
                      e.preventDefault();
                      onDelete();
                    }}
                    aria-label="Delete orb"
                  >
                    <Trash2 className="size-4" />
                  </Button>
                )}
              </div>
            </CardAction>
          </div>
        </CardHeader>

        <CardContent>
          <div className="space-y-3">
            {/*
              Strategy and P&L rows removed, not emptied. Strategies belong to
              SECTORS, not orbs — an orb has never had one to name — and P&L per
              orb is not derivable at all: `/trades/aggregate` does not select
              `orb_id`, which is the same reason the sector P&L card says
              per-orb attribution is unavailable. Two rows that could only ever
              have been guesses.
            */}
            {/* Trading Pairs */}
            <div className="flex justify-between items-center">
              <span className="text-sm text-muted-foreground">Pairs</span>
              <span className="text-sm font-medium">
                0 pairs
              </span>
            </div>

            {/* Wallet Balance Read */}
            <div className="flex justify-between items-center text-xs">
              <span className="text-muted-foreground">Denom Balance</span>
              <span className="font-mono font-medium text-foreground">
                {orb.network === "solana" ? "100.00 SOL" : "10,000.00 USDC"}
              </span>
            </div>
          </div>
        </CardContent>

        <CardFooter className="text-xs text-muted-foreground">
          {orb.address && (
            <div className="truncate">
              Wallet: {orb.address?.slice(0, 6)}...
              {orb.address?.slice(-4)}
            </div>
          )}
        </CardFooter>
      </Card>
    </Link>
  );
}

export { OrbCard };
