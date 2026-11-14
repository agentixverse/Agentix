import { DurableObject } from "cloudflare:workers";

// A stand-in for a thread's kit object: it accepts the host's link (a WebSocket on /kit) and keeps it open,
// as the real kit object does. /to-host makes one call to the host's socket, which leaves an idle connection
// from workerd to the host in its pool.
export class KitObject extends DurableObject {
  async fetch(request) {
    if (request.headers.get("Upgrade") === "websocket") {
      const pair = new WebSocketPair();
      this.ctx.acceptWebSocket(pair[1]);
      return new Response(null, { status: 101, webSocket: pair[0] });
    }
    return new Response("kit");
  }
  webSocketMessage() {}
  webSocketClose() {}
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/kit/hello") return Response.json({ kit: 1 });
    if (pathname === "/to-host") return env.HOST.fetch("http://host/ping");
    if (pathname === "/kit") return env.KIT.get(env.KIT.idFromName("agentix-kit")).fetch(request);
    return new Response("not found", { status: 404 });
  },
};
