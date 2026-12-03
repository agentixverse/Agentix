// W3-S5 follow-up: connect panel on orb page (scroll), strategy detail + Test,
// mission detail. Same guards: no secrets entered. Token in memory only.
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
  const ms = Date.now() - t0;
  const meta = await evalJs(`JSON.stringify({
    loadingTexts: [...document.querySelectorAll("body *")].filter(e => e.children.length === 0 && /loading|waiting/i.test(e.textContent)).map(e => e.textContent.trim().slice(0, 60)).filter((v, i, a) => a.indexOf(v) === i).slice(0, 8),
    spinners: document.querySelectorAll("[class*='animate-spin'], [aria-busy='true']").length,
    bodyLen: document.body.innerText.length
  })`);
  console.log(`[${page}] ${ms}ms ${meta}`);
  return ms;
}

await send("Page.enable"); await send("Runtime.enable"); await send("Log.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });

// (a) Connect panel: orb page, scroll to find the thread's connect panel.
await nav("http://localhost:4174/observatory/orbs#token=" + TOKEN, "start", `!!document.querySelector("[data-testid='space-dot-2']")`, "sector dots");
await evalJs(`document.querySelector("[data-testid='space-dot-2']").click(); "clicked"`);
await sleep(500);
await nav("http://localhost:4174/observatory/orbs/2", "orb", `!!document.querySelector("[data-testid='toggle-orb-surfaces-panel']")`, "orb page");
await sleep(2500);
// Click the Threads tab too (thread rows + connect panel may live there).
const tabs = await evalJs(`(async () => {
  const tab = [...document.querySelectorAll("button, [role=tab]")].find(b => b.textContent.trim() === "Threads");
  if (tab) tab.click();
  await new Promise(r => setTimeout(r, 1000));
  return tab ? "threads tab clicked" : "no threads tab";
})()`);
console.log("tab: " + tabs);
await evalJs(`window.scrollTo({top: document.body.scrollHeight, behavior: "instant"}); "scrolled"`);
await sleep(1500);
const connectProbe = await evalJs(`JSON.stringify({
  connectPanel: !!document.querySelector("[data-testid='thread-panel-connect'] iframe"),
  connectPanelCard: !!document.querySelector("[data-testid='thread-panel-card'] iframe"),
  askButton: [...document.querySelectorAll("button")].some(b => /enter api/i.test(b.textContent)),
  bodyHasConnect: document.body.textContent.includes("Stored credentials")
})`);
console.log("connect probe: " + connectProbe);
await shot("shot3-orb-connect-scrolled");

// (b) Strategy detail + Test (SOL Pullback).
await nav("http://localhost:4174/observatory/strategies", "strat-list", `!!document.querySelector("h1,h2")`, "strategies list");
await sleep(2500);
const openS = await evalJs(`(async () => {
  const el = [...document.querySelectorAll("div, a, article, li")].find(e => (e.textContent || "").includes("SOL Pullback") && (e.textContent || "").length < 400);
  if (!el) return "SOL Pullback card not found; body=" + document.body.innerText.replace(/\\n+/g, " | ").slice(0, 240);
  const link = el.closest("a") || el;
  link.click();
  return "clicked card";
})()`);
console.log("strat open: " + openS);
await sleep(5000);
const dUrl = await evalJs(`location.href`);
console.log("strat detail URL: " + dUrl);
await shot("shot5-strategy-detail");
const testRes = await evalJs(`(async () => {
  const btn = [...document.querySelectorAll("button")].find(b => /test/i.test(b.textContent.trim()) && !b.disabled);
  if (!btn) return "NO Test button; buttons=" + [...document.querySelectorAll("button")].map(b => b.textContent.trim().slice(0, 24)).filter(Boolean).slice(0, 10).join(";");
  btn.click();
  await new Promise(r => setTimeout(r, 10000));
  const report = [...document.querySelectorAll("body *")].filter(e => e.children.length === 0 && /(net|win rate|trades|pnl|sharpe|total)/i.test(e.textContent)).map(e => e.textContent.trim().slice(0, 60)).filter(Boolean).slice(0, 10);
  return "clicked Test; report-ish texts: " + JSON.stringify(report);
})()`);
console.log("strat test: " + testRes);
await shot("shot5-strategy-test");

// (c) Mission detail for an existing mission.
await nav("http://localhost:4174/missions/1", "mission-detail", `!!document.querySelector("h1,h2")`, "mission detail");
await sleep(5000);
await shot("shot6-mission-detail");
const md = await evalJs(`JSON.stringify({
  url: location.href,
  head: document.body.innerText.replace(/\\n+/g, " | ").slice(0, 320),
  loading: [...document.querySelectorAll("body *")].filter(e => e.children.length === 0 && /loading/i.test(e.textContent)).map(e => e.textContent.trim().slice(0, 50)).slice(0, 4)
})`);
console.log("mission detail: " + md);

console.log("CONSOLE ERRORS (" + consoleErrors.length + "):");
for (const e of consoleErrors) console.log(`[${e.page}] ${e.level} url=${e.url || ""}: ${e.text}`);
ws.close(); process.exit(0);
