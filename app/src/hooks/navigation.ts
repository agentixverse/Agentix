/**
 * Drop-in replacements for the `next/navigation` hooks used across the app,
 * implemented on top of @tanstack/react-router. Import sites were switched from
 * "next/navigation" to "@/hooks/navigation" during the TanStack Start
 * port; call signatures are unchanged.
 */
import {
  useLocation,
  useParams as useRouterParams,
  useRouter as useTanStackRouter,
  useSearch,
} from "@tanstack/react-router";
import { useMemo } from "react";

/** `useRouter` from next/navigation: exposes push / replace / back / forward. */
export function useRouter() {
  const router = useTanStackRouter();
  return useMemo(
    () => ({
      push: (to: string) => {
        router.history.push(to);
      },
      replace: (to: string) => {
        router.history.replace(to);
      },
      back: () => router.history.back(),
      forward: () => router.history.forward(),
      refresh: () => window.location.reload(),
    }),
    [router],
  );
}

/** `usePathname` from next/navigation. */
export function usePathname(): string {
  return useLocation({ select: (location) => location.pathname });
}

/** `useParams` from next/navigation: returns the merged route params. */
export function useParams<T extends Record<string, string>>(): T {
  const params = useRouterParams({ strict: false });
  return params as T;
}

/** `useSearchParams` from next/navigation (read-only subset). */
export function useSearchParams(): URLSearchParams {
  const search = useSearch({ strict: false }) as Record<string, unknown>;
  return useMemo(() => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(search ?? {})) {
      if (value !== undefined && value !== null) params.set(key, String(value));
    }
    return params;
  }, [search]);
}
