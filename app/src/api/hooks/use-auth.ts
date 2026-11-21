import { useEffect } from "react";
import { useRouter } from "@/hooks/navigation";
import { getToken, clearToken } from "@/api/token";
import { useAuthStore } from "@/stores/auth-store";

/**
 * The session, without accounts (decision 37).
 *
 * The old hook built a session from an email/password login against an
 * `/auth/*` API the new host does not serve, with an axios-based error
 * classifier and zustand-held `user`/`token` (the token store's `setAuth`,
 * `clearAuth`). Login/register/profile go. This hook keeps its name and
 * answers the same question with the only state that exists: is there a
 * boot token held? `useAuthStore.clearAuth` keeps the store coherent; the
 * profile is never fetched.
 */
export const useAuth = () => {
  const router = useRouter();
  const { clearAuth } = useAuthStore();

  const isAuthenticated = getToken() !== null;

  const logout = () => {
    clearToken();
    clearAuth();
    router.push("/");
  };

  return {
    isAuthenticated,
    isLoading: false,
    logout,
  };
};
