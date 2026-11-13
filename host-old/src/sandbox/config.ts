import type { BindingName } from "./bindings";

// The workerd config for one sandbox. What's missing is the point:
//
// - A thread that declares no `hosts` gets `blocked`, which allows nothing: fetch() reaches no
//   address at all, not the internet, not your private network, not the host (16 F03).
// - One that does gets workerd's own rule: public addresses, wherever a name points. Nothing here
//   checks which: an allowlist can't stop an author whose own server forwards anything. In dev
//   mode your machine and network are open to it too, for a local node.
// - The socket is a unix path in a private folder, never `*:port`.
// - The only bindings out are the ones the manifest asked for. Each wraps a server bound to this
//   one thread on this one orb, and the thread never holds that server itself.
export function workerdConfig(c: { modules: string[]; socket: string; hostSocket: string | null; bindings: readonly BindingName[]; kit?: readonly string[]; paper?: boolean; outbound?: "public" | "dev" | null; onKit?: boolean }): string {
  const extension = [
    ...c.bindings.map((b) => `(name = "agentix:${b}", esModule = embed "ext/${b}.js", internal = true)`),
    // What a thread may import for itself: not internal, and it holds nothing of anyone's.
    ...(c.kit ?? []).map((k) => `(name = "agentix:${k}", esModule = embed "ext/${k}.js")`),
  ];
  const wrapped = c.bindings.map((b) => `(name = "${b}", wrapped = (moduleName = "agentix:${b}", innerBindings = [(name = "host", service = "host")])),`);
  const modules = c.modules.map((m) => `(name = ${JSON.stringify(m)}, ${m.endsWith(".wasm") ? "wasm" : "esModule"} = embed ${JSON.stringify(`logic/${m}`)})`);
  // workerd treats the first module as the entry point: worker.js, or on a paper orb what sits in front of it.
  // A thread on the kit starts at the entry that exports its Durable Object (build plan 6.2c).
  const first = c.onKit ? '"kit-entry.js"' : c.paper ? '"paper-entry.js"' : '"worker.js"';
  modules.sort((a, b) => Number(b.includes(first)) - Number(a.includes(first)));
  return `using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "main", worker = .thread),
    ${c.hostSocket ? `(name = "host", external = (address = ${JSON.stringify(`unix:${c.hostSocket}`)}, http = ())),` : ""}
    (name = "blocked", network = (allow = [])),
    ${c.outbound ? `(name = "out", network = (allow = [${(c.outbound === "dev" ? ["public", "private", "local"] : ["public"]).map((a) => `"${a}"`).join(", ")}], tlsOptions = (trustBrowserCas = true))),` : ""}
  ],
  sockets = [(name = "http", address = ${JSON.stringify(`unix:${c.socket}`)}, http = (), service = "main")],
  extensions = [(modules = [${extension.join(", ")}])],
);

const thread :Workerd.Worker = (
  modules = [${modules.join(", ")}],
  compatibilityDate = "2026-08-01",
  globalOutbound = "${c.outbound ? "out" : "blocked"}",
  ${c.onKit ? `durableObjectNamespaces = [(className = "KitObject", uniqueKey = "agentix-kit", preventEviction = true)],
  durableObjectStorage = (inMemory = void),` : ""}
  bindings = [
    ${c.onKit ? '(name = "KIT", durableObjectNamespace = "KitObject"),' : ""}
    (name = "SCOPE", json = embed "scope.json"),
    ${c.paper ? '(name = "PAPER", json = embed "paper.json"),' : ""}
    ${wrapped.join("\n    ")}
  ],
);
`;
}
