// W3-S4 screenshots: open each orb's page, open its thread surface, capture
// the orb panel. Token read into memory only, never printed.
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
await send("Page.navigate", { url: "http://localhost:4174/observatory/orbs#token=" + TOKEN });
await waitFor(`!!document.querySelector("[data-testid='space-dot-2']")`, "space-dot-2");
await evalJs(`document.querySelector("[data-testid='space-dot-2']").click(); "clicked"`);
await sleep(500);

for (const [orbId, name] of [[2, "truemarkets"], [3, "paper-net"], [4, "binance"]]) {
  await send("Page.navigate", { url: `http://localhost:4174/observatory/orbs/${orbId}` });
  await waitFor(`!!document.querySelector("[data-testid='toggle-orb-surfaces-panel']")`, "orb page " + orbId);
  await sleep(1200);
  const clicked = await evalJs(`(async () => {
    document.querySelector("[data-testid='toggle-orb-surfaces-panel']").click();
    await new Promise(r => setTimeout(r, 800));
    const els = [...document.querySelectorAll("button, [role=tab], li")];
    const hit = els.find(e => e.textContent.trim().toLowerCase().includes("${name}".split("")[0] + ""));
    const hit2 = els.find(e => ["truemarkets-uat", "paper-net", "binance-testnet"].includes(e.textContent.trim().toLowerCase()));
    if (hit2) { hit2.click(); return "clicked: " + hit2.textContent.trim().slice(0, 40); }
    return "NO ROW for " + "${name}";
  })()`);
  console.log(`orb ${orbId}: ${clicked}`);
  await waitFor(`!!document.querySelector("[data-testid='thread-panel-orb'] iframe")`, "panel iframe " + orbId);
  await sleep(1200);
  const shot = await send("Page.captureScreenshot", { format: "png" });
  writeFileSync(`${OUT}/w3-s4-${name}-orb-panel.png`, Buffer.from(shot.result.data, "base64"));
  console.log(`shot w3-s4-${name}-orb-panel.png`);
}
ws.close(); process.exit(0);
