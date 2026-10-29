# Agentix spec → moved to `docs/`

The docs are now the source of truth for the design. This file used to hold the full spec (draft 1, 2026-10-27); every section now lives in the docs, so there is one copy that can't drift.

Run them locally with `npm run docs` (http://localhost:3333). Check them with `npm run docs:check`.

| Old section | Now in |
|---|---|
| 0. The naming rule | `docs/project/words.mdx` |
| 1. The bounds | `docs/concepts/how-it-fits.mdx` |
| 2. The tradespace and the studio | `docs/concepts/strategies.mdx` |
| 3. The sector | `docs/concepts/sector.mdx` |
| 4. Orbs and threads | `docs/concepts/threads.mdx`, `docs/threads/*` |
| 5. Market data and the tape | `docs/concepts/tape-and-clock.mdx` |
| 6. Strategies | `docs/concepts/strategies.mdx` |
| 7. Policy | `docs/concepts/policy.mdx` |
| 8. Agents and missions | `docs/concepts/agents.mdx` |
| 9. The door and actions | `docs/concepts/door.mdx` |
| 10. Schema sketch | `docs/project/schema.mdx` |
| 11. How this closes the root causes | `docs/project/root-causes.mdx` |
| 12. Open questions | `docs/project/open-questions.mdx` |

The interactive map (`context/architecture/agentix-map.html`) follows the docs.
