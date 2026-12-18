# Agentix Durable Agent Harness — White-Room Research & Design Report

**Date:** 2026-12-18  
**Reference studied:** `@earendil-works/pi-durable@1.10.0` (MIT, `earendil-works/pi/packages/durable`) vs. current Agentix (`host/`, `packages/harness/`, `packages/composer/`, `app/src/`).  
**Goal:** Design a white-room, Agentix-native durable agent harness deeply inspired by `pi-durable`'s ~33 core engine modules — skipping coding-CLI/multi-runtime bloat — so Agentix's agents can do real, arbitrary strategy engineering and workspace work inside a safe, bounded sandbox.

---

## 1. Deconstructing `pi-durable` — What to Keep, Adapt, and Skip

`@earendil-works/pi-durable@1.10.0` contains **111 source modules** (447 npm files due to `.js` + `.d.ts` + `.js.map` + `.d.ts.map`). Only **~33 modules** (`harness/` + `session/`) are the durable agent engine; the other 78 are multi-runtime storage adapters, image processors, coding tools, and test fixtures.

| `pi-durable` Subsystem | Modules | Verdict for Agentix | White-Room Adaptation |
| --- | :---: | --- | --- |
| **Core Durable Loop** (`harness/generation`, `harness/tool`, `harness/scheduler`) | ~12 | **KEEP & ADAPT** | Checkpoint every phase (`prepare → request → tools → finish`) in `bun:sqlite`. Intent-before-execute for tools (`replay: "safe" \| "unsafe"`), bounded retries, `maxTurns`, and `restartLimit` crash-loop breaker. |
| **Transcript, Submissions & Inbox** (`harness/transcript`, `submissions`, `inbox`) | ~6 | **KEEP & ADAPT** | Immutable append-only entries (`user`, `assistant`, `tool-call`, `tool-result`, `system`, `compaction`, `reset`). Idempotent `requestId` submissions. Busy-conversation semantics: **steer**, **follow-up**, **abort**, **continue**. |
| **Live View & Streaming** (`harness/live`, `view`, `partial-changes`) | ~4 | **KEEP & ADAPT** | One typed live-run state (`run`, active `generation` partial text, `toolSlots` with running status/progress, `runFailure` reason) pushed directly over Agentix's existing `/api/stream` SSE (no `@earendil-works/chord` CRDT needed). |
| **Hooks & Parking Gates** (`harness/parks`, `beforeTool`, `afterTool`, `onYield`) | ~4 | **KEEP & ADAPT** | `beforeTool` for hard policy blocks **and** durable human-approval gates (park a call on a typed signal until user clicks Approve/Reject). `afterTool` / `onYield` for automatic `composerCheck` verification. |
| **Compaction & Usage** (`harness/compaction`, `usage`, `context`) | ~4 | **KEEP & ADAPT** | Token-budget prefix summarization (`selectCut` never splits a tool-call/result pair) + per-conversation token/cost ledger. |
| **Child Tasks / Subagents** (`harness/task-graph`, `session/forks`) | ~3 | **DEFER TO PHASE 2** | Keep schema ready (`owner_task_id`, `parent_conversation_id`) so Phase 2 can add Scouts, Compliance Officer, or parallel backtest subagents without a migration rewrite. |
| **SQLite Schema** (`storage/sqlite/*`) | 10 | **ADAPT TO `bun:sqlite`** | 5 clean `STRICT` tables in Agentix's existing DB (`agent_conversations`, `agent_entries`, `agent_submissions`, `agent_tasks`, `agent_docs`), owned by a single `host/` module. |
| **Tool Search** (`tool-search/*`) | 2 | **INSPIRE FROM** | Great pattern for Agentix's **237 TA-Lib indicators** (don't dump 237 schemas into the prompt; expose `search_indicators` / `describe_indicator`). |
| **Images + Photon WASM** (`images/*`) | 14 | **SKIP** | Agentix works on structured strategies, market bars, backtest reports, and ledgers — not image resizing. |
| **IndexedDB / JSONL / Cloudflare DO storage** (`storage/{indexeddb,jsonl,cloudflare}`) | 15 | **SKIP** | Agentix runs on a single-host `bun:sqlite` process (locally and inside each Modal KVM workspace). |
| **Coding CLI Tools & `ExecutionEnv`** (`tools/{read,write,edit,bash}`, `env/*`) | 16 | **SKIP (SECURITY)** | Giving the agent `bash` or raw FS access exposes `api.token`, `.data/agentix.db`, and host code. Replace with **typed Agentix domain tools**. |
| **Code Mode (QuickJS sandbox)** (`codemode/*`) | 5 | **SKIP FOR V1** | Unneeded when Agentix's domain tools + `composer.wasm` + `indicators.wasm` are already fast native deterministic engines. |
| **`@earendil-works/chord` & `pi-ai`** | deps | **SKIP** | Keep Agentix's existing `bun:sqlite` + SSE + Vercel `ai` SDK (`streamText` + Zod tools, already in `packages/harness/package.json`). |

### Key `pi-durable` Design Principles Worth Copying Verbatim
1. **Commit before showing:** Nothing reaches the UI until committed to SQLite (except throttled streaming deltas flushed every ~100–500 ms). Refreshing the browser mid-turn or restarting the Modal sandbox reattaches cleanly to the exact running turn & tool slots.
2. **Intent before execution (`ToolTask`):** Before a tool runs, its validated arguments and `replay` policy are committed. On crash recovery, `replay: "safe"` tools (reads, `composerCheck`, backtests) can safely resume; `replay: "unsafe"` tools settle as `interrupted` instead of double-firing.
3. **Structured `runFailure`, NEVER silent fallback:** Instead of swallowing errors into `"Offline summary (AI assistant unavailable)"`, surface exact failure states (`no_model`, `model_error`, `turn_limit`, `aborted`, `interrupted`, `restart_limit`) with actionable detail and a **Continue / Retry** button.
4. **Positional system prompt caching:** Only append a `system` entry when instructions or tool definitions actually change, keeping provider prompt-cache hit rates high across multi-turn strategy iteration.
5. **Three-channel tool results:** Every tool returns:
   - `output` (compact text for the LLM context),
   - `structuredOutput` (typed JSON for programmatic hooks/chaining),
   - `details` (rich payload for UI cards — e.g. draft diff, backtest chart metrics, refusal pointers).

---

## 2. Page-by-Page Audit of Agentix Today

| Agentix Page / Surface | Current Implementation | What's Lacking Today | What the Durable Harness Unlocks |
| --- | --- | --- | --- |
| **1. Home / Build (`BuildHome.tsx`)** | Prompt box calls `handleBuild()` (`App.tsx:555`). Regex `isDiscussionPrompt()` splits between one-shot `api.author` (4 presets) and blank-draft `api.ask` (read-only). | Typing `"draft a solana bonk strategy"` or `"DCA SOL every 2 days with a trailing stop"` fails regex and lands in read-only chat that refuses to build anything. | Single durable conversation starts immediately: agent asks 1–2 clarifying questions if truly ambiguous, or resolves the pool, authors an **arbitrary `agentix: 2` tree**, runs `composerCheck`, backtests it, and populates the canvas live. |
| **2. Strategy Editor (`StrategyView.tsx` + `ChatPanel.tsx` + `FlowCanvas.tsx` + `TreeCanvas.tsx` + `JsonEditor.tsx`)** | Split regex router in `App.tsx:644-667`. `author.ts` limited to **4 archetypes** (`rsi`, `ema_pullback`, `cross`, `dip`); `edit.ts` only edits numeric `inputs` defaults; `assistant.ts` is read-only with 0 tools; chat history dies on page refresh (`useState`). | - Cannot clear the tree (`"make it empty"` fails).<br>- Cannot write custom trees using Composer's full 9 primitives (`line`, `if`, `all`, `race`, `watch`, `wait`, `let`, `set`, `call`), multi-indicator logic, DCA schedules (`explore.every`), or custom rooms.<br>- Chat forgets everything on reload.<br>- No streaming, no tool activity visibility, no abort/steer mid-turn.<br>- Path A & Path B don't know about each other. | - **One unified conversation per strategy draft**, persisted in SQLite.<br>- Real streaming tokens + visible tool-call chips (`Searching BONK pools…`, `Checking 237 indicators…`, `Validating with Composer…`, `Running 30d backtest…`).<br>- Agent can build, surgically edit, or clear **any** valid `agentix: 2` tree (all 9 primitives, any of 237 TA-Lib indicators, custom schedules/rooms/branches).<br>- Auto-validation loop: if `composerCheck` returns a refusal, the agent sees the exact pointer & code and fixes it before showing the user.<br>- Real undo checkpoints tied to commits + **Stop / Steer** while busy. |
| **3. Backtest & Sweep (`BacktestView.tsx` + `ReplayReport.tsx`)** | Manual button clicks (`POST /api/studio/backtest`, `/sweep`). `askAssistant` only receives a tiny summary object (`days`, `totalReturnPct`, `maxDrawdownPct`, `trades`, `winRatePct`). | Agent cannot run a backtest, inspect losing trades, compare a parameter sweep, or iteratively tune stops/entries based on real replay data. | Agent calls `run_backtest` & `run_parameter_sweep` directly as tools, diagnoses why a strategy underperformed (e.g. fee drag, whipsaw entries, stop too tight), edits the draft, and re-tests before reporting back. |
| **4. Missions / Board (`Board.tsx` + `MissionThread.tsx` + `MissionInspector.tsx`)** | `POST /api/missions/:id/chat` (`composition.ts:2946`) calls read-only `answerQuestion()` with only the last 12 journal entries; appends reply to `journal` with `pendingQuestions` in-memory `Set`. | - Only sees last 12 events (can't query older fills, indicator values, or compare against the backtest).<br>- No streaming; in-memory lock lost on restart.<br>- Cannot propose a strategy revision or pause/close action cleanly. | Each mission gets a scoped durable conversation (`scope: mission:<id>`) with **strictly read-only diagnostic tools** (`read_mission_journal`, `read_orb_statement`, `read_strategy_node`, `explain_fill`) + optional **gated proposals** (e.g. *"Fork this strategy into Studio with a wider stop?"* — never mutates a live mission directly!). |
| **5. Orbs & Guardrails (`OrbsPage.tsx` + `Limits.tsx` + `NeedsYou.tsx`)** | Static forms + `askAssistant` Q&A with a flat snapshot of orbs & policy. | Agent can't audit orb utilization against limits, explain why a Door policy refused an order from the journal, or draft a guardrail update. | Read-only inspection tools (`read_orb_statement`, `read_policy`, `read_journal_refusals`) + optional gated `propose_policy_change` (always requires user click). |
| **6. Threads (`Pages.tsx` + `ThreadPanel.tsx`)** | `threads/` currently has `coingecko`, `indicators` (237 TA-Lib WASM tools), `paper-net`, and `agentstream`. | `askAssistant` hardcodes static capability strings in `composition.ts:3009-3015` (so when a new thread like `agentstream` or `concordium` is added, the agent doesn't even know its real tools/rooms!). | `inspect_threads` dynamically reads installed thread manifests (`agx.json` rooms, tools, schemas, status) so the agent automatically knows every new thread installed in the sector. |
| **7. Journal (`JournalPage.tsx`)** | Append-only event feed; `askAssistant` sees only 10 recent entries. | Cannot query/filter past fills, refusals, or mission outcomes across time. | `query_journal` tool with type/mission/time filters (`replay: "safe"`). |

---

## 3. Tool Scope & Sandbox Balance ("Real Work" Without Reckless Power)

Your instinct is spot-on: **the agent must do real engineering work inside Agentix without getting raw shell/filesystem keys to the castle.**

Because Agentix already runs a deterministic Rust→WASM compiler (`packages/composer`), a deterministic WASM indicator engine (`host/src/indicators-wasm.ts`), and an isolated paper replay engine (`studioReplay`), **we do NOT need `bash` or filesystem tools at all** to give the agent superpower-level capabilities.

### Proposed 3-Tier Tool Architecture

#### Tier 1 — Read & Discovery Tools (Always Allowed, `replay: "safe"`)
1. `inspect_workspace` — Live sector mode, connected orbs (balances, positions, status), active kills, guardrails, and installed threads (dynamic from DB/manifests, replacing hardcoded strings in `composition.ts:3009-3015`).
2. `list_thread_capabilities` — Inspects a specific thread's declared `rooms`, `tools`, and input/output JSON schemas (so the agent can wire `coingecko`, `indicators`, `agentstream`, or any future thread accurately).
3. `search_indicators` / `describe_indicator` — Searches the **237 TA-Lib indicators** in `threads/indicators/agx.json` by keyword/category (momentum, volatility, overlap, volume, pattern) and returns the exact tool name, parameter schema, and output fields.
4. `resolve_market` — Queries `coingecko` (`resolvePoolViaWorkerd`) to verify real tradable Solana SPL pools (symbol, pair, DEX, live price, liquidity, 24h volume) — prevents hallucinating unsupported markets like Ethereum mainnet or Gold.
5. `get_composer_reference` — Returns the compact, authoritative `agentix: 2` spec on demand (the 9 AST primitives: `line`, `if`, `all`, `race`, `watch`, `wait`, `let`, `set`, `call`, CEL expression syntax, `explore` schedules, `rooms`, protection rules).
6. `read_draft` — Reads the current strategy draft (JSON + last `composerCheck` result + last backtest summary).
7. `query_journal` / `read_mission` — Filtered read-only access to mission history, fills, refusals, and orb statements.

#### Tier 2 — Draft Authoring & Simulation Tools (Studio Conversations Only, Zero Money Risk, `replay: "safe"`)
8. `set_draft` — Replaces the current unsaved strategy draft with a full `agentix: 2` strategy JSON (supports **any** valid AST, not just 4 archetypes!). **Automatically runs `composerCheck`** and returns `{ passed, refusals, warnings, protection, visualGraphSummary }` so the agent immediately fixes any schema/CEL/protection refusal in-loop.
9. `edit_draft` — Surgical operations on the current draft without rewriting the whole file:
   - `clear` (resets to blank root — fixes `"make it empty"`!),
   - `patch_inputs` (add/update/remove `inputs`),
   - `patch_setup` (update `name`, `directions`, `explore`, `uses`, `rooms`),
   - `upsert_node` / `delete_node` / `replace_tree` (tree mutations by node `id`),
   - Every edit runs `composerCheck` and records an undo snapshot cleanly.
10. `run_backtest` — Executes `host.runStudioBacktest()` (7/30/90d replay on real bars via `composer.wasm` + `indicators.wasm`) and returns structured performance metrics (return %, benchmark %, max drawdown, win rate, fees, trade count, worst/best trades, exit breakdown).
11. `run_sweep` — Executes `host.runStudioSweep()` to test parameter sensitivity and avoid overfitting.

#### Tier 3 — Strictly Gated / Out-of-Scope Actions
- **Human-gated via `beforeTool` park / UI approval card (Phase 2, optional):**
  - `save_draft` (or allowed in Tier 2 if non-destructive revisioning is preferred)
  - `propose_deploy` (generates a deploy preview + `valuesHash`; **never** deploys without explicit user click)
- **Hard-forbidden (No tool exists at all):**
  - `bash` / arbitrary shell execution
  - Arbitrary filesystem `read`/`write`/`edit`
  - Executing live or paper trades directly (`POST /api/orbs/:id/trade`)
  - Starting/stopping/modifying running missions or lifting kill switches
  - Reading `instance_secrets`, `api.token`, or wallet keys

---

## 4. Two Companion Bugs to Fix Alongside the Harness

1. **Silent `"Local summary"` swallowing ([assistant.ts:595](file:///Users/kelvx/Dev/projects/hackathons/agentix/packages/harness/src/assistant.ts#L595)):**
   - Today, any model error (timeout, invalid key, 429, reasoning-token exhaustion) is silently swallowed into `Offline summary (AI assistant unavailable)` with zero error logged.
   - In the new harness: log the exact error on the host, persist `runFailure: { reason, detail }` in SQLite, and show a clean retryable error banner in `ChatPanel` instead of pretending an offline regex answered the user.
2. **Frozen Modal Snapshots Blocking Updates ([deploy/modal/app.py:233](file:///Users/kelvx/Dev/projects/hackathons/agentix/deploy/modal/app.py#L233)):**
   - Today, `sb.snapshot_filesystem()` freezes `/opt/agentix` (old code) together with `/var/lib/agentix-ws` (user data), so existing workspaces **never** receive host/harness/thread updates on resume.
   - Fix: store `/var/lib/agentix-ws` on a per-workspace **`modal.Volume`** (or separate persistent data layer) and always boot containers from `_resolve_base_image()`. Every existing user immediately gets the new durable harness on next resume with zero data loss.

---

## 5. Proposed White-Room Package Layout (~10–12 Clean Files, Zero External Bloat)

Instead of 111 files + 6 `@earendil-works/*` packages, our Agentix-native durable harness fits cleanly inside `packages/harness/src/durable/`:

```text
packages/harness/src/durable/
├── types.ts          # Conversation, Entry, Submission, Task, LiveState, ToolDef, HookDef
├── storage.ts        # SqliteHarnessStorage interface + bun:sqlite adapter (5 STRICT tables)
├── transcript.ts     # Entry append, context window projection, positional system prompt diff
├── compaction.ts     # selectCut (never splits tool call/result), summary entry + head pointer
├── hooks.ts          # beforeTool (block / rewrite / park-signal), afterTool, onYield
├── runner.ts         # Durable generation + tool loop (prepare -> streamText -> tool tasks -> next turn)
├── registry.ts       # Named tool & prompt-section registry + scope filtering (studio vs mission vs sector)
└── agentix-tools.ts  # Tier 1 + Tier 2 Agentix domain tools (inspect, indicators, markets, draft, backtest)
```

Plus:
- **Host migration:** `host/src/infrastructure/database/migrations/0006-agent-harness.ts` (creates the 5 `agent_*` SQLite tables in `agentix.db`).
- **Host endpoints (replacing split `/api/studio/author` + `/api/assistant/ask`):**
  - `GET /api/agent/conversations/:key` (load persisted transcript + live state + active draft)
  - `POST /api/agent/conversations/:key/submit` (idempotent `requestId`, supports `input` / `steer` / `followUp` / `continue`)
  - `POST /api/agent/conversations/:key/abort` (cancel running turn/tool cleanly)
  - `POST /api/agent/conversations/:key/signal` (deliver human approval signal for parked tools)
  - Live token deltas, tool-slot progress, and draft updates pushed over existing `GET /api/stream` SSE!

---

## 6. Discussion Points Before We Commit to a Build Plan

1. **Scope of v1 surfaces:** Should v1 wire the durable harness into **Strategy Studio (`BuildHome` + `StrategyView`)** first, or also **Mission Chat (`MissionThread`)** in the same pass?
2. **Draft ownership:** When the agent calls `set_draft` / `edit_draft`, should it immediately update the Strategy Studio canvas live (via SSE) with a 1-click **Undo** button (like now, just backed by real durable snapshots), or show a diff preview first?
3. **LLM provider layer:** Keep Vercel `ai` SDK (`streamText` + `@ai-sdk/openai-compatible`, already installed and supports reasoning/tool calling on OpenAI/OpenRouter/Anthropic-compatible endpoints), or add native Anthropic/Google SDK providers too?
4. **Auto-backtest behavior:** Should the agent automatically run `run_backtest` when you ask it to build a strategy, or only when asked (since a replay takes ~5–12s)?
5. **Modal sandbox update fix:** Should we fix the `modal.Volume` separation in `deploy/modal/app.py` right before or right after the harness ships so existing users on `agentixverse.tech` actually get it?
