# Pi harness source study

2026-10-15 · reference study, not an integration or runtime verification.

**User clarification:** Pi is source material for understanding mechanisms. Agentix will implement its own harness; Pi is not a runtime dependency. The original adoption framing below has been replaced with implementation lessons. See the [Agentix flow map](agentix-flow.html) for the actual proposed application flow.

## Reference checkout

- Requested upstream: `https://github.com/badlogic/pi-mono.git`.
- Current canonical repository named by the checkout: [earendil-works/pi](https://github.com/earendil-works/pi).
- Local reference: `/private/tmp/agentix-pi-reference-20261015`.
- Snapshot: `6a1f799b675c8cb98320b71ff7ee44f160fe8d66`, one commit, verified shallow clone (`--depth 1 --single-branch`).
- Inspected package manifests identify agent-core and durable as version `1.2.0`, under `@earendil-works`. Older search results use `@mariozechner`; do not mix their APIs with this snapshot.
- The reference has an MIT license. No upstream source was copied into Agentix, dependencies installed, model invoked or credentials loaded. The reference checkout stayed clean.

Temporary references can disappear. Links below use the pinned upstream commit so the reading can be recovered.

## 1. Pi contains more than one relevant runtime

| Component | What the inspected code does | Relevance to Agentix |
| --- | --- | --- |
| `pi-ai` | Model/provider API, message/stream types, validation utilities and model collections. Its root exports separate provider factories and compatibility APIs. | Reference for separating our model-access boundary from the rest of the application. |
| `pi-agent-core` | Stateful in-memory agent, model/tool loop, events, queues and cancellation. | A compact reference for implementing our own supervisor loop. Persistence and application admission remain explicit responsibilities. |
| `pi-coding-agent` | Composes agent-core with a coding-oriented session, canonical history, compaction/retry, resources, tools and extension behavior. | Reference for canonical session projection and lifecycle; its coding-specific defaults belong to Pi. |
| `pi-durable` | Conversation storage, durable submissions, checkpointed generation/tool tasks and committed views. Built directly on pi-ai and Chord. | Reference for our own durable admission and interrupted-work handling. Its API is explicitly experimental. |

The coding-agent SDK constructs `Agent` from agent-core. Durable's `GenerationTask` instead implements generation as a checkpointed task. These are separate paths through the codebase, not one mandatory stack.

Sources: [agent-core package](https://github.com/earendil-works/pi/blob/6a1f799b675c8cb98320b71ff7ee44f160fe8d66/packages/agent/package.json), [SDK construction](https://github.com/earendil-works/pi/blob/6a1f799b675c8cb98320b71ff7ee44f160fe8d66/packages/coding-agent/src/core/sdk.ts#L411), [durable generation](https://github.com/earendil-works/pi/blob/6a1f799b675c8cb98320b71ff7ee44f160fe8d66/packages/durable/src/harness/generation.ts).

## 2. What makes the small agent tick

The `Agent` object retains the transcript, executable tool set, model/thinking configuration, steering/follow-up queues and active run/abort state. A new `prompt()` runs against that existing state; it does not create another agent for each call point.

```text
Admit input to the existing Agent
  → append input and declare tool changes
  → prepare the request
  → transform application context
  → convert messages into model-facing form
  → stream a model response
  → validate requested tool arguments and run preflight hooks
  → execute tools and finalize their results
  → append tool results to the transcript
  → decide whether to continue
  → admit steering, or follow-up when the run would stop
  → another model turn, or settle the run
```

The provider stream function is injected. The core does not choose an Agentix model, construct a tradespace or start a strategy scheduler. Tool executors are ordinary supplied functions; being a Pi tool does not make a function an isolated thread workload.

Sources: [Agent](https://github.com/earendil-works/pi/blob/6a1f799b675c8cb98320b71ff7ee44f160fe8d66/packages/agent/src/agent.ts), [loop](https://github.com/earendil-works/pi/blob/6a1f799b675c8cb98320b71ff7ee44f160fe8d66/packages/agent/src/agent-loop.ts#L165).

## 3. Scheduling details that matter

| Mechanism | Actual behavior in the inspected source | Application consequence |
| --- | --- | --- |
| Busy `prompt()` | Rejects a second prompt while a run is active. | Our admission path must select queue, steer, reject or await behavior explicitly. |
| Steering | Enters at a loop boundary after the current tool batch. | It does not interrupt or undo an already executing financial operation. |
| Follow-up | Waits until no tool continuation/steering keeps the current run going. | Good for queued subsequent work; it is not a protective reflex scheduler. |
| Parallel tools | Default. Preflight is sequential, allowed executors then run concurrently. | Financial account arbitration still belongs at Agentix's shared execution boundary. |
| Sequential override | One sequential tool forces the whole model-issued batch to run sequentially. | Useful local ordering, not a lock across agents, processes or separate requests. |
| Events vs transcript | Parallel completion events follow completion order; tool-result messages retain model source order. | Displayed progress order and transcript order are intentionally different. |
| Abort | Sends a signal; supplied executors must cooperate. | An aborted model run cannot be treated as proof that a venue action did not happen. |
| Settlement | Agent event listeners are awaited; idle waits include final listeners. | A slow delivery listener can extend a run. Persist/publish application outcomes independently of a slow UI consumer. |
| Truncated model output | Tool calls from a length-truncated answer are failed without execution. | Useful protection against acting on incomplete generated arguments. |

The core validates arguments before `beforeToolCall`, then uses the validated argument object in execution. A hook can mutate that object, and the core does not revalidate afterward; a matching upstream test explicitly covers this behavior. Agentix must still validate the final admitted command at its action boundary. Durable's tool path does validate again after its argument-rewriting hooks.

Nested core calls can use `runToolCall()` to pass through the same validation/hooks. Calling an executor directly bypasses that route. The caller owns correct use; this is not an OS security boundary.

Sources: [execution and hooks](https://github.com/earendil-works/pi/blob/6a1f799b675c8cb98320b71ff7ee44f160fe8d66/packages/agent/src/agent-loop.ts#L508), [argument preparation](https://github.com/earendil-works/pi/blob/6a1f799b675c8cb98320b71ff7ee44f160fe8d66/packages/agent/src/agent-loop.ts#L709).

## 4. Persistent history is separate from model context

The small `Agent` owns in-memory messages. Its `sessionId` is forwarded to provider calls; setting it does not itself persist the conversation.

The coding-agent's `SessionManager` keeps an append-only JSONL entry tree with parent/leaf identity. It reconstructs the active branch, applies context edits and compaction, and projects that into the messages supplied for the next request. `AgentSession` installs hooks around the core and persists finalized messages. Its request preparation reloads this canonical session projection, so directly replacing an agent's message array is not equivalent to changing persisted history.

Compaction retains underlying history while changing the model-facing projection. For Agentix, exact exposure, current permissions, pending decisions and financial receipts must be read from authoritative application state. Their correctness must not depend on whether a narrative summary remembers them.

Pi's SDK defaults to discovered workspace resources, user configuration, persisted sessions and coding tools. It supports explicit replacement of those services. The lesson for our own harness is to make tool admission, context/resource policy and storage configuration explicit. The Pi factory is studied as an example; Agentix will not call it.

Sources: [SDK](https://github.com/earendil-works/pi/blob/6a1f799b675c8cb98320b71ff7ee44f160fe8d66/packages/coding-agent/src/core/sdk.ts#L191), [canonical request projection](https://github.com/earendil-works/pi/blob/6a1f799b675c8cb98320b71ff7ee44f160fe8d66/packages/coding-agent/src/core/agent-session.ts#L788), [session projection](https://github.com/earendil-works/pi/blob/6a1f799b675c8cb98320b71ff7ee44f160fe8d66/packages/coding-agent/src/core/session-manager.ts#L476).

## 5. The durable runtime is particularly relevant to our earlier concerns

Durable adds explicit application-like machinery around conversations:

- `submit()` admits an input durably. Reusing a `requestId` returns the existing submission.
- A conversation inbox records steering/follow-ups. Display-only entries can be committed without asking the model for a response.
- Generation and tool work are persisted tasks with checkpoints. Opening storage reconciles surviving tasks; the scheduler resumes admitted work.
- The tool path commits final arguments and replay policy before calling the executor.
- After interruption, a tool reruns only if the stored policy and current implementation both say replay is safe. Otherwise it returns an interrupted result acknowledging that execution may have partly happened.
- Atomic commits can combine transcript entries, task transitions and typed documents. Observable views are derived from committed state.
- Canceling a caller's wait and aborting the actual work are separate actions.

That is relevant to waiting decisions, host restart and duplicate requests. It does not solve venue idempotency or complete a financial transaction exactly once. A replay-safe adapter with external effects still needs a stable operation identity and a way to recover the actual venue result.

Pi's documented storage model assumes one process owns a store and does not provide cross-process locking. Its API is experimental. Registry/tool changes can affect later phases or recovered calls. Our own implementation needs explicit workload/dependency authority and state ownership; these Pi defaults illustrate questions we must answer.

Sources: [durable documentation](https://github.com/earendil-works/pi/blob/6a1f799b675c8cb98320b71ff7ee44f160fe8d66/packages/durable/README.md), [tool intent/recovery](https://github.com/earendil-works/pi/blob/6a1f799b675c8cb98320b71ff7ee44f160fe8d66/packages/durable/src/harness/tool.ts#L119), [session commit owner](https://github.com/earendil-works/pi/blob/6a1f799b675c8cb98320b71ff7ee44f160fe8d66/packages/durable/src/session/session.ts#L112).

## 6. Implementation lessons for our own harness

| Pi mechanism studied | Question for Agentix's own implementation |
| --- | --- |
| Model/tool loop | How do we bound a run, prepare each request, execute permitted tools and settle an invocation? |
| Steering and follow-up | Which incoming requests queue, which change the next turn, and which require explicit cancellation? |
| Canonical session projection | How do we combine continuing memory with fresh financial facts without treating summaries as authoritative state? |
| Durable submissions and tool checkpoints | What is committed before an action, how does a caller reacquire its result, and what happens after interruption? |
| Tool replay policy | How do we distinguish safely repeatable work from an unresolved external effect using our financial operation identity? |

The next useful prototype would implement a fake decision request through our own harness: repeated call points keep context; a second request queues explicitly; restart preserves or honestly interrupts pending work; the answer resumes only the originating strategy continuation. Pi's source is a reference for the mechanisms, not a component in that prototype.

## 7. Fit to our three existing scopes

```text
Sandbox strategy block requests a decision
  → Agentix admits request + origin + allowed routes + current scope
  → Harness addresses the same logical supervisor conversation
  → Our harness prepares context, calls the model and processes permitted tool results
  → Agentix validates and records the decision result
  → Sandbox resumes that block's recorded continuation
  → Any financial action crosses tradespaces execution
  → Configured financial thread executes and authors its outcome
```

Harness may retain supervisor transcript/runtime records. Tradespaces owns accounts and user-visible activity. Our harness events are inputs to that activity projection; they do not create another top-level activity domain. Sandbox still owns thread/strategy workload isolation and its shared spawner.

The supervisor need not call a model continuously while markets are quiet. The host can retain its logical identity/history and invoke it for admitted events. Independent deterministic reflexes continue without passing every observation through the model. Exact supervisor scope remains open; Pi's conversation identity is a mechanism, not a decision to create a new agent for every block or mission.

## Reading coverage and limits

Fully read the reference root README/AGENTS/license, agent-core `agent.ts`, `agent-loop.ts`, `types.ts`, `stream-fn.ts` and index; the coding-agent SDK implementation/documentation and explicit-configuration example; the durable README and `harness.ts`/`inbox.ts`. Read selected source sections for coding-agent session construction, canonical projection, persistence and tool/restart execution; inspected the generation/session entry points, ai public exports and selected test cases/names. Proxy transport, individual model providers, extension/MCP internals, the full durable scheduler/storage implementations and CLI/TUI are not comprehensively reviewed.

No upstream tests or builds were run and no installed runtime was exercised. Source observations and upstream test code are evidence of design/implementation, not passing local runtime checks. Bun behavior, package availability at this exact snapshot, migration and production correctness remain unverified. Agentix source and dependencies are unchanged; only this study note was added.
