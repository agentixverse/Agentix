/**
 * One rule for the highlight: when focus falls to nothing, it returns to the last thing you pressed on this page.
 *
 * Focus falls to nothing when the thing you were on goes away (a menu, sheet or dialog closing),
 * or when you arrive at a page with nothing focused. If something still holds focus (say the dock
 * button you just pressed), it keeps it and its highlight plays out, on every page alike.
 * The ring itself is CSS (`:focus-visible` in index.css); this only decides where focus lands.
 * Things that sit on every page (the dock and the top bar) carry `data-focus-skip` and are never remembered.
 */

const PRESSABLE = 'a[href], button, [role="button"], [role="option"], [role="tab"], [role="menuitem"], summary';
const KEEP = 6;

type Mark = { key: string; nth: number };
const pressed = new Map<string, Mark[]>();
let current: Element | null = null;

function keyOf(el: Element): string {
  const name = el.getAttribute("aria-label") ?? (el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 80);
  return `${el.tagName}|${name}|${el.getAttribute("href") ?? ""}`;
}

function sameKey(key: string): Element[] {
  return Array.from(document.querySelectorAll(PRESSABLE)).filter((el) => !el.closest("[data-focus-skip]") && keyOf(el) === key);
}

function remember(el: Element) {
  const key = keyOf(el);
  const nth = Math.max(0, sameKey(key).indexOf(el));
  const path = window.location.pathname;
  const marks = (pressed.get(path) ?? []).filter((m) => m.key !== key || m.nth !== nth);
  pressed.set(path, [{ key, nth }, ...marks].slice(0, KEEP));
}

/** Focus the most recent thing pressed on this page that is still on screen, unless something already holds focus. */
export function returnFocus() {
  const held = document.activeElement;
  if (held && held !== document.body && held.isConnected) return;
  for (const m of pressed.get(window.location.pathname) ?? []) {
    const el = sameKey(m.key)[m.nth] as HTMLElement | undefined;
    if (el && !(el as HTMLButtonElement).disabled) {
      el.focus({ preventScroll: true, focusVisible: true } as FocusOptions);
      return;
    }
  }
}

/** Focus fell to nothing because what held it left the screen. */
function lost() {
  if (current && !current.isConnected && (document.activeElement === document.body || document.activeElement === null)) {
    current = null;
    returnFocus();
  }
}

export function installFocusReturn() {
  document.addEventListener(
    "click",
    (e) => {
      const el = (e.target as Element | null)?.closest?.(PRESSABLE);
      if (el && !el.closest("[data-focus-skip]")) remember(el);
    },
    true,
  );
  document.addEventListener("focusin", (e) => {
    current = e.target as Element;
  });
  // Clicking empty space also drops focus, but there nothing went away: forget, don't return.
  document.addEventListener("focusout", (e) => {
    const was = e.target as Element;
    setTimeout(() => {
      if (current === was && was.isConnected && document.activeElement !== was) current = null;
      else lost();
    });
  });
  new MutationObserver(lost).observe(document.body, { childList: true, subtree: true });
}
