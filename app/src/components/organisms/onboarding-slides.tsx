import { useRouter } from "@/hooks/navigation";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { useDebounceValue } from "usehooks-ts";

import { useCreateSector } from "@/api/hooks/use-sectors";
import { Input } from "@/components/atoms/input";
import { Label } from "@/components/atoms/label";
import { CTACards } from "@/components/molecules/cta-cards";
import { ProcessAnimation } from "@/components/molecules/process-animation";
import { SlideHeader } from "@/components/molecules/slide-header";
import { SlideNavigation } from "@/components/molecules/slide-navigation";
import { TradespaceDiagram } from "@/components/molecules/tradespace-diagram";
import { useOnboardingStore } from "@/stores/onboarding-store";

/**
 * ── SLIDES ARE ADDRESSED BY KEY, NOT BY NUMBER (R26) ──────────────────────
 * Four behaviours were keyed off literal indices: `currentSlide === 6` gated
 * the sector-name validation, `setCurrentSlide(6)` was the CTA jump, and
 * `currentSlide === 7` chose the button label. All four were correct today and
 * all four are the same accident waiting — R10 already removed a slide from
 * this flow, and had these numbers existed then, the validation gate would
 * have silently moved onto a different screen and let an empty sector name
 * through.
 *
 * Identity by lookup instead of identity by position.
 */
interface Slide {
  key: SlideKey;
  title?: React.ReactNode;
  subtitle?: React.ReactNode;
  content: React.ReactNode;
  showProgress?: boolean;
  hideNavigation?: boolean;
}

type SlideKey =
  | "process"
  | "tradespace"
  | "sectors"
  | "orbs"
  | "threads"
  | "cta"
  | "sector-name"
  | "review"
  | "profile";

/**
 * Slide 6: Sector name.
 *
 * (Renamed from `SectorPolicySlide` — E16. The policy collection it was named
 * for was removed in R10; the name was the last policy-era word in app/.)
 *
 * ── WHAT WAS REMOVED AND WHY ──────────────────────────────────────────────
 * This slide also demanded 50–2000 characters of "Sector Policy" — the ideals
 * and goals for the agents in the sector. Every character of it was deleted on
 * arrival: `sectorController.createSector` hardcodes `policy_prompt: ""` and
 * discards the body's value, and policies themselves were replaced by
 * strategies. First-run was making people write an essay to satisfy a validator
 * for a concept that no longer exists — a fake obligation, and the most
 * expensive kind, because it was the first thing anyone did here.
 *
 * The COPY is parked, not deleted — see `PARKED_POLICY_COPY` in
 * `constants/parked-onboarding-copy.ts`. First-run prose capture is coming back
 * in a later round, where what the user writes seeds a real strategy draft file
 * instead of a discarded column. The words were the good part; the destination
 * was the problem.
 */
function SectorNameSlide({
  onValidationChange,
}: {
  onValidationChange: (isValid: boolean) => void;
}) {
  const setSectorName = useOnboardingStore((state) => state.setSectorName);
  const storedSectorName = useOnboardingStore((state) => state.sectorName);

  const [localSectorName, setLocalSectorName] = useState(storedSectorName);
  const [debouncedSectorName] = useDebounceValue(localSectorName, 300);

  // Save to store when debounced values change
  useEffect(() => {
    setSectorName(debouncedSectorName);
  }, [debouncedSectorName, setSectorName]);

  const isSectorNameValid =
    typeof localSectorName === "string" && localSectorName.trim().length >= 3;
  const isValid = isSectorNameValid;

  useEffect(() => {
    onValidationChange(isValid);
  }, [isValid, onValidationChange]);

  return (
    <div className="w-full max-w-2xl mx-auto space-y-8 px-4">
      {/* Sector Name */}
      <div className="space-y-3">
        <Label htmlFor="sector-name" className="text-base md:text-lg font-medium">
          Sector Name <span className="text-destructive">*</span>
        </Label>
        <Input
          id="sector-name"
          type="text"
          placeholder='e.g., "Main Portfolio" or "Experimental Fund"'
          value={localSectorName || ""}
          onChange={(e) => setLocalSectorName(e.target.value)}
          className="h-11 text-base"
          aria-invalid={
            typeof localSectorName === "string" &&
            localSectorName.length > 0 &&
            !isSectorNameValid
          }
        />
        {typeof localSectorName === "string" &&
          localSectorName.length > 0 &&
          !isSectorNameValid && (
            <p className="text-sm text-destructive">
              Sector name must be at least 3 characters
            </p>
          )}
      </div>

      {/*
        Says what happens next instead of asking for an essay. Naming the
        strategy studio here keeps the promise the policy box used to make —
        "you get to tell the agent how to behave" — and points it at the place
        where saying so actually does something.
      */}
      <p className="text-muted-foreground text-sm">
        You can write how this sector should trade once you are inside, in the
        strategy studio — where the words become something the agent reads.
      </p>
    </div>
  );
}

/**
 * ── THIS SLIDE CONGRATULATED PEOPLE ON WORK THAT HAD NOT HAPPENED ─────────
 *
 * It read "Congratulations You've Built Your First Tradespace!" over three
 * green ticks, with confetti — and at this point in the flow **nothing exists
 * yet.** The only API call in onboarding is `createSector`, and it fires inside
 * `handleRegistrationSuccess`, on the NEXT slide, after the account is made.
 * Close the tab here and there is no sector, no environment, nothing.
 *
 * A green tick is a claim that something is done. Three of them plus confetti
 * is the strongest "it worked" this codebase can produce, and it was firing
 * before the work — in the first five minutes of the product, to someone with
 * no way to check.
 *
 * Now it says what is actually true here: a summary of the choices, and that
 * one step remains. Ticks became bullets, because a bullet lists and a tick
 * asserts. The confetti went with them — a celebration belongs after the thing
 * exists, and the success toast on the dashboard already marks that moment.
 */
function SuccessSlide() {
  const { sectorName } = useOnboardingStore();

  return (
    <div className="flex flex-col items-center gap-8">
      <p className="text-3xl md:text-4xl max-w-[35rem] font-semibold text-center">
        One step left.
      </p>

      <div className="max-w-md mx-auto space-y-4">
        <p className="text-muted-foreground text-center text-sm">
          Here is what will be created when you make your profile:
        </p>
        <div className="space-y-2 text-left bg-card border rounded-lg p-6">
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">·</span>
            <span>
              A sector called{" "}
              <span className="font-semibold">
                {sectorName || "your trading sector"}
              </span>
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-muted-foreground">·</span>
            <span>Paper trading — simulated money, real market data</span>
          </div>
        </div>
        <p className="text-muted-foreground text-center text-sm">
          You add orbs and write strategies from the dashboard afterwards.
        </p>
      </div>
    </div>
  );
}

/*
  `ProfileCreationSlide` lived here — a second registration form, hand-rolled,
  with regex validation and server errors left to a toast. Deleted in R28: the
  one in `auth-forms` already had zod validation and rendered the host's own
  words inline (R17), and it had no consumers, so the fix had been sitting on a
  form nobody could reach while this one kept the defect.

  Two forms for one job is how that divergence happened. There is one now.
*/

const buildSlides = (handlers: {
  onGoBack: () => void;
  onCreateSector: () => void;
  onSectorValidationChange: (isValid: boolean) => void;
  onSignIn: () => void;
}): Slide[] => [
  {
    key: "process",
    title: (
      <p className="text-3xl md:text-4xl">
        Trading Failures Are Fundamentally{" "}
        <span className="font-semibold">Process Problems</span>
      </p>
    ),
    content: <ProcessAnimation />,
    showProgress: true,
  },
  {
    key: "tradespace",
    title: (
      <p className="text-3xl md:text-4xl">
        Winning Trades <span className="italic font-medium">need</span> Strategies within
        Structured Tradespace.{" "}
        <span className="font-semibold">Agentix Makes it Possible</span>
      </p>
    ),
    content: <TradespaceDiagram />,
    showProgress: true,
  },
  {
    key: "sectors",
    title: (
      <p className="text-3xl md:text-4xl">
        <span className="italic font-semibold">Sectors</span> are mission control centers
        with prime directives.
      </p>
    ),
    /*
      Was: "Each sector has a Policy that guides all agents operating within
      it." Policies are gone — replaced by strategies — so teaching the concept
      here would have new users learning a word the product no longer uses. The
      mandate METAPHOR was the good part and it survives, now pointing at the
      thing that actually carries the mandate.
    */
    content: (
      <div className="mt-12 max-w-2xl mx-auto text-left">
        <p className="text-lg leading-relaxed">
          Each sector runs its own strategy — think of it like a trading desk
          with a specific mandate: conservative growth, aggressive alpha, and so
          on. You write that strategy in your own words once you are inside.
        </p>
      </div>
    ),
    showProgress: true,
  },
  {
    key: "orbs",
    title: (
      <p className="text-3xl md:text-4xl">
        <span className="italic font-semibold">Orbs</span> are agentic separate trading
        accounts or portfolios.
      </p>
    ),
    content: (
      <div className="mt-12 max-w-2xl mx-auto text-left">
        <p className="text-lg leading-relaxed">
          {/*
            Two claims corrected. Orbs do not "run strategies" — strategies
            deploy to a SECTOR, and an orb is the wallet and venue a trade
            routes through; this is the same orb→strategy relation the orb
            detail page had a picker for until R12. And "24/7" describes a
            continuous agent: the cycler wakes each deployed strategy on its
            own cadence, 15 minutes by default, and nothing runs in between.
          */}
          Each orb holds assets and has its own wallet and venue, so a safe DeFi orb and
          a risky one never share funds. Strategies belong to the sector; the agent wakes
          on a schedule — every 15 minutes by default — and trades through whichever orb
          fits.
        </p>
      </div>
    ),
    showProgress: true,
  },
  {
    key: "threads",
    title: (
      <p className="text-3xl md:text-4xl">
        <span className="italic font-semibold">Threads</span> are connectors to where your
        trades happen
      </p>
    ),
    content: (
      <div className="mt-12 max-w-2xl mx-auto text-left">
        <p className="text-lg leading-relaxed">
          Threads are plugins that orbs use for trading. Install Network threads for
          live/paper modes, DEX threads for exchanges, Bridge threads for cross-chain, plus
          countless others from the Thread Store or build your own.
        </p>
      </div>
    ),
    showProgress: true,
  },
  {
    key: "cta",
    content: (
      <CTACards onGoBack={handlers.onGoBack} onCreateSector={handlers.onCreateSector} />
    ),
    showProgress: false,
    hideNavigation: true,
  },
  {
    key: "sector-name",
    title: (
      <p className="text-3xl md:text-4xl">
        Create Your <span className="italic font-semibold">Trading Sector</span>
      </p>
    ),
    content: <SectorNameSlide onValidationChange={handlers.onSectorValidationChange} />,
    showProgress: true,
  },
  {
    key: "review",
    content: <SuccessSlide />,
    showProgress: false,
  },
  // 9.1b P2: the profile slide is cut (no accounts, decision 37).
];

/**
 * `onComplete` is gone.
 *
 * It was called by `handleNext` only on the LAST slide — and the last slide
 * sets `hideNavigation`, so the navigation that would call it never renders.
 * Unreachable at this end, and a no-op at the other: the route passed
 * `() => {}`. Both sides of a prop agreeing it does nothing is not a contract.
 *
 * The real completion path is `handleRegistrationSuccess`, which creates the
 * sector and routes to the dashboard itself.
 */
interface OnboardingSlidesProps {
  onBack: () => void;
}

export function OnboardingSlides({ onBack }: OnboardingSlidesProps) {
  const router = useRouter();
  const {
    currentSlide: storedSlide,
    setCurrentSlide: setStoredSlide,
    resetOnboarding,
    armCelebration,
  } = useOnboardingStore();

  const [currentSlide, setCurrentSlide] = useState(storedSlide);
  const [isSectorValid, setIsSectorValid] = useState(false);

  // API mutation hooks
  const createSectorMutation = useCreateSector();

  // Save current slide to store whenever it changes
  useEffect(() => {
    setStoredSlide(currentSlide);
  }, [currentSlide, setStoredSlide]);

  const indexOfKey = (key: SlideKey) => slides.findIndex((s) => s.key === key);

  const handleNext = () => {
    // Gate the sector form by WHICH SLIDE IT IS, not by where it sits.
    if (slide.key === "sector-name" && !isSectorValid) return;

    if (currentSlide < slides.length - 1) setCurrentSlide((prev) => prev + 1);
  };

  const handleBackClick = () => {
    if (currentSlide > 0) {
      setCurrentSlide((prev) => prev - 1);
      return;
    }
    /*
      Back on the FIRST slide used to call `setCurrentSlide(0)` — a no-op
      dressed as navigation. The route was already computing an escape
      (`handleBackToWelcome`) and passing it as `onBack`, and this component
      destructured only `onComplete` and dropped it on the floor. So the exit
      existed, was wired at the caller, and did nothing.
    */
    onBack();
  };

  const handleRestartSlides = () => {
    setCurrentSlide(0);
  };

  const handleCreateSector = () => {
    setCurrentSlide(indexOfKey("sector-name"));
  };

  const handleRegistrationSuccess = async () => {
    const { sectorName } = useOnboardingStore.getState();

    try {
      /*
        Orbs are created later from the dashboard — onboarding stays
        sector-only, and a sector is now just a name and a kind.

        The policy prose this flow used to collect is gone end to end: the
        slide (R10), the store field (R10), and the API field itself (A,
        `1a5df31`). Nothing here writes into a hole any more.
      */
      await createSectorMutation.mutateAsync({
        name: sectorName,
        type: "simulated",
      });

      /*
        Order matters here. `resetOnboarding` wipes the store, so the
        celebration is armed AFTER it — and only after `createSector` above has
        actually resolved. That is the whole point: the confetti now fires
        strictly downstream of the thing it celebrates, where it used to fire a
        slide upstream of it.
      */
      resetOnboarding();
      armCelebration();
      router.push("/dashboard");
      toast.success("Welcome to Agentix! Your tradespace is ready.");
    } catch (error) {
      /*
        ── THE ACCOUNT ALREADY EXISTS BY THE TIME WE GET HERE ───────────────
        This ran `toast.error("Failed to create tradespace. Please try
        again.")` — and there is nothing to try again WITH. Registration has
        already succeeded, so the only button on screen would attempt to
        register the same email a second time and be refused. The user is
        signed in, sectorless, and being told to repeat the one step that
        cannot be repeated.

        So: say which part failed, say the part that worked, and move them
        somewhere they can actually finish. Sector creation exists in-app since
        R9 — the dashboard offers it — which makes the dashboard a real
        recovery and not just a change of scenery.
      */
      console.error("Failed to create sector after registration:", error);
      toast.error(
        "Your account was created, but the sector was not. You can create one from the dashboard."
      );
      resetOnboarding();
      router.push("/dashboard");
    }
  };

  const slides = buildSlides({
    onGoBack: handleRestartSlides,
    onCreateSector: handleCreateSector,
    onSectorValidationChange: setIsSectorValid,
      // Straight to the sign-in form (none exists; the welcome is the entry).
    onSignIn: () => router.push("/"),
  });

  // Reset to beginning if user previously completed onboarding
  useEffect(() => {
    if (storedSlide >= slides.length - 1) {
      setStoredSlide(0);
      setCurrentSlide(0);
    }
  }, []); // Only on mount

  const slide = slides[currentSlide];

  // Derived, not declared. A `TOTAL_PROGRESS_SLIDES = 7` constant sat beside
  // this and had to be kept in step by hand — the progress bar would have
  // quietly claimed the wrong denominator the first time a slide moved.
  const progressSlideCount = slides.filter((s) => s.showProgress).length;

  // Calculate progress slide index (only count slides with showProgress: true)
  const progressSlideIndex =
    slides.slice(0, currentSlide + 1).filter((s) => s.showProgress).length - 1;

  return (
    <div className="h-full flex flex-col">
      {/* Header section - fixed at top */}
      {slide.showProgress !== false && slide.title && (
        <div className="flex-shrink-0 px-4 pt-6">
          <div className="w-full max-w-5xl mx-auto">
            <SlideHeader
              title={slide.title}
              subtitle={slide.subtitle}
              currentSlide={progressSlideIndex}
              totalSlides={progressSlideCount}
            />
          </div>
        </div>
      )}

      {/* Content area */}
      <div className={`flex-1 px-4 min-h-0 ${currentSlide === 6 ? 'overflow-y-auto' : 'overflow-hidden'}`}>
        <div className={`w-full max-w-5xl mx-auto ${currentSlide === 0 || currentSlide === 1 ? 'h-full' : 'py-8'}`}>
          {slide.content}
        </div>
      </div>

      {/* Sticky navigation at bottom */}
      {!slide.hideNavigation && (
        <div className="sticky bottom-0 border-t bg-background px-4 py-4">
          <div className="w-full max-w-5xl mx-auto">
            <SlideNavigation
              onBack={handleBackClick}
              onNext={handleNext}
              backLabel="Back"
              /*
                "Finish" used to appear on the review slide — one screen BEFORE
                a required account form. It promised the end and delivered
                another obligation, which is the same shape as the celebration
                that used to sit on that slide.
              */
              nextLabel="Continue"
              disabled={slide.key === "sector-name" && !isSectorValid}
            />
          </div>
        </div>
      )}
    </div>
  );
}
