import Link from "@/components/atoms/link";
import { Button } from "@/components/atoms/button";

/**
 * The body of a failure screen — a broken page, or an address with no page.
 *
 * Presentational on purpose: no hooks, no queries, no store reads. It renders
 * inside the app shell at the `_main` boundary AND outside every provider at
 * the root one, and the root case is the constraint. A boundary that lives
 * under `RootProvider` goes down with it, so the thing it renders cannot
 * depend on anything `RootProvider` supplies.
 *
 * Two lines, the shape every error surface in this app uses since R8: the
 * headline is ours, the detail beneath is the system's own words. A message
 * the user can quote is the difference between a bug report and "it stopped
 * working".
 */
export function FailureScreen({
  headline,
  detail,
  onRetry,
  /**
   * Escape hatches. The root boundary passes `useAnchors` because if the
   * ROUTER is what broke, client-side navigation is not the way out — only a
   * real document load is. Inside the shell the router is demonstrably fine,
   * so a normal `<Link>` keeps the SPA intact.
   */
  useAnchors = false,
}: {
  headline: string;
  detail: string;
  onRetry?: () => void;
  useAnchors?: boolean;
}) {
  return (
    <div
      role="alert"
      className="flex flex-1 flex-col items-center justify-center gap-4 p-8 text-center"
    >
      <h1 className="text-xl font-semibold">{headline}</h1>
      <p className="text-muted-foreground max-w-lg text-sm">{detail}</p>
      <div className="flex gap-2">
        {onRetry && (
          <Button variant="outline" size="sm" onClick={onRetry}>
            Try again
          </Button>
        )}
        {useAnchors ? (
          <Button variant="outline" size="sm" asChild>
            <a href="/dashboard">Back to dashboard</a>
          </Button>
        ) : (
          <Button variant="outline" size="sm" asChild>
            <Link href="/dashboard">Back to dashboard</Link>
          </Button>
        )}
      </div>
    </div>
  );
}
