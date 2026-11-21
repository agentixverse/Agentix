import { AlertTriangle, RefreshCw } from "lucide-react";
import * as React from "react";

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
        "border-destructive/40 text-muted-foreground flex flex-col items-start gap-2 rounded-lg border border-dashed p-4 text-sm",
        className
      )}
    >
      <span className="text-foreground flex items-center gap-2 font-medium">
        <AlertTriangle className="text-destructive size-4" />
        {message}
      </span>
      {detail && (
        <span className="text-xs" data-surface-error-detail>
          {detail}
        </span>
      )}
      {onRetry && (
        <Button size="sm" variant="outline" onClick={onRetry}>
          <RefreshCw className="size-3.5" /> Retry
        </Button>
      )}
    </div>
  );
}
