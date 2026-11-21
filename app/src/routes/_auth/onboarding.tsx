import { createFileRoute } from "@tanstack/react-router";

import { OnboardingSlides } from "@/components/organisms/onboarding-slides";
import { useRouter } from "@/hooks/navigation";

export const Route = createFileRoute("/_auth/onboarding")({
  component: OnboardingPage,
});

/**
 * R27 hoisted "signed in? leave." to the `_auth` layout and said three copies
 * had become one. Three had; there were four. This one was still here, and I
 * only found it by auditing the auth plumbing a round later.
 *
 * The sweep missed it because I fixed the two files I had already opened for
 * another reason and treated the set as closed — which is the same mistake as
 * grepping the paragraph instead of the claim. The loading spinner went with
 * it, for the same reason: the layout renders one.
 */
function OnboardingPage() {
  const router = useRouter();

  return <OnboardingSlides onBack={() => router.push("/")} />;
}
