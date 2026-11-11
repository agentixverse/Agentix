# The composer: working folder

**The design is in the docs. This folder holds only what is still being worked out.**

| File | Holds |
|---|---|
| [todo.md](todo.md) | everything left: to do, to decide, to check |
| [layout.md](layout.md) | the proposed files and API, waiting for your approval |

## Where the design is

| # | Part | Page |
|---|---|---|
| — | The whole, its settled decisions and its rules | [the composer](../../docs/concepts/composer.mdx) |
| 1 | Rooms and tools | [rooms and tools](../../docs/reference/threads/rooms/overview.mdx), [the thread spec](../../docs/reference/threads/manifest.mdx) |
| 2 | Connections | [connections](../../docs/reference/composer/connections.mdx) |
| 3 | Blocks | [blocks](../../docs/reference/composer/blocks/overview.mdx) |
| 4 | CEL | [CEL](../../docs/reference/composer/cel.mdx) |
| 5 | The harness | [the harness](../../docs/reference/composer/harness.mdx) |
| 6 | The agent channel | [the agent channel](../../docs/reference/composer/agent-channel.mdx) |
| 7 | The interface | [the interface](../../docs/reference/composer/interface.mdx) |
| 8 | The strategy file | [the strategy file](../../docs/reference/composer/strategy-file.mdx) |

How every page is laid out, how a rule is cited, and how far along each page is: [how to read the spec](../../docs/reference/conventions.mdx).

## Sources read

- `workerd.capnp`, version 1.20260817.1
- GitHub, on 2026-11-10: `cel-rust/cel-rust`, `ponix-dev/cel-core`
- `context/samples/composer/index.html`, the sample page. It still shows each tool answer as its own event; the harness now gathers them inside one cycle
- `context/notes/A Working Note.md`
- `agentix-retarded/host/src/types/strategy-blocks.ts`, `agentix-retarded/app/src/components/molecules/mission-icon.tsx`
- `host-old/src/sandbox/sandboxes.ts`, `host-old/src/threads/kit/broadcast.js`
