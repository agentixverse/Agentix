# Thread UI v1 Spec (Manager + Master Ruling, 2026-11-24)

Approved by Master on 2026-11-24, grounded in `context/thread-ui-research.md` (Experiments 1–3) and `docs/project/thread-ui-plan.mdx` (U0). Phase 13 (WASM panel logic + Blitz/GPUI native renderer) remains purely additive on the same contract.

## 1. Manifest & Frozen Package (`agx.json` + `release_hash`)

- Threads declare panels in `agx.json` under `ui`:
  ```json
  "ui": {
    "connect": {
      "html": "ui/connect.html",
      "title": "Connect Binance Testnet",
      "help_url": "https://testnet.binance.vision"
    },
    "card": {
      "html": "ui/card.html",
      "title": "Binance Testnet"
    }
  }
  ```
- Panel files live inside the thread directory (`threads/<name>/ui/*.html`) and are hashed into `release_hash` via `loadRelease(dataDir, hash)` (immutable once trusted; path traversal refused; revoked releases refused).
- `help_url` is optional (`https:` only), rendered by the **React host** outside the iframe (because `<a>` is forbidden inside panels).
- `packages/spec/schemas/manifest.schema.json`: add optional `fields` array on `capabilities.credentials`:
  ```json
  "fields": {
    "type": "array",
    "items": {
      "type": "object",
      "properties": {
        "name": { "type": "string", "pattern": "^[a-z][a-z0-9_]*$" },
        "label": { "type": "string", "minLength": 1, "maxLength": 80 },
        "placeholder": { "type": "string", "maxLength": 120 }
      },
      "required": ["name", "label"],
      "additionalProperties": false
    }
  }
  ```
  Rebuild `@agentix/spec` and declare `api_key` + `api_secret` in `threads/binance-testnet/agx.json`.

## 2. Host Allow-List AST Checker & Canonical Re-Serializer

Never a regex/blocklist sanitizer. Run at **both** scan/install time and serve time:
- Parse HTML with `parse5` and the single `<style>` block with `css-tree`.
- **Caps:** raw HTML ≤ 64 KB, DOM depth ≤ 60, node count ≤ 4,000.
- **Refused tags/attributes (strict allow-list):** refuse `id`, `name`, `style`, `a`, `form`, `meta`, `link`, `img`, `svg`, `iframe`, `object`, `embed`, `script`, `noscript`, `template`, `base`, `input[type=password]`, all `on*` attributes, `autofocus`, `contenteditable`.
- **Allowed binding attributes:** `data-bind`, `data-state`, `data-if`, `data-ask` (rejecting prototype keys `__proto__`, `constructor`, `prototype`).
- **CSS allow-list:** refuse `@import`, `@font-face`, `url(...)`, `image-set(...)`, `attr(...)`, `element(...)`, `paint(...)`, attribute value selectors (`input[value^=...]`), `::before`/`::after` `content:`, `position: fixed`.
- **Canonical re-serialization + round-trip check:** serialize from the parsed AST and re-parse; refuse if the re-parsed tree differs.

## 3. Hardened Bridge & `GET /threads/:hash/ui/:panel`

- Host endpoint `GET /threads/:hash/ui/:panel` reads panel bytes through `loadRelease(dataDir, hash)`, runs the AST checker, and returns JSON `{ title, slot, srcdoc, hash, help_url? }` (`Cache-Control: immutable`). The browser never concatenates untrusted HTML.
- `srcdoc` includes:
  - `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; script-src 'sha256-<bridge-hash>'">`
  - Hashed host `<script>` placed **first in `<head>` before any panel markup**, capturing prototype methods (`querySelectorAll`, `closest`, `getAttribute`, `textContent` setter, `Object.hasOwn`) before DOM exists (DOM-clobbering defense).
  - Bridge rules: accept **one `MessagePort` only** when `event.source === window.parent`; reject prototype keys via `Object.hasOwn`; check `event.isTrusted === true` on `data-ask` clicks; update `data-bind` via `textContent` only (never `innerHTML`), plus `data-state` and `data-if`.
- **App-side iframe guards:**
  - `<iframe sandbox="allow-scripts" srcdoc={panel.srcdoc} />` (Design B, opaque origin).
  - Keep `frame-src 'none'` on the app page (`server.ts` & `vite.config.ts`).
  - Count `onLoad` in React; if a **second `load`** ever fires, immediately unmount and mark the panel unwell.

## 4. Host-Owned API Key Entry & Slot Authorization

- **Secret fields live strictly outside the iframe:** React renders `<input type="password">` inputs directly from `manifest.capabilities.credentials.fields` (fallback: manual name/value entry if absent), submits to `PUT /orbs/:id/secrets/:name`, and triggers `POST /orbs/:id/connect`.
- **Strict `data-ask` slot authorization:** only honor `data-ask="connect"` when `slot === "connect"` (focusing/opening the host-owned secret form; never auto-submitting credentials). Drop unknown actions.

## 5. Shipped v1 Proof & Hostile Tests

- Add `ui/connect.html` + `ui/card.html` to `threads/binance-testnet` and `threads/paper-net`.
- Render the thread's Connect panel + host-owned Secret Form on `/observatory/orbs/$orbId` (and Create Orb / Connect flow).
- Port U0 hostile-panel unit tests: `<script>`, `on*`, `<meta refresh>`, `<a href>`, `<link rel=preconnect>`, `input[value^=a]{background:url(...)}`, DOM clobbering `<img name=querySelectorAll>`, `data-bind="__proto__"`, parser-differential `noscript`/`svg`, path traversal `../`.
