import { randomUUID } from "node:crypto";

export type InvocationEntry = {
  action_id: string;
  release_hash: string;
  expires_at: number;
};

export type InvocationRegistry = {
  register(orbId: number, actionId: string, releaseHash: string, ttlMs?: number): string;
  get(orbId: number, invocationId: string, now?: number): InvocationEntry | null;
  delete(orbId: number, invocationId: string): void;
  size(): number;
};

const DEFAULT_INVOCATION_TTL_MS = 60_000;

export function createInvocationRegistry(): InvocationRegistry {
  const entries = new Map<string, InvocationEntry>();
  const key = (orbId: number, invocationId: string) => `${orbId}:${invocationId}`;

  return {
    register(orbId, actionId, releaseHash, ttlMs = DEFAULT_INVOCATION_TTL_MS) {
      const id = randomUUID();
      entries.set(key(orbId, id), {
        action_id: actionId,
        release_hash: releaseHash,
        expires_at: Date.now() + ttlMs,
      });
      return id;
    },
    get(orbId, invocationId, now = Date.now()) {
      const k = key(orbId, invocationId);
      const entry = entries.get(k);
      if (!entry) return null;
      if (now > entry.expires_at) {
        entries.delete(k);
        return null;
      }
      return entry;
    },
    delete(orbId, invocationId) {
      entries.delete(key(orbId, invocationId));
    },
    size() {
      return entries.size;
    },
  };
}
