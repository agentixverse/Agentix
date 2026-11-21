import { AlertTriangle, CircleDashed, Loader2 } from "lucide-react";

import { Button } from "@/components/atoms/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/atoms/dialog";
import type { UndeployRefusal, UndeployResult } from "@/types/strategy-compile";

/**
 * ── THE BROKER QUESTION ───────────────────────────────────────────────────
 *
 * Un-deploying a strategy that holds open positions is the one action in this
 * app where the wrong default costs real money, so the host refuses and asks
 * instead of choosing. This renders that question, and then the answer.
 *
 * Everything here comes from the refusal itself — the positions, the choices,
 * the sentence. Nothing is fetched to build this dialog, because a second read
 * could return a different set of positions than the one that was refused, and
 * the user would be answering about a list they were never shown.
 *
 * ── THE TWO CHOICES SAY WHAT HAPPENS, NOT WHAT THEY ARE CALLED ────────────
 * "Close now" and "Keep managed" are wire values, not user-facing labels. The
 * consequential difference is what happens to money in the next minute versus
 * over the next days, so each button carries that sentence underneath it. A
 * confirm dialog whose options need to be guessed at is not a confirmation.
 *
 * ── AND THE ANSWER CAN BE "PARTLY" ────────────────────────────────────────
 * `close_now` can close two of three and fail the third; there is no rollback
 * for a filled trade. So the outcome view NAMES each position rather than
 * summarising — a green "Un-deployed" over a position that is still open would
 * be the `-$0.00` of this screen, and here it would be a wrong claim about
 * whether the user still has exposure.
 */
export function UndeployDialog({
  question,
  outcome,
  error,
  isPending,
  isPaper,
  onChoose,
  onDismiss,
}: {
  question: UndeployRefusal | null;
  outcome: UndeployResult | null;
  error: string | null;
  isPending: boolean;
  isPaper?: boolean;
  onChoose: (choice: "close_now" | "keep_managed") => void;
  onDismiss: () => void;
}) {
  const open = Boolean(question || outcome || error);

  return (
    <Dialog open={open} onOpenChange={(next) => !next && onDismiss()}>
      <DialogContent className="sm:max-w-lg" data-testid="undeploy-dialog">
        {outcome ? (
          <Outcome outcome={outcome} onDismiss={onDismiss} />
        ) : error ? (
          <>
            <DialogHeader>
              <DialogTitle>Could not un-deploy.</DialogTitle>
              {/* The host's own words underneath our headline — the two-line
                  pattern every error surface here uses since R8. */}
              <DialogDescription>{error}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" size="sm" onClick={onDismiss}>
                Close
              </Button>
            </DialogFooter>
          </>
        ) : question ? (
          <Question
            question={question}
            isPending={isPending}
            isPaper={isPaper}
            onChoose={onChoose}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function Question({
  question,
  isPending,
  isPaper,
  onChoose,
}: {
  question: UndeployRefusal;
  isPending: boolean;
  isPaper?: boolean;
  onChoose: (choice: "close_now" | "keep_managed") => void;
}) {
  const count = question.open_positions.length;
  const closeDetail = isPaper
    ? "This closes open simulated positions at venue prices, then un-deploys."
    : `Sell out of ${count === 1 ? "this position" : "all " + count + " positions"} at whatever the venue gives, then un-deploy. This spends real money now and cannot be undone.`;

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          This strategy still holds {count} open position
          {count === 1 ? "" : "s"}.
        </DialogTitle>
        <DialogDescription>{question.message}</DialogDescription>
      </DialogHeader>

      <ul className="divide-y rounded-md border text-sm" data-testid="open-positions">
        {question.open_positions.map((position) => (
          <li
            key={position.mission_id}
            className="flex items-center justify-between gap-3 px-3 py-2"
          >
            <span className="font-medium">
              {/* `trading_pair` is nullable on the wire. "Unknown pair" is the
                  honest rendering of a position we cannot name — and it is
                  still a position, so it is still listed. */}
              {position.trading_pair ?? "Unknown pair"}
            </span>
            <span className="text-muted-foreground text-xs">
              Mission #{position.mission_id}
              {position.orb_id !== null && ` · Orb #${position.orb_id}`}
            </span>
          </li>
        ))}
      </ul>

      <div className="flex flex-col gap-3">
        {question.choices.includes("close_now") && (
          <ChoiceButton
            disabled={isPending}
            onClick={() => onChoose("close_now")}
            testId="choose-close-now"
            label="Close them now"
            detail={closeDetail}
          />
        )}
        {question.choices.includes("keep_managed") && (
          <ChoiceButton
            disabled={isPending}
            onClick={() => onChoose("keep_managed")}
            testId="choose-keep-managed"
            label="Keep them managed"
            detail="Stop opening anything new, and leave the existing positions running under their exit rules until they close on their own. The strategy un-deploys itself when the last one exits."
          />
        )}
      </div>
    </>
  );
}

function ChoiceButton({
  label,
  detail,
  onClick,
  disabled,
  testId,
}: {
  label: string;
  detail: string;
  onClick: () => void;
  disabled: boolean;
  testId: string;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
      className="rounded-md border p-3 text-left transition-colors hover:bg-muted disabled:opacity-50"
    >
      <div className="flex items-center gap-2 font-medium">
        {disabled && <Loader2 className="size-3.5 animate-spin" />}
        {label}
      </div>
      <p className="text-muted-foreground mt-1 text-xs">{detail}</p>
    </button>
  );
}

/**
 * ── THE ANSWER IS A PROMISE IN FLIGHT, NOT A RECEIPT ──────────────────────
 *
 * `close_now` used to liquidate inline and this view reported what had
 * happened: a "Closed" heading, a green tick per row, a realized figure. The
 * R20b-5 convergence deleted that loop — the call now ARMS an immediate
 * close-intent per mission and the reflex crosses the door on the next beat.
 *
 * So every completion signal here was going to become a lie at once, and the
 * first symptom would not have been the wrong word: `outcome.closed` is gone
 * from the wire, so `closed.length` throws — an error boundary on the
 * highest-stakes screen in the app, at the moment the user has just asked to
 * liquidate. The rename was read before the relay landed for exactly that
 * reason.
 *
 * What replaces it, per that pre-read and the operator's ruling:
 *
 *   heading    "Closing" — what was asked for, not what is done
 *   glyph      in-flight, never a tick
 *   grade      absent. There is no realized number for an unfired intent, and
 *              inventing a "—" would be a column pretending to have a value
 *   title      names the request: "Closing N positions."
 *
 * And `undeployed` now arrives ONLY when nothing was held. With any open
 * position — either choice — the answer is `winding_down`, and the deployment
 * finishes later, off-screen, when the reconciler sees the last mission close.
 * Nothing in here may say the strategy has stopped.
 */
function Outcome({
  outcome,
  onDismiss,
}: {
  outcome: UndeployResult;
  onDismiss: () => void;
}) {
  const closing = outcome.closing;
  const stillOpen = outcome.still_open;
  const partial = closing.length > 0 && stillOpen.length > 0;

  const title = partial
    ? `Partly armed — ${closing.length} closing, ${stillOpen.length} could not.`
    : closing.length > 0
      ? `Closing ${closing.length} position${closing.length === 1 ? "" : "s"}.`
      : outcome.status === "undeployed"
        ? "Un-deployed."
        : "Winding down.";

  const detail = partial
    ? "The close orders are armed and the agent places them on its next beat. The rest keep their positions — each row says why."
    : closing.length > 0
      ? "The close orders are armed. The agent places them on its next beat, and the strategy un-deploys once they settle."
      : outcome.status === "undeployed"
        ? "Nothing was open, so the strategy has stopped."
        : "No new positions will be opened. The ones still open keep running under their exit rules, and the strategy un-deploys itself when the last one closes.";

  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{detail}</DialogDescription>
      </DialogHeader>

      {closing.length > 0 && (
        <section className="space-y-2">
          <h4 className="text-sm font-medium">Closing</h4>
          <ul className="divide-y rounded-md border text-sm">
            {closing.map((row) => (
              <li
                key={row.mission_id}
                className="flex items-center justify-between gap-3 px-3 py-2"
                data-closing-row={row.mission_id}
              >
                <span className="flex items-center gap-2">
                  <Loader2 className="size-3.5 animate-spin text-blue-500" />
                  {row.trading_pair}
                </span>
                {/*
                  No grade column. An armed intent has not crossed the door, so
                  there is no realized figure — and a placeholder here would be
                  a slot the eye reads as "we know, it is just small".
                */}
                <span className="text-muted-foreground text-xs">
                  order armed
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {stillOpen.length > 0 && (
        <section className="space-y-2">
          {/*
            Two different situations share this list since R20b-5: missions
            KEPT on purpose, and missions whose intent could not be armed at
            all. Only the host's reason distinguishes them, so it renders
            verbatim and the heading does not pick a side.
          */}
          <h4 className="text-sm font-medium">Still open</h4>
          <ul className="divide-y rounded-md border text-sm">
            {stillOpen.map((row) => (
              <li key={row.mission_id} className="flex items-start gap-2 px-3 py-2">
                <CircleDashed className="mt-0.5 size-3.5 shrink-0 text-amber-600" />
                <span>
                  <span className="font-medium">{row.trading_pair}</span>
                  <span className="text-muted-foreground block text-xs">
                    {row.reason}
                  </span>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {partial && (
        <p className="text-muted-foreground flex items-start gap-2 text-xs">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          {/*
            The old line said "retry the ones that did not close". Under the
            convergence these are missions that could not be ASKED to close —
            a different problem, and one that un-deploying again may not fix if
            the reason is structural (no venue, no pair).
          */}
          The ones that could not be armed still hold their positions. Fix what
          each row names, then un-deploy again.
        </p>
      )}

      <DialogFooter>
        <Button size="sm" onClick={onDismiss} data-testid="undeploy-outcome-done">
          Done
        </Button>
      </DialogFooter>
    </>
  );
}
