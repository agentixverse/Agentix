import { useEffect } from "react";

import { useRouter } from "@/hooks/navigation";
import { useSectorStore } from "@/stores/sector-store";

/**
 * ── SWITCHING SECTORS SWITCHES THE WHOLE WORKSPACE ────────────────────────
 *
 * Every detail route is addressed by id, not by sector — `orbs/$orbId`,
 * `missions/$missionId`, `strategies/$strategyId`. So changing sectors used to
 * change the store and the sidebar and NOTHING ELSE, and the two most
 * authoritative answers to "which sector am I in" disagreed silently.
 *
 * Reproduced during rotation #13 using the switcher's own ⌘2:
 *
 *     store      -> 3                          (the user switched)
 *     sidebar    -> "[DEV FIXTURE] Analytics demo"
 *     url        -> /observatory/orbs/3        (orb 3 belongs to sector 2)
 *     page body  -> sector 2's orb, rendered normally, no sign of anything
 *
 * On a system where the point of one sector sitting beside another is that
 * one of them spends real money, that is not a cosmetic disagreement.
 *
 * ── WHY REDIRECT AND NOT A WARNING (operator ruling) ──────────────────────
 * I first built a notice that named the mismatch and offered both exits,
 * reasoning that the URL and the switch were two genuine intents and picking
 * between them would be guessing. The operator ruled otherwise, and the ruling
 * is a better model than mine: a sector is a WORKSPACE, and switching it is
 * not a filter — it is "I am working over there now". Under that model there
 * is no ambiguity to preserve. The app follows the switch everywhere, and a
 * page showing the sector you just left is simply stale.
 *
 * So: no notice, no URL-wins. The detail page navigates to its own list under
 * the sector that is now active.
 *
 * `replace`, not `push` — with `push`, Back would return to the foreign detail
 * page, which redirects again, and the user cannot escape their own history.
 */
export function useRedirectOnForeignSector(
  /** The sector the thing on this page belongs to. `undefined` while loading. */
  ownerSectorId: number | null | undefined,
  /** The list this page belongs to, under whatever sector is active. */
  listHref: string
) {
  const router = useRouter();
  const activeSectorId = useSectorStore((state) => state.activeSectorId);

  useEffect(() => {
    // Not loaded yet: an unresolved owner is not a foreign one. Acting here
    // would redirect off every detail page during its own first render.
    if (ownerSectorId == null) return;
    // No selection yet — the switcher is about to adopt one, and racing it
    // would bounce the user out of a page they legitimately opened.
    if (activeSectorId == null) return;
    if (ownerSectorId === activeSectorId) return;

    router.replace(listHref);
  }, [ownerSectorId, activeSectorId, listHref, router]);
}
