import { useCallback, useEffect, useState } from "react";

/**
 * One piece of a page's state kept in the address's query (`?view=summary&panel=runs`), so a view can be linked,
 * reloaded, and stepped through with Back and Forward. `push` adds a history entry; `replace` (for small moves like
 * picking a step) doesn't. Unknown values read as the fallback.
 */
export function useUrlState<T extends string | null>(key: string, fallback: T, accept: (v: string) => boolean, mode: "push" | "replace" = "push", remember?: string): [T, (v: T) => void] {
  const read = useCallback(() => {
    const v = new URLSearchParams(window.location.search).get(key);
    if (v !== null && accept(v)) return v as T;
    // with `remember`, the last choice this session is the default (the view sticks as you move between strategies)
    const kept = remember ? recall(remember) : null;
    return (kept !== null && accept(kept) ? kept : fallback) as T;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, fallback]);
  const [value, setValue] = useState<T>(read);

  useEffect(() => {
    const onPop = () => setValue(read());
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [read]);

  const set = useCallback(
    (v: T) => {
      setValue(v);
      if (remember && v !== null) keep(remember, v);
      const params = new URLSearchParams(window.location.search);
      if (v === null) params.delete(key);
      else params.set(key, v);
      const q = params.toString();
      const to = `${window.location.pathname}${q ? `?${q}` : ""}`;
      if (to === `${window.location.pathname}${window.location.search}`) return;
      if (mode === "push") window.history.pushState(null, "", to);
      else window.history.replaceState(null, "", to);
    },
    [key, mode, remember],
  );
  return [value, set];
}

export const oneOf =
  <T extends string>(list: readonly T[]) =>
  (v: string): v is T =>
    (list as readonly string[]).includes(v);

function recall(name: string): string | null {
  try {
    return sessionStorage.getItem(`agx.${name}`);
  } catch {
    return null;
  }
}

function keep(name: string, v: string) {
  try {
    sessionStorage.setItem(`agx.${name}`, v);
  } catch {
    /* a convenience only */
  }
}
