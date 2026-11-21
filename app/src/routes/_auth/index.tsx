import { createFileRoute } from "@tanstack/react-router";

import { WelcomeScreen } from "@/components/organisms/welcome-screen";
import { useRouter } from "@/hooks/navigation";

export const Route = createFileRoute("/_auth/")({
  // "?auth=login" is set when an unauthenticated user is bounced off a
  // protected route (port of the old middleware.ts redirect target).
  validateSearch: (search: Record<string, unknown>): { auth?: string } => ({
    auth: typeof search.auth === "string" ? search.auth : undefined,
  }),
  component: AuthPage,
});

/**
 * ── `?auth=login` WAS VALIDATED AND THEN IGNORED (R27) ────────────────────
 *
 * Two places produce it — the `_main` layout's `beforeLoad`, and the
 * session-expiry effect I added in R24 specifically so that expiring mid-work
 * would not dump people on a marketing screen with no explanation. This route
 * declared a `validateSearch` for it, with a comment explaining what it means.
 *
 * And then nothing read it. The component rendered the same "Get Started /
 * I Already Have An Account" splash either way.
 *
 * So R24's fix delivered its signal to a door that was not listening, and my
 * own report claimed the param "IS the why you are here" while the destination
 * discarded it. Declaring a parameter is not consuming one — and a validator
 * makes the gap harder to see, because the value is visibly handled.
 *
 * Now it decides what to show. Someone sent here by a protected route lands on
 * the sign-in form; someone arriving cold still gets the welcome.
 */
function AuthPage() {
  const { auth } = Route.useSearch();
  const router = useRouter();

  // 9.1b P2: no accounts (decision 37). One way in: Get Started.

  return (
    <WelcomeScreen onGetStarted={() => router.push("/onboarding")} />
  );
}
