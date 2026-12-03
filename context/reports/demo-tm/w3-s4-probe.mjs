// W3-S4 probe: install all three network threads in sector 2 of the COPY host,
// verify each orb panel serves with the fixed field list, create one
// credential-less orb per thread. Token stays in memory only, never printed.
import { readFileSync } from "node:fs";

const BASE = "http://127.0.0.1:4849";
const token = readFileSync("/tmp/w3-orb-data/api.token", "utf8").trim();
const FIELDS = ["name", "state", "balance_usd", "as_of", "holdings_count"];
const log = (s) => console.log(s);

async function req(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch { /* keep text */ }
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${text.slice(0, 300)}`);
  return json;
}

function checkPanel(srcdoc) {
  return {
    fields: FIELDS.map((f) => srcdoc.includes(`data-bind="${f}"`)),
    dashFallbacks: (srcdoc.match(/>—</g) ?? []).length,
    noOrders: !srcdoc.includes("open-orders") && !srcdoc.includes("open_orders"),
  };
}

const orbIds = {};
for (const name of ["truemarkets-uat", "paper-net", "binance-testnet"]) {
  const installed = await req("POST", `/sectors/2/threads/${name}/install`, {});
  const hash = installed.release.hash;
  const panel = await req("GET", `/threads/${hash}/ui/orb`);
  const c = checkPanel(panel.srcdoc);
  const orb = await req("POST", "/orbs", {
    command_id: crypto.randomUUID(),
    sector_id: 2,
    name: name === "truemarkets-uat" ? "True Markets UAT" : name === "paper-net" ? "Paper Network" : "Binance Testnet",
    network: name,
  });
  orbIds[name] = orb.id;
  log(`${name}: hash=${hash.slice(0, 12)} title="${panel.title}" fields=[${c.fields.join(",")}] dashF=${c.dashFallbacks} noOrders=${c.noOrders}`);
  log(`  orb #${orb.id} state=${orb.state} threads=${JSON.stringify((orb.threads ?? []).map((t) => ({ name: t.name, state: t.state })))}`);
}
log("ORB_IDS " + JSON.stringify(orbIds));
