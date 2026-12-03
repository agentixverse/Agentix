# Fork Mode & Unified Simulated Contract (Spec, 2026-11-28)

Settled architectural contract coalescing `simulated`, `paper`, and `fork` mode across threads, host, backtesting, and UI — with sensible defaults and zero host-side funding chrome.

---

## 1. Three Top-Level Manifest Facts (`agx.json`)

Every thread declares three independent, flat facts (no nested matrix):

1. **`offline: true | false`** *(top-level boolean)*
   - Simply answers: *"Does this thread work offline? Yes or no."*
   - Independent of `simulated` and `fork`.
   - Examples: local `paper` → `offline: true`; external `binance-testnet` → `offline: false`; live `binance` → `offline: false`.

2. **`capabilities.simulated: true`**
   - Fake network / fake money (local like `paper`, or external like `binance-testnet`).
   - Allowed in `paper` sectors only; refused in `live` sectors.
   - Always self-contained: owns its own state, logic, and `statement`.

3. **`capabilities.fork: true`**
   - Real thread (network, extension, or data thread) that implements its own fork mode.
   - Required for a real thread to run in a `paper` sector or backtest.
   - If absent, the thread is **live-only** — refused cleanly in `paper` sectors and backtests (*"`<thread>` does not support fork mode"*).

---

## 2. Coalesced Network Contract (No Split-Brain)

- **Sector mode (`paper` vs `live`)** is the single rule for whether money is real:
  - `live` sector: real money only (`simulated: true` threads refused).
  - `paper` sector: no real money ever (accepts `simulated: true` threads and real threads with `capabilities.fork: true`).
- **Local fake networks (`paper`)** hold their own state, logic, synthetic prices, and `statement` — no longer a hollow shell relying on a host shim.
- **External fake networks (`binance-testnet`)** hold their state externally and publish `statement` — **the exact same host & UI contract** as local fake networks.
- **Real threads (`capabilities.fork: true`)** write their own fork mode (optionally importing Agentix's reusable fork-kit helper library for standard order matching, or wiring a chain fork / bespoke logic). Conformance is verified via `agx test`.

---

## 3. Host Boundary & Sandbox Safety

- **Retire host-side sandbox hijacking:** no `tradesOnPaper` / `isOwnVenue` branching or silent `paper-kit.js` wrapping of threads in the host.
- **Fork runtime context:** when running a `fork`-capable thread in a `paper` sector or backtest, the host provides:
  - `env.mode === "fork"`
  - Isolated per-orb / per-run fork storage namespace
  - Virtual clock where applicable
- **Hard security guard:** in `fork` mode, the host **never injects live trading secrets** into the thread sandbox.

---

## 4. Account UI & Sensible Defaults (Zero Extra Host Buttons)

- **Host UI owns** standardized, cross-orb views:
  - **Holdings** (`GET /orbs/:id/balances` from `statement`)
  - **Positions**
  - **Performance / Analytics**
  - **Kill Switches & Policy**
  - **Approvals**
  - **Credentials** (`capabilities.credentials.fields`, rendered strictly outside thread iframes)
- **Thread UI owns** venue-specific account management (leverage, internal transfers, claiming rewards, or a local fake network's own faucet/reset) via declared Thread UI actions.
- **Remove host funding chrome:**
  - No `+ Deposit` button on Orb Holdings (Holdings stays pure read-only statement).
  - No mandatory `Starting Balance (Paper USD)` special-case form in `CreateOrb` — threads provide sensible defaults (or expose controls in their own Thread UI).

---

## 5. Future: Retroactive Auto-Fork (v2, Purely Additive)

- Later, an end-to-end **Auto-Fork** engine can target existing live-only threads **retroactively** by fulfilling this exact same thread-level `fork` contract (`env.mode === "fork"`, isolated fork storage, zero live secrets, standard `statement` / `trade` / declared UI actions).
- Because v1 keeps the boundary clean and uniform, v2 Auto-Fork requires **zero breaking changes** to the host, Studio backtester, UI, or fork-native threads.
