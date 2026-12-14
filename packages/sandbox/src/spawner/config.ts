import type { BindingName } from "../bindings/host";

// The workerd config for one sandbox:
// - A thread that declares no `hosts` gets `blocked`, which allows nothing.
// - One that does gets workerd's `public` network rule (or `public`, `private`, `local` in dev mode).
// - The socket is a unix path in a private folder, never `*:port`.
// - The only bindings out are the ones the manifest asked for.
export function workerdConfig(c: {
  modules: string[];
  socket: string;
  hostSocket: string | null;
  bindings: readonly BindingName[];
  kit?: readonly string[];
  paper?: boolean;
  mode?: "fork" | "live";
  outbound?: "public" | "dev" | null;
}): string {
  const extension = [
    ...c.bindings.map((b) => `(name = "agentix:${b}", esModule = embed "ext/${b}.js", internal = true)`),
    ...(c.kit ?? []).map((k) => `(name = "agentix:${k}", esModule = embed "ext/${k}.js")`),
  ];
  const wrapped = c.bindings.map(
    (b) => `(name = "${b}", wrapped = (moduleName = "agentix:${b}", innerBindings = [(name = "host", service = "host")])),`,
  );
  const modules = c.modules.map(
    (m) => `(name = ${JSON.stringify(m)}, ${m.endsWith(".wasm") ? "wasm" : "esModule"} = embed ${JSON.stringify(`logic/${m}`)})`,
  );
  // workerd treats the first module as the entry point: the one that exports the thread's Durable Object.
  const first = '"kit-entry.js"';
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
  durableObjectNamespaces = [(className = "KitObject", uniqueKey = "agentix-kit", preventEviction = true)],
  durableObjectStorage = (inMemory = void),
  bindings = [
    (name = "KIT", durableObjectNamespace = "KitObject"),
    (name = "SCOPE", json = embed "scope.json"),
    (name = "THREAD_ENV", json = embed "thread-env.json"),
    ${c.mode ? `(name = "mode", text = ${JSON.stringify(c.mode)}),` : ""}
    ${c.paper ? '(name = "PAPER", json = embed "paper.json"),' : ""}
    ${wrapped.join("\n    ")}
  ],
);
`;
}

export type ComposerBindingName = "bus" | "trade" | "storage" | "agent";

/**
 * The workerd config for one composer deployment: `logic/composer.js` + `logic/composer.wasm`,
 * no Durable Object, `globalOutbound` blocked, and only the bindings granted from `packages/composer/agx.json`.
 */
export function composerConfig(c: { socket: string; hostSocket: string; bindings: readonly ComposerBindingName[] }): string {
  const extension = c.bindings.map((b) => `(name = "agentix:${b}", esModule = embed "ext/${b}.js", internal = true)`);
  const wrapped = c.bindings.map(
    (b) => `(name = "${b}", wrapped = (moduleName = "agentix:${b}", innerBindings = [(name = "host", service = "host")])),`,
  );
  return `using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [
    (name = "main", worker = .composer),
    (name = "host", external = (address = ${JSON.stringify(`unix:${c.hostSocket}`)}, http = ())),
    (name = "blocked", network = (allow = [])),
  ],
  sockets = [(name = "http", address = ${JSON.stringify(`unix:${c.socket}`)}, http = (), service = "main")],
  extensions = [(modules = [${extension.join(", ")}])],
);

const composer :Workerd.Worker = (
  modules = [
    (name = "composer.js", esModule = embed "logic/composer.js"),
    (name = "composer.wasm", wasm = embed "logic/composer.wasm"),
  ],
  compatibilityDate = "2026-08-01",
  globalOutbound = "blocked",
  bindings = [
    ${wrapped.join("\n    ")}
  ],
);
`;
}
