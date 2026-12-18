import { m0001Core, type Migration } from "./0001-core";
import { m0002Threads } from "./0002-threads";
import { m0003Trading } from "./0003-trading";
import { m0004Strategy } from "./0004-strategy";
import { m0005Replays } from "./0005-replays";
import { m0006AgentHarness } from "./0006-agent-harness";

export type { Migration };

export const MIGRATIONS: readonly Migration[] = [
  m0001Core,
  m0002Threads,
  m0003Trading,
  m0004Strategy,
  m0005Replays,
  m0006AgentHarness,
];
