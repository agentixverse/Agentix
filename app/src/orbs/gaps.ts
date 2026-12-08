/**
 * What an orb can't do yet (9.2d): the modes and order types its threads
 * don't declare, from the capabilities it can see on GET /threads.
 *
 * The universe is the host's own constants — app code can't import host-old,
 * so they're transcribed and cited (9.2c facets precedent):
 *   - MODES built = { spot } and the SPECCED names, host-old/src/modes/index.ts (lines 64-71).
 *   - OrderType = market | limit | stop_loss | stop_loss_limit | take_profit | take_profit_limit | oco (modes/index.ts:13).
 *
 * "An orb can do what its threads declare, and nothing more" (concepts/orb.mdx,
 * "Made by one network thread"): so a line names what the orb's declared
 * trade capabilities don't declare — per mode or per order type.
 */

export type TradeCap = { order_types: string[]; brackets?: boolean };

export type DeclaredTrade = Record<string, TradeCap>;

/** Join the trade capabilities across the orb's threads (union per mode). */
export function declaredTrade(tradeCaps: (Record<string, TradeCap> | undefined | null)[]): DeclaredTrade {
  const out: DeclaredTrade = {};
  for (const cap of tradeCaps) {
    if (!cap) continue;
    for (const [mode, settings] of Object.entries(cap)) {
      const orderTypes = (settings.order_types ?? []) as string[];
      const existing = out[mode];
      out[mode] = {
        order_types: [...new Set([...(existing?.order_types ?? []), ...orderTypes])],
        brackets: existing?.brackets || settings.brackets ? true : existing?.brackets,
      };
    }
  }
  return out;
}

/** Every mode the host names: the built spot, then the specced ones (modes/index.ts). */
export const KNOWN_MODES: readonly string[] = [
  "spot",
  "stock",
  "option",
  "outcome",
  "pool",
  "spot::isolated",
  "spot::cross",
  "perp::isolated",
  "perp::cross",
  "future::isolated",
  "future::cross",
  "option::written",
  "cfd",
  "pool::liquidity",
  "lend::supply",
  "lend::borrow",
  "stake",
];

/** Modes that are built in both host and UI. */
export const BUILT_MODES: ReadonlySet<string> = new Set(["spot", "perp::isolated"]);

/** Every order type a mode can declare (OrderType enum, modes/index.ts:13). */
export const ORDER_TYPES: readonly string[] = [
  "market",
  "limit",
  "stop_loss",
  "stop_loss_limit",
  "take_profit",
  "take_profit_limit",
  "oco",
];

/** Order types defined by the `perp::isolated` trade schema (no `oco`). */
export const PERP_ISOLATED_ORDER_TYPES: readonly string[] = [
  "market",
  "limit",
  "stop_loss",
  "stop_loss_limit",
  "take_profit",
  "take_profit_limit",
];

/**
 * One line per thing the orb's threads don't declare — a mode with a spec
 * but no code says so in the host's words; the rest is not-declared.
 */
export function cantDoLines(declared: DeclaredTrade): string[] {
  const lines: string[] = [];
  for (const mode of KNOWN_MODES) {
    const cap = declared[mode];
    if (!cap) {
      lines.push(BUILT_MODES.has(mode)
        ? `${mode}: not declared by this orb's threads`
        : `${mode}: has a spec, but isn't built`);
      continue;
    }
    const expectedOrderTypes =
      mode === "perp::isolated" ? PERP_ISOLATED_ORDER_TYPES : ORDER_TYPES;
    for (const orderType of expectedOrderTypes) {
      if (!cap.order_types.includes(orderType)) {
        lines.push(`${mode} doesn't declare ${orderType}`);
      }
    }
  }
  return lines;
}
