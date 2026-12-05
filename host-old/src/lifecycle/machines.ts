import { machine } from "@agentix/kernel";

// The machines as drawn on docs/reference/laws/state-machine.mdx. A test holds each one equal to its
// diagram. Moves to `down` from `recovering` and `open` are crashes: they are written by the
// next boot, which is the first to know.
export const hostMachine = machine("host", {
  down: ["recovering"],
  recovering: ["open", "down"],
  open: ["draining", "down"],
  draining: ["down"],
});
export type HostState = (typeof hostMachine.states)[number];

export const releaseMachine = machine("release", {
  found: ["scanned"],
  scanned: ["trusted", "declined"],
  trusted: ["installed"],
  installed: ["superseded", "revoking"],
  declined: [],
  superseded: ["revoking"],
  revoking: ["revoked"],
  revoked: [],
});
export type ReleaseState = (typeof releaseMachine.states)[number];
/** You took your trust away, or are about to have. */
export const RELEASE_REVOKED = ["revoking", "revoked"] as const satisfies readonly ReleaseState[];
/** It has your trust, or is still losing it, so revoking means something. */
export const RELEASE_REVOCABLE = ["installed", "superseded", "revoking"] as const satisfies readonly ReleaseState[];

// An orb's one thread, its network thread, is fixed for the orb's life: it never detaches (0046). `detached` stays
// a state only because rows from before extensions were removed may hold it.
export const attachmentMachine = machine("attachment", {
  attached: [],
  detached: [],
});

export const orbMachine = machine("orb", {
  created: ["connected", "archived"],
  connected: ["archived"],
  archived: [],
});
export type OrbState = (typeof orbMachine.states)[number];

export const sectorMachine = machine("sector", {
  active: ["archived"],
  archived: [],
});

// What Agentix knows about one thing done to the outside world, not what happened. Only
// `requested` proves nothing left, and only `done` and `failed` prove the outcome.
export const actionMachine = machine("action", {
  requested: ["sent", "failed"],
  sent: ["done", "failed", "unknown", "resting"],
  unknown: ["done", "failed", "resting"],
  resting: ["done", "failed"],
  done: [],
  failed: [],
});
export type ActionState = (typeof actionMachine.states)[number];

// Named sets of states, written here once; every other file uses the name (build plan 0.4).
/** `done` and `failed`: the outcome is proven, and nothing moves again. */
export const ACTION_FINAL = actionMachine.final;
/** Not final yet, so it may still move money: it counts as spent. */
export const ACTION_IN_FLIGHT = actionMachine.states.filter((s) => !ACTION_FINAL.includes(s));
/** It may have left the box and nothing has answered: its orb stays frozen until it is resolved. */
export const ACTION_UNANSWERED: readonly ActionState[] = ["sent", "unknown"];
/** Sent and not final: it may already have reached the venue. */
export const ACTION_SENT_OPEN = ACTION_IN_FLIGHT.filter((s) => s !== "requested");
/** Asked about again: a reply that was lost, or an order the venue holds. */
export const ACTION_ASKED_ABOUT: readonly ActionState[] = ["unknown", "resting"];

export const missionMachine = machine("mission", {
  exploring: ["live", "closed"],
  live: ["closing", "closed"],
  closing: ["live", "closed"],
  closed: [],
});
export type MissionState = (typeof missionMachine.states)[number];
/** Not closed yet: its blocks still run, and what it reads is its own. */
export const MISSION_OPEN = missionMachine.states.filter((s) => !missionMachine.final.includes(s));
/** Holding a position, so its exits run. */
export const MISSION_HOLDING: readonly MissionState[] = ["live", "closing"];
/** States in which a mission may take an entry trade. */
export const MISSION_ENTERABLE: readonly MissionState[] = ["exploring", "live"];
/** Not closing or closed yet, and holding a position. */
export const MISSION_CLOSABLE: readonly MissionState[] = ["live"];

export const deploymentMachine = machine("deployment", {
  fitting: ["awaiting_approval", "stopped"],
  awaiting_approval: ["fitting", "deployed", "stopped"],
  deployed: ["paused", "winding_down"],
  paused: ["deployed", "winding_down"],
  winding_down: ["stopped"],
  stopped: [],
});
export type DeploymentState = (typeof deploymentMachine.states)[number];
/** Its missions are still watched: running, paused, or winding down. */
export const DEPLOYMENT_WATCHED: readonly DeploymentState[] = ["deployed", "paused", "winding_down"];
/** Approved and not being wound down. */
export const DEPLOYMENT_RUNNING: readonly DeploymentState[] = ["deployed", "paused"];
/** Held back: no new entry starts, and the exits still run. The composer is told which. */
export const DEPLOYMENT_HELD: readonly DeploymentState[] = ["paused", "winding_down"];
/** What stopping its orb winds down. */
export const DEPLOYMENT_WINDABLE = deploymentMachine.into("winding_down");
/** While a deployment may receive a chat: being fitted, or awaiting approval (7.2a rule: saying what to change). */
export const DEPLOYMENT_CHATABLE: readonly DeploymentState[] = ["fitting", "awaiting_approval"];
/** Never approved, so it has no live period (8.2b: compare refuses it). */
export const DEPLOYMENT_UNAPPROVED: readonly DeploymentState[] = ["fitting", "awaiting_approval"];

export const testMachine = machine("test", {
  queued: ["running", "cancelled"],
  running: ["done", "failed", "cancelled"],
  done: [],
  failed: [],
  cancelled: [],
});
export type TestState = (typeof testMachine.states)[number];
export const TEST_CANCELLABLE = testMachine.into("cancelled");

export const issueMachine = machine("issue", {
  open: ["resolved"],
  resolved: [],
});

export const adjustmentMachine = machine("adjustment", {
  proposed: ["posted", "rejected", "stale"],
  posted: [],
  rejected: [],
  stale: [],
});
/** An entry a statement line is spoken for by: one that is waiting, or went through. */
export const ADJUSTMENT_CITING = adjustmentMachine.states.filter((s) => s === "proposed" || s === "posted");

// In memory: a sandbox's state dies with the host, and nothing is healthy until it answers.
export const sandboxMachine = machine("sandbox", {
  starting: ["ready", "stopped"],
  ready: ["unhealthy", "stopping", "stopped"],
  unhealthy: ["ready", "stopping", "stopped"],
  stopping: ["stopped"],
  stopped: [],
});
export type SandboxState = (typeof sandboxMachine.states)[number];
/** Answering, or once was: what stopping must stop first. */
export const SANDBOX_STOPPABLE = sandboxMachine.into("stopping");
/** On its way out, or out. */
export const SANDBOX_ENDING: readonly SandboxState[] = ["stopping", "stopped"];

// Every stored machine, so boot can prove the database enforces the same states as the code.
export const STORED = [
  { machine: hostMachine, table: "boots", column: "state" },
  { machine: releaseMachine, table: "thread_registry", column: "state" },
  { machine: attachmentMachine, table: "instances", column: "state" },
  { machine: orbMachine, table: "orbs", column: "state" },
  { machine: sectorMachine, table: "sectors", column: "state" },
  { machine: actionMachine, table: "actions", column: "state" },
  { machine: missionMachine, table: "missions", column: "state" },
  { machine: deploymentMachine, table: "deployments", column: "state" },
  { machine: testMachine, table: "tests", column: "state" },
];

export const RELEASE_UI_BLOCKED = ["revoking", "revoked", "declined"] as const;
export const RELEASE_TRUSTED = ["trusted", "installed"] as const;

export const walletSendMachine = machine("wallet_send", {
  reserved: ["signing", "failed", "superseded"],
  signing: ["submitted", "failed", "superseded"],
  submitted: ["confirmed", "reverted", "failed"],
  confirmed: [],
  reverted: [],
  failed: ["superseded"],
  superseded: [],
});
export type WalletSendState = (typeof walletSendMachine.states)[number];
export const WALLET_SEND_PENDING: readonly WalletSendState[] = ["signing", "submitted"];
export const WALLET_SEND_INACTIVE: readonly WalletSendState[] = ["failed", "superseded"];
// Settled: nothing more happens to it (packages/wallet `isSettledSendState` is the same set, kept exhaustive there).
export const WALLET_SEND_SETTLED: readonly WalletSendState[] = ["confirmed", "reverted", "failed"];
