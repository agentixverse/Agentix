import { z } from "zod";
import { ThreadError } from "@agentix/spec";
import { roomMatch, RoomRefused, type Declared, type RoomMessage, type Rooms } from "../infrastructure/rooms";
import { CallFailed, CallRefused, type Delivered, type Tools } from "../infrastructure/tools";
import type { Manifest } from "../threads/manifest";

// The host's side of `agentix:thread` (packages/sandbox/src/kit/thread.js), build plan 6.2b. One WebSocket
// on the worker's own socket carries everything both ways (rooms "The transport"; spike 2 of 6.2b): the
// rooms with listeners, a room's list (newest first) and a call in; a publish, a call of its own, a raised `last` and
// each answer out. The thread never sees the socket.
//
// A thread has only what its manifest declares (kit overview rule 1): its publishes go through the
// router's checks, its calls through `call`'s, and it joins only the rooms in `listens`.

export type KitHost = {
  rooms: Rooms;
  tools: () => Tools | null;
  declared: () => readonly Declared[];
  log: (event: string, detail?: Record<string, unknown>) => void;
};

export type KitLink = {
  /** A call to one of its tools: its output, or what it said in the one error shape. */
  call(tool: string, input: unknown, timeoutMs: number, opts?: { invocation_id?: string }): Promise<Delivered>;
  /** Tells it which of its rooms have listeners now, each with its `last` (kit/thread rule 1). */
  sayRooms(): void;
  close(): void;
};

type Out = { t: "publish"; room: string; body?: unknown[]; time?: number; visible_at?: number; error?: { kind: string; message: string; retry_after_ms?: number } } | { t: "call"; id: number; tool: string; input: unknown } | { t: "answer"; id: number; output?: unknown; error?: unknown } | { t: "subscribe"; room: string; last: number };

/** The most of a message in one frame; past it, it goes in parts. */
const PART_CHARS = 512 * 1024;
const Part = z.object({ t: z.literal("part"), id: z.number().int(), i: z.number().int().min(0), of: z.number().int().min(1), s: z.string() });

export async function connectKit(o: { socket: string; thread: string; orb: number; source: string; manifest: Manifest; host: KitHost; openMs?: number; paper?: boolean }): Promise<KitLink> {
  const { host, thread, orb } = o;
  const ws = new WebSocket(`ws+unix://${o.socket}:/kit`);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${thread} didn't open its kit socket`)), o.openMs ?? 5_000);
    ws.onopen = () => {
      clearTimeout(timer);
      resolve();
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error(`${thread}'s kit socket failed to open`));
    };
  });

  let nextId = 1;
  const waiting = new Map<number, (d: Delivered) => void>();
  const listening = new Map<string, () => void>();
  let closed = false;
  // A message past one frame goes as parts, `{ t: "part", id, i, of, s }`, joined at the other end
  // (packages/sandbox/src/kit/thread.js): a year's bars into a test, and its report back.
  let nextPart = 1;
  const send = (m: unknown) => {
    if (closed) return;
    const text = JSON.stringify(m);
    if (text.length <= PART_CHARS) return ws.send(text);
    const id = nextPart++;
    const of = Math.ceil(text.length / PART_CHARS);
    for (let i = 0; i < of; i++) ws.send(JSON.stringify({ t: "part", id, i, of, s: text.slice(i * PART_CHARS, (i + 1) * PART_CHARS) }));
  };
  const parts = new Map<number, string[]>();
  const by = { thread, orb, source: o.source };
  // On a paper orb the paper venue in front of the thread speaks for the account, in these two rooms;
  // the kit's guard keeps the thread's own words out of them (paper venue page; build plan 6.2c).
  const paperRoom = (room: string) => !!o.paper && (room === `statement.${thread}.${orb}` || room === `orders.${thread}.${orb}.report`);
  const listens = (o.manifest.listens ?? []).map((r) => ({ ...r, room: r.room.replaceAll("{orb}", String(orb)) }));

  function join(room: string, last: number) {
    listening.get(room)?.();
    try {
      listening.set(
        room,
        host.rooms.subscribe(room, { last, who: { orb }, name: `kit:${thread}:${orb}` }, (m: RoomMessage) => send("body" in m ? { t: "list", room: m.room, body: m.body, time: m.time, ...(m.visible_at !== undefined ? { visible_at: m.visible_at } : {}) } : { t: "list", room: m.room, error: m.error })),
      );
    } catch (error) {
      if (!(error instanceof RoomRefused)) throw error;
      host.log("kit-listen-refused", { thread, orb, room, reason: error.message });
    }
  }

  async function heard(m: Out) {
    if (m.t === "publish") {
      const room = m.room.replaceAll("{thread}", thread).replaceAll("{orb}", String(orb));
      const as = paperRoom(room) ? { thread: "host", orb, source: `paper@${o.source}` } : by;
      try {
        if (m.error) {
          const said = ThreadError.shape.error.safeParse(m.error);
          if (!said.success) throw new RoomRefused(`${m.room}'s error isn't in the one error shape`);
          host.rooms.publishError(as, room, said.data);
        } else {
          if (!Array.isArray(m.body)) throw new RoomRefused(`${m.room}'s body must be a list`);
          if (typeof m.time !== "number") throw new RoomRefused(`${m.room}'s message needs a time, in epoch ms`);
          host.rooms.publish(as, room, m.body, { time: m.time, ...(m.visible_at !== undefined ? { visible_at: m.visible_at } : {}) });
        }
      } catch (error) {
        if (!(error instanceof RoomRefused)) throw error;
        host.log("kit-publish-refused", { thread, orb, room: m.room, reason: error.message });
      }
    } else if (m.t === "call") {
      const tools = host.tools();
      try {
        if (!tools) throw new CallRefused("calls aren't open yet");
        send({ t: "answer", id: m.id, output: await tools.call(m.tool, m.input, { thread, orb, calls: o.manifest.calls ?? [] }) });
      } catch (error) {
        const said = error instanceof CallFailed ? error.error : { kind: "refused", message: error instanceof Error ? error.message : String(error) };
        send({ t: "answer", id: m.id, error: said });
      }
    } else if (m.t === "answer") {
      const done = waiting.get(m.id);
      if (!done) return;
      waiting.delete(m.id);
      done(m.error !== undefined ? { error: m.error } : { output: m.output });
    } else if (m.t === "subscribe") {
      const room = m.room.replaceAll("{orb}", String(orb));
      if (!listens.some((r) => r.room === room)) host.log("kit-listen-refused", { thread, orb, room, reason: "not in listens" });
      else join(room, m.last);
    }
  }

  ws.onmessage = (event) => {
    let m: Out;
    try {
      const raw = JSON.parse(String(event.data));
      const part = Part.safeParse(raw);
      if (part.success) {
        const got = parts.get(part.data.id) ?? [];
        got[part.data.i] = part.data.s;
        parts.set(part.data.id, got);
        if (got.filter((x) => x !== undefined).length < part.data.of) return;
        parts.delete(part.data.id);
        m = JSON.parse(got.join(""));
      } else m = raw;
    } catch {
      return;
    }
    heard(m).catch((error) => host.log("kit-message-failed", { thread, orb, reason: error instanceof Error ? error.message : String(error) }));
  };
  ws.onclose = () => close();

  function close() {
    if (closed) return;
    closed = true;
    for (const off of listening.values()) off();
    listening.clear();
    for (const done of waiting.values()) done({ error: { message: `${thread}'s sandbox went away` } });
    waiting.clear();
    try {
      ws.close();
    } catch {}
  }

  const link: KitLink = {
    call(tool, input, timeoutMs, opts) {
      const id = nextId++;
      return new Promise<Delivered>((resolve) => {
        const timer = setTimeout(() => {
          waiting.delete(id);
          resolve({ error: { message: `${thread}.${tool} didn't answer within ${timeoutMs} ms` }, late: true });
        }, timeoutMs);
        waiting.set(id, (d) => {
          clearTimeout(timer);
          resolve(d);
        });
        send({ t: "call", id, tool, input, ...(opts?.invocation_id ? { invocation_id: opts.invocation_id } : {}) });
      });
    },
    sayRooms() {
      const mine = host.declared().filter((d) => d.thread === thread);
      const rooms = host.rooms
        .wanted(thread)
        .map((w) => {
          const parts = mine.map((d) => roomMatch(d.pattern, w.room)).find((p) => p !== null);
          return parts && (!("orb" in parts) || parts.orb === String(orb)) ? { name: w.room, last: w.last, ...parts } : null;
        })
        .filter((r) => r !== null);
      send({ t: "rooms", rooms });
    },
    close,
  };

  // A room in `listens` is joined at start with its declared count (kit/thread rule 4).
  for (const { room, last } of listens) join(room, last);
  link.sayRooms();
  return link;
}
