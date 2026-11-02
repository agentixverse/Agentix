import { machine } from "./machine";

// The host, as drawn on the state machine page. Moves to `down` from `recovering` and `open`
// are crashes: they are written by the next boot, which is the first to know.
export const hostMachine = machine("host", {
  down: ["recovering"],
  recovering: ["open", "down"],
  open: ["draining", "down"],
  draining: ["down"],
});
export type HostState = (typeof hostMachine.states)[number];

// Every stored machine, so boot can prove the database enforces the same states as the code.
export const STORED = [{ machine: hostMachine, table: "boots", column: "state" }];
