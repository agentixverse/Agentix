import type { Database } from "bun:sqlite";
import { canonicalHash, row, rows } from "@agentix/kernel";
import { z } from "zod";
import type { Rooms } from "../infrastructure/rooms";
import type { Sandboxes } from "../sandbox/sandboxes";
import { doorOpOf, routeToolAsk } from "../composer/recorded-tool";
import { isHostHandle } from "../composer/runtime";
import { installedRelease } from "../threads/releases";
import { Refusal } from "../tradespace/errors";

export type HandleStatus = "active" | "stopped" | "broken" | "unbound";
export interface WiringRoomUse { key: string; room: string; last: number; clock: boolean; }
export interface WiringToolUse { tool: string; op: string; pure: boolean; conditional: boolean; }
export interface WiringDoorOp { tool: string; op: "trade" | "amend" | "cancel" | "close" | "transfer"; conditional: boolean; implicit: boolean; }
export interface WiringTarget {
  instance_id: number; thread: string; release_hash: string; reviewed_release_hash: string | null;
  orb_id: number | null; orb_name: string | null; orb_address: string | null; paper: boolean;
}
export interface WiringHandle {
  handle: string; kind: "orb" | "thread"; expected_thread: string;
  sector_id: number | null; sector_mode: "live" | "paper" | null;
  source: "you" | "chosen" | "sector" | "unbound";
  status: HandleStatus; stopped_at: number | null; reason: string | null;
  target: WiringTarget | null;
  rooms: WiringRoomUse[]; bus_tools: WiringToolUse[]; door_ops: WiringDoorOp[];
}
export interface WiringView {
  version_hash: string | null; sector_id: number | null; sector_mode: "live" | "paper" | null;
  handles: WiringHandle[]; clocks: WiringRoomUse[]; local_pure_tools: WiringToolUse[];
}
export interface WiringHandleDiff {
  handle: string; change: "added" | "removed" | "changed" | "unchanged";
  authority_changed: boolean; target_changed: boolean; release_changed: boolean; status_changed: boolean; rooms_changed: boolean;
  summary: string[]; before: WiringHandle | null; after: WiringHandle | null;
  added_door_ops: WiringDoorOp[]; removed_door_ops: WiringDoorOp[];
  added_bus_tools: WiringToolUse[]; removed_bus_tools: WiringToolUse[];
  added_rooms: WiringRoomUse[]; removed_rooms: WiringRoomUse[];
  changed_rooms: { key: string; room: string; before_last: number; after_last: number }[];
}
export interface WiringDiff { changed: boolean; summary: string[]; handles: WiringHandleDiff[]; }
export interface WiringPreviewResponse {
  wiring: WiringView; ready_to_deploy: boolean; blockers: string[];
  approval_hash: string | null; diff?: WiringDiff;
}
export interface InstanceConsumerEntry { deployment_id: number; version: string | null; key: string | null; last: number; }
export interface InstanceRoomDemand { room: string; effective_last: number; consumers: InstanceConsumerEntry[]; }
export interface InstanceConsumersResponse {
  instance_id: number; sector_id: number; thread: string; release_hash: string; orb_id: number | null;
  worker_state: "sleeping" | "starting" | "ready" | "stopping" | "stopped";
  in_flight_calls: number; rooms: InstanceRoomDemand[];
}

type DoorOpName = "trade" | "amend" | "cancel" | "close" | "transfer";
const DOOR_OP_SET = new Set<string>(["trade", "amend", "cancel", "close", "transfer"]);
function asDoorOp(op: string): DoorOpName | null {
  if (op === "trade" || op === "amend" || op === "cancel" || op === "close" || op === "transfer") return op;
  return null;
}

const SectorMeta = z.object({ id: z.number(), mode: z.enum(["live", "paper"]) });
const InstanceMeta = z.object({
  id: z.number(),
  sector_id: z.number(),
  thread: z.string(),
  release_hash: z.string(),
  state: z.string(),
});
const OrbMeta = z.object({
  id: z.number(),
  sector_id: z.number(),
  instance_id: z.number().nullable(),
  name: z.string(),
  state: z.string(),
});
const BindingMeta = z.object({
  handle: z.string(),
  instance_id: z.number(),
  stopped_at: z.number().nullable(),
});
const AddressMeta = z.object({ address: z.string() });
const DeploymentMeta = z.object({
  id: z.number(),
  sector_id: z.number(),
  version_id: z.number(),
  file: z.string().nullable(),
  sources: z.string(),
  approved_wiring: z.string().nullable().optional(),
});

interface ParsedUse {
  handle: string;
  kind: "orb" | "thread";
  expected_thread: string;
}

interface ExtractedProgramUses {
  uses: ParsedUse[];
  roomsByHandle: Map<string, WiringRoomUse[]>;
  clocks: WiringRoomUse[];
  busToolsByHandle: Map<string, WiringToolUse[]>;
  doorOpsByHandle: Map<string, WiringDoorOp[]>;
  localPureTools: WiringToolUse[];
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function extractProgramUses(db: Database, rawFile: string | null): ExtractedProgramUses {
  const uses: ParsedUse[] = [];
  const roomsByHandle = new Map<string, WiringRoomUse[]>();
  const clocks: WiringRoomUse[] = [];
  const busToolsByHandle = new Map<string, WiringToolUse[]>();
  const doorOpsByHandle = new Map<string, WiringDoorOp[]>();
  const localPureTools: WiringToolUse[] = [];

  if (!rawFile) {
    return { uses, roomsByHandle, clocks, busToolsByHandle, doorOpsByHandle, localPureTools };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawFile);
  } catch {
    return { uses, roomsByHandle, clocks, busToolsByHandle, doorOpsByHandle, localPureTools };
  }
  if (!isRecord(parsed)) {
    return { uses, roomsByHandle, clocks, busToolsByHandle, doorOpsByHandle, localPureTools };
  }

  const usesMap = new Map<string, ParsedUse>();
  if (isRecord(parsed.uses)) {
    for (const [handle, spec] of Object.entries(parsed.uses)) {
      if (isHostHandle(handle) || !isRecord(spec)) continue;
      if (typeof spec.orb === "string") {
        const u: ParsedUse = { handle, kind: "orb", expected_thread: spec.orb };
        uses.push(u);
        usesMap.set(handle, u);
      } else if (typeof spec.thread === "string") {
        const u: ParsedUse = { handle, kind: "thread", expected_thread: spec.thread };
        uses.push(u);
        usesMap.set(handle, u);
      }
    }
  }
  uses.sort((a, b) => a.handle.localeCompare(b.handle));

  // Extract rooms
  const addRoom = (key: string, roomStr: string, last: number) => {
    const isClock = roomStr.startsWith("clock.");
    const entry: WiringRoomUse = { key, room: roomStr, last, clock: isClock };
    if (isClock) {
      clocks.push(entry);
      return;
    }
    const parts = roomStr.split(".");
    const candidateHandle = parts[1] ?? "";
    if (usesMap.has(candidateHandle)) {
      const list = roomsByHandle.get(candidateHandle) ?? [];
      list.push(entry);
      roomsByHandle.set(candidateHandle, list);
      return;
    }
    // Fallback: match by expected_thread name if room names thread directly
    for (const u of uses) {
      if (u.expected_thread === candidateHandle) {
        const list = roomsByHandle.get(u.handle) ?? [];
        list.push(entry);
        roomsByHandle.set(u.handle, list);
        return;
      }
    }
  };

  if (isRecord(parsed.rooms)) {
    for (const [key, spec] of Object.entries(parsed.rooms)) {
      if (typeof spec === "string") {
        addRoom(key, spec, 1);
      } else if (isRecord(spec) && typeof spec.room === "string") {
        const last = typeof spec.last === "number" && Number.isFinite(spec.last) ? spec.last : 1;
        addRoom(key, spec.room, last);
      }
    }
  }

  // Helper to check if a thread tool is pure in its installed manifest
  const isToolPure = (threadName: string, op: string): boolean => {
    const rel = installedRelease(db, threadName);
    if (!rel) return false;
    const t = rel.manifest.tools?.[op];
    return t?.pure === true;
  };

  const addBusTool = (handle: string, tool: string, op: string, pure: boolean, conditional: boolean) => {
    const list = busToolsByHandle.get(handle) ?? [];
    const existing = list.find((x) => x.tool === tool);
    if (existing) {
      if (!conditional) existing.conditional = false;
      return;
    }
    list.push({ tool, op, pure, conditional });
    busToolsByHandle.set(handle, list);
  };

  const addDoorOp = (handle: string, tool: string, op: DoorOpName, conditional: boolean, implicit: boolean) => {
    const list = doorOpsByHandle.get(handle) ?? [];
    const existing = list.find((x) => x.op === op && x.tool === tool);
    if (existing) {
      if (!conditional) existing.conditional = false;
      if (!implicit) existing.implicit = false;
      return;
    }
    list.push({ tool, op, conditional, implicit });
    doorOpsByHandle.set(handle, list);
  };

  const recordToolCall = (tool: string, money: boolean | undefined, conditional: boolean) => {
    const dot = tool.indexOf(".");
    if (dot <= 0) return;
    const prefix = tool.slice(0, dot);
    const op = doorOpOf(tool);

    if (prefix === "sys") {
      const existing = localPureTools.find((x) => x.tool === tool);
      if (existing) {
        if (!conditional) existing.conditional = false;
      } else {
        localPureTools.push({ tool, op, pure: true, conditional });
      }
      return;
    }

    const route = routeToolAsk(tool, money);
    const handleUse = usesMap.get(prefix);
    if (!handleUse) return;

    if (route === "door") {
      const doorOp = asDoorOp(op);
      if (doorOp) {
        addDoorOp(handleUse.handle, tool, doorOp, conditional, false);
        if (doorOp === "trade") {
          // Implicit cancel and close paths for any trade
          if (!doorOpsByHandle.get(handleUse.handle)?.some((x) => x.op === "cancel")) {
            addDoorOp(handleUse.handle, `${handleUse.handle}.cancel`, "cancel", true, true);
          }
          if (!doorOpsByHandle.get(handleUse.handle)?.some((x) => x.op === "close")) {
            addDoorOp(handleUse.handle, `${handleUse.handle}.close`, "close", true, true);
          }
        }
      }
    } else if (route === "bus") {
      addBusTool(handleUse.handle, tool, op, isToolPure(handleUse.expected_thread, op), conditional);
    }
  };

  // Walk tree recursively
  const walk = (node: unknown, conditional: boolean) => {
    if (!isRecord(node)) return;
    const kind = typeof node.kind === "string" ? node.kind : "";
    const isConditionalBranch =
      conditional ||
      kind === "branch" ||
      kind === "when" ||
      kind === "if" ||
      "if" in node ||
      "guard" in node;

    if (kind === "call" && typeof node.tool === "string") {
      const money = typeof node.money === "boolean" ? node.money : undefined;
      recordToolCall(node.tool, money, conditional);
    } else if (kind === "order" && typeof node.via === "string") {
      recordToolCall(`${node.via}.trade`, true, conditional);
    }

    // Recurse into child arrays / branches
    for (const key of ["children", "steps", "branches", "cases"]) {
      const arr = node[key];
      if (Array.isArray(arr)) {
        for (const child of arr) walk(child, key === "branches" || key === "cases" ? true : isConditionalBranch);
      }
    }
    for (const key of ["then", "else", "body", "do", "tree"]) {
      if (key in node) walk(node[key], key === "then" || key === "else" ? true : isConditionalBranch);
    }
  };

  if ("tree" in parsed) walk(parsed.tree, false);

  // Sort everything deterministically
  clocks.sort((a, b) => a.key.localeCompare(b.key) || a.room.localeCompare(b.room));
  localPureTools.sort((a, b) => a.tool.localeCompare(b.tool));
  for (const list of roomsByHandle.values()) {
    list.sort((a, b) => a.key.localeCompare(b.key) || a.room.localeCompare(b.room));
  }
  for (const list of busToolsByHandle.values()) {
    list.sort((a, b) => a.tool.localeCompare(b.tool));
  }
  for (const list of doorOpsByHandle.values()) {
    list.sort((a, b) => a.tool.localeCompare(b.tool) || a.op.localeCompare(b.op));
  }

  return { uses, roomsByHandle, clocks, busToolsByHandle, doorOpsByHandle, localPureTools };
}

function buildTargetAndStatus(
  db: Database,
  use: ParsedUse,
  sector: { id: number; mode: "live" | "paper" } | null,
  instanceId: number | null,
  stoppedAt: number | null,
  reviewedReleaseMap: Map<string, string>,
): { status: HandleStatus; stopped_at: number | null; reason: string | null; target: WiringTarget | null } {
  if (instanceId === null) {
    return {
      status: "unbound",
      stopped_at: null,
      reason: `no binding for handle ${use.handle}`,
      target: null,
    };
  }

  const inst = row(
    InstanceMeta,
    db.query("SELECT id, sector_id, thread, release_hash, state FROM instances WHERE id = ?").get(instanceId),
  );
  if (!inst) {
    return {
      status: "broken",
      stopped_at: stoppedAt,
      reason: `instance ${instanceId} not found`,
      target: null,
    };
  }

  const rel = installedRelease(db, inst.thread);
  const effectiveRelease = rel?.hash ?? inst.release_hash;
  const orb = row(
    OrbMeta,
    db.query("SELECT id, sector_id, instance_id, name, state FROM orbs WHERE instance_id = ? LIMIT 1").get(inst.id),
  );
  const addrRow = orb
    ? row(
        AddressMeta,
        db.query("SELECT address FROM orb_addresses WHERE orb_id = ? AND released_at IS NULL ORDER BY created_at LIMIT 1").get(orb.id),
      )
    : null;

  const target: WiringTarget = {
    instance_id: inst.id,
    thread: inst.thread,
    release_hash: effectiveRelease,
    reviewed_release_hash: reviewedReleaseMap.get(use.handle) ?? null,
    orb_id: orb?.id ?? null,
    orb_name: orb?.name ?? null,
    orb_address: addrRow?.address ?? null,
    paper: sector ? sector.mode === "paper" : false,
  };

  if (stoppedAt !== null) {
    return { status: "stopped", stopped_at: stoppedAt, reason: "lane stopped", target };
  }
  if (inst.state !== "attached") {
    return { status: "broken", stopped_at: null, reason: `instance ${inst.id} is ${inst.state}`, target };
  }
  if (!rel) {
    return { status: "broken", stopped_at: null, reason: `thread ${inst.thread} is not installed`, target };
  }
  if (inst.thread !== use.expected_thread) {
    return {
      status: "broken",
      stopped_at: null,
      reason: `bound to ${inst.thread}, expected ${use.expected_thread}`,
      target,
    };
  }
  if (use.kind === "orb") {
    if (!orb) {
      return { status: "broken", stopped_at: null, reason: `no orb for instance ${inst.id}`, target };
    }
    if (orb.state === "archived") {
      return { status: "broken", stopped_at: null, reason: `orb ${orb.id} is archived`, target };
    }
  }

  return { status: "active", stopped_at: null, reason: null, target };
}

function reviewedReleasesFrom(approvedWiring: WiringView | null | undefined): Map<string, string> {
  const map = new Map<string, string>();
  if (!approvedWiring) return map;
  for (const h of approvedWiring.handles) {
    if (h.target?.release_hash) map.set(h.handle, h.target.release_hash);
  }
  return map;
}

const StoredWiringRoomUse = z.object({ key: z.string(), room: z.string(), last: z.number(), clock: z.boolean() });
const StoredWiringToolUse = z.object({ tool: z.string(), op: z.string(), pure: z.boolean(), conditional: z.boolean() });
const StoredWiringDoorOp = z.object({
  tool: z.string(),
  op: z.enum(["trade", "amend", "cancel", "close", "transfer"]),
  conditional: z.boolean(),
  implicit: z.boolean(),
});
const StoredWiringTarget = z.object({
  instance_id: z.number(),
  thread: z.string(),
  release_hash: z.string(),
  reviewed_release_hash: z.string().nullable(),
  orb_id: z.number().nullable(),
  orb_name: z.string().nullable(),
  orb_address: z.string().nullable(),
  paper: z.boolean(),
});
const StoredWiringHandle = z.object({
  handle: z.string(),
  kind: z.enum(["orb", "thread"]),
  expected_thread: z.string(),
  sector_id: z.number().nullable(),
  sector_mode: z.enum(["live", "paper"]).nullable(),
  source: z.enum(["you", "chosen", "sector", "unbound"]),
  status: z.enum(["active", "stopped", "broken", "unbound"]),
  stopped_at: z.number().nullable(),
  reason: z.string().nullable(),
  target: StoredWiringTarget.nullable(),
  rooms: z.array(StoredWiringRoomUse),
  bus_tools: z.array(StoredWiringToolUse),
  door_ops: z.array(StoredWiringDoorOp),
});
const StoredWiringView = z.object({
  version_hash: z.string().nullable(),
  sector_id: z.number().nullable(),
  sector_mode: z.enum(["live", "paper"]).nullable(),
  handles: z.array(StoredWiringHandle),
  clocks: z.array(StoredWiringRoomUse),
  local_pure_tools: z.array(StoredWiringToolUse),
});

export function parseStoredWiring(raw: string | null | undefined): WiringView | null {
  if (!raw) return null;
  try {
    const parsed = StoredWiringView.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    // ignore invalid stored JSON
  }
  return null;
}

/** Canonical host wiring resolver for an existing deployment (or a candidate upgrade file for it). */
export function resolveDeploymentWiring(
  db: Database,
  deploymentId: number,
  opts?: { file?: string; versionHash?: string; approvedWiring?: WiringView | null },
): WiringView {
  const d = row(
    DeploymentMeta,
    db.query("SELECT id, sector_id, version_id, file, sources, approved_wiring FROM deployments WHERE id = ?").get(deploymentId),
  );
  if (!d) throw new Refusal(404, `no deployment ${deploymentId}`);

  const sector = row(SectorMeta, db.query("SELECT id, mode FROM sectors WHERE id = ?").get(d.sector_id));
  const file = opts?.file ?? d.file;
  const versionHash =
    opts?.versionHash ??
    (file ? canonicalHash(JSON.parse(file)) : null);

  const approvedWiring = opts?.approvedWiring !== undefined ? opts.approvedWiring : parseStoredWiring(d.approved_wiring);
  const reviewedMap = reviewedReleasesFrom(approvedWiring);

  let srcs: Record<string, { source?: string }> = {};
  try {
    const parsedSrc: unknown = JSON.parse(d.sources);
    if (isRecord(parsedSrc)) srcs = parsedSrc as Record<string, { source?: string }>;
  } catch {
    srcs = {};
  }

  const bindings = rows(
    BindingMeta,
    db.query("SELECT handle, instance_id, stopped_at FROM deployment_bindings WHERE deployment_id = ?").all(deploymentId),
  );
  const bindingByHandle = new Map(bindings.map((b) => [b.handle, b]));

  const extracted = extractProgramUses(db, file);
  const handles: WiringHandle[] = extracted.uses.map((u) => {
    const b = bindingByHandle.get(u.handle);
    const resolved = buildTargetAndStatus(
      db,
      u,
      sector,
      b?.instance_id ?? null,
      b?.stopped_at ?? null,
      reviewedMap,
    );
    const rawSrc = u.kind === "orb" ? srcs[`lane:${u.handle}`]?.source : "sector";
    const source: WiringHandle["source"] = !b
      ? "unbound"
      : rawSrc === "chosen"
        ? "chosen"
        : rawSrc === "sector"
          ? "sector"
          : "you";
    return {
      handle: u.handle,
      kind: u.kind,
      expected_thread: u.expected_thread,
      sector_id: sector?.id ?? null,
      sector_mode: sector?.mode ?? null,
      source,
      status: resolved.status,
      stopped_at: resolved.stopped_at,
      reason: resolved.reason,
      target: resolved.target,
      rooms: extracted.roomsByHandle.get(u.handle) ?? [],
      bus_tools: extracted.busToolsByHandle.get(u.handle) ?? [],
      door_ops: extracted.doorOpsByHandle.get(u.handle) ?? [],
    };
  });

  return {
    version_hash: versionHash,
    sector_id: sector?.id ?? null,
    sector_mode: sector?.mode ?? null,
    handles,
    clocks: extracted.clocks,
    local_pure_tools: extracted.localPureTools,
  };
}

/** Canonical semantic projection hashed into approval tokens. Never includes display labels, timestamps, or consumer demand. */
export function wiringHashFacts(wiring: WiringView) {
  return {
    version_hash: wiring.version_hash,
    sector_id: wiring.sector_id,
    sector_mode: wiring.sector_mode,
    handles: [...wiring.handles]
      .sort((a, b) => a.handle.localeCompare(b.handle))
      .map((h) => ({
        handle: h.handle,
        kind: h.kind,
        expected_thread: h.expected_thread,
        status: h.status,
        instance_id: h.target?.instance_id ?? null,
        orb_id: h.target?.orb_id ?? null,
        thread: h.target?.thread ?? null,
        release_hash: h.target?.release_hash ?? null,
        paper: h.target?.paper ?? false,
        rooms: [...h.rooms]
          .sort((a, b) => a.key.localeCompare(b.key) || a.room.localeCompare(b.room))
          .map((r) => ({ key: r.key, room: r.room, last: r.last, clock: r.clock })),
        bus_tools: [...h.bus_tools]
          .sort((a, b) => a.tool.localeCompare(b.tool))
          .map((t) => ({ tool: t.tool, op: t.op, pure: t.pure, conditional: t.conditional })),
        door_ops: [...h.door_ops]
          .sort((a, b) => a.tool.localeCompare(b.tool) || a.op.localeCompare(b.op) || Number(a.implicit) - Number(b.implicit))
          .map((o) => ({ tool: o.tool, op: o.op, conditional: o.conditional, implicit: o.implicit })),
      })),
    clocks: [...wiring.clocks]
      .sort((a, b) => a.key.localeCompare(b.key) || a.room.localeCompare(b.room))
      .map((c) => ({ key: c.key, room: c.room, last: c.last, clock: c.clock })),
    local_pure_tools: [...wiring.local_pure_tools]
      .sort((a, b) => a.tool.localeCompare(b.tool))
      .map((t) => ({ tool: t.tool, op: t.op, pure: t.pure, conditional: t.conditional })),
  };
}

/** Deterministic structured diff between two WiringViews, leading with authority changes. */
export function diffWiring(before: WiringView | null, after: WiringView): WiringDiff {
  const beforeMap = new Map((before?.handles ?? []).map((h) => [h.handle, h]));
  const afterMap = new Map(after.handles.map((h) => [h.handle, h]));
  const names = [...new Set([...beforeMap.keys(), ...afterMap.keys()])].sort((a, b) => a.localeCompare(b));

  const handleDiffs: WiringHandleDiff[] = names.map((handle) => {
    const b = beforeMap.get(handle) ?? null;
    const a = afterMap.get(handle) ?? null;

    const bDoors = b?.door_ops ?? [];
    const aDoors = a?.door_ops ?? [];
    const doorKey = (d: WiringDoorOp) => `${d.tool}:${d.op}:${d.implicit}`;
    const bDoorSet = new Set(bDoors.map(doorKey));
    const aDoorSet = new Set(aDoors.map(doorKey));
    const added_door_ops = aDoors.filter((d) => !bDoorSet.has(doorKey(d)));
    const removed_door_ops = bDoors.filter((d) => !aDoorSet.has(doorKey(d)));

    const bBus = b?.bus_tools ?? [];
    const aBus = a?.bus_tools ?? [];
    const bBusSet = new Set(bBus.map((t) => t.tool));
    const aBusSet = new Set(aBus.map((t) => t.tool));
    const added_bus_tools = aBus.filter((t) => !bBusSet.has(t.tool));
    const removed_bus_tools = bBus.filter((t) => !aBusSet.has(t.tool));

    const bRooms = new Map((b?.rooms ?? []).map((r) => [r.key, r]));
    const aRooms = new Map((a?.rooms ?? []).map((r) => [r.key, r]));
    const added_rooms: WiringRoomUse[] = [];
    const removed_rooms: WiringRoomUse[] = [];
    const changed_rooms: { key: string; room: string; before_last: number; after_last: number }[] = [];

    for (const [k, r] of aRooms) {
      const prev = bRooms.get(k);
      if (!prev || prev.room !== r.room) {
        added_rooms.push(r);
        if (prev && prev.room !== r.room) removed_rooms.push(prev);
      } else if (prev.last !== r.last) {
        changed_rooms.push({ key: k, room: r.room, before_last: prev.last, after_last: r.last });
      }
    }
    for (const [k, r] of bRooms) {
      if (!aRooms.has(k)) removed_rooms.push(r);
    }

    const authority_changed = added_door_ops.length > 0 || removed_door_ops.length > 0;
    const target_changed =
      (b?.target?.instance_id ?? null) !== (a?.target?.instance_id ?? null) ||
      (b?.target?.orb_id ?? null) !== (a?.target?.orb_id ?? null);
    const release_changed = (b?.target?.release_hash ?? null) !== (a?.target?.release_hash ?? null);
    const status_changed = (b?.status ?? null) !== (a?.status ?? null);
    const rooms_changed =
      added_rooms.length > 0 || removed_rooms.length > 0 || changed_rooms.length > 0;
    const bus_changed = added_bus_tools.length > 0 || removed_bus_tools.length > 0;

    const summary: string[] = [];
    if (added_door_ops.length > 0) {
      summary.push(`${handle}: adds Door authority (${added_door_ops.map((d) => d.op).join(", ")})`);
    }
    if (removed_door_ops.length > 0) {
      summary.push(`${handle}: removes Door authority (${removed_door_ops.map((d) => d.op).join(", ")})`);
    }
    if (target_changed) {
      const fromLabel = b?.target?.orb_id != null ? `orb #${b.target.orb_id}` : b?.target ? `instance #${b.target.instance_id}` : "unbound";
      const toLabel = a?.target?.orb_id != null ? `orb #${a.target.orb_id}` : a?.target ? `instance #${a.target.instance_id}` : "unbound";
      summary.push(`${handle}: target changed ${fromLabel} -> ${toLabel}`);
    }
    if (release_changed) {
      const fromRel = b?.target?.release_hash ? b.target.release_hash.slice(0, 12) : "none";
      const toRel = a?.target?.release_hash ? a.target.release_hash.slice(0, 12) : "none";
      summary.push(`${handle}: release changed ${fromRel} -> ${toRel}`);
    }
    if (status_changed) {
      summary.push(`${handle}: status ${b?.status ?? "none"} -> ${a?.status ?? "none"}`);
    }
    if (rooms_changed) {
      summary.push(`${handle}: room subscriptions changed`);
    }
    if (bus_changed) {
      summary.push(`${handle}: Bus tools changed`);
    }

    const change: WiringHandleDiff["change"] = !b
      ? "added"
      : !a
        ? "removed"
        : authority_changed || target_changed || release_changed || status_changed || rooms_changed || bus_changed
          ? "changed"
          : "unchanged";

    return {
      handle,
      change,
      authority_changed,
      target_changed,
      release_changed,
      status_changed,
      rooms_changed,
      summary,
      before: b,
      after: a,
      added_door_ops,
      removed_door_ops,
      added_bus_tools,
      removed_bus_tools,
      added_rooms,
      removed_rooms,
      changed_rooms,
    };
  });

  // Sort: authority changes first, then target, release, status, rooms, unchanged; tie-break by handle name
  const rank = (d: WiringHandleDiff) => {
    if (d.authority_changed) return 0;
    if (d.target_changed) return 1;
    if (d.release_changed) return 2;
    if (d.status_changed) return 3;
    if (d.rooms_changed) return 4;
    if (d.change !== "unchanged") return 5;
    return 6;
  };
  handleDiffs.sort((a, b) => rank(a) - rank(b) || a.handle.localeCompare(b.handle));

  const summary = handleDiffs.flatMap((h) => h.summary);
  const changed = handleDiffs.some((h) => h.change !== "unchanged");
  return { changed, summary, handles: handleDiffs };
}

/** Pure read-only preview of wiring for a draft or candidate deployment. ZERO DB writes, ZERO worker starts. */
export function previewWiring(
  db: Database,
  input: {
    file?: string;
    version_id?: number;
    sector_id?: number | null;
    orb_id?: number | null;
    lanes?: Record<string, number> | null;
    compare_to_deployment_id?: number | null;
  },
): WiringPreviewResponse {
  let file = input.file ?? null;
  if (!file && input.version_id !== undefined) {
    const tv = row(
      z.object({ file: z.string().nullable() }),
      db.query("SELECT file FROM template_versions WHERE id = ?").get(input.version_id),
    );
    file = tv?.file ?? null;
  }

  let versionHash: string | null = null;
  if (file) {
    try {
      versionHash = canonicalHash(JSON.parse(file));
    } catch {
      versionHash = null;
    }
  }

  // Resolve sector (explicit or inferred from orb_id)
  let sectorId = input.sector_id ?? null;
  if (sectorId === null && input.orb_id != null) {
    const o = row(z.object({ sector_id: z.number() }), db.query("SELECT sector_id FROM orbs WHERE id = ?").get(input.orb_id));
    sectorId = o?.sector_id ?? null;
  }
  const sector = sectorId !== null
    ? row(SectorMeta, db.query("SELECT id, mode FROM sectors WHERE id = ?").get(sectorId))
    : null;

  const extracted = extractProgramUses(db, file);
  const blockers: string[] = [];
  if (!file) blockers.push("strategy file is required");
  if (!sector) blockers.push("select a sector");

  const emptyReviewed = new Map<string, string>();
  const handles: WiringHandle[] = extracted.uses.map((u) => {
    let instanceId: number | null = null;
    let source: WiringHandle["source"] = "unbound";

    if (sector) {
      if (u.kind === "orb") {
        const pickedOrbId = input.lanes?.[u.handle] ?? input.orb_id ?? null;
        if (pickedOrbId !== null) {
          const orbRow = row(
            OrbMeta,
            db.query("SELECT id, sector_id, instance_id, name, state FROM orbs WHERE id = ? AND sector_id = ?").get(pickedOrbId, sector.id),
          );
          if (orbRow?.instance_id != null) {
            instanceId = orbRow.instance_id;
            source = input.lanes?.[u.handle] !== undefined ? "you" : "chosen";
          }
        }
      } else {
        const instRow = row(
          z.object({ id: z.number() }),
          db.query("SELECT id FROM instances WHERE sector_id = ? AND thread = ? AND state = 'attached' ORDER BY id LIMIT 1").get(sector.id, u.expected_thread),
        );
        if (instRow) {
          instanceId = instRow.id;
          source = "sector";
        }
      }
    }

    const resolved = buildTargetAndStatus(db, u, sector, instanceId, null, emptyReviewed);
    if (resolved.status !== "active") {
      blockers.push(`${u.handle}: ${resolved.reason ?? resolved.status}`);
    }

    return {
      handle: u.handle,
      kind: u.kind,
      expected_thread: u.expected_thread,
      sector_id: sector?.id ?? null,
      sector_mode: sector?.mode ?? null,
      source,
      status: resolved.status,
      stopped_at: resolved.stopped_at,
      reason: resolved.reason,
      target: resolved.target,
      rooms: extracted.roomsByHandle.get(u.handle) ?? [],
      bus_tools: extracted.busToolsByHandle.get(u.handle) ?? [],
      door_ops: extracted.doorOpsByHandle.get(u.handle) ?? [],
    };
  });

  const wiring: WiringView = {
    version_hash: versionHash,
    sector_id: sector?.id ?? null,
    sector_mode: sector?.mode ?? null,
    handles,
    clocks: extracted.clocks,
    local_pure_tools: extracted.localPureTools,
  };

  const ready_to_deploy = blockers.length === 0 && sector !== null;
  const approval_hash = ready_to_deploy ? canonicalHash({ version_hash: versionHash, wiring: wiringHashFacts(wiring) }) : null;

  let diff: WiringDiff | undefined;
  if (input.compare_to_deployment_id != null) {
    const before = resolveDeploymentWiring(db, input.compare_to_deployment_id);
    diff = diffWiring(before, wiring);
  }

  return {
    wiring,
    ready_to_deploy,
    blockers,
    approval_hash,
    ...(diff !== undefined ? { diff } : {}),
  };
}

/** Parse composer/deployment listener identity (`composer:<id>[:<version>[:<key>]]` or `deployment:<id>[:<version>[:<key>]]`). */
function parseConsumerWho(who: string): { deployment_id: number; version: string | null; key: string | null } | null {
  const m = /^(?:composer|deployment):(\d+)(?::([^:]*)(?::(.*))?)?$/.exec(who);
  if (!m) return null;
  const deployment_id = Number(m[1]);
  const version = m[2] && m[2].length > 0 ? m[2] : null;
  const key = m[3] && m[3].length > 0 ? m[3] : null;
  return { deployment_id, version, key };
}

/** Strictly observational consumer view for one instance. NEVER wakes a sleeping worker. */
export function resolveInstanceConsumers(
  db: Database,
  rooms: Pick<Rooms, "listeners">,
  sandboxes: { list: () => readonly { instance_id: number | null; state: string; in_flight_calls: number }[] },
  instanceId: number,
): InstanceConsumersResponse {
  const inst = row(
    InstanceMeta,
    db.query("SELECT id, sector_id, thread, release_hash, state FROM instances WHERE id = ?").get(instanceId),
  );
  if (!inst) throw new Refusal(404, `no instance ${instanceId}`);

  const orb = row(
    z.object({ id: z.number() }),
    db.query("SELECT id FROM orbs WHERE instance_id = ? LIMIT 1").get(inst.id),
  );
  const rel = installedRelease(db, inst.thread);
  const effectiveRelease = rel?.hash ?? inst.release_hash;

  const liveList = sandboxes.list();
  const live = liveList.find((s) => s.instance_id === inst.id) ?? null;
  const rawState = live?.state;
  const worker_state: InstanceConsumersResponse["worker_state"] =
    rawState === "starting" || rawState === "ready" || rawState === "stopping" || rawState === "stopped"
      ? rawState
      : "sleeping";
  const in_flight_calls = live?.in_flight_calls ?? 0;

  const byRoom = new Map<string, InstanceConsumerEntry[]>();
  for (const l of rooms.listeners()) {
    if (l.instanceId !== inst.id) continue;
    const parsed = parseConsumerWho(l.name);
    if (!parsed) continue;
    const list = byRoom.get(l.room) ?? [];
    if (parsed.key !== null || parsed.version !== null) {
      list.push({
        deployment_id: parsed.deployment_id,
        version: parsed.version,
        key: parsed.key,
        last: l.last,
      });
    } else {
      // Real `composer:<depId>` listeners share one router subscription across all declared keys on (instanceId, room).
      // Enrich with the deployment's version hash and each declared room key targeting this instance + room.
      let expanded = false;
      try {
        const w = resolveDeploymentWiring(db, parsed.deployment_id);
        const matchingKeys: { key: string; last: number }[] = [];
        for (const h of w.handles) {
          if (h.status !== "active" || h.target?.instance_id !== inst.id) continue;
          for (const r of h.rooms) {
            if (r.room === l.room) matchingKeys.push({ key: r.key, last: r.last });
          }
        }
        if (matchingKeys.length > 0) {
          expanded = true;
          for (const mk of matchingKeys) {
            list.push({
              deployment_id: parsed.deployment_id,
              version: w.version_hash,
              key: mk.key,
              last: mk.last,
            });
          }
        }
      } catch {
        // Fall back to raw listener record if deployment row isn't present (e.g. unit stub)
      }
      if (!expanded) {
        list.push({
          deployment_id: parsed.deployment_id,
          version: null,
          key: null,
          last: l.last,
        });
      }
    }
    byRoom.set(l.room, list);
  }

  const roomDemands: InstanceRoomDemand[] = [...byRoom.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([room, consumers]) => {
      consumers.sort((a, b) => a.deployment_id - b.deployment_id || (a.key ?? "").localeCompare(b.key ?? ""));
      const effective_last = consumers.reduce((max, c) => Math.max(max, c.last), 0);
      return { room, effective_last, consumers };
    });

  return {
    instance_id: inst.id,
    sector_id: inst.sector_id,
    thread: inst.thread,
    release_hash: effectiveRelease,
    orb_id: orb?.id ?? null,
    worker_state,
    in_flight_calls,
    rooms: roomDemands,
  };
}
