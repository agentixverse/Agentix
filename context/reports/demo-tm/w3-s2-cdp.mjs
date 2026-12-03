// W3-S2 browser proof driver: headless Chrome over CDP against vite preview :4174.
// The dev token is read from .data/api.token into memory and handed to the page's
// own login path (#token= fragment → sessionStorage). It is never printed or logged.
import { readFileSync, writeFileSync } from "node:fs";

const TOKEN = readFileSync("/Users/kelvx/Dev/projects/hackathons/agentix/.data/api.token", "utf8").trim();
const OUT = "/Users/kelvx/Dev/projects/hackathons/agentix/context/reports/demo-tm/";
const BASE = "http://localhost:4174";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pageTarget() {
  const list = await (await fetch("http://127.0.0.1:9222/json/list")).json();
  const pages = list.filter((t) => t.type === "page");
  if (pages.length) return pages[0];
  const created = await (await fetch("http://127.0.0.1:9222/json/new?about:blank", { method: "PUT" })).json();
  return created;
}

const ws = new WebSocket((await pageTarget()).webSocketDebuggerUrl);
await new Promise((res, rej) => { ws.addEventListener("open", res); ws.addEventListener("error", rej); });

let nextId = 0;
const pending = new Map();
ws.addEventListener("message", (ev) => {
  const msg = JSON.parse(ev.data);
  if (msg.id && pending.has(msg.id)) {
    const { res, rej } = pending.get(msg.id);
    pending.delete(msg.id);
    if (msg.error) rej(new Error(JSON.stringify(msg.error))); else res(msg.result);
  }
});
function send(method, params = {}) {
  const id = ++nextId;
  return new Promise((res, rej) => {
    pending.set(id, { res, rej });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evalExpr(expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error("page error: " + JSON.stringify(r.exceptionDetails.text || r.exceptionDetails).slice(0, 300));
  return r.result.value;
}
async function waitFor(label, expr, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await evalExpr(expr)) return true;
    await sleep(250);
  }
  throw new Error(`timeout waiting for: ${label}`);
}
async function shot(name) {
  const r = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(OUT + name, Buffer.from(r.data, "base64"));
  console.log("shot:", name);
}

await send("Page.enable");
await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

// 1. Login via the app's own fragment path (token in memory only), then pin
// sector 1 explicitly (persisted activeSectorId survives across runs).
await send("Page.navigate", { url: `${BASE}/observatory/threads#token=${TOKEN}` });
await waitFor("threads page", `!!document.querySelector('[data-testid="threads-page"]')`);
await evalExpr(`document.querySelector('[data-testid="space-dot-1"]').click()`);
await sleep(500);
await send("Page.navigate", { url: `${BASE}/observatory/threads` });
await waitFor("sector1 rows", `document.querySelectorAll('[data-testid="thread-row"]').length === 5`);
await sleep(500);
console.log("sector1:", JSON.stringify(await evalExpr(`({
  installed: document.querySelectorAll('[data-testid="threads-installed"] [data-testid="thread-row"]').length,
  available: document.querySelectorAll('[data-testid="threads-available"] [data-testid="thread-row"]').length,
  rows: [...document.querySelectorAll('[data-testid="thread-row"]')].map(r => r.getAttribute('data-thread-name')),
  hash: location.hash,
})`)));
await shot("w3-s2-sector1.png");

// 2. Sector 2 (True Markets Desk): the dot navigates home, so go back to Threads.
await evalExpr(`document.querySelector('[data-testid="space-dot-2"]').click()`);
await sleep(500);
await send("Page.navigate", { url: `${BASE}/observatory/threads` });
await waitFor("threads page again", `!!document.querySelector('[data-testid="threads-page"]')`);
await waitFor("sector2 empty", `document.body.innerText.includes("Nothing installed")`);
await sleep(500);
console.log("sector2 empty:", JSON.stringify(await evalExpr(`({
  installed: document.querySelectorAll('[data-testid="threads-installed"] [data-testid="thread-row"]').length,
  available: document.querySelectorAll('[data-testid="threads-available"] [data-testid="thread-row"]').length,
})`)));
await shot("w3-s2-sector2-empty.png");

// 3. Install indicators in sector 2.
await evalExpr(`document.querySelector('[data-thread-name="indicators"] [data-testid="thread-install"]').click()`);
await waitFor("indicators installed", `!!document.querySelector('[data-testid="threads-installed"] [data-thread-name="indicators"]')`);
await sleep(500);
await shot("w3-s2-sector2-installed.png");

// 4. Uninstall indicators; sector 2 ends empty again.
await evalExpr(`document.querySelector('[data-thread-name="indicators"] [data-testid="thread-uninstall"]').click()`);
await waitFor("sector2 empty again", `document.body.innerText.includes("Nothing installed")`);
await sleep(500);
await shot("w3-s2-sector2-uninstalled.png");
console.log("final:", JSON.stringify(await evalExpr(`({
  installed: document.querySelectorAll('[data-testid="threads-installed"] [data-testid="thread-row"]').length,
  empty: document.body.innerText.includes("Nothing installed"),
})`)));
console.log("DONE");
process.exit(0);
