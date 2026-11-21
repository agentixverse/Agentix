/**
 * ── UNPARKED (R27). It now fires after the thing it celebrates. ───────────
 *
 * This used to run on the onboarding slide headed "Congratulations You've
 * Built Your First Tradespace!" — one screen BEFORE anything was built, since
 * the only creating call in that flow comes after the account form on the next
 * slide. Close the tab there and nothing had been made. R26 removed it from
 * that slide and parked the component with a `check:dead` exclusion, because
 * the component was never the problem: its MOMENT was.
 *
 * Rendered now by the dashboard, gated on a flag armed only once
 * `createSector` has resolved. The exclusion is retired — it is reachable
 * again, by the ordinary route, which is the outcome a parked file is parked
 * hoping for.
 */
import { useEffect } from "react";
import confetti from "canvas-confetti";

export function ConfettiCelebration() {
  useEffect(() => {
    const duration = 3000;
    const end = Date.now() + duration;

    const interval = setInterval(() => {
      if (Date.now() > end) {
        clearInterval(interval);
        return;
      }

      confetti({
        particleCount: 3,
        angle: 60,
        spread: 55,
        origin: { x: 0 },
        colors: ['#ff6b6b', '#4ecdc4', '#45b7d1', '#f9ca24', '#6c5ce7'],
      });

      confetti({
        particleCount: 3,
        angle: 120,
        spread: 55,
        origin: { x: 1 },
        colors: ['#ff6b6b', '#4ecdc4', '#45b7d1', '#f9ca24', '#6c5ce7'],
      });
    }, 150);

    return () => clearInterval(interval);
  }, []);

  return null;
}
