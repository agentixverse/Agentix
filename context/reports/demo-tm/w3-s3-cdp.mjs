import { readFileSync, writeFileSync } from "node:fs";
const TOKEN = readFileSync("/Users/kelvx/Dev/projects/hackathons/agentix/.data/api.token", "utf8").trim();
const OUT = "/Users/kelvx/Dev/projects/hackathons/agentix/context/reports/demo-tm";
const wsUrl = (await (await fetch("http://127.0.0.1:9222/json/list")).json()).find((t) => t.type === "page").webSocketDebuggerUrl;
const ws = new WebSocket(wsUrl);
const pending = new Map(); let id = 0;
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
await new Promise((r) => (ws.onopen = r));
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pending.has(i)) { pending.delete(i); rej(new Error("timeout " + method)); } }, 30000); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function evalJs(expression) {
  const r = await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails).slice(0, 400));
  return r.result.result.value;
}
async function waitFor(fn, label, ms = 30000) {
  const t0 = Date.now();
  for (;;) { if (await evalJs(fn)) return; if (Date.now() - t0 > ms) throw new Error("timeout waiting for " + label); await sleep(300); }
}
await send("Page.enable"); await send("Runtime.enable");
await send("Emulation.setDeviceMetricsOverride", { width: 1440, height: 900, deviceScaleFactor: 2, mobile: false });
// 1. Land on the app, pin sector 2 (the orb's sector).
await send("Page.navigate", { url: "http://localhost:4174/observatory/orbs#token=" + TOKEN });
await waitFor(`!!document.querySelector("[data-testid='space-dot-2']")`, "space-dot-2");
await evalJs(`document.querySelector("[data-testid='space-dot-2']").click(); "clicked"`);
await sleep(500);
await send("Page.navigate", { url: "http://localhost:4174/observatory/orbs/4" });
await waitFor(`!!document.querySelector("[data-testid='toggle-orb-surfaces-panel']")`, "orb page");
await sleep(1500);
console.log("orb page loaded:", await evalJs(`document.body.innerText.slice(0, 160).replace(/\\n+/g, " | ")`));
// 2. Open the surfaces panel; the truemarkets surface is a toggle row.
const surfaced = await evalJs(`(async () => {
  document.querySelector("[data-testid='toggle-orb-surfaces-panel']").click();
  await new Promise(r => setTimeout(r, 800));
  const els = [...document.querySelectorAll("button, [role=tab], li")];
  const hit = els.find(e => e.textContent.trim().toLowerCase().includes("truemarkets"));
  if (hit) { hit.click(); }
  return hit ? "clicked: " + hit.textContent.trim().slice(0, 50) : "no surface row; texts=" + els.map(e => e.textContent.trim().slice(0, 30)).filter(Boolean).join(";").slice(0, 200);
})()`);
console.log(surfaced);
// 3. Screenshot the orb panel.
await waitFor(`!!document.querySelector("[data-testid='thread-panel-orb'] iframe")`, "thread-panel-orb iframe");
await sleep(1200);
const shot = await send("Page.captureScreenshot", { format: "png" });
writeFileSync(OUT + "/w3-s3-orb-panel.png", Buffer.from(shot.result.data, "base64"));
console.log("shot written");
ws.close(); process.exit(0);
