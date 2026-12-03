// W3-S3 probe: install truemarkets-uat in sector 2 of the COPY host, create a
// credential-less orb on it, verify the orb panel serves. Token is read into
// memory only and never printed or logged.
import { readFileSync } from "node:fs";

const BASE = "http://127.0.0.1:4849";
const token = readFileSync("/tmp/w3-orb-data/api.token", "utf8").trim();
if (!token) throw new Error("empty token file");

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

function log(s) { console.log(s); }

// 1. Sector 2 starts empty (copy of the owner's .data).
const s2 = await req("GET", "/sectors/2/threads");
log("sector2 before: " + JSON.stringify(s2.map((t) => t.name)));

// 2. Install truemarkets-uat in sector 2 (picks up the new release with orb.html).
const installed = await req("POST", "/sectors/2/threads/truemarkets-uat/install", {});
log("installed: " + installed.name + " hash=" + installed.release.hash.slice(0, 12));

// 3. Fresh thread list: does the served orb panel contain our ui/orb.html?
const threads = await req("GET", "/threads");
const tm = threads.filter((t) => t.name === "truemarkets-uat");
log("truemarkets releases: " + tm.map((t) => t.hash.slice(0, 12) + ":" + t.state).join(", "));
for (const t of tm) {
  try {
    const panel = await req("GET", `/threads/${t.hash}/ui/orb`);
    const ok = panel.srcdoc.includes("summary") && panel.srcdoc.includes('data-bind="name"');
    log(`panel for ${t.hash.slice(0, 12)}: title="${panel.title}" orb-html=${ok} bytes=${panel.srcdoc.length}`);
  } catch (e) {
    log(`panel for ${t.hash.slice(0, 12)}: ${e.message}`);
  }
}

// 4. Create the orb without credentials → state `created`.
const orb = await req("POST", "/orbs", {
  command_id: crypto.randomUUID(),
  sector_id: 2,
  name: "True Markets UAT",
  network: "truemarkets-uat",
});
log("orb: id=" + orb.id + " state=" + orb.state + " threads=" + JSON.stringify((orb.threads ?? []).map((t) => ({ name: t.name, state: t.state }))));

// 5. Re-fetch to confirm the surface inputs.
const orb2 = await req("GET", `/orbs/${orb.id}`);
log("orb recheck: state=" + orb2.state + " threads=" + JSON.stringify((orb2.threads ?? []).map((t) => ({ name: t.name, state: t.state, hash: (t.release_hash || "").slice(0, 12) }))));
log("ORB_ID " + orb.id);
