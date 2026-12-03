// W3-S5 walk-through: storyboard shots 1-8 on production build + copy host.
// Captures per-shot screenshots, console errors, load timings, and glitch
// probes (spinners/Loading text, empty cards). Token stays in memory only.
// No secrets are entered anywhere (shots 2-3 stop before keys, per brief).
import { readFileSync, writeFileSync } from "node:fs";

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
    consoleErrors.push({ page: currentPage, level: m.params.entry.level, text: (m.params.entry.text || "").slice(0, 300) });
  }
  if (m.method === "Runtime.exceptionThrown") {
    consoleErrors.push({ page: currentPage, level: "exception", text: (m.params.exceptionDetails.text || m.params.exceptionDetails.exception?.description || "").slice(0, 300) });
  }
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
    consoleErrors.push({ page: currentPage, level: "console.error", text: JSON.stringify(m.params.args?.map((a) => a.value ?? a.description ?? "")).slice(0, 300) });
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
  writeFileSync(`${OUT}/w3-s5-${name}.png`, Buffer.from(s.result.data, "base64"));
  await sleep(400);
  console.log("shot: " + name);
}
async function nav(url, page, readyFn, readyLabel) {
  currentPage = page;
  const t0 = Date.now();
  await send("Page.navigate", { url });
  await waitFor(readyFn, readyLabel);
  const ms = Date.now() - t0;
  const meta = await evalJs(`JSON.stringify({
    url: location.href,
    title: (document.querySelector("h1,h2")?.textContent || "").trim().slice(0, 60),
    loadingTexts: [...document.querySelectorAll("body *")].filter(e => e.children.length === 0 && /loading/i.test(e.textContent)).map(e => e.textContent.trim().slice(0, 60)).filter((v, i, a) => a.indexOf(v) === i).slice(0, 6),
    spinners: document.querySelectorAll("[class*='animate-spin'], [aria-busy='true']").length,
    bodyLen: document.body.innerText.length,
    head: document.body.innerText.replace(/\\n+/g, " | ").slice(0, 240)
  })`);
  console.log(`[${page}] ${ms}ms ${meta}`);
  return ms;
}

await send("Page.enable"); await send("Runtime.enable"); await send("Log.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });

// Pin sector 2 (True Markets Desk) first, like a judge would.
await nav("http://localhost:4174/observatory/orbs#token=" + TOKEN, "orbs-list", `!!document.querySelector("[data-testid='space-dot-2']")`, "sector dots");
await evalJs(`document.querySelector("[data-testid='space-dot-2']").click(); "clicked"`);
await sleep(600);

// Shot 1: Dashboard. Let missions resolve (or not) for 8s, then probe.
await nav("http://localhost:4174/dashboard", "shot1-dashboard", `!!document.querySelector("h1,h2")`, "dashboard head");
await sleep(8000);
const shot1 = await evalJs(`JSON.stringify({
  resolved: !document.body.textContent.includes("Loading missions"),
  loadingMissionsStill: document.body.textContent.includes("Loading missions"),
  activeMissions: (() => { const el = [...document.querySelectorAll("div,h2,h3")].find(e => e.textContent.trim() === "Active Missions"); return el ? (el.parentElement?.textContent || "").replace(/\\s+/g, " ").slice(0, 200) : "CARD NOT FOUND"; })(),
  cards: [...document.querySelectorAll("[class*='card'], .rounded-2xl")].map(e => e.textContent.trim().replace(/\\s+/g, " ").slice(0, 60)).filter(Boolean).slice(0, 8)
})`);
console.log("shot1 probe: " + shot1);
await shot("shot1-dashboard");

// Shot 2: Threads page — truemarkets-uat should be under Available (uninstalled
// in the copy beforehand), then Install.
await nav("http://localhost:4174/observatory/threads", "shot2-threads", `!!document.querySelector("[data-testid='threads-page']")`, "threads page");
await sleep(2000);
const s2 = await evalJs(`JSON.stringify({
  installed: [...document.querySelectorAll("[data-testid='threads-installed'] [data-testid='thread-row']")].map(e => e.getAttribute("data-name")),
  available: [...document.querySelectorAll("[data-testid='threads-available'] [data-testid='thread-row']")].map(e => e.getAttribute("data-name")),
  tmError: document.querySelector("[data-testid='sector-threads-error']")?.textContent ?? null
})`);
console.log("shot2 probe: " + s2);
// Install truemarkets-uat if it is in Available.
const installClicked = await evalJs(`(async () => {
  const rows = [...document.querySelectorAll("[data-testid='threads-available'] [data-testid='thread-row']")];
  const row = rows.find(r => r.getAttribute("data-name") === "truemarkets-uat");
  if (!row) return "truemarkets-uat NOT in Available";
  const btn = row.querySelector("[data-testid='thread-install']");
  btn.click();
  const t0 = Date.now();
  while (!document.querySelector("[data-testid='threads-installed'] [data-testid='thread-row']")?.textContent.includes("truemarkets-uat")) {
    if (Date.now() - t0 > 20000) return "install did not complete";
    await new Promise(r => setTimeout(r, 300));
  }
  return "installed truemarkets-uat";
})()`);
console.log("shot2 install: " + installClicked);
await sleep(1000);
await shot("shot2-threads-after-install");

// Shot 3: Orbs list → screenshot, then New orb (UI first, API fallback).
await nav("http://localhost:4174/observatory/orbs", "shot3-orbs", `!!document.querySelector("h1,h2")`, "orbs list");
await sleep(2000);
await shot("shot3-orbs-list");
let orbId = null;
const uiOrb = await evalJs(`(async () => {
  const btn = [...document.querySelectorAll("button")].find(b => /new orb/i.test(b.textContent));
  if (!btn) return "NO New orb button";
  btn.click();
  await new Promise(r => setTimeout(r, 1200));
  const inputs = [...document.querySelectorAll("input, select, textarea")];
  return "dialog open, fields: " + inputs.map(e => (e.getAttribute("placeholder") || e.name || e.getAttribute("aria-label") || e.tagName).slice(0, 30)).join(";").slice(0, 240);
})()`);
console.log("shot3 orb dialog: " + uiOrb);
// If the UI path worked we continue; otherwise the report notes it and we
// create via API (same endpoint the UI calls).
const orbViaUi = await evalJs(`(async () => {
  const name = [...document.querySelectorAll("input")].find(i => /name|orb/i.test(i.getAttribute("placeholder") || i.getAttribute("aria-label") || ""));
  const sel = document.querySelector("select");
  if (!name) return "no name input";
  const setVal = (el, v) => { const proto = el.tagName === "SELECT" || el.tagName === "TEXTAREA" ? (el.tagName === "SELECT" ? HTMLSelectElement.prototype : HTMLTextAreaElement.prototype) : HTMLInputElement.prototype; const setter = Object.getOwnPropertyDescriptor(proto, "value").set; setter.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); };
  setVal(name, "True Markets UAT");
  if (sel) { const opt = [...sel.options].find(o => /truemarkets/i.test(o.textContent)); if (opt) setVal(sel, opt.value); }
  await new Promise(r => setTimeout(r, 400));
  const create = [...document.querySelectorAll("button")].find(b => /^create|save|connect/i.test(b.textContent.trim()) && !b.disabled);
  if (!create) return "no create button";
  create.click();
  return "submitted";
})()`).catch((e) => "ui failed: " + e.message);
console.log("shot3 orb create: " + orbViaUi);
await sleep(2500);
const orbUrl = await evalJs(`location.href`);
console.log("after create URL: " + orbUrl);
const m = orbUrl.match(/orbs\/(\d+)/);
if (m) orbId = m[1];
if (!orbId) {
  // API fallback (the same POST the UI issues) — token stays in this page.
  orbId = await evalJs(`(async () => {
    const t = sessionStorage.getItem("agentix.token");
    const res = await fetch("/orbs", { method: "POST", headers: { Authorization: "Bearer " + t, "Content-Type": "application/json" }, body: JSON.stringify({ command_id: crypto.randomUUID(), sector_id: 2, name: "True Markets UAT", network: "truemarkets-uat" }) });
    const orb = await res.json();
    return orb.id + ":" + orb.state;
  })()`);
  console.log("orb via API: " + orbId);
  orbId = String(orbId).split(":")[0];
}
await nav(`http://localhost:4174/observatory/orbs/${orbId}`, "shot3-orb-connect", `!!document.querySelector("[data-testid='toggle-orb-surfaces-panel']") || !!document.querySelector("button")`, "orb page");
await sleep(2500);
await shot("shot3-orb-connect");

// Shot 4: open the truemarkets surface (orb panel) — no key entered.
await evalJs(`(async () => {
  document.querySelector("[data-testid='toggle-orb-surfaces-panel']")?.click();
  await new Promise(r => setTimeout(r, 800));
  const row = [...document.querySelectorAll("button, [role=tab], li")].find(e => e.textContent.trim().toLowerCase() === "truemarkets-uat");
  row?.click();
  return row ? "clicked" : "NO ROW";
})()`);
await waitFor(`!!document.querySelector("[data-testid='thread-panel-orb'] iframe") || !!document.querySelector("[data-testid='thread-panel-card'] iframe")`, "orb surface panel", 15000).catch(() => console.log("orb surface panel MISSING"));
await sleep(1200);
await shot("shot4-orb-surface");

// Shot 5: Strategies — try the starter strategy + Test.
await nav("http://localhost:4174/observatory/strategies", "shot5-strategies", `!!document.querySelector("h1,h2")`, "strategies list");
await sleep(2500);
await shot("shot5-strategies-list");
const strat = await evalJs(`JSON.stringify({
  rows: [...document.querySelectorAll("a,button")].map(e => e.textContent.trim().slice(0, 50)).filter(t => t).slice(0, 12),
  body: document.body.innerText.replace(/\\n+/g, " | ").slice(0, 240)
})`);
console.log("shot5 probe: " + strat);

// Shot 6: Deploy / mission page — note what exists today.
await nav("http://localhost:4174/missions", "shot6-missions", `!!document.querySelector("h1,h2")`, "missions list");
await sleep(2500);
await shot("shot6-missions-list");
const s6a = await evalJs(`JSON.stringify({
  missionLinks: [...document.querySelectorAll("a[href*='/missions/']")].map(a => a.getAttribute("href")).slice(0, 4),
  body: document.body.innerText.replace(/\\n+/g, " | ").slice(0, 240)
})`);
console.log("shot6 probe: " + s6a);

// Shot 7: Agents + Kill switch.
await nav("http://localhost:4174/observatory/agents", "shot7-agents", `!!document.querySelector("h1,h2")`, "agents page");
await sleep(2500);
await shot("shot7-agents");
await nav("http://localhost:4174/observatory/kills", "shot7-kills", `!!document.querySelector("h1,h2")`, "kills page");
await sleep(2500);
await shot("shot7-kills");

// Shot 8: Dashboard again.
await nav("http://localhost:4174/dashboard", "shot8-dashboard", `!!document.querySelector("h1,h2")`, "dashboard again");
await sleep(3000);
await shot("shot8-dashboard");

console.log("CONSOLE ERRORS (" + consoleErrors.length + "):");
for (const e of consoleErrors) console.log(`[${e.page}] ${e.level}: ${e.text}`);
ws.close(); process.exit(0);
