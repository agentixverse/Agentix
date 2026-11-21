# Task card: docs-9.1, the docs agree with 9.1 as built

**Owner:** Worker 5 · **Worktree:** `/Users/kelvx/Dev/projects/hackathons/agentix-docs91` · **Branch:** `docs/9.1` (from main; docs only) · **Notes:** `context/workers/notes/docs-9.1.md` (main checkout) · **Written by the manager, 2026-11-21.**

## What it is

9.1 is built on `step/9.1-app` (`7f4c18e`, read it with `git -C /Users/kelvx/Dev/projects/hackathons/agentix-91 show` or read the files there; don't edit that worktree). Make the docs say what it does, and nothing it doesn't.

What 9.1 does (the plan and the Master's confirmation are at the end of `context/reports/9.1.md`):
- One origin, split by request kind (`host-old/src/api/server.ts`, `appResponse`/`isPageLoad`).
  - A file inside `app/dist` is served on GET and HEAD, and a missing `/assets/` path is 404.
  - The app shell is served only to a GET page load: `Sec-Fetch-Dest: document`, or no `Sec-Fetch-Dest` with `Accept: text/html` and no Bearer token.
  - Everything else gets the API's bare routes, unchanged, and `/health` and `/ready` always answer JSON.
  - Headers: `frame-src 'none'` and `no-store` on the shell, `nosniff` on files.
- The host logs the address `http://127.0.0.1:<port>/#token=<token>` at start (`host.ts`).
- The app keeps the token in `sessionStorage` only, strips the hash, and clears the token on any 401, which shows `/welcome`.

## Milestones

- [ ] **P1.** Grep `docs/` for where the app is served, the token, the printed address, `/api`, frames and CSP (start with `docs/concepts/how-it-fits.mdx:83`, `docs/reference/app/*.mdx` and the security pages). For each sentence, write in your notes whether it matches, and fix the ones that don't. Don't add docs for things 9.1 didn't build. Run `docs:check`. Report the list of changes. **STOP.**
