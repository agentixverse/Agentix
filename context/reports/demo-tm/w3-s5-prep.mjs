import { readFileSync } from "node:fs";
const token = readFileSync("/tmp/w3-orb-data/api.token", "utf8").trim();
const H = { Authorization: `Bearer ${token}` };
const list = await (await fetch("http://127.0.0.1:4849/sectors/2/threads", { headers: H })).json();
console.log("sector2 has:", list.map((t) => t.name).join(", "));
if (list.some((t) => t.name === "truemarkets-uat")) {
  const res = await fetch("http://127.0.0.1:4849/sectors/2/threads/truemarkets-uat", { method: "DELETE", headers: H });
  console.log("uninstall truemarkets-uat ->", res.status, (await res.text()).slice(0, 120));
}
