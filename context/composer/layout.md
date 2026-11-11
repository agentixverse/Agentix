# The composer's files and API

**Proposed, for your approval before any code is written.** It says where each file goes, which spec page each one answers to, and the few calls the parts make to each other.

## Why

The core never does IO. It is handed an event, and it hands back what it needs or what it wants sent. The host does the sending. Protocol libraries are built this way (h11 in Python, quinn-proto in Rust), because a core with no IO is one you can test by feeding it inputs.

It also solves a real problem: WebAssembly can't wait on a JS promise in the middle of a call. So "gather, then run" can't be the composer calling a tool and waiting. It is the composer saying "I need these answers", and being called again with them.

## The files

```text
packages/
  spec/                       what the docs show and the code imports
    schemas/                  item · message · error · thread-manifest · strategy   (.schema.json)
    cases/<page>/<name>.json  one case: a strategy, events in, asks expected out, the rules it proves
    rules.test.ts             reads each page's rules; fails on a test naming a rule that doesn't exist

  composer/                   the Rust crate, built to wasm32-unknown-unknown
    agx.json                  its manifest: the bindings it is granted
    src/
      lib.rs                  the five calls below, as wasm exports
      file.rs                 the strategy file: its types, and the schema check
      tree.rs                 numbers, addresses, and the tree as selectable elements
      select.rs               selectors
      connection.rs           value, room, function; the four names; the wake rules
      formula.rs              CEL: compile, `$()`, the three checks, the cost count
      check.rs                the checks at every edit
      mailbox.rs              the queue, and merging a room's waiting messages
      cycle.rs                the seven steps
      instance.rs             explorations and runs: block states and stores
      block/                  logic · listen · order                  one file each
      group/                  line · if · all                           one file each
      channel.rs              the three messages and the four tools
      trace.rs                one line per block per cycle
    tests/
      cases.rs                runs every file under spec/cases

  sandbox/src/
    kit/thread.js             `agentix:thread`
    bindings/composer.js      the shim that does the composer's IO: bus, storage, trade
```

| File | Answers to |
|---|---|
| `spec/schemas/strategy.schema.json`, `composer/src/file.rs` | [the strategy file](../../docs/reference/composer/strategy-file.mdx) |
| `tree.rs`, `select.rs`, `block/`, `group/`, `instance.rs` | [blocks](../../docs/reference/composer/blocks/overview.mdx) |
| `connection.rs` | [connections](../../docs/reference/composer/connections.mdx) |
| `formula.rs` | [CEL](../../docs/reference/composer/cel.mdx) |
| `check.rs`, `mailbox.rs`, `cycle.rs`, `trace.rs` | [the harness](../../docs/reference/composer/harness.mdx) |
| `channel.rs` | [the agent channel](../../docs/reference/composer/agent-channel.mdx) |
| `instance.rs`, for explorations and runs | [the interface](../../docs/reference/composer/interface.mdx) |
| `kit/thread.js`, the other schemas | [rooms and tools](../../docs/reference/threads/rooms/overview.mdx), [the kit](../../docs/reference/threads/manifest.mdx) |

One file per block and per group, so a new block is a new file and nothing else moves.

## The API

### The composer: five calls

Everything crosses the wasm boundary as JSON.

| Call | Takes | Gives |
|---|---|---|
| `check(file)` | a strategy file | a report: passed, or each refusal with its block's number and reason |
| `load(file, saved)` | a strategy file, and the last commit if there is one | the rooms to join, each with its `last` |
| `take(event)` | one event | nothing: it goes in the mailbox |
| `next()` | nothing | a step, below |
| `answer(answers)` | the gathered answers, each an output or an error | a step |

A step is one of three things:

| Step | Means | The shim then |
|---|---|---|
| `idle` | the mailbox is empty | waits for the next event |
| `gather` | a list of calls, each with its tool, input, id and deadline | makes them, and calls `answer` |
| `commit` | what to save, and what to send | saves, then sends, then calls `next` |

So one cycle is: `take`, `next`, perhaps one `gather` and `answer`, then `commit`.

### What a test does

The same five calls, with no host at all:

```text
load(file)  →  take(bar 14:00)  →  next()  = gather [indicators.sma …]
answer([142.7])                 =  commit { send: [open …] }
```

A case file is exactly that: the file, the events and answers in, and the steps expected out.

### The kit: `agentix:thread`

As [the thread spec](../../docs/reference/threads/manifest.mdx) gives it: `thread`, `publish`, `subscribe`, `call`, `Says`.

### The scout: four tools

As [the agent channel](../../docs/reference/composer/agent-channel.mdx) gives them: `select`, `read`, `fill`, `set`. Each becomes an `agent` event through `take`.

## The order to build in

Each step ends with cases that pass.

| # | Build | Proves |
|---|---|---|
| 1 | `spec/`: the schemas, and the test that reads the rules | the docs and the code share one source |
| 2 | `file.rs`, `tree.rs`, `select.rs` | a file loads, and a selector finds its blocks |
| 3 | `formula.rs`, `check.rs` | a bad strategy is refused with a reason |
| 4 | `mailbox.rs`, `cycle.rs`, `block/logic`, `group/line` | one bar passes through one line |
| 5 | `connection.rs`, with `gather` | a function is gathered before the run |
| 6 | `order`, `if`, `all`, `instance.rs` | a trade opens, is guarded and closes, in a replay |
| 7 | `kit/thread.js`, `bindings/composer.js` | the same replay, in workerd, against a mock thread |
| 8 | `listen`, `channel.rs` | a block asks the scout, and a late answer is a no |
