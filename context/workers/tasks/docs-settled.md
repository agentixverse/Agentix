# Task card: docs that settled decisions changed

**Owner:** Worker 5 · **Worktree:** `/Users/kelvx/Dev/projects/hackathons/agentix-docs` · **Branch:** `docs/settled-fixes` (from main, set up) · **Notes:** `context/workers/notes/docs-settled.md` · **Written by the manager, 2026-11-20.**

## What it is

Four places where the docs lag a decision that is already built or settled. Only these four. Docs for steps not yet built (6.9's lanes, 7.1's ledger row, and so on) change with their builds, not here.

## The four fixes

- [x] **D1: the runtime's events table lacks `deployment`.**
  - Where: `docs/reference/composer/runtime.mdx`, "### Events".
  - Built in 6.8b: `packages/spec/schemas/composer.event.schema.json:176` (`kind: "deployment"`). The guard words are in `packages/composer/src/block/mod.rs`; grep `winding`.
  - The proposed row is in `context/reports/6.8b-composer.md`, "Proposed `runtime.mdx` Events row". Check it against the schema and the code before using it.
- [x] **D2: the door's answer now carries the fill's `price`** (6.9b).
  - Where: the `connection` row's door answer in `runtime.mdx`, and anywhere else the door answer's fields are listed (grep `filled` in `docs/reference/composer`).
  - Source: `packages/spec/schemas/composer.door-answer.schema.json` and the build plan's 6.9b.
- [x] **D3: "the composer runs once and only the fills are priced again" is no longer true.**
  - Where: `docs/concepts/strategies.mdx:150`.
  - The composer's blocks can read fills, so each cost combination is its own replay. Past a few dozen combinations, runs whose fills are identical share the rest of the run.
  - Source: `context/reports/6.10a.md` Q8 and `context/reports/6.10a-spike1.md`, the manager's decision.
- [x] **D4: a test runs in its own process.**
  - Where: `docs/concepts/strategies.mdx:156` ("The test runs in its worker"), and wherever else the docs say where a test runs. Grep `worker` in `docs/concepts/strategies.mdx` and `docs/reference/composer/runtime.mdx`, and keep the meaning "never on the host's main thread".
  - Source: `context/reports/6.10a-spike1.md`, the manager's decision (a child process; a cancel is a kill).
  - Also update the built note at `strategies.mdx:178` only if it states where the test runs.

## Rules

- Plain words, the project's own words, never renamed (handbook rule 9).
- Each changed sentence must be true of the code or the settled decision. Cite the source in your report, not in the docs.
- **Done when:** `bun run docs:check` and `cd packages/spec && bun test` pass, logged. Report the four, each with its before and after sentence. **STOP.**
