import { createRootRoute, Outlet } from "@tanstack/react-router";

import { Toaster } from "@/components/atoms/sonner";
import RootProvider from "@/providers";
import "@/styles.css";

// Client-only SPA mounted into `#root` (app/index.html + src/client.tsx):
// never attach a `shellComponent` rendering `<html>`/`<head>`/`<body>` here.
// In React 19, those tags acquire `document.documentElement`/`document.body`
// as HostSingletons while `#root` is a child of `document.body`, forming a
// DOM/Fiber cycle that traps React's `dispatchEventForPluginEventSystem` in a
// synchronous infinite `for (;;)` loop on user interaction (clicks/portals).
export const Route = createRootRoute({
  component: RootComponent,
  errorComponent: RootErrorComponent as never,
  notFoundComponent: RootNotFound,
});

/**
 * ── THE APP HAD NO ERROR BOUNDARY AT ALL (R24, rotation #14) ──────────────
 *
 * Twenty rounds of work went into making FETCH failures legible — QueryState,
 * the two-line error pattern, DataSurface, `check:error-states`. Every one of
 * those handles a request that failed. None of them handles a component that
 * THROWS, and until now nothing did: no `errorComponent`, no
 * `notFoundComponent`, no `ErrorBoundary` anywhere in `src`.
 *
 * So a render-time throw unmounted the tree and left a blank white page. Not
 * an error state — no message, no retry, no sidebar, nothing to click. And
 * this is not hypothetical for this codebase: the exact failure has happened
 * here twice, both times as `Cannot read properties of undefined (reading
 * 'toFixed')` on the dashboard, when a camelCase read met a snake_case wire.
 *
 * ── AND THE FIRST FIX WAS TOO BLUNT (operator, same round) ────────────────
 * These handlers were originally the ONLY ones, which meant every page-level
 * throw was caught out here, outside the shell — so one broken screen took the
 * sidebar, the sector switcher and the breadcrumb with it. The user lost the
 * whole application because one pane failed, and got a single link back.
 *
 * That is a smaller copy of the bug being fixed: a failure rendered wider than
 * the thing that actually failed. The operator caught it immediately.
 *
 * The real boundary now lives in `routes/_main/route.tsx`, INSIDE the layout,
 * where a broken page leaves the rest of the app standing and the user can
 * simply click elsewhere. What remains here is the last resort beneath it —
 * for a throw in the provider tree, in the layout itself, or in the router,
 * where there is genuinely no shell left to render inside.
 *
 * Which is why these two keep plain elements and no app hooks: a boundary
 * living under `RootProvider` goes down with it, and an error screen that can
 * itself fail is not an error screen. The escape link is a full `<a>` for the
 * same reason — if the router is what broke, client-side navigation is not the
 * way out.
 */
function RootErrorComponent({ error }: { error: Error }) {
  return (
    <RootFallback
      headline="Agentix could not start this screen."
      detail={error.message || "No message was attached to the failure."}
      showReload
    />
  );
}

function RootNotFound() {
  return (
    <RootFallback
      headline="There is no page at this address."
      detail="The link that brought you here points somewhere the app does not have."
    />
  );
}

function RootFallback({
  headline,
  detail,
  showReload = false,
}: {
  headline: string;
  detail: string;
  showReload?: boolean;
}) {
  return (
    <div className="font-sans flex min-h-screen flex-col items-center justify-center gap-4 p-8 text-center">
      <div role="alert" className="flex flex-col items-center gap-4">
        <h1 className="text-xl font-semibold">{headline}</h1>
        {/*
          Two lines, the same shape every error surface in this app uses: the
          headline is ours, the detail beneath is the system's own words. A
          message the user can quote is the difference between a bug report and
          "it stopped working".
        */}
        <p className="max-w-lg text-sm text-neutral-500">{detail}</p>
        <div className="flex gap-2">
          {showReload && (
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="rounded-md border px-4 py-2 text-sm"
            >
              Reload
            </button>
          )}
          <a href="/dashboard" className="rounded-md border px-4 py-2 text-sm">
            Back to dashboard
          </a>
        </div>
      </div>
    </div>
  );
}

function RootComponent() {
  return (
    <RootProvider>
      <Outlet />
      <Toaster />
    </RootProvider>
  );
}
