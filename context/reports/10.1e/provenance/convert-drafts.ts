import { writeFileSync } from "node:fs";
import { convertTemplate } from "/Users/kelvx/Dev/projects/hackathons/agentix-10.1e/host-old/src/composer/convert";
const OUT = "/Users/kelvx/Dev/projects/hackathons/agentix-10.1e/context/reports/10.1e/native/";
const QTY = { amount: "100000000000000000", asset: "paper:eth", decimals: 18 };
const fault = { spot: { assets: ["x:ok-ok", "x:USDC"], side: "buy", qty: QTY } };
const parity = { spot: { assets: ["x:OPEN", "x:USDC"], side: "buy", qty: { amount: "1000000000000000000", asset: "paper:eth", decimals: 18 }, type: "market" } };
const b = (p: string, x: string, extra: any[] = []) => [{ kind: "probe", name: "p", code: p }, { kind: "auto_exit", name: "x", code: x }, ...extra];
const cases: Record<string, any> = {
  "studio-rising-exit": { blocks: b("close(0) > close(1) && close(0) > 105", "true") },
  "studio-always-always": { blocks: b("true", "true") },
  "studio-always-never": { blocks: b("true", "false") },
  "studio-stop-above": { blocks: b("true", "true"), entry: { stop: "close(0) * 100.0" } },
  "studio-target": { blocks: b("true", "false"), entry: { target: "close(0) * 0.5" } },
  "studio-quote-pass": { blocks: b("true", "false", [{ kind: "condition", name: "spread", code: 'quote("bid") > 0.0' }]), needs: { book: { quotes: true, in_test: "pass" } }, inTest: true },
  "studio-quote-block": { blocks: b("true", "false", [{ kind: "condition", name: "spread", code: 'quote("bid") > 0.0' }]), needs: { book: { quotes: true, in_test: "block" } }, inTest: true },
  "studio-sweep": { blocks: b("close(0) > close(1)", "close(0) > 100.0 + n"), entry: { stop: "close(0) * far" }, defaults: { n: 2, far: 0.5 }, values: { n: 2, far: 0.5 } },
  "studio-level": { blocks: b("close(0) > level", "false"), defaults: { level: 1000000 }, values: { level: 1000000 } },
  "studio-tie-no-read": { blocks: b("true", "false"), entry: { stop: "close(0) * 0.99", target: "close(0) * 1.05" }, interval: "1h" },
  "studio-tie-1m-read": { blocks: b('close(0) > 0 ? close("1m", 0) > 0 : false', "false"), entry: { stop: "close(0) * 0.99", target: "close(0) * 1.05" }, interval: "1h" },
  "studio-two-up": { blocks: b("close(0) > close(1) && close(0) > close(2)", "close(0) < close(1)") },
  "tie-engine": { blocks: b("close(0) > 99.5", "false"), entry: { stop: "close(0) * 0.99", target: "close(0) * 1.05" }, trade: parity, venue: "parity-net", interval: "1h", tp: true },
  "tie-engine-offtick": { blocks: b("close(0) > 99.5", "false"), entry: { stop: "close(0) * 0.99005", target: "close(0) * 1.05" }, trade: parity, venue: "parity-net", interval: "1h", tp: true },
  "tie-engine-stop-only": { blocks: b("close(0) > 99.5", "false"), entry: { stop: "close(0) * 0.99" }, trade: parity, venue: "parity-net", interval: "1h", tp: true },
  "snap-stop": { blocks: b("true", "false"), entry: { stop: "close(0) - 1.234567" }, trade: parity, venue: "parity-net" },
  "parity-hold": { blocks: b("true", "false"), trade: parity, venue: "parity-net" },
  "parity-flip": { blocks: b("true", "true"), trade: parity, venue: "parity-net" },
  "parity-1m-gate": { blocks: b("true", "true", [{ kind: "condition", name: "gate", code: 'close("1m", 0) > 0.0' }]), trade: parity, venue: "parity-net" },
  "parity-news": { blocks: b("true", "true", [{ kind: "condition", name: "gate", code: 'data("news", "score") >= 0.0' }]), needs: { news: { data: "news-eth" } }, trade: parity, venue: "parity-net", data: { "news-eth": "news-feed" } },
  "parity-news-now": { blocks: b("true", "true", [{ kind: "condition", name: "gate", code: 'data("now", "score") >= 0.0' }]), needs: { now: { data: "news-now", in_test: "block" } }, trade: parity, venue: "parity-net", data: { "news-now": "news-feed" } },
  "parity-stop-snap": { blocks: b("true", "false"), entry: { stop: "close(0) - 1.234567" }, trade: { spot: { ...parity.spot, assets: ["x:ETH", "x:USDC"] } }, venue: "agree-net", interval: "1s" },
  "parity-long": { blocks: b("true", "close(0) < close(1)"), trade: parity, venue: "parity-net" },
  "door-sequence": { blocks: [{ kind: "probe", name: "p", code: "close(0) > 100.0" }, { kind: "condition", name: "c", code: "close(0) > close(1)" }, { kind: "auto_exit", name: "x", code: "close(0) < 98.0" }], entry: { stop: "close(0) * 0.9" }, trade: { spot: { assets: ["paper:eth", "paper:usdc"], side: "buy", qty: { amount: "1", asset: "paper:eth", decimals: 0 }, type: "market" } }, venue: "fault-dex" },
  "replay-sweep": { blocks: b("close(0) > threshold + 90", "false"), entry: { stop: "close(0) * 0.99", target: "close(0) * 1.05" }, defaults: { threshold: 3 }, values: { threshold: 3 }, trade: parity, venue: "parity-net", interval: "1h", tp: true },
};
for (const [name, c] of Object.entries(cases)) {
  try {
    const f = convertTemplate({ name, version: { blocks: c.blocks, entry: c.entry ?? {}, needs: c.needs ?? {}, defaults: c.defaults ?? {} }, trade: c.trade ?? fault, interval: c.interval ?? "1m", venue: c.venue ?? "fault-dex", values: c.values ?? {}, ...(c.data ? { dataThreads: c.data } : {}), allowNoStop: true, ...(c.inTest ? { inTest: true } : {}), targetKind: c.tp ? "take_profit" : "exit_line" });
    writeFileSync(OUT + name + ".json", JSON.stringify(f, null, 2) + "\n"); console.log("ok", name);
  } catch (e) { console.log("REFUSED", name, (e as Error).message); }
}
