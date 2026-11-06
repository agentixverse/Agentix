import { serve, Says } from "agentix:mcp";
import { heard } from "agentix:broadcast";
// A data thread: an item every ten seconds, each known five seconds after it happened, with a score
// that says which ten seconds it was. Its second topic only exists live, as history_days: 0 says.
// Each new item, as it becomes known, to whoever listens.
const sayNews = async (_app, env) => {
  const t = Math.floor(Date.now() / 10_000) * 10_000;
  const item = { id: String(t), time: t, visible_at: t + 5000, body: { score: Math.floor(t / 10_000) % 2, heard_live: 1 } };
  if (item.visible_at <= Date.now()) await env.bus.publish("data.news-feed.news-eth", "data.item", item, { id: `news:${t}` });
};
const SAYS = { name: "news-feed", more: sayNews };

export default serve({
  name: "news-feed",
  read(uri) {
    if (uri.startsWith("data://news-eth")) {
      const q = new URLSearchParams(uri.split("?")[1]);
      const from = Number(q.get("from"));
      const to = Number(q.get("to"));
      const items = [];
      for (let t = Math.ceil((Math.max(from, to - 8 * 86_400_000) - 5000) / 10_000) * 10_000; t + 5000 <= to; t += 10_000) items.push({ id: String(t), time: t, visible_at: t + 5000, body: { score: Math.floor(t / 10_000) % 2 } });
      return { items };
    }
    if (uri.startsWith("data://news-now")) return { items: [{ id: "now", time: Date.now(), visible_at: Date.now(), body: { score: 1 } }] };
    throw new Says(`no ${uri}`);
  },
  bus: (request, env, ctx, app) => heard(request, env, ctx, app, SAYS),
});
