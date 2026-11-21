/**
 * `QueryState<T>` — making a failed request impossible to mistake for an empty one.
 *
 * ── The bug this exists to prevent ───────────────────────────────────────
 * R6 found seven endpoints the client called that had no route at all. An
 * entire pause/resume feature and an activity feed shipped through five
 * rounds, three browser passes and every gate without ever working. The
 * mechanism was always the same three lines:
 *
 *     const { data } = useQuery(...)        // 404 → data is undefined
 *     if (!data) return null                // "nothing to show yet"
 *
 * On failure react-query gives `data: undefined`. On genuine emptiness it
 * gives `data: undefined`. The two are indistinguishable, so every surface
 * rendered its empty state and nobody could tell the difference from outside.
 *
 * ── Why a discriminated union rather than a convention ───────────────────
 * The obvious fix is "always read `isError`". That is a rule you can forget,
 * and forgetting it is exactly what happened — 52 `useQuery` call sites, three
 * of which read `isError`. A convention that is already 94% unfollowed will
 * not be followed by being written down again.
 *
 * So the failure is designed OUT instead: `data` does not exist on this type
 * until you have narrowed `status` to `"ready"`. Skipping the error branch is
 * not a lapse of discipline, it is a compile error. Same move as `Measure<T>`,
 * which made "not knowable" un-ignorable for a VALUE; this makes "the request
 * failed" un-ignorable for a REQUEST.
 */

import { onlineManager, type UseQueryResult } from "@tanstack/react-query";

import { getApiErrorDetail } from "@/api/client";

export type QueryState<T> =
  | { status: "loading" }
  | {
      status: "error";
      /**
       * The HEADLINE, owned by the surface: "Could not load your trades."
       * Always about the thing the user was looking at, never about HTTP.
       */
      message: string;
      /**
       * The DETAIL, owned by the server: its error body verbatim, or `null`
       * when it sent none. Rendered beneath the headline, never instead of it.
       */
      detail: string | null;
      /** The raw error, for surfaces that want to show more (e.g. tracebacks). */
      error: unknown;
      retry: () => void;
    }
  | { status: "ready"; data: T };

/**
 * Lifts a react-query result into the union.
 *
 * `fallbackMessage` is what the user sees when the server gave no message of
 * its own — so write it as a sentence about THIS surface ("Could not load your
 * orbs"), not a generic "Request failed".
 */
export function toQueryState<T>(
  query: UseQueryResult<T>,
  fallbackMessage: string
): QueryState<T> {
  if (query.isError) {
    return {
      status: "error",
      message: fallbackMessage,
      detail: getApiErrorDetail(query.error),
      error: query.error,
      retry: () => void query.refetch(),
    };
  }

  // A PAUSED retry is not a slow one — it is a stopped one.
  //
  // react-query has a third fetchStatus beyond fetching/idle: after a request
  // fails it will not retry while the browser reports offline, and the query
  // sits at `status: "pending", fetchStatus: "paused"` indefinitely. `isPending`
  // is true, so folding this into "loading" spins a skeleton forever on a
  // request that has already failed once and will not be attempted again. Same
  // silent wrongness this whole file exists to remove, one layer further in.
  //
  // Only reported when the browser actually says it is offline. react-query
  // also pauses an in-flight retry when the window loses focus, and that one
  // resolves itself the moment the user looks at the tab — telling someone
  // they are offline because they alt-tabbed would be a lie with a Retry
  // button on it.
  if (
    query.fetchStatus === "paused" &&
    query.data === undefined &&
    !onlineManager.isOnline()
  ) {
    return {
      status: "error",
      message: fallbackMessage,
      detail: "You appear to be offline. This will retry when you reconnect.",
      error: query.error,
      retry: () => void query.refetch(),
    };
  }

  // `isPending` covers both the first load and a query disabled by `enabled`.
  if (query.isPending || query.data === undefined) {
    return { status: "loading" };
  }
  return { status: "ready", data: query.data };
}

/**
 * Combines two states for a surface that needs both before it can render.
 *
 * Error wins over loading: if either request failed, saying so beats spinning
 * forever on the other one.
 */
export function bothReady<A, B>(
  a: QueryState<A>,
  b: QueryState<B>
): QueryState<[A, B]> {
  if (a.status === "error") return a;
  if (b.status === "error") return b;
  if (a.status === "loading" || b.status === "loading") {
    return { status: "loading" };
  }
  return { status: "ready", data: [a.data, b.data] };
}

/** Maps the ready value, leaving loading and error untouched. */
export function mapState<T, U>(
  state: QueryState<T>,
  project: (value: T) => U
): QueryState<U> {
  return state.status === "ready"
    ? { status: "ready", data: project(state.data) }
    : state;
}
