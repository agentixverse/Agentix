import type { ZodType } from "zod";
import type {
  SignalDeliveryResult,
  SignalKeyRef,
  SignalMemo,
  SignalReadResult,
  SignalToken,
  TaskRecord,
  WakeReason,
} from "./types";

interface SignalInternals<T> {
  schema: ZodType<T>;
  migrate?: (value: unknown, fromVersion: number) => unknown;
}

const internals = new WeakMap<SignalToken<unknown>, SignalInternals<unknown>>();

export interface DefineSignalOptions<T> {
  name: string;
  version: number;
  schema: ZodType<T>;
  migrate?: (value: unknown, fromVersion: number) => unknown;
}

function isStrictJson(value: unknown, seen = new Set<unknown>()): boolean {
  if (value === null) return true;
  const t = typeof value;
  if (t === "string" || t === "boolean") return true;
  if (t === "number") return Number.isFinite(value);
  if (t !== "object") return false;
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.every((item) => isStrictJson(item, seen));
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  for (const val of Object.values(value as Record<string, unknown>)) {
    if (val !== undefined && !isStrictJson(val, seen)) return false;
  }
  return true;
}

export function defineSignal<T>(options: DefineSignalOptions<T>): SignalToken<T> {
  const { name, version, schema, migrate } = options;
  if (name.length === 0 || name.includes("/")) {
    throw new TypeError(`Signal name ${JSON.stringify(name)} must be non-empty and not contain "/"`);
  }
  if (!Number.isInteger(version) || version < 1) {
    throw new TypeError(`Signal ${name} version must be a positive integer`);
  }
  const token: SignalToken<T> = {
    name,
    version,
    key(key: string): SignalKeyRef {
      if (key.length === 0) {
        throw new TypeError(`Signal ${name} key must be non-empty`);
      }
      return { signal: name, key };
    },
  };
  internals.set(token, { schema, migrate });
  return token;
}

function internalsOf<T>(token: SignalToken<T>): SignalInternals<T> {
  const found = internals.get(token);
  if (!found) {
    throw new TypeError(`Signal ${token.name} was not created by defineSignal()`);
  }
  return found as SignalInternals<T>;
}

export function signalMemoName(signal: string, key: string): string {
  return `agentix.signal.${signal}/${key}`;
}

function memoOf(memos: Record<string, SignalMemo> | undefined, name: string): SignalMemo | undefined {
  return memos !== undefined && Object.hasOwn(memos, name) ? memos[name] : undefined;
}

export function deliverSignal<T>(
  record: TaskRecord | null | undefined,
  token: SignalToken<T>,
  key: string,
  value: unknown,
  now: number,
): { result: SignalDeliveryResult; nextMemos?: Record<string, SignalMemo> } {
  if (!record) {
    return { result: "not_found" };
  }
  if (record.status === "terminal" || record.status === "cancelling" || record.abortRequested) {
    return { result: "closed" };
  }
  const { schema } = internalsOf(token);
  if (key.length === 0 || !isStrictJson(value)) {
    return { result: "invalid" };
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) {
    return { result: "invalid" };
  }

  const name = signalMemoName(token.name, key);
  const stored = memoOf(record.signalMemos, name);
  if (stored !== undefined) {
    return { result: stored.expired === true ? "closed" : "duplicate" };
  }

  if (
    (record.status === "sleeping" || record.status === "waiting") &&
    record.wakeAt !== undefined &&
    record.wakeAt <= now &&
    record.signalKeys?.some((listed) => listed.signal === token.name && listed.key === key) === true
  ) {
    return {
      result: "closed",
      nextMemos: { ...record.signalMemos, [name]: { expired: true } },
    };
  }

  const memo: SignalMemo = {
    version: token.version,
    value: structuredClone(parsed.data),
  };
  return {
    result: "delivered",
    nextMemos: { ...record.signalMemos, [name]: memo },
  };
}

export function readSignal<T>(
  memos: Record<string, SignalMemo> | undefined,
  token: SignalToken<T>,
  key: string,
): SignalReadResult<T> {
  const stored = memoOf(memos, signalMemoName(token.name, key));
  if (stored === undefined) return undefined;
  if (stored.expired === true) return { kind: "expired" };
  const { schema, migrate } = internalsOf(token);
  if (stored.version === token.version) {
    const parsed = schema.safeParse(stored.value);
    if (!parsed.success) {
      throw new Error(`Signal ${token.name} stored value failed validation: ${parsed.error.message}`);
    }
    return { kind: "value", value: parsed.data };
  }
  if (stored.version > token.version) {
    throw new Error(`Signal ${token.name} value has version ${stored.version}, newer than ${token.version}`);
  }
  if (!migrate) {
    throw new Error(`Signal ${token.name} has no migration from version ${stored.version}`);
  }
  const migrated = migrate(stored.value, stored.version);
  if (!isStrictJson(migrated)) {
    throw new Error(`Signal ${token.name} migration from version ${stored.version} returned non-JSON`);
  }
  const parsed = schema.safeParse(migrated);
  if (!parsed.success) {
    throw new Error(`Signal ${token.name} migration from version ${stored.version} failed validation`);
  }
  return { kind: "value", value: parsed.data };
}

export interface SleepSpec {
  until?: number;
  signals?: SignalKeyRef[];
}

export function checkSleep(
  spec: SleepSpec,
  memos: Record<string, SignalMemo> | undefined,
  taskId: string,
): void {
  if (spec.until !== undefined && !Number.isFinite(spec.until)) {
    throw new Error(`Task ${taskId} cannot sleep with non-finite until`);
  }
  if (spec.until === undefined && (!spec.signals || spec.signals.length === 0)) {
    throw new Error(`Task ${taskId} cannot sleep without until or signals`);
  }
  for (const { signal, key } of spec.signals ?? []) {
    const stored = memoOf(memos, signalMemoName(signal, key));
    if (stored === undefined) continue;
    if (stored.expired === true) {
      throw new Error(`Task ${taskId} cannot sleep on signal ${signal} key ${key}: it expired`);
    }
    if (stored.consumed === true) {
      throw new Error(`Task ${taskId} cannot sleep on signal ${signal} key ${key}: it already woke a wait`);
    }
  }
}

function readyKey(
  spec: SleepSpec,
  memos: Record<string, SignalMemo> | undefined,
): SignalKeyRef | undefined {
  return spec.signals?.find(({ signal, key }) => {
    const stored = memoOf(memos, signalMemoName(signal, key));
    return stored !== undefined && stored.expired !== true && stored.consumed !== true;
  });
}

export function sleepDue(
  spec: SleepSpec,
  memos: Record<string, SignalMemo> | undefined,
  now: number,
): boolean {
  return readyKey(spec, memos) !== undefined || (spec.until !== undefined && spec.until <= now);
}

/**
 * First listed ready signal wins BEFORE deadline expiry processing.
 * Consumes winning key; otherwise on deadline expiry marks all unsatisfied keys expired.
 */
export function sleepWake(
  spec: SleepSpec,
  memos: Record<string, SignalMemo> | undefined,
  now: number,
): { wake: WakeReason; nextMemos: Record<string, SignalMemo> } | undefined {
  const ready = readyKey(spec, memos);
  if (ready !== undefined) {
    const name = signalMemoName(ready.signal, ready.key);
    const existing = memoOf(memos, name);
    if (!existing || existing.expired === true) return undefined;
    const consumed: SignalMemo = { ...existing, consumed: true };
    return {
      wake: { reason: "signal", signal: ready.signal, key: ready.key },
      nextMemos: { ...memos, [name]: consumed },
    };
  }
  if (spec.until === undefined || spec.until > now) {
    return undefined;
  }
  if (!spec.signals || spec.signals.length === 0) {
    return { wake: { reason: "time" }, nextMemos: { ...memos } };
  }
  const nextMemos: Record<string, SignalMemo> = { ...memos };
  for (const { signal, key } of spec.signals) {
    const name = signalMemoName(signal, key);
    if (memoOf(nextMemos, name) === undefined) {
      nextMemos[name] = { expired: true };
    }
  }
  return { wake: { reason: "expired" }, nextMemos };
}
