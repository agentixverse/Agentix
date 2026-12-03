// W3-S5 final micro-run: strategy detail via scraped href + Test, Connect-tab
// panel hunt (scroll inner container), mission detail via sector 1. No secrets.
import { readFileSync } from "node:fs";

const TOKEN = readFileSync("/Users/kelvx/Dev/projects/hackathons/agentix/.data/api.token", "utf8").trim();
const OUT = "/Users/kelvx/Dev/projects/hackathons/agentix/context/reports/demo-tm";
const wsUrl = (await (await fetch("http://127.0.0.1:9222/json/list")).json()).find((t) => t.type === "page").webSocketDebuggerUrl;
const ws = new WebSocket(wsUrl);
const pending = new Map(); let id = 0;
const consoleErrors = [];
let currentPage = "boot";
ws.onmessage = (e) => {
  const m = JSON.parse(e.data);
  if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); return; }
  if (m.method === "Log.entryAdded" && (m.params.entry.level === "error" || m.params.entry.level === "warning")) {
    consoleErrors.push({ page: currentPage, level: m.params.entry.level, text: (m.params.entry.text || "").slice(0, 220), url: (m.params.entry.url || "").slice(0, 160) });
  }
  if (m.method === "Runtime.exceptionThrown") {
    consoleErrors.push({ page: currentPage, level: "exception", text: (m.params.exceptionDetails.text || "").slice(0, 220) });
  }
};
await new Promise((r) => (ws.onopen = r));
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pending.has(i)) { pending.delete(i); rej(new Error("timeout " + method)); } }, 45000); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function evalJs(expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 300));
  return r.result.result.value;
}
async function waitFor(fn, label, ms = 30000) {
  const t0 = Date.now();
  for (;;) { if (await evalJs(fn)) return Date.now() - t0; if (Date.now() - t0 > ms) throw new Error("timeout waiting for " + label); await sleep(300); }
}
async function shot(name) {
  const s = await send("Page.captureScreenshot", { format: "png" });
  const { writeFileSync } = await import("node:fs");
  writeFileSync(`${OUT}/w3-s5-${name}.png`, Buffer.from(s.result.data, "base64"));
  console.log("shot: " + name);
}
async function nav(url, page, readyFn, readyLabel) {
  currentPage = page;
  const t0 = Date.now();
  await send("Page.navigate", { url });
  await waitFor(readyFn, readyLabel);
  console.log(`[${page}] ${Date.now() - t0}ms`);
}
await send("Page.enable"); await send("Runtime.enable"); await send("Log.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
await nav("http://localhost:4174/observatory/orbs#token=" + TOKEN, "start", `!!document.querySelector("[data-testid='space-dot-2']")`, "sector dots");
await evalJs(`document.querySelector("[data-testid='space-dot-2']").click(); "x"`);
await sleep(500);

// Strategy detail via scraped href.
await nav("http://localhost:4174/observatory/strategies", "strat-list", `!!document.querySelector("h1,h2")`, "list");
await sleep(2500);
const href = await evalJs(`(async () => {
  const a = [...document.querySelectorAll("a")].map(x => x.getAttribute("href")).find(h => h && /strategies\\/\\d+/.test(h));
  return a || "NO strategy href; links=" + [...document.querySelectorAll("a")].map(x => x.getAttribute("href")).slice(0, 6).join(",");
})()`);
console.log("strat href: " + href);
if (href.startsWith("/")) {
  await nav("http://localhost:4174" + href, "strat-detail", `!!document.querySelector("h1,h2")`, "detail");
  await sleep(5000);
  await shot("shot5-strategy-detail");
  const testRes = await evalJs(`(async () => {
    const btn = [...document.querySelectorAll("button")].find(b => /^test/i.test(b.textContent.trim()));
    if (!btn) return "NO Test button; buttons=" + [...document.querySelectorAll("button")].map(b => b.textContent.trim().slice(0, 24)).filter(Boolean).slice(0, 10).join(";");
    btn.click();
    await new Promise(r => setTimeout(r, 12000));
    const report = [...document.querySelectorAll("body *")].filter(e => e.children.length === 0 && /(net|win|trades|pnl|sharpe|return|days|result)/i.test(e.textContent)).map(e => e.textContent.trim().slice(0, 60)).filter(Boolean).slice(0, 10);
    return "clicked Test; report-ish: " + JSON.stringify(report);
  })()`);
  console.log("strat test: " + testRes);
  await shot("shot5-strategy-test");
}

// Connect panel hunt on orb page (Connect tab is default): scroll inner containers.
await nav("http://localhost:4174/observatory/orbs/2", "orb", `!!document.querySelector("[data-testid='toggle-orb-surfaces-panel']")`, "orb");
await sleep(3000);
const hunt = await evalJs(`(async () => {
  const scrollers = [...document.querySelectorAll("main, main *, body *")].filter(e => e.scrollHeight > e.clientHeight + 50);
  for (const el of scrollers) el.scrollTo({ top: el.scrollHeight });
  window.scrollTo(0, document.body.scrollHeight);
  await new Promise(r => setTimeout(r, 1500));
  return JSON.stringify({
    connectPanel: !!document.querySelector("[data-testid='thread-panel-connect'] iframe"),
    stored: document.body.textContent.includes("Stored credentials"),
    askBtn: [...document.querySelectorAll("button")].some(b => /enter api/i.test(b.textContent)),
    scrollContainers: scrollers.length
  });
})()`);
console.log("connect hunt: " + hunt);
await shot("shot3-connect-hunt");

// Mission detail via sector 1 (missions live there) — what exists today.
await nav("http://localhost:4174/observatory/orbs#token=" + TOKEN, "start1", `!!document.querySelector("[data-testid='space-dot-1']")`, "dot1");
await evalJs(`document.querySelector("[data-testid='space-dot-1']").click(); "x"`);
await sleep(800);
await nav("http://localhost:4174/missions/1", "mission1-s1", `!!document.querySelector("h1,h2")`, "mission");
await sleep(6000);
const md = await evalJs(`JSON.stringify({ url: location.href, head: document.body.innerText.replace(/\\n+/g, " | ").slice(0, 300), loadingCount: [...document.querySelectorAll("body *")].filter(e => e.children.length === 0 && /loading/i.test(e.textContent)).length })`);
console.log("mission1: " + md);
await shot("shot6-mission-detail-s1");

console.log("CONSOLE ERRORS (" + consoleErrors.length + "):");
for (const e of consoleErrors) console.log(`[${e.page}] ${e.level} url=${e.url || ""}: ${e.text}`);
ws.close(); process.exit(0);
