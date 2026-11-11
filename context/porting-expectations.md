# Porting expectations: moving `host-old` into `packages/` and `host/`

We keep building in `host-old/` until the move, which is build plan step 10.1. This file is what 10.1 must
do, so nothing about it is decided in a hurry. Add to it whenever a step shows something the move should
fix. Nothing here runs yet.

The code is not throwaway. The move is where it becomes what it was always meant to be: open to new
modes, threads and agents without edits spread across files.

## Before the first file moves

- [ ] **Scan for duplicate code** with a real copy detector, across `host-old/src` and the shipped threads.
      Each copy is merged, or written down with why it stays.
- [ ] **Scan for dead code:** exports, files and dependencies nothing uses. Delete them rather than move them.
- [ ] **Scan for rules spelled in many places:** the same check or the same variant name in more than one
      file. Each gets one owner.
- [ ] **Draw the import graph** of `host-old/src` and mark every cycle and every import that breaks
      `packages/README.md`'s rules. Decide each before moving.
- [ ] **Plan the folders first.** `packages/README.md`'s tree is updated before any file lands. Every folder
      has one reason to change. Every file in `host-old/src` has a named destination, or is listed for deletion.
- [ ] **Name what will expand,** using the list below, and check the folder plan gives each a place to grow.
- [ ] **Measure the baseline:** test count, suite time, `as` casts, spelled-out state lists and copies found.
      The move may not make any of them worse.

## What will expand

Adding one of these should be one new file or folder, one spec page, and one line in a registry.

| What grows | Today | Expected shape |
|---|---|---|
| Portfolio modes | `host-old/src/modes/`, and `fill.js` for their money | one file per mode, under one registry |
| Threads | `threads/` | no host change for a new thread |
| Kill reasons | `REASONS` in `trading/kills.ts` | stays a registry |
| Agents and their tools | `agents/` | one folder per agent; tools come from manifests |
| Studio blocks | `reflex/` | core blocks and thread blocks through one palette |
| Asset and chain support | `12.3` | thread-side, behind `sign` |
| Panels | `threads/ui` | no host change for a new panel |
| Journal entry types | `trading/journal.ts` | each with one owner |
| Migrations | one file, `migrations.ts` | one file per step |

Check this table against the code when the move starts. It will have grown.

## Modularity

- [ ] **One owner per variant.** No code outside a variant's own file branches on its name. A rule test holds this.
- [ ] **Registries over `if`s.** A new variant is an entry. A variant with no entry is refused.
- [ ] **Interfaces come from two real users.** Don't shape an interface around variants nobody has built.
- [ ] **Settings live with what they apply to.** A setting that means nothing for some variants doesn't sit above all of them. `trade.sides` was this mistake.
- [ ] **Packages never import each other.** `kernel` sits under them, and `host` wires them, as `packages/README.md` says.
- [ ] **Imports go through `index.ts`,** and each package's surface stays small enough to read.
- [ ] **Plain functions for sums,** with no storage, clock or reads, so a test and a paper orb run the same ones.
- [ ] **Decide where the runner lands:** 6.10's engine, in a worker, and each mode's test part.
- [ ] **Decide where modes land.** `sandbox` and `tradespace` both need them, and neither may import the other, so `packages/modes` under both, like `kernel`, is the first candidate.

## How files move

- [ ] **Move, then change, never both.** A commit that moves a file changes nothing about what it does.
- [ ] **From the bottom up:** what has no dependencies first, so each package works as it fills.
- [ ] **Tests move with their code,** and mirror `src`.
- [ ] **Each move is one commit,** with the whole suite green and the same test count.
- [ ] **Each file keeps its write-up:** Today, Was, Spec and Owns, updated as it lands. `tests/rules.test.ts`'s allowance shrinks as `Today` lines go.
- [ ] **Every file cites its source,** and nothing fake lands in `src`.
- [ ] **Casts and spelled-out lists only go down.**

## Things already known to fix

- [ ] `reflex.ts` and "engine" are misnamed.
- [ ] Two table owners remain, along with stored JavaScript blocks.
- [ ] The host stopping should be a kill.
- [ ] `migrations.ts` becomes one file per step.
- [ ] `fill.js` holds both shared pricing and each mode's money: split them once a second mode exists.
- [ ] The thread kit is rebuilt from source strings in `threads/kit/build.ts`: check that still suits a package.
- [ ] A kind has one mode today, so `trade` carries no `mode`. Add it with the first kind that has two.
- [ ] `threads/manifest.ts` still ties `marks`, `funding` and `sized_quotes` to kinds: move each to the mode that needs it.
- [ ] `declaresOrder` and `simulatesOrder` ask across a thread's modes: make them per mode once a second mode exists.
- [ ] Release manifests stored before modes are upgraded when read, in `parseStored`. Drop that once no stored data needs it.
- [ ] Journal entries from before M2a say `pair`, and readers accept it as well as `assets`. Keep that as long as old journals exist.
- [ ] `agx test`'s 8 s per check is close to what a large venue takes to list everything: measure, and give it its own budget.
- [ ] Journal fills and missions from before M2b say `side`, and stored templates and tests say `qty`: readers upgrade them as spot (`StoredDefaults`, `readSetup`, `measuredCosts`). Keep that as long as old rows exist.
- [ ] The test engine (`reflex/backtest-impl.ts`), the paper venue and `fill.js` still simulate spot's fields: they become each mode's test part in 6.10. The rules test lists every file outside `modes/` that names a side, and that list only shrinks.
- [ ] `fault-dex` quotes every asset at $1, so its tests can write a policy limit in USD as units. Keep the fixture's prices that plain.

## When it is done

- [ ] `host-old/` is deleted, and nothing refers to it: code, docs, the build plan's file names or the write-ups.
- [ ] The suite is at least as large and no slower than the baseline.
- [ ] A new mode has been added as a dry run, touching only what the table above says.
- [ ] Docs' "Built" notes and paths are true.
- [ ] Every box above is ticked, or says why not.
