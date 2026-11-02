import { machine } from "./machine";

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
];
