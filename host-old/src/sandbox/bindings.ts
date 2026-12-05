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
   * One store per thread, across its orbs. A write past 100 MiB fails, saying so (rule 2).
   */
  store: `class Store {
  #host;
  constructor(host) { this.#host = host; }
  #url(key) { return "http://host/store?key=" + encodeURIComponent(key); }
  /** The text kept under a key with its version, or { value: null, version: "0" } when absent. */
  async read(key) {
    const r = await this.#host.fetch(this.#url(key));
    if (r.status === 404) return { value: null, version: "0" };
    if (!r.ok) throw new Error("store read failed: " + r.status);
    return { value: await r.text(), version: r.headers.get("etag") ?? "1" };
  }
  /** The text kept under a key, or null. */
  async get(key) {
    const r = await this.#host.fetch(this.#url(key));
    if (r.status === 404) return null;
    if (!r.ok) throw new Error("store read failed: " + r.status);
    return r.text();
  }
  /** Keeps text under a key. When version is given, returns false on 412 conflict. Throws when the thread's store would pass its limit or is read-only. */
  async put(key, value, version) {
    const headers = version !== undefined ? { "if-match": String(version) } : undefined;
    const r = await this.#host.fetch(this.#url(key), { method: "PUT", headers, body: String(value) });
    if (r.status === 412) return false;
    if (!r.ok) throw new Error((await r.text()) || "store write failed: " + r.status);
    return true;
  }
  async delete(key) {
    const r = await this.#host.fetch(this.#url(key), { method: "DELETE" });
    if (!r.ok) throw new Error((await r.text()) || "store delete failed: " + r.status);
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
  /** The orb's EIP-1193 / EIP-5792 wallet provider (build plan 12.3e). Bound to this orb and release; signing requires an active door call. */
  wallet: `class Wallet {
  #host;
  constructor(host) { this.#host = host; }
  async request(args, invocationId) {
    const headers = { "content-type": "application/json" };
    if (typeof invocationId === "string" && invocationId.length > 0) {
      headers["x-agentix-invocation"] = invocationId;
    }
    const r = await this.#host.fetch("http://host/wallet", {
      method: "POST",
      headers,
      body: JSON.stringify({ scope: args?.scope, request: args?.request }),
    });
    const said = await r.json();
    if (!r.ok || (said && said.error)) {
      const errObj = said?.error;
      const err = new Error(typeof errObj === "string" ? errObj : (errObj?.message ?? "wallet request failed: " + r.status));
      if (errObj && typeof errObj === "object" && "code" in errObj) err.code = errObj.code;
      else err.code = r.status;
      if (errObj && typeof errObj === "object" && "data" in errObj) err.data = errObj.data;
      throw err;
    }
    return said.result;
  }
}
export default (env) => new Wallet(env.host);`,
} as const;
export type BindingName = keyof typeof BINDINGS;
