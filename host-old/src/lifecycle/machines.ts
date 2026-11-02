import { machine } from "@agentix/kernel";

// The machines as drawn on docs/project/state-machine.mdx. A test holds each one equal to its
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
  installed: ["superseded"],
  declined: [],
  superseded: [],
});
export type ReleaseState = (typeof releaseMachine.states)[number];

export const attachmentMachine = machine("attachment", {
  attached: ["detached"],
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
  resting: ["done"],
  done: [],
  failed: [],
});
export type ActionState = (typeof actionMachine.states)[number];

export const missionMachine = machine("mission", {
  opening: ["live", "closed", "closing"],
  live: ["closing"],
  closing: ["closed"],
  closed: [],
});
export type MissionState = (typeof missionMachine.states)[number];

export const deploymentMachine = machine("deployment", {
  fitting: ["awaiting_approval", "stopped"],
  awaiting_approval: ["fitting", "deployed", "stopped"],
  deployed: ["paused", "winding_down"],
  paused: ["deployed", "winding_down"],
  winding_down: ["stopped"],
  stopped: [],
});
export type DeploymentState = (typeof deploymentMachine.states)[number];

export const testMachine = machine("test", {
  queued: ["running", "cancelled"],
  running: ["done", "failed", "cancelled"],
  done: [],
  failed: [],
  cancelled: [],
});
export type TestState = (typeof testMachine.states)[number];

// One per mission. It handles what happened since it last looked, then sleeps again.
export const managerMachine = machine("manager", {
  asleep: ["thinking", "ended"],
  thinking: ["asleep", "thinking"],
  ended: [],
});
export type ManagerState = (typeof managerMachine.states)[number];

// In memory: a sandbox's state dies with the host, and nothing is healthy until it answers.
export const sandboxMachine = machine("sandbox", {
  starting: ["ready", "stopped"],
  ready: ["unhealthy", "stopping", "stopped"],
  unhealthy: ["ready", "stopping", "stopped"],
  stopping: ["stopped"],
  stopped: [],
});
export type SandboxState = (typeof sandboxMachine.states)[number];

// Every stored machine, so boot can prove the database enforces the same states as the code.
export const STORED = [
  { machine: hostMachine, table: "boots", column: "state" },
  { machine: releaseMachine, table: "thread_registry", column: "state" },
  { machine: attachmentMachine, table: "threads", column: "state" },
  { machine: orbMachine, table: "orbs", column: "state" },
  { machine: sectorMachine, table: "sectors", column: "state" },
  { machine: actionMachine, table: "actions", column: "state" },
  { machine: missionMachine, table: "missions", column: "state" },
  { machine: deploymentMachine, table: "deployments", column: "state" },
  { machine: testMachine, table: "tests", column: "state" },
  { machine: managerMachine, table: "managers", column: "state" },
];
