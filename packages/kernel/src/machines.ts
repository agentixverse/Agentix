import { machine } from "./machine";

// The state machines as specified in docs/reference/laws/state-machine.mdx.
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
export const RELEASE_REVOKED = ["revoking", "revoked"] as const satisfies readonly ReleaseState[];
export const RELEASE_REVOCABLE = ["installed", "superseded", "revoking"] as const satisfies readonly ReleaseState[];
export const RELEASE_UI_BLOCKED = ["revoking", "revoked", "declined"] as const;
export const RELEASE_TRUSTED = ["trusted", "installed"] as const;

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

export const actionMachine = machine("action", {
  requested: ["sent", "failed"],
  sent: ["done", "failed", "unknown", "resting"],
  unknown: ["done", "failed", "resting"],
  resting: ["done", "failed"],
  done: [],
  failed: [],
});
export type ActionState = (typeof actionMachine.states)[number];

export const ACTION_FINAL = actionMachine.final;
export const ACTION_IN_FLIGHT = actionMachine.states.filter((s) => !ACTION_FINAL.includes(s));
export const ACTION_UNANSWERED: readonly ActionState[] = ["sent", "unknown"];
export const ACTION_SENT_OPEN = ACTION_IN_FLIGHT.filter((s) => s !== "requested");
export const ACTION_ASKED_ABOUT: readonly ActionState[] = ["unknown", "resting"];

export const missionMachine = machine("mission", {
  exploring: ["live", "closed"],
  live: ["closing", "closed"],
  closing: ["live", "closed"],
  closed: [],
});
export type MissionState = (typeof missionMachine.states)[number];
export const MISSION_OPEN = missionMachine.states.filter((s) => !missionMachine.final.includes(s));
export const MISSION_HOLDING: readonly MissionState[] = ["live", "closing"];
export const MISSION_ENTERABLE: readonly MissionState[] = ["exploring", "live"];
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
export const DEPLOYMENT_WATCHED: readonly DeploymentState[] = ["deployed", "paused", "winding_down"];
export const DEPLOYMENT_RUNNING: readonly DeploymentState[] = ["deployed", "paused"];
export const DEPLOYMENT_HELD: readonly DeploymentState[] = ["paused", "winding_down"];
export const DEPLOYMENT_WINDABLE = deploymentMachine.into("winding_down");
export const DEPLOYMENT_CHATABLE: readonly DeploymentState[] = ["fitting", "awaiting_approval"];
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

export const sandboxMachine = machine("sandbox", {
  starting: ["ready", "stopped"],
  ready: ["unhealthy", "stopping", "stopped"],
  unhealthy: ["ready", "stopping", "stopped"],
  stopping: ["stopped"],
  stopped: [],
});
export type SandboxState = (typeof sandboxMachine.states)[number];
export const SANDBOX_STOPPABLE = sandboxMachine.into("stopping");
export const SANDBOX_ENDING: readonly SandboxState[] = ["stopping", "stopped"];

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
