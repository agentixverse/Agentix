import { createFileRoute, Outlet } from "@tanstack/react-router";

export const Route = createFileRoute("/_main/observatory/threads")({
  component: ThreadsLayout,
});

/**
 * The Threads store's frame (docs/reference/app/screens.mdx, "Threads"): the catalog, or one thread's page, full
 * width. An installed data thread is opened from its sector in the sidebar, not from here.
 */
function ThreadsLayout() {
  return (
    <div className="h-[calc(100svh-2.75rem)] min-h-0 w-full overflow-y-auto slick-scrollbar" data-testid="threads-layout">
      <Outlet />
    </div>
  );
}
