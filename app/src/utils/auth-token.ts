/**
 * The token the route guards read (9.1b wiring: the old store at
 * `auth-storage` never exists on the new host — the token comes from the
 * address the host printed, kept in `sessionStorage` by 9.1's boot). The
 * guards' logic is unchanged; only the source moved.
 */
import { getToken } from "@/api/token";

export function getAuthToken(): string | null {
  if (typeof window === "undefined") return null;
  return getToken();
}
