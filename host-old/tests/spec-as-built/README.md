# The spec as built

**The pages as they stood when `host-old` was built**, so the old host is held to the spec it was written to, while `docs/` describes the new design.

| File | Frozen | Read by |
|---|---|---|
| `spec.mdx`, `bus.mdx` | the thread spec and the bus page, at commit 0ae8191 | the thread tests |
| `state-machine.mdx`, `permutations.mdx` | the two law pages, before build plan 6.1d rewrote them for missions that explore and go live | `machine.test.ts`, `permutations.test.ts` |

They are not frozen word for word. Where host-old itself changes, as in build plan 6.2e when the old kit, MCP and the old subjects went, these pages are edited to follow it, so they keep describing the host the tests run. They never follow `docs/`.

These files go when `host-old` goes (build plan 10.1b).
