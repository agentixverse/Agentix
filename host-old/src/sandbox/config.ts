// The workerd config for one sandbox. What's missing is the point:
//
// - `blocked` allows nothing, and it is the worker's global outbound, so fetch() reaches no
//   address at all: not the internet, not your private network, not the host (16 F03).
// - The socket is a unix path in a private folder, never `*:port`.
// - The only binding out is HOST, and only if the manifest asked for storage. It goes to a
//   server bound to this one thread on this one orb.
export function workerdConfig(c: { modules: string[]; socket: string; hostSocket: string | null }): string {
  const modules = c.modules.map((m) => `(name = ${JSON.stringify(m)}, esModule = embed ${JSON.stringify(`logic/${m}`)})`);
  // worker.js first: workerd treats the first module as the entry point.
  modules.sort((a, b) => Number(b.includes('"worker.js"')) - Number(a.includes('"worker.js"')));
  return `using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "main", worker = .thread),
    ${c.hostSocket ? `(name = "host", external = (address = ${JSON.stringify(`unix:${c.hostSocket}`)}, http = ())),` : ""}
    (name = "blocked", network = (allow = [])),
  ],
  sockets = [(name = "http", address = ${JSON.stringify(`unix:${c.socket}`)}, http = (), service = "main")],
);

const thread :Workerd.Worker = (
  modules = [${modules.join(", ")}],
  compatibilityDate = "2026-08-01",
  globalOutbound = "blocked",
  bindings = [
    (name = "SCOPE", json = embed "scope.json"),
    ${c.hostSocket ? `(name = "HOST", service = "host"),` : ""}
  ],
);
`;
}
