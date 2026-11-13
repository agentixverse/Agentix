import { thread, Says } from "agentix:thread";
import { venue, sameAssets } from "./venue.js";
// A data thread: an item every ten seconds, each known five seconds after it happened, with a score
// that says which ten seconds it was. Its second topic only exists live, as history_days: 0 says.
const newsAt = (t) => ({ id: String(t), time: t, visible_at: t + 5000, body: { score: Math.floor(t / 10_000) % 2 } });
export default thread(venue({
  serves: {
    items({ topic, from, to }) {
      if (topic === "news-now") return { items: [{ id: "now", time: Date.now(), visible_at: Date.now(), body: { score: 1 } }] };
      if (topic !== "news-eth") throw new Says(`no topic ${topic}`, { kind: "refused" });
      const items = [];
      for (let t = Math.ceil((Math.max(from, to - 8 * 86_400_000) - 5000) / 10_000) * 10_000; t + 5000 <= to; t += 10_000) items.push(newsAt(t));
      return { items };
    },
  },
  // Each new item, as it becomes known, to whoever listens.
  data: {
    "news-eth": (now) => {
      const t = Math.floor((now - 5000) / 10_000) * 10_000;
      return [{ ...newsAt(t), body: { ...newsAt(t).body, heard_live: 1 } }];
    },
  },
}));
