/*
  `updateUser` was here and had no callers — a partial-merge writer into the
  session store that nothing merged into. Profile edits go through
  `useUpdateProfile`, which refetches; a second way to mutate the signed-in
  user, reachable and unused, is a way for the store and the server to drift
  without anyone deciding they should.
*/
import { create } from "zustand";
import { devtools, persist, createJSONStorage } from "zustand/middleware";
import { immer } from "zustand/middleware/immer";

interface User {
  id: number;
  email: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * ── `isAuthenticated` IS DERIVED, NOT STORED (R30) ────────────────────────
 *
 * It used to be a persisted field alongside `user` and `token` — a third copy
 * of a fact the first two already determine. Three copies of one truth, kept
 * in step by every writer remembering to update all three, and persisted
 * independently so they could be resurrected out of agreement.
 *
 * The app already asked the question two ways: the route guards read the TOKEN
 * (`getAuthToken`), components read the BOOLEAN. If those ever disagreed —
 * a partial write, an interrupted rehydrate, a hand-edited localStorage — the
 * guard would let you through and the UI would say you were signed out, or the
 * reverse. Nothing reconciled them, and the boolean was the one on screen.
 *
 * Same class as the sector-switcher's mirrored selection (R9) and the
 * `is_active` / `mission_state` split (R25): a derived value promoted to a
 * stored one is a value that can be wrong.
 *
 * There is one fact now — a session is real when it has a token and a user —
 * and `isAuthenticated` is a function of it. `useAuth` computes it; nothing
 * writes it; it cannot drift.
 */
interface AuthState {
  user: User | null;
  token: string | null;
  isLoading: boolean;
}

interface AuthActions {
  setAuth: (user: User, token: string) => void;
  clearAuth: () => void;
  setLoading: (loading: boolean) => void;
  setUser: (user: User | null) => void;
}

type AuthStore = AuthState & AuthActions;

export const useAuthStore = create<AuthStore>()(
  devtools(
    persist(
      immer((set) => ({
        user: null,
        token: null,
        isLoading: true,

        setAuth: (user, token) =>
          set((state) => {
            state.user = user;
            state.token = token;
            state.isLoading = false;
          }),

        clearAuth: () =>
          set((state) => {
            state.user = null;
            state.token = null;
            state.isLoading = false;
          }),

        setLoading: (loading) =>
          set((state) => {
            state.isLoading = loading;
          }),

        setUser: (user) =>
          set((state) => {
            state.user = user;
            state.isLoading = false;
          }),
      })),
      {
        name: "auth-storage",
        storage: createJSONStorage(() => localStorage),
        /*
          `isLoading` stays out because it is session UI state: a reload should
          re-verify, not resume mid-verification. `isAuthenticated` is out
          because it no longer exists — see the note on `AuthState`.

          A persisted state from before this change still carries the old key;
          zustand merges the persisted object over the initial state, so the
          stale `isAuthenticated` lands as an extra property nothing reads.
          Harmless, and deliberately not migrated away: a migration that
          rewrites the auth store is a migration that can sign someone out, and
          this one would be purely cosmetic.
        */
        partialize: (state) => ({
          user: state.user,
          token: state.token,
        }),
      }
    ),
    { name: "AuthStore" }
  )
);
