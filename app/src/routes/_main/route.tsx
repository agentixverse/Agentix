import { createFileRoute, Outlet, redirect, useLocation } from "@tanstack/react-router";
import { useEffect } from "react";

import { useAuth } from "@/api/hooks/use-auth";
import { useSectorStream } from "@/api/hooks/use-sectors";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup, useResizableLayout } from "@/components/atoms/resizable";
import { SidebarInset } from "@/components/atoms/sidebar";
import { Skeleton } from "@/components/atoms/skeleton";
import { FailureScreen } from "@/components/molecules/failure-screen";
import Header from "@/components/molecules/header";
import { RIGHT_PANE_DEFAULT_WIDTH, RightPaneSlot, useRightPaneOpen } from "@/components/molecules/right-pane";
import { AppSidebar } from "@/components/organisms/app-sidebar";
import { useRouter } from "@/hooks/navigation";
import { useSectorSpaceStore } from "@/stores/sector-space-store";
import { useSectorStore } from "@/stores/sector-store";
import { getAuthToken } from "@/utils/auth-token";

export const Route = createFileRoute("/_main")({
  // Port of middleware.ts: accessing a protected route without a token
  // redirects to the welcome screen with the login prompt.
  beforeLoad: () => {
    if (!getAuthToken()) {
      throw redirect({ to: "/", search: { auth: "login" } });
    }
  },
  component: MainLayout,
  /*
    ── A BROKEN PAGE SHOULD NOT TAKE THE APP WITH IT ─────────────────────────
    R24 added boundaries at the ROOT, which stopped the white screen — and
    replaced it with something still too blunt: the root boundary renders
    outside the shell, so ANY page-level throw wiped the sidebar and header
    too. The user lost the whole application because one screen failed, with
    nothing to navigate away with except a single link.

    Which is a smaller version of the bug it was fixing. "Something broke"
    should be scoped to the thing that broke.

    So the boundary lives HERE, inside the layout: the sidebar, the sector
    switcher and the breadcrumb all survive, the failure is contained to the
    content pane, and the user can simply click somewhere else — which is what
    anyone actually does when a page misbehaves.

    The root boundary stays as the last resort beneath this one. It catches
    what this cannot: a throw in the provider tree, in the layout itself, or in
    the router. Two layers, and the outer one is deliberately never the first
    responder.
  */
  errorComponent: MainErrorComponent as never,
  notFoundComponent: MainNotFound,
});

function MainShell({ children }: { children: React.ReactNode }) {
  const activeSectorId = useSectorStore((s) => s.activeSectorId);
  // Single shared SSE subscription for the active sector: keeps sidebar missions,
  // dashboard widgets, observatory, issues, and open trades live in real time.
  useSectorStream(activeSectorId);
  const location = useLocation({ select: (loc) => loc.href });
  useEffect(() => {
    const sectorId = useSectorStore.getState().activeSectorId;
    if (sectorId !== null && !location.split(/[?#]/)[0]?.match(/^\/history(?:\/|$)/)) {
      useSectorSpaceStore.getState().setLastRoute(sectorId, location);
    }
  }, [location]);

  return (
    <>
      <AppSidebar />
      <SidebarInset className="relative h-svh min-w-0 flex-row overflow-hidden">
        <ShellSplit>{children}</ShellSplit>
      </SidebarInset>
    </>
  );
}

/**
 * The content column (header + page) and, beside it, the right pane's own full-height column, split by a resize
 * handle (shadcn Resizable). The pane's column exists only while a page has a pane open; the width you drag it to
 * is remembered.
 */
function ShellSplit({ children }: { children: React.ReactNode }) {
  const paneOpen = useRightPaneOpen();
  const layout = useResizableLayout("right-pane", paneOpen ? ["content", "right-pane"] : ["content"]);
  return (
    <ResizablePanelGroup
      orientation="horizontal"
      defaultLayout={layout.defaultLayout}
      onLayoutChanged={layout.onLayoutChanged}
    >
      <ResizablePanel id="content" minSize={360} className="flex min-w-0 flex-col">
        <Header />
        {children}
      </ResizablePanel>
      {paneOpen ? (
        <>
          <ResizableHandle className="bg-sidebar-border" />
          <ResizablePanel
            id="right-pane"
            defaultSize={RIGHT_PANE_DEFAULT_WIDTH}
            minSize={260}
            maxSize="60%"
            groupResizeBehavior="preserve-pixel-size"
            className="flex min-w-0 overflow-hidden"
          >
            <RightPaneSlot />
          </ResizablePanel>
        </>
      ) : null}
    </ResizablePanelGroup>
  );
}

function MainErrorComponent({
  error,
  reset,
}: {
  error: Error;
  reset: () => void;
}) {
  return (
    <MainShell>
      <FailureScreen
        headline="Something broke on this screen."
        detail={error.message || "No message was attached to the failure."}
        // Router-level retry: re-renders the route without discarding the app.
        // A full reload would throw away the sidebar's loaded state to fix a
        // problem that may only be in one pane.
        onRetry={reset}
      />
    </MainShell>
  );
}

function MainNotFound() {
  return (
    <MainShell>
      <FailureScreen
        headline="There is no page at this address."
        detail="The link that brought you here points somewhere the app does not have."
      />
    </MainShell>
  );
}

function MainLayout() {
  const { isAuthenticated, isLoading } = useAuth();
  const router = useRouter();

  /*
    Two ways out of this layout, and they used to disagree.

    `beforeLoad` sends an unauthenticated visitor to `/?auth=login` — the
    welcome screen WITH the login prompt open. This effect, which catches the
    other case (a session that dies while you are sitting on a page), sent them
    to `/` with no search param at all. So expiring mid-session dropped you on
    a marketing screen with no indication that you had been signed out or what
    to do about it, while arriving unauthenticated got a prompt.

    Same destination, same reason, two different arrivals. The search param IS
    the "why you are here", and the path that most needs it was the one
    dropping it.
  */
  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      router.replace("/?auth=login");
    }
  }, [isAuthenticated, isLoading, router]);

  if (isLoading) {
    return (
      <div className="flex h-screen w-screen bg-background" aria-label="Loading workspace">
        <div className="hidden w-60 shrink-0 flex-col gap-3 border-r border-sidebar-border/60 bg-sidebar p-3 sm:flex">
          <Skeleton className="h-8 w-full rounded-lg" />
          <div className="space-y-1.5 pt-2">
            <Skeleton className="h-7 w-full rounded-md" />
            <Skeleton className="h-7 w-5/6 rounded-md" />
            <Skeleton className="h-7 w-4/5 rounded-md" />
          </div>
          <div className="space-y-1.5 pt-4">
            <Skeleton className="h-3 w-16" />
            <Skeleton className="h-7 w-full rounded-md" />
            <Skeleton className="h-7 w-full rounded-md" />
            <Skeleton className="h-7 w-3/4 rounded-md" />
          </div>
        </div>
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex h-11 items-center justify-between border-b border-border/60 px-4">
            <Skeleton className="h-4 w-36" />
            <Skeleton className="h-6 w-20 rounded-md" />
          </div>
          <div className="flex-1 space-y-4 p-6">
            <Skeleton className="h-7 w-48" />
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <Skeleton className="h-28 rounded-xl" />
              <Skeleton className="h-28 rounded-xl" />
              <Skeleton className="h-28 rounded-xl" />
            </div>
            <Skeleton className="h-64 w-full rounded-xl" />
          </div>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return null;
  }

  return (
    <MainShell>
      <Outlet />
    </MainShell>
  );
}
