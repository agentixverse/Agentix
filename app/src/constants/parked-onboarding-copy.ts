/**
 * Onboarding copy that outlived its destination.
 *
 * ── WHY THIS FILE EXISTS ──────────────────────────────────────────────────
 * The first-run flow used to require 50–2000 characters of "Sector Policy":
 * the ideals and goals for the agents in that sector. The words were good. The
 * destination was not — `sectorController.createSector` hardcodes
 * `policy_prompt: ""` and discards whatever arrives, and policies were replaced
 * by strategies, so every user's first act in this product was writing an essay
 * into a hole.
 *
 * The collection is cut (R10, ruled). The copy is parked rather than deleted
 * because first-run prose capture is coming back in a later round, wired to
 * seed a real strategy draft file — at which point the writing here is the
 * starting point rather than something to reinvent from a git blame.
 *
 * ── HOW TO USE IT ─────────────────────────────────────────────────────────
 * Nothing imports this yet, and that is deliberate. It is a note to the round
 * that revives the flow, not live copy. When that round comes, the placeholder
 * below is the one that taught people what a strategy sounds like: concrete,
 * bounded, and written as instructions to somebody rather than as configuration.
 *
 * `check:dead` will report this file as unreachable, which is CORRECT and is
 * the reason it carries an entry in that tool's EXCLUDED list with this reason.
 * An unreferenced file with a stated purpose is inventory; one without is debt.
 */

export const PARKED_POLICY_COPY = {
  label: "Sector Policy",
  helper: "Define the ideals and goals for your trading agents in this sector",
  placeholder:
    "Example: Focus on conservative long-term growth with DeFi blue chips. " +
    "Prioritize capital preservation over aggressive gains. Never exceed 5% " +
    "position size. Take profits at 20% gains...",
  /** The old validation, recorded so the next round can decide it on purpose. */
  constraints: { minChars: 50, maxChars: 2000 },
  /**
   * The slide that explained the concept. Worth keeping verbatim: it is the
   * clearest sentence anywhere in the product about why the agent needs prose.
   */
  explainer:
    "Each sector has a Policy that guides all agents operating within it.",
} as const;
