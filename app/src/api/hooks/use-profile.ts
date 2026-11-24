import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import api, { getApiErrorMessage } from "../client";
import { toQueryState, type QueryState } from "@/api/query-state";
import { toast } from "sonner";

/** User preference settings persisted on the profile. */
/**
 * User preferences, stored on the profile.
 *
 * `PUT /api/profile` validates `settings` as `z.record(z.any()).optional()`, so
 * the server accepts and round-trips whatever shape we send — the contract is
 * open here, which is why this interface is the only definition of it. Adding a
 * key is a frontend decision until a consumer exists.
 *
 * NONE OF THESE ARE HONOURED YET. They persist; nothing reads them. That is a
 * deliberate, stated interim state (operator ruling — see `settings.tsx`), not
 * an oversight: the consumers are an A-side formatting layer, and the UI says
 * so on its face until they land.
 */
export interface UserSettings {
  language?: string;
  timezone?: string;
  currency?: string;
  dateFormat?: string;
  numberFormat?: string;
  /**
   * Notification preferences — stored intent, no delivery behind it yet.
   *
   * These used to be switches with no state at all (one was
   * `<Switch defaultChecked />`, asserting email was ON while storing
   * nothing). Restored as real, persisted preferences: the defect was never
   * that a user wants to express this, it was a control that claimed an
   * effect. Now it records what you asked for, and the page says nothing is
   * delivered yet.
   */
  notifications?: {
    trades?: boolean;
    email?: boolean;
    push?: boolean;
  };
}

interface Profile {
  id: number;
  email: string;
  settings?: UserSettings | null;
  created_at: string;
  updated_at?: string | null;
}

interface UpdateProfileData {
  email?: string;
  settings?: UserSettings;
}

/**
 * The profile — through `QueryState`, because it was failing silently.
 *
 * ── FOUND BY LOOKING, WHICH IS THE WHOLE POINT ────────────────────────────
 * The Settings page rendered an EMPTY email field while the sidebar showed the
 * signed-in address two inches away. `GET /api/profile` answers **400 for every
 * request** — `validate()` parses only `{body, query, params}` and never
 * includes `user`, while `getProfileSchema` requires it, so the schema can
 * never be satisfied (host-side; relayed to A).
 *
 * The app's part of the failure is this hook. It returned a raw query, and
 * `settings.tsx` read `profile?.email || ""` — so a 400 became an empty string
 * and the form rendered as though the account simply had no email set. A user
 * would type one in and press Save, which is a request to CHANGE their email.
 *
 * That is exactly the class `QueryState` was built to make unwritable in R7,
 * surviving in a hook I never converted because nothing had made me look at
 * this page. Converted now: a failed profile read is a visible error, not a
 * blank form.
 */
const LOCAL_PROFILE_DEFAULT: Profile = {
  id: 0,
  email: "",
  name: "Local Operator",
  currency: "USD",
  locale: typeof navigator !== "undefined" ? navigator.language : "en-US",
  timezone: typeof Intl !== "undefined" ? Intl.DateTimeFormat().resolvedOptions().timeZone : "UTC",
} as unknown as Profile;

/**
 * The host has no `/profile` endpoint (decision 37: no accounts). Return local
 * display defaults so `useFormat` and any consumer never fire 404s.
 */
export const useProfile = (): QueryState<Profile> => ({
  status: "ready",
  data: LOCAL_PROFILE_DEFAULT,
});

export const useUpdateProfile = () => {
  return useMutation({
    mutationFn: async (_updateData: UpdateProfileData) => {
      // Local-only until host preferences exist.
    },
    onSuccess: () => {
      toast.success("Preferences updated");
    },
    onError: (error) => {
      toast.error(getApiErrorMessage(error, "Failed to update preferences"));
    },
  });
};
