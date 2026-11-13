// One binding per permission (docs/reference/threads/bindings/overview.mdx#modules). Each is a
// workerd extension module with a written shape, wrapping the one way back to the host, which
// stays inside it: a thread holds `env.storage`, never a socket it could point anywhere. The
// server on the other end is bound to this one thread on this one orb, so no call carries an id.

export const BINDINGS = {
  /** Private state, never the truth about money. A write names the version it read. */
  storage: `class Storage {
  #host;
  constructor(host) { this.#host = host; }
  async read() {
    const r = await this.#host.fetch("http://host/storage");
    if (!r.ok) throw new Error("storage read failed: " + r.status);
    return { data: await r.json(), version: r.headers.get("etag") };
  }
  /** False if someone else wrote first. */
  async write(data, version) {
    const r = await this.#host.fetch("http://host/storage", { method: "PUT", headers: { "if-match": version }, body: JSON.stringify(data) });
    if (r.status === 412) return false;
    if (!r.ok) throw new Error("storage write failed: " + r.status);
    return true;
  }
}
export default (env) => new Storage(env.host);`,
  /**
   * The thread's own files, by key, in a format of its choosing: bars it keeps, a cache (store rules 1 and 3).
   * One store per thread, across its orbs. A write past 100 MB fails, saying so (rule 2).
   */
  store: `class Store {
  #host;
  constructor(host) { this.#host = host; }
  #url(key) { return "http://host/store?key=" + encodeURIComponent(key); }
  /** The text kept under a key, or null. */
  async get(key) {
    const r = await this.#host.fetch(this.#url(key));
    if (r.status === 404) return null;
    if (!r.ok) throw new Error("store read failed: " + r.status);
    return r.text();
  }
  /** Keeps text under a key. Throws when the thread's store would pass its limit. */
  async put(key, value) {
    const r = await this.#host.fetch(this.#url(key), { method: "PUT", body: String(value) });
    if (!r.ok) throw new Error((await r.text()) || "store write failed: " + r.status);
  }
  async delete(key) {
    const r = await this.#host.fetch(this.#url(key), { method: "DELETE" });
    if (!r.ok) throw new Error("store delete failed: " + r.status);
  }
  /** The keys that start with a prefix, in order. */
  async list(prefix = "") {
    const r = await this.#host.fetch("http://host/store/keys?prefix=" + encodeURIComponent(prefix));
    if (!r.ok) throw new Error("store list failed: " + r.status);
    return r.json();
  }
}
export default (env) => new Store(env.host);`,
  /** What this orb's fills moved, read only. */
  fills: `class Fills {
  #host;
  constructor(host) { this.#host = host; }
  async moved() {
    const r = await this.#host.fetch("http://host/fills");
    if (!r.ok) throw new Error("can't read fills: " + r.status);
    return r.json();
  }
}
export default (env) => new Fills(env.host);`,
  /** A value kept for this thread on this orb, encrypted. Nothing outside the thread reads it back. */
  secrets: `class Secrets {
  #host;
  constructor(host) { this.#host = host; }
  async #ask(body) {
    const r = await this.#host.fetch("http://host/secrets", { method: "POST", body: JSON.stringify(body) });
    const said = await r.json();
    if (!r.ok) throw new Error(said.error);
    return said.result;
  }
  get(name) { return this.#ask({ op: "get", name }); }
  async put(name, value) { await this.#ask({ op: "put", name, value }); }
  async delete(name) { await this.#ask({ op: "delete", name }); }
  list() { return this.#ask({ op: "list" }); }
}
export default (env) => new Secrets(env.host);`,
  /** The network thread's storage on this orb: it writes, and an extension that asked reads. */
  network_storage: `class NetworkStorage {
  #host;
  constructor(host) { this.#host = host; }
  async read() {
    const r = await this.#host.fetch("http://host/network-storage");
    if (!r.ok) throw new Error("network storage read failed: " + r.status);
    return { data: await r.json(), version: r.headers.get("etag") };
  }
  /** False if someone else wrote first. Only the network thread can. */
  async write(data, version) {
    const r = await this.#host.fetch("http://host/network-storage", { method: "PUT", headers: { "if-match": version }, body: JSON.stringify(data) });
    if (r.status === 412) return false;
    if (!r.ok) throw new Error("network storage write refused: " + r.status);
    return true;
  }
}
export default (env) => new NetworkStorage(env.host);`,
  /** A paper orb's account, for the entry in front of its threads. The thread itself never holds this. */
  account: `class Account {
  #host;
  constructor(host) { this.#host = host; }
  async read() {
    const r = await this.#host.fetch("http://host/account");
    if (!r.ok) throw new Error("account read failed: " + r.status);
    return { data: await r.json(), version: r.headers.get("etag") };
  }
  async write(data, version) {
    const r = await this.#host.fetch("http://host/account", { method: "PUT", headers: { "if-match": version }, body: JSON.stringify(data) });
    if (r.status === 412) return false;
    if (!r.ok) throw new Error("account write failed: " + r.status);
    return true;
  }
}
export default (env) => new Account(env.host);`,
  /** Reads, and only reads, from another thread on this orb. Which orb isn't the thread's to say. */
  orb: `class Orb {
  #host;
  constructor(host) { this.#host = host; }
  async read(thread, uri, more = {}) {
    const r = await this.#host.fetch("http://host/orb/read", { method: "POST", body: JSON.stringify({ thread, uri, ...more }) });
    const body = await r.json();
    if (!r.ok) throw Object.assign(new Error(body.error), { kind: body.kind, retry_after_ms: body.retry_after_ms });
    return body.result;
  }
  async market(thread) {
    const r = await this.#host.fetch("http://host/orb/market", { method: "POST", body: JSON.stringify({ thread }) });
    const body = await r.json();
    if (!r.ok) throw new Error(body.error);
    return body.result;
  }
}
export default (env) => new Orb(env.host);`,
  /** Publishes under the subjects the manifest names; the router checks every message. */
  bus: `class Bus {
  #host;
  constructor(host) { this.#host = host; }
  async publish(subject, type, body, more = {}) {
    const r = await this.#host.fetch("http://host/publish", { method: "POST", body: JSON.stringify({ ...more, subject, type, body }) });
    if (!r.ok) throw new Error("publish refused: " + r.status + " " + (await r.text()));
  }
}
export default (env) => new Bus(env.host);`,
} as const;
export type BindingName = keyof typeof BINDINGS;
