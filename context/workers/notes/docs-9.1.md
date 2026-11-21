# Notes: docs-9.1

## Now

P1 done 2026-11-21. 9.1's code (`agentix-91` `7f4c18e`, read-only) checked against every sentence in `docs/` about serving, the token, the printed address, `/api`, frames and CSP. Two sentences fixed, in two files on `docs/9.1` (`agentix-docs91` worktree); `docs:check` exit 0. Reported; **STOP**.

## Facts found

9.1 code (all verified today, `agentix-91` `7f4c18e`):
- Serving: `appResponse`/`isPageLoad` (`host-old/src/api/server.ts:582-640`). Files first on GET/HEAD (`:603`); HEAD never gets the shell (`:608`, G2); missing `/assets/` is 404 JSON (`:631`); page = GET with `Sec-Fetch-Dest: document`, or absent with `Accept: text/html` and no Bearer (`:589-598`, G2); shell gets `frame-src 'none'` + `no-store` (`:622-625`, `:636`), files `nosniff` (`:624`, G3). `/health` and `/ready` always JSON (`:652-657`).
- The host logs `http://127.0.0.1:<port>/#token=<token>` at start: `host-old/src/composition/host.ts:263`.
- App: token from the fragment into `sessionStorage` only (`app/src/api/token.ts:9`, `:18`), stripped (`app/src/api/client.ts:30`), clears on any 401 and navigates to `/welcome` (`app/src/client.tsx:10-12`); `/welcome` is glossary slides plus "No token here — open the address the host printed to reach your own machine." (`app/src/routes/welcome.tsx:78`).
- Master's confirmation (2026-11-21, end of `context/reports/9.1.md`): one origin split by request kind (not `/api`); G1 files GET/HEAD + `/assets/` 404, G2 page rule, G3 headers.

Per-sentence audit of `docs/`:
- `docs/concepts/how-it-fits.mdx:83` (the local-API paragraph) — sentence by sentence:
  1. "The UI is one client of a local API, on `127.0.0.1` only." → MATCHES (server.ts:648 `hostname: "127.0.0.1"`).
  2. "Being local isn't permission… only you can read `api.token`." → MATCHES (unchanged by 9.1).
  3. "The app gets the token from the address the host prints when it starts: `http://127.0.0.1:<port>/#token=<token>`." → MATCHES (host.ts:263).
  4. "The token is in the part after `#`, which a browser never sends to any server." → MATCHES (unchanged).
  5. "The app keeps it for that tab only" → MATCHES (`sessionStorage`, token.ts:18).
  6. "removes it from the address bar" → MATCHES (api/client.ts:30).
  7. "sends it as `Authorization: Bearer <token>` on every call" → MATCHES (unchanged).
  8. "A call without it gets `401`, and the app's first screen says to open the address the host printed." → DIDN'T MATCH 9.1: a 401 now clears the token and shows `/welcome` (client.tsx:10-12). Fixed to: "A call without it gets `401`; the app clears the token and shows `/welcome`, which says to open the address the host printed." (Matches welcome.tsx:78.)
  9. "Only `/health` and `/ready` are open" → DIDN'T MATCH 9.1: the shell and static files are also served without the token (server.ts:600-640). Fixed to: "Only `/health` and `/ready` answer API calls without the token — the app's own shell and files are served too, and carry none of your trades".
  10. "Nothing can be changed until the door is open… `command_id`" → MATCHES (unchanged).
- `docs/reference/app/screens.mdx` — describes 9.2a–e and Note defers appropriately; 9.1's own screens aren't claimed built or not here. No change.
- `docs/project/app-ui.mdx:6` — "Nothing here is built." → DIDN'T MATCH: 9.1 built the frame, sector and orb screens, welcome and settings. Fixed: "What this page describes (the mission sidebar) is not built yet; the frame, sector and orb screens, welcome and settings are (9.1)."
- `/api` prefix (old app's `baseURL: "/api"`): docs say nothing about an `/api` prefix. No sentence to fix (9.1's plan says the `/api` prefix shape is superseded; nothing to remove).
- Frames/CSP: no docs sentence claims headers. `thread-ui-plan.mdx` "frame" is the panel sandbox design (phase 13, unbuilt) — plan, not a 9.1 claim. No change.
- Security pages: `docs/project/state-machine-checks.mdx:26` (randomness; matches) and `trust-and-panels.mdx:20` (panels; unbuilt phase 13, "theme tokens" unrelated to auth). No change.

## Tries

none — docs-only; grep + read, then two single-line edits (one file at a time, diffed).

## Helper

Not called — no verdict in doubt; every claim has a code anchor (file:line) from today's reads.

## Lessons

- The "one origin split by request kind" rule means "a call without it gets 401" is no longer simply true for browsers: page loads get the shell (which has no data). Docs edits must keep the data-plane/API reading of "open" precise.
