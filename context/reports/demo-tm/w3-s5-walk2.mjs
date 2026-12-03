// W3-S5 walk-through v2: fix probes (thread-row names, orb creation, strategy
// Test, mission detail, console-error URLs, settled-state probes). No secrets
// entered anywhere. Token stays in memory only.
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
  if (m.method === "Runtime.consoleAPICalled" && m.params.type === "error") {
    consoleErrors.push({ page: currentPage, level: "console.error", text: JSON.stringify(m.params.args?.map((a) => a.value ?? a.description ?? "")).slice(0, 220) });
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
    url: location.href,
    loadingTexts: [...document.querySelectorAll("body *")].filter(e => e.children.length === 0 && /loading|waiting/i.test(e.textContent)).map(e => e.textContent.trim().slice(0, 60)).filter((v, i, a) => a.indexOf(v) === i).slice(0, 8),
    spinners: document.querySelectorAll("[class*='animate-spin'], [aria-busy='true']").length,
    bodyLen: document.body.innerText.length
  })`);
  console.log(`[${page}] ${ms}ms ${meta}`);
  return ms;
}

await send("Page.enable"); await send("Runtime.enable"); await send("Log.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
await nav("http://localhost:4174/observatory/orbs#token=" + TOKEN, "start", `!!document.querySelector("[data-testid='space-dot-2']")`, "sector dots");
await evalJs(`document.querySelector("[data-testid='space-dot-2']").click(); "clicked"`);
await sleep(600);

// Shot 2: Threads — read names from row text, Install truemarkets-uat.
await nav("http://localhost:4174/observatory/threads", "shot2-threads", `!!document.querySelector("[data-testid='threads-page']")`, "threads page");
await sleep(2000);
const s2 = await evalJs(`JSON.stringify({
  installed: [...document.querySelectorAll("[data-testid='threads-installed'] [data-testid='thread-row']")].map(r => r.textContent.trim().slice(0, 40)),
  available: [...document.querySelectorAll("[data-testid='threads-available'] [data-testid='thread-row']")].map(r => r.textContent.trim().slice(0, 40)),
  tmInAvailable: [...document.querySelectorAll("[data-testid='threads-available'] [data-testid='thread-row']")].some(r => r.textContent.includes("truemarkets-uat"))
})`);
console.log("shot2 probe: " + s2);
await shot("shot2-threads");
const installClicked = await evalJs(`(async () => {
  const row = [...document.querySelectorAll("[data-testid='threads-available'] [data-testid='thread-row']")].find(r => r.textContent.includes("truemarkets-uat"));
  if (!row) return "truemarkets-uat NOT in Available";
  row.querySelector("[data-testid='thread-install']")?.click();
  const t0 = Date.now();
  while (Date.now() - t0 < 20000) {
    const ok = [...document.querySelectorAll("[data-testid='threads-installed'] [data-testid='thread-row']")].some(r => r.textContent.includes("truemarkets-uat") && !r.querySelector("[disabled]"));
    const btn = row.querySelector("[data-testid='thread-install']");
    if (ok) return "installed";
    if (btn && btn.textContent.includes("Installing")) { await new Promise(r => setTimeout(r, 300)); continue; }
    if (btn) return "install button back without row: " + btn.textContent.trim();
    await new Promise(r => setTimeout(r, 300));
  }
  return "install timed out";
})()`);
console.log("shot2 install: " + installClicked);
await sleep(1500);
await shot("shot2-threads-after-install");

// Shot 3: Orbs list → New orb dialog dump (UI), then orb page.
await nav("http://localhost:4174/observatory/orbs", "shot3-orbs", `!!document.querySelector("h1,h2")`, "orbs list");
await sleep(2000);
await shot("shot3-orbs-list");
const dialog = await evalJs(`(async () => {
  const btn = [...document.querySelectorAll("button")].find(b => /new orb/i.test(b.textContent));
  if (!btn) return "NO New orb button";
  btn.click();
  await new Promise(r => setTimeout(r, 1200));
  const dump = {
    inputs: [...document.querySelectorAll("input")].map(i => ({ ph: i.placeholder || "", type: i.type, aria: i.getAttribute("aria-label") || "" })),
    selects: [...document.querySelectorAll("select")].map(s => ({ label: s.getAttribute("aria-label") || "", opts: [...s.options].map(o => o.textContent.trim()).slice(0, 6) })),
    buttons: [...document.querySelectorAll("button")].map(b => b.textContent.trim().slice(0, 30)).filter(Boolean).slice(-8)
  };
  return JSON.stringify(dump);
})()`);
console.log("shot3 dialog: " + dialog);
// Fill + submit via the dumped controls (best-effort); fall back to API.
let orbId = null;
const uiCreate = await evalJs(`(async () => {
  const textInputs = [...document.querySelectorAll("input[type='text'], input:not([type])")];
  const nameInput = textInputs[0];
  const setVal = (el, v) => { const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, "value").set.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); el.dispatchEvent(new Event("change", { bubbles: true })); };
  if (nameInput) setVal(nameInput, "True Markets UAT");
  const sel = document.querySelector("select");
  if (sel) { const opt = [...sel.options].find(o => /truemarkets/i.test(o.textContent)); if (opt) { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set.call(sel, opt.value); sel.dispatchEvent(new Event("change", { bubbles: true })); } }
  await new Promise(r => setTimeout(r, 500));
  const btn = [...document.querySelectorAll("button")].find(b => /^create|save|connect/i.test(b.textContent.trim()) && !b.disabled);
  if (!btn) return "no create button";
  btn.click();
  return "submitted";
})()`).catch((e) => "ui failed: " + e.message);
console.log("shot3 ui create: " + uiCreate);
await sleep(2500);
const orbUrl = await evalJs(`location.href`);
const m = orbUrl.match(/orbs\/(\d+)/);
if (m) orbId = m[1];
if (!orbId) {
  const { execFileSync } = await import("node:child_process");
  const api = execFileSync("node", ["-e", `
    (async () => {
      const { readFileSync } = await import("node:fs");
      const token = readFileSync("/tmp/w3-orb-data/api.token", "utf8").trim();
      const res = await fetch("http://127.0.0.1:4849/orbs", { method: "POST", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: JSON.stringify({ command_id: crypto.randomUUID(), sector_id: 2, name: "True Markets UAT", network: "truemarkets-uat" }) });
      const orb = await res.json();
      console.log(orb.id + ":" + orb.state);
    })();`], { encoding: "utf8" });
  orbId = api.trim().split(":")[0];
  console.log("orb via API: " + api.trim());
}
console.log("ORB_ID=" + orbId);
await nav(`http://localhost:4174/observatory/orbs/${orbId}`, "shot3-orb", `!!document.querySelector("[data-testid='toggle-orb-surfaces-panel']")`, "orb page");
await sleep(2500);
await shot("shot3-orb-connect");

// Shot 4: truemarkets surface (no key).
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

// Shot 5: open starter strategy, click a block, Test.
await nav("http://localhost:4174/observatory/strategies", "shot5-strategies", `!!document.querySelector("h1,h2")`, "strategies list");
await sleep(2000);
const s5open = await evalJs(`(async () => {
  const card = [...document.querySelectorAll("a, div")].find(e => e.textContent.includes("SOL Pullback"));
  const link = card?.closest("a") || document.querySelector("a[href*='/strategies/']");
  if (link) { link.click(); return "opened " + link.getAttribute("href"); }
  return "no strategy link; body=" + document.body.innerText.replace(/\\n+/g, " | ").slice(0, 200);
})()`);
console.log("shot5 open: " + s5open);
await sleep(4000);
await shot("shot5-strategy-detail");
const s5test = await evalJs(`(async () => {
  const btn = [...document.querySelectorAll("button")].find(b => /^test/i.test(b.textContent.trim()));
  if (!btn) return "NO Test button";
  btn.click();
  await new Promise(r => setTimeout(r, 6000));
  const kpis = [...document.querySelectorAll("body *")].filter(e => e.children.length === 0 && /(return|trades|win|pnl|kpi|result)/i.test(e.textContent)).map(e => e.textContent.trim().slice(0, 50)).filter(Boolean).slice(0, 8);
  return "Test clicked; found: " + JSON.stringify(kpis);
})()`);
console.log("shot5 test: " + s5test);
await shot("shot5-strategy-test");

// Shot 6: missions list + first mission detail + deploy entry points.
await nav("http://localhost:4174/missions", "shot6-missions", `!!document.querySelector("h1,h2")`, "missions list");
await sleep(2500);
await shot("shot6-missions-list");
const s6d = await evalJs(`(async () => {
  const link = document.querySelector("a[href*='/missions/']");
  if (!link) return "no mission links";
  link.click();
  await new Promise(r => setTimeout(r, 5000));
  return "url=" + location.href + " body=" + document.body.innerText.replace(/\\n+/g, " | ").slice(0, 300);
})()`);
console.log("shot6 detail: " + s6d);
await shot("shot6-mission-detail");

// Shot 7: Agents + Kills (screenshots only, no presses).
await nav("http://localhost:4174/observatory/agents", "shot7-agents", `!!document.querySelector("h1,h2")`, "agents page");
await sleep(4000);
await shot("shot7-agents");
await nav("http://localhost:4174/observatory/kills", "shot7-kills", `!!document.querySelector("h1,h2")`, "kills page");
await sleep(4000);
await shot("shot7-kills");

// Shot 8: Dashboard; settle check for the sidebar missions + card.
await nav("http://localhost:4174/dashboard", "shot8-dashboard", `!!document.querySelector("h1,h2")`, "dashboard again");
await sleep(10000);
const s8 = await evalJs(`JSON.stringify({
  sidebarResolved: !document.body.textContent.includes("Loading missions"),
  cards: [...document.querySelectorAll(".rounded-2xl")].map(e => e.textContent.trim().replace(/\\s+/g, " ").slice(0, 120)).filter(Boolean).slice(0, 4)
})`);
console.log("shot8 settle: " + s8);
await shot("shot8-dashboard");

console.log("CONSOLE ERRORS (" + consoleErrors.length + "):");
for (const e of consoleErrors) console.log(`[${e.page}] ${e.level} url=${e.url || ""}: ${e.text}`);
ws.close(); process.exit(0);
