# System, orbs and threads: a plan (draft for the owner, 2026-11-30)

Status: **proposal, nothing built.** Answer first, then the plan, then the steps once approved.

## The answer: the Scout is system, not a thread

What the code and the data say today:

| Fact | Where |
|---|---|
| The host treats `scout`, `user` and `journal` as its own handles: "no thread provides them, so none is installed". | `host-old/src/composer/runtime.ts:346` (`HOST_HANDLES`) |
| No scout release is installed. The installed threads are paper-net, paper-dex, truemarkets-uat, binance-testnet and indicators. | `.data/releases` |
| The spec says the opposite: "the Scout is a thread", and files declare `"scout": { "thread": "scout" }`. | `docs/reference/composer/agent-channel.mdx` |
| So every strategy declares a thread that doesn't exist, and the Tool surface lists it beside real threads. | strategy #1, `uses.scout` |
| The composer already has names nobody declares: `now`, `state`, and asks addressed `to: "scout" / "user" / "journal"`. | `packages/composer/src/check.rs:115`, `runtime.ts` |
| The Scout's budget is the sector's, not a thread's. | `host-old/src/agents/template.ts:101` (`budgetLeft(d, "scout", sectorId)`) |

So three kinds of things already exist, but the spec names only two. The Scout is a role in the firm that the host runs. It is not code someone installs.

## The three kinds

| Kind | What it is | Who builds it | How a strategy gets it | Examples |
|---|---|---|---|---|
| **System** | The host itself: its law, its clock, its record, and the firm's roles | The host ("government") | Always there; never declared | time, the journal, the strategy's own identity, state and missions, you, the Scout |
| **Orb** | An account: money, plus its venue's rooms and tools | The orb's network thread and extensions | `uses`, by orb id | `"main": { "orb": 1 }` |
| **Thread** | Installed code: data, compute, channels | Thread authors | `uses`, by name | indicators, news, telegram |

The idea is borrowed from three systems that already work this way:

- **The EVM:** `block.timestamp`, `msg.sender` and `tx.origin` are always present, read-only and deterministic on replay. Contracts you call are named by address. Here, system is the globals, an orb is an account address, and a thread is a contract.
- **POSIX:** the kernel's calls, then devices, then programs. Nobody "installs" the clock.
- **The Kubernetes downward API:** a pod reads its own identity (name, namespace, limits) from the platform, not from a sidecar.

Rules that follow:

1. **System is never declared.** It is the same for every strategy and can't be swapped. Declaring it (`uses.scout`) is refused.
2. **System replays deterministically.** In a test, `now` is the bar's time. The Scout answers by the test's setting (yes to every entry, or its recorded answers), the setting the Test panel already shows. The `in_test` on `uses.scout` moves out of the file and into the test run.
3. **Money moves only through an orb.** System tools never move money (memory: host is government, threads build).

## What system holds (first cut)

One reserved name in CEL and tools, `sys`:

| Area | Values (read) | Tools (call) |
|---|---|---|
| Time | `sys.now` (the cycle's time; the bar's time in a test) | none |
| Self | `sys.mode` (`test` / `paper` / `live`), `sys.deployment` (id or null), `sys.version` (hash), `sys.sector`, `sys.orbs` (handle → `{ id, name, network }`) | none |
| State and missions | `state` (as today), `sys.mission` (the open one: id, opened at), `sys.missions.open` | none |
| The journal | a room, `sys.journal`, with the strategy's own entries, filterable by type | `sys.journal.note` (a note, no money) |
| The firm's roles | none | `sys.scout.ask`, `sys.scout.notify`, `sys.user.ask` (an approval) |
| Law | `sys.kills` (standing kills over its scope), `sys.budget.scout` (asks left) | none |

## What changes, by layer

- **Composer (Rust):**
  - `check.rs` reserves `sys` in the root scope, types its fields and accepts `sys.*` tools.
  - A `uses` handle named `sys`, `scout`, `user` or `journal` is refused with a new code.
  - `now` stays as an alias of `sys.now` for one version, with a warning, then goes.
- **Host:** `HOST_HANDLES` becomes one system provider. It fills `sys.*` each cycle, answers `sys.*` tools and serves `sys.journal`. The Scout's machinery inside is unchanged.
- **Docs (source of truth):**
  - A new page, Reference → Composer → **System**.
  - `agent-channel.mdx`: the Scout is system, called with `sys.scout.ask`.
  - `uses-inputs-rooms.mdx`: two kinds of `uses` (orb, thread); system isn't declared.
  - `cel.mdx` (`sys.now`), `codes.mdx` (the new refusals), the glossary.
- **UI:**
  - The Tool surface gets three groups: **System** (a fixed, read-only list saying what each part is), **Orbs** (by id) and **Threads**.
  - The capability editor lists only orbs and threads.
  - Flow cards read `sys.scout.ask` as "Ask the Scout".
- **Migration** (one pass on template versions, as with orb ids):
  - drop `uses.scout`;
  - rewrite `scout.ask` / `scout.notify` → `sys.scout.*`;
  - rewrite `now` → `sys.now`.

## Owner decisions (2026-11-30)

1. **The name is `sys`.**
2. **Strategies may write to the journal.** `sys.journal.note` writes an info entry: its text plus optional fields, attributed to the strategy (`by: composer`) and to its mission when one is open. Strategies may not write the host's own types (`reconcile.*`, `deployment.*`, …).
3. **`sys.now` replaces bare `now`.** The migration rewrites every saved file in one pass, so there is no period where both work and no alias. A file that still says `now` is refused with a code telling it to write `sys.now`.
4. **Indicators stays a thread.** It is one, so the question was unneeded.

## Steps, once approved

1. Docs: the System page and the edits above.
2. Composer: reserve `sys`, the types, the check and its tests.
3. Host: the system provider, plus the migration of saved files.
4. App: the Tool surface groups, the editor, the cards.
5. Suites: the composer, then the host and the app (one full suite each).
