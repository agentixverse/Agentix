import { createFileRoute, Outlet, redirect } from "@tanstack/react-router";
import { useEffect } from "react";

import { useAuth } from "@/api/hooks/use-auth";
import { Logo } from "@/components/atoms/logo";
import { useRouter } from "@/hooks/navigation";
import { getAuthToken } from "@/utils/auth-token";

export const Route = createFileRoute("/_auth")({
  // Port of middleware.ts: an authenticated user hitting the auth pages
  // ("/", "/?auth=login", "/login", "/onboarding") is sent to the dashboard.
  beforeLoad: () => {
    if (getAuthToken()) {
      throw redirect({ to: "/dashboard" });
    }
  },
  component: AuthLayout,
});

function AuthLayout() {
  /*
    ── ONE COPY OF "SIGNED IN? LEAVE." INSTEAD OF THREE ──────────────────────
    `beforeLoad` above catches someone ARRIVING with a token. It cannot catch
    someone who becomes authenticated while already sitting here — which is the
    ordinary case, since signing in happens on these very pages. That needed an
    effect, and each of the three child routes had grown its own identical one.

    Three copies of a rule is three chances for one to drift, and they had
    already drifted from `beforeLoad` in a way that matters: those effects used
    `push`, so signing in left the auth page in history and Back walked the
    user straight back into it, where the effect pushed them forward again.
    `replace` is what a redirect means.

    Hoisted here, where the layout that wraps all three already lives.
  */
  const { isAuthenticated, isLoading } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!isLoading && isAuthenticated) router.replace("/dashboard");
  }, [isAuthenticated, isLoading, router]);

  return (
    <div
      className="h-screen w-screen flex flex-col bg-background"
      data-slot="auth-layout"
    >
      {/* Logo Header */}
      <div className="w-full px-4 pt-6 pb-2">
        <div className="flex items-center justify-center gap-3">
          <Logo className="h-8 w-8" />
          <span className="text-2xl font-bold">Agentix</span>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-visible">
        <Outlet />
      </div>
    </div>
  );
}
