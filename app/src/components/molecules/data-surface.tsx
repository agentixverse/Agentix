import { AlertCircle, ArrowLeft, RefreshCw } from "lucide-react";
import * as React from "react";
import { Link } from "@tanstack/react-router";

import type { QueryState } from "@/api/query-state";
import { Button } from "@/components/atoms/button";
import { Skeleton } from "@/components/atoms/skeleton";
import { cn } from "@/utils";

/**
 * The one place a failed request becomes something on screen.
 *
 * Every data surface renders through this, so "what does a failure look like"
 * is answered once rather than 52 times — and answered visibly, which is the
 * whole point: before this, a dead endpoint and an empty table were the same
 * pixels.
 *
 * `children` is a render prop taking the READY value, so it is impossible to
 * write a surface that reads `data` without the error branch having been
 * handled — the union has no `data` until `status` is narrowed.
 */
export function DataSurface<T>({
  state,
  children,
  loading,
  className,
}: {
  state: QueryState<T>;
  children: (data: T) => React.ReactNode;
  /** Override the default skeleton — e.g. a card-shaped one inside a rail. */
  loading?: React.ReactNode;
  className?: string;
}) {
  if (state.status === "loading") {
    return <>{loading ?? <DefaultLoading className={className} />}</>;
  }

  if (state.status === "error") {
    return (
      <ErrorState
        message={state.message}
        detail={state.detail}
        onRetry={state.retry}
        className={className}
      />
    );
  }

  return <>{children(state.data)}</>;
}

function DefaultLoading({ className }: { className?: string }) {
  return (
    <div className={cn("flex flex-col gap-2", className)} data-testid="surface-loading">
      <Skeleton className="h-4 w-40" />
      <Skeleton className="h-4 w-24" />
    </div>
  );
}

/**
 * Failure, said plainly and with a way out — in two lines, each from whoever
 * actually knows.
 *
 * The headline is the SURFACE's: "Could not load your trades." It names the
 * thing the user was looking at, which the server has no idea about. The detail
 * is the SERVER's, verbatim and unedited.
 *
 * The previous version had a fixed headline ("Couldn't load this") and gave the
 * one real line to whichever message existed, preferring the server's. R7's
 * acceptance test showed the cost: a mistyped path made the history page
 * announce **"Validation failed"** — true, and about a route rather than about
 * trades. Ruled: the surface owns the headline, the server's words render
 * beneath. Neither is discarded, no runtime judgment about which is "better".
 *
 * Retry is present because a transient failure is the common case and a dead
 * end is a bad default. `data-surface-error` is here so a verification pass can
 * assert a broken endpoint is VISIBLE rather than infer it from a screenshot.
 *
 * A `testId` prop used to thread through `DataSurface` to vary that attribute
 * per surface. No caller ever passed one, so every error rendered
 * `data-surface-error="true"` and the distinction existed only in the type —
 * dead plumbing inside the component whose whole job is making failures
 * identifiable. Deleted; the attribute is a bare flag, which is what it always
 * was in practice.
 */
export function ErrorState({
  message,
  detail,
  onRetry,
  className,
}: {
  message: string;
  detail?: string | null;
  onRetry?: () => void;
  className?: string;
}) {
  return (
    <div
      role="alert"
      data-surface-error
      className={cn(
        "mx-auto flex w-full max-w-md flex-col items-center rounded-2xl border border-border/80 bg-card/95 px-6 py-7 text-center shadow-[0_1px_2px_rgba(0,0,0,0.06),0_12px_32px_-12px_rgba(0,0,0,0.22)]",
        className,
      )}
    >
      <div className="mb-3.5 flex size-10 items-center justify-center rounded-xl bg-destructive/10 text-destructive ring-1 ring-destructive/20">
        <AlertCircle className="size-5" strokeWidth={1.75} />
      </div>

      <h3 className="text-[15px] leading-snug font-semibold tracking-[-0.01em] text-foreground [text-wrap:balance]">
        {message}
      </h3>

      {detail ? (
        <p
          className="mt-1.5 max-w-xs text-xs leading-relaxed text-muted-foreground [text-wrap:pretty]"
          data-surface-error-detail
        >
          {detail}
        </p>
      ) : null}

      <div className="mt-5 flex items-center gap-2">
        {onRetry ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onRetry}
            className="h-8 gap-1.5 rounded-lg px-3 text-xs transition-transform duration-150 active:scale-[0.96]"
          >
            <RefreshCw className="size-3.5" strokeWidth={1.75} />
            Retry
          </Button>
        ) : null}
        <Button
          asChild
          variant="ghost"
          size="sm"
          className="h-8 gap-1.5 rounded-lg px-3 text-xs text-muted-foreground transition-transform duration-150 hover:text-foreground active:scale-[0.96]"
        >
          <Link to="/dashboard">
            <ArrowLeft className="size-3.5" strokeWidth={1.75} />
            Dashboard
          </Link>
        </Button>
      </div>
    </div>
  );
}
