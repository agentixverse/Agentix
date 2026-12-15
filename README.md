# Agentix

**A sandboxed strategy studio and paper-trading runtime for Solana DEX markets.**

Describe a trading idea in plain English or compose deterministic `agentix: 2` rules visually, backtest them against real CoinGecko / GeckoTerminal Solana OHLCV candles, and run them live inside isolated Cloudflare `workerd` sandboxes with enforceable risk guardrails, double-entry ledger reconciliation, and an append-only audit journal.

Website: [agentixverse.tech](https://agentixverse.tech)

---

## Highlights

- **Deterministic Strategy Studio (`agentix: 2`)**: Author strategies via natural language or edit them directly in the **Full tree**, **Summary**, or **JSON** views. Every strategy is validated by the Rust/WASM `composer_check` compiler before it can backtest or deploy.
- **Real Solana DEX Data via CoinGecko / GeckoTerminal (`threads/coingecko`)**:
  - Resolves flagship pairs (`SOL/USDC`, `BONK/USDC`, `WIF/USDC`, `JUP/USDC`, `RAY/USDC`) and long-tail Solana SPL pools by symbol, mint, or pool address with anti-spoofing liquidity/volume filtering.
  - Paginates up to 90 days of closed OHLCV candles (`5m`, `15m`, `1h`, `4h`, `1d`) with USD-to-base volume normalization, realistic fee & slippage modeling, and parameter sweeps.
  - Works out of the box against public GeckoTerminal + CoinGecko endpoints, with optional CoinGecko Demo/Pro API key support (`pro-api.coingecko.com`) and strict outbound host allowlists.
- **Sandboxed `workerd` Threads**: Every venue and indicator module runs inside its own isolated Cloudflare `workerd` worker with manifest-declared capabilities, scoped storage, and zero direct network access outside its allowlist.
- **Sectors, Orbs & Guardrails**:
  - **Sectors** isolate workspaces completely — each sector has its own Orbs, deployments, missions, guardrails, kill switches, replay cache, and journal while background sectors keep running.
  - **Orbs** are paper trading accounts (one network thread per orb) with live mark-to-market statements, venue-resting `stop_loss` orders, sandboxed thread panels (`Manage account`), and continuous ledger reconciliation.
  - **Guardrails & Kill Switches** enforce per-sector and per-orb dollar/frequency limits (`max_per_trade`, `max_position`, `max_trades_per_day`, `max_out_per_day`, `reserve_floor_usd`) and instant halt controls without ever blocking exits.
- **Grounded Assistant (Scout)**: Discuss strategy ideas on a blank draft, apply bounded parameter edits with undo, or ask questions inside any running/closed mission grounded in live runtime context.

---

## Repository Structure

```text
.
├── app/                     # React + Vite + Tailwind visual Studio, Kanban board, Orbs & Mission UI
├── host/                    # Bun HTTP/SSE host, SQLite migrations, composition root, E2E suite
├── packages/
│   ├── kernel/              # Core types, money math, room bus, clocks, state machines
│   ├── spec/                # JSON schemas for thread manifests, strategy files & tools
│   ├── modes/               # Execution mode definitions & capability checks
│   ├── composer/            # Rust -> WASM deterministic strategy validator & evaluator
│   ├── sandbox/             # Cloudflare workerd process manager, allowlists & paper-kit
│   ├── tradespace/          # Sectors, Orbs, Door policy/kills, double-entry ledger, replay engine
│   └── harness/             # Bounded AI strategy authoring, visual graph mapper & Scout Q&A
├── threads/
│   ├── coingecko/           # Solana DEX market-data & paper-venue thread (GeckoTerminal + CoinGecko)
│   ├── indicators/          # Deterministic TA-Lib WASM technical indicators (RSI, EMA, SMA, etc.)
│   └── paper-net/           # Offline simulated spot paper-trading thread
├── templates/               # Starter agentix:2 strategies (SOL EMA pullback, BONK RSI, WIF dip)
└── docs/                    # Architecture & reference documentation
```

---

## Quick Start

### Prerequisites
- [Bun](https://bun.sh) `>= 1.4`
- macOS or Linux (bundles `workerd` via workspace dependencies)

### 1. Install dependencies

```bash
bun install
```

### 2. Configure environment (optional)

Agentix runs out of the box with zero API keys (using public GeckoTerminal / CoinGecko endpoints and deterministic local strategy planning). To enable CoinGecko Pro or an OpenAI-compatible LLM for Scout / AI strategy drafting, copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

Supported variables:
- `AGENTIX_HOST` / `AGENTIX_PORT` — Host bind address and port (default `127.0.0.1:4848`)
- `AGENTIX_DATA_DIR` — SQLite & thread storage directory (default `.data`)
- `COINGECKO_API_KEY` / `COINGECKO_PLAN` — Optional CoinGecko Demo or Pro key (`demo` | `pro`)
- `AGENTIX_MODEL` + `OPENAI_API_KEY` (or `AGENTIX_MODEL_URL` + `AGENTIX_MODEL_KEY`) — Optional OpenAI-compatible model for AI strategy authoring & Scout Q&A

### 3. Run Agentix

**Production / single-server mode** (builds UI and serves both API + UI at `http://127.0.0.1:4848`):

```bash
bun run build:app
bun run dev
```

**Frontend dev mode** (host on `:4848`, Vite HMR on `http://localhost:3000`):

```bash
# Terminal 1
bun run dev:host

# Terminal 2
bun run dev:app
```

---

## Starter Templates

Ready-to-run `agentix: 2` templates live in [`templates/`](./templates):

- [`sol-ema-pullback.json`](./templates/sol-ema-pullback.json) — `SOL/USDC` 1h EMA(50) uptrend pullback with RSI(14) entry, venue `-8%` stop loss, `+20%` take profit, and 72h max hold
- [`bonk-rsi-reversion.json`](./templates/bonk-rsi-reversion.json) — `BONK/USDC` 1h RSI(14) mean reversion with venue stop loss and recovery exit
- [`wif-dip-buyer.json`](./templates/wif-dip-buyer.json) — `WIF/USDC` 1h dip buyer with venue stop loss and profit target

---

## Testing & Verification

```bash
# Typecheck all workspaces
bun run check

# Run unit tests across core packages
bun test packages/kernel/ packages/modes/ packages/tradespace/ packages/harness/

# Run CoinGecko thread unit & composer validation tests
bun test threads/coingecko/tests/coingecko.test.ts

# Run full end-to-end host + workerd + Studio + Paper Orb + multi-sector suite
bun test host/tests/e2e.test.ts
```

---

## License

MIT
