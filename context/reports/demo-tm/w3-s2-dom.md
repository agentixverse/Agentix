# W3-S2 — resulting DOM structure (CODE-DERIVED, not a live snapshot)

The live browser session is wedged (see report). This is what the built code
renders, derived from `app/src/routes/_main/observatory/threads/index.tsx`
after the W3-S2 edit — the Master can diff it against a live snapshot.

## Sector 1 “Paper Trading” (3 installed, 2 available)

<section data-testid="threads-installed">
  <h2>INSTALLED · 3</h2>
  <ul data-testid="thread-list" class="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
    <li data-testid="thread-row" data-thread-name="indicators">
      mark tile (Puzzle) · Link “indicators” · Badge “data” · Badge “v1.0.0”
      description: (none — no capabilities)
      chips: (none)
      footer: [Used by deployment #1] … [Uninstall — thread-uninstall, ghost]
    </li>
    <li data-testid="thread-row" data-thread-name="paper-dex">
      mark tile · Link “paper-dex” · Badge “extension” · Badge “v1.0.0”
      description: “Simulated: no real money”
      chips: Prices · Spot · Market · Limit · Stop loss  (order types capped at 3 +n)
      footer: [Used by orb #1] … [Uninstall]
    </li>
    <li data-testid="thread-row" data-thread-name="paper-net">
      mark tile · Link “paper-net” · Badge “network” · Badge “v1.0.0”
      description: “Simulated: no real money”
      chips: (none — single capability lives in the description line)
      footer: [Used by orb #1] [Used by deployment #1] … [Uninstall]
    </li>
  </ul>
</section>
<section data-testid="threads-available">
  <h2>AVAILABLE · 2</h2>
  <ul data-testid="thread-list" class="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
    <li data-testid="thread-row" data-thread-name="binance-testnet">
      description: “Simulated: no real money”
      chips: Prices · Spot · Market · Limit · Stop loss +4 · Reads balances · Stores keys
      footer: [Install — thread-install, outline]
    </li>
    <li data-testid="thread-row" data-thread-name="truemarkets-uat">
      description: “Simulated: no real money”
      chips: Prices · Spot · Market · Limit · Reads balances · Stores keys
      footer: [Install]
    </li>
  </ul>
</section>

Chip order follows `capabilityLines` order; chips[i] is the compact form of
things[i], so the first chip is hidden when the description line shows it.

## Sector 2 “True Markets Desk” (0 installed, 5 available)

<section data-testid="threads-installed">
  <h2>INSTALLED · 0</h2>
  compact empty strip (dashed): “(Puzzle) Nothing installed in this sector yet.
  Threads come from the local threads/ folder.”
  — no thread-row, no thread-uninstall.
</section>
<section data-testid="threads-available">
  <h2>AVAILABLE · 5</h2>
  five cards, each [Install — thread-install, outline], no Used-by chips.
</section>

## Kept on every card

- `threads-page`, `threads-installed`, `threads-available`, `thread-list`,
  `thread-row`, `thread-install`, `thread-uninstall`, `thread-row-error`,
  `sector-threads-error` — all present with the same semantics as before.
- Pending labels “Installing…” / “Uninstalling…”.
- `thread-row-error` shows `getApiErrorDetail(error) ?? error.message` verbatim.
- Name Link to `/observatory/threads/$id` (params = release hash).
- Version stays a `Badge` beside kind (Master's decision).
