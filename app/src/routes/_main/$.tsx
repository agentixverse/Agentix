import { createFileRoute } from "@tanstack/react-router";

import { FailureScreen } from "@/components/molecules/failure-screen";

/**
 * Unmatched paths, caught INSIDE the app shell.
 *
 * Without this, a URL with no route falls all the way through to the root's
 * `notFoundComponent` — outside the layout — and a signed-in user who mistypes
 * an address, or follows a stale link, loses the entire application to a bare
 * "not found" page. That is the same over-wide failure the operator caught in
 * the error boundary: the app is fine, one address is not, and only the
 * address should look broken.
 *
 * Found by checking the sibling case after fixing the first one. `/observatory`
 * — a real-looking path with no route, which the old breadcrumb linked to —
 * still ejected the user, because a path that matches nothing cannot be
 * "inside" a layout by matching alone. It has to be claimed, which is what this
 * splat does.
 *
 * The layout's `beforeLoad` still runs, so an unauthenticated visitor to a bad
 * URL goes to the login prompt rather than being shown the shell. That is the
 * right order: authentication is a question about the visitor, the missing page
 * is a question about the address.
 */
export const Route = createFileRoute("/_main/$")({
  component: NotFoundInShell,
});

function NotFoundInShell() {
  return (
    <FailureScreen
      headline="There is no page at this address."
      detail="The link that brought you here points somewhere the app does not have."
    />
  );
}
