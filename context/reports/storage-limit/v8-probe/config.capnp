using Workerd = import "/workerd/workerd.capnp";

const config :Workerd.Config = (
  services = [(name = "main", worker = .thread)],
  sockets = [(name = "http", address = "127.0.0.1:59821", http = (), service = "main")],
);

const thread :Workerd.Worker = (
  modules = [(name = "worker.js", esModule = embed "logic/worker.js")],
  compatibilityDate = "2026-08-01",
);
