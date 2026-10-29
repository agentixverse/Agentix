# Agentix flow map

Open [agentix-flow.html](agentix-flow.html) directly in a browser. It is a standalone HTML artifact with inline styles, scripts and diagrams; it needs no package installation, external assets or build.

Five views show:

1. The whole project: UI, host, tradespaces, sandbox, our harness and financial facilities.
2. Reflex to decision: one continuing supervisor, recorded continuations and independent protection.
3. Financial round trip: the shared execution door, financial thread, receipts, close/reduce and sourced results.
4. Test versus forward: deterministic historical evaluation and complete agent/reflex forward evaluation.
5. Restart and recovery: persisted facts, workload ownership, pending decisions and unknown financial outcomes.

Use Play to advance automatically, the arrow buttons to step, the progress marks to jump, and Loop to repeat. Select any diagram node to inspect inputs, outputs, retained state and its proposed folder. Zoom and Fit work independently of the walkthrough. Left/right keys step; Escape pauses. Reduced-motion preferences suppress moving markers.

The component map uses layered ownership and dependency relationships. Runtime feedback paths are intentionally cyclic: model/tools, new market observations and financial results returning to the user. This is not a claim that the complete runtime is an acyclic graph.

The map is a proposed design. The current new repository contains the TanStack starter and empty core folder structure. Supervisor scope, deployment concurrency, exact contracts and adapters remain open. Pi is a source reference only; our own harness owns the model/tool loop. [Pi study notes](pi-harness-study.md) preserve the inspected mechanisms and the user's clarification.

Verification on 2026-10-15: JavaScript syntax and graph references checked; all five views and 46 walkthrough steps exercised in the in-app browser. Playback progression, pause, node inspection and navigation were checked through the rendered UI. This verifies the artifact's behavior, not trading or runtime implementation.
