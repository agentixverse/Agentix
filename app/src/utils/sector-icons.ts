/**
 * Deterministic sector icons, via boring-avatars.
 *
 * ── WHAT WAS DELETED HERE (R24) ───────────────────────────────────────────
 * Two exported symbols, both unreachable and both making a claim:
 *
 *   SECTOR_TYPE_COLORS  — palettes keyed `live_trading | paper_trading |
 *                         experimental`. Nothing read it, and the third key
 *                         named a sector kind that has never existed. Swept
 *                         under the operator's "experimental is not a
 *                         category" ruling.
 *
 *   generateSectorCode  — "First 3 letters of name + 3 random numbers",
 *                         documented as a "local-only ID". An identifier built
 *                         from `Math.random()` is a different value every time
 *                         it is called, so anything that displayed it would
 *                         have shown a new id per render while looking exactly
 *                         like a stable one. Nothing called it; it is deleted
 *                         rather than fixed, because the sector already has an
 *                         id the server assigned.
 *
 * `check:dead` could not see either of these: it asks whether a FILE is
 * reachable, and this file is — through `getSectorAvatarProps`. Dead exports
 * inside live modules are a blind spot the tool has by construction, worth
 * remembering the next time a sweep comes back clean.
 *
 * The `sectorType` parameter went too. `getSectorAvatarProps` took it, named
 * it `_sectorType`, and never used it — the avatar is derived from the name
 * alone, deliberately, so the same sector looks the same everywhere. A
 * parameter that is ignored still tells callers the output depends on it.
 */

/** boring-avatars variants. */
export type AvatarVariant = "beam" | "marble" | "pixel" | "sunset" | "ring" | "bauhaus";

/**
 * Icon props for a sector, derived from its name so the same sector always
 * renders the same icon.
 */
export function getSectorAvatarProps(sectorName: string) {
  return {
    size: 32,
    name: sectorName,
    variant: "beam" as AvatarVariant,
  };
}
