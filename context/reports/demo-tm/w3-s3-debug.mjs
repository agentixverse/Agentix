import { readFileSync } from "node:fs";
const TOKEN = readFileSync("/Users/kelvx/Dev/projects/hackathons/agentix/.data/api.token", "utf8").trim();
const wsUrl = (await (await fetch("http://127.0.0.1:9222/json/list")).json()).find((t) => t.type === "page").webSocketDebuggerUrl;
const ws = new WebSocket(wsUrl);
const pending = new Map(); let id = 0;
ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id); } };
await new Promise((r) => (ws.onopen = r));
const send = (method, params = {}) => new Promise((res, rej) => { const i = ++id; pending.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); setTimeout(() => { if (pending.has(i)) { pending.delete(i); rej(new Error("timeout " + method)); } }, 20000); });
await send("Page.enable"); await send("Runtime.enable");
await send("Page.navigate", { url: "http://localhost:4174/observatory/orbs/2#token=" + TOKEN });
await new Promise((r) => setTimeout(r, 6000));
const info = await send("Runtime.evaluate", { expression: `JSON.stringify({
  title: document.querySelector("h1,h2")?.textContent?.trim().slice(0, 60),
  bodyHasTm: document.body.textContent.includes("truemarkets-uat"),
  bodyHead: document.body.textContent.slice(0, 300).replace(/\\s+/g, " "),
  testids: [...document.querySelectorAll("[data-testid]")].map(e => e.getAttribute("data-testid")).filter((v, i, a) => a.indexOf(v) === i).slice(0, 30),
  buttons: [...document.querySelectorAll("button")].map(b => b.textContent.trim().slice(0, 40)).filter(Boolean).slice(0, 25)
})`, returnByValue: true });
console.log(info.result.result.value);
ws.close(); process.exit(0);
