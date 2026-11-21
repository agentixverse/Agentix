import { create } from "zustand";
import { devtools, persist, createJSONStorage } from "zustand/middleware";
import { immer } from "zustand/middleware/immer";

/**
 * ── WHAT LEFT THIS STORE (R27, rotation #16) ──────────────────────────────
 * `username`, `email`, `password`, `isCompleted`, `setProfileData` and
 * `completeOnboarding` are gone. Not one of them had a caller: nothing ever
 * wrote a profile into this store and nothing ever read one back.
 *
 * The `password` field is the reason this is a deletion and not a tidy-up. It
 * sat on a localStorage-persisted store, and the persist config carefully
 * excluded it with the comment "Exclude password from persistence for
 * security" — a correct guard, on a field nothing filled, three lines away
 * from `username` and `email` which WERE persisted and also never filled.
 *
 * That arrangement is a trap with a note on it. The next person to wire a
 * profile form has a `password` slot sitting ready in a persisted store, and
 * the only thing between them and a plaintext credential in localStorage is
 * remembering to re-read a `partialize` list further down the file.
 *
 * Same rule the orb card learned: no slot, no temptation. Registration already
 * posts straight from local component state to `/auth/register` and keeps the
 * credential out of any store at all, which is the design that should be hard
 * to accidentally leave.
 */
interface OnboardingState {
  currentSlide: number;
  sectorName: string;
  /**
   * A tradespace was JUST created and its owner has not seen it yet.
   *
   * Set after `createSector` resolves, consumed once by the dashboard. This is
   * how the celebration knows it is celebrating something real — see
   * `confetti-celebration`, which used to fire a slide EARLIER than the only
   * creating call in the flow.
   *
   * Deliberately not a "has this user ever been greeted" flag: that reads as
   * false for every existing install and would have congratulated the operator
   * on a tradespace he has had for days.
   */
  pendingCelebration: boolean;
}

interface OnboardingActions {
  setCurrentSlide: (slide: number) => void;
  resetOnboarding: () => void;
  setSectorName: (name: string) => void;
  /** Called once, after the sector actually exists. */
  armCelebration: () => void;
  /** Reads and clears in one step, so it cannot fire twice. */
  takeCelebration: () => boolean;
}

type OnboardingStore = OnboardingState & OnboardingActions;

const initialState: OnboardingState = {
  currentSlide: 0,
  sectorName: "",
  pendingCelebration: false,
};

export const useOnboardingStore = create<OnboardingStore>()(
  devtools(
    persist(
      immer((set) => ({
        ...initialState,

        // Navigation
        setCurrentSlide: (slide: number) => {
          set((state) => {
            state.currentSlide = slide;
          });
        },

        resetOnboarding: () => {
          set((state) => {
            Object.assign(state, initialState);
          });
        },

        setSectorName: (name: string) => {
          set((state) => {
            state.sectorName = name;
          });
        },

        armCelebration: () => {
          set((state) => {
            state.pendingCelebration = true;
          });
        },

        /*
          Read-and-clear together. Two separate calls would leave a window in
          which a re-render sees the flag still set and greets twice — and a
          celebration that repeats stops meaning "this just happened".
        */
        takeCelebration: () => {
          let pending = false;
          set((state) => {
            pending = state.pendingCelebration;
            state.pendingCelebration = false;
          });
          return pending;
        },
      })),
      {
        name: "agentix-onboarding",
        storage: createJSONStorage(() => localStorage),
        /*
          Everything here is durable now, and that is only safe because there
          is nothing sensitive left to exclude. The previous version listed
          fields to KEEP and relied on omission to protect a credential; a list
          whose safety depends on what is missing from it is the wrong shape
          for that job.

          `pendingCelebration` persists on purpose: registration navigates, and
          a flag that did not survive the hop would be armed on one page and
          gone by the next.
        */
        partialize: (state) => ({
          currentSlide: state.currentSlide,
          sectorName: state.sectorName,
          pendingCelebration: state.pendingCelebration,
        }),
      }
    ),
    { name: "OnboardingStore" }
  )
);
