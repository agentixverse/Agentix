/**
 * @agentix/tradespace public surface.
 *
 * Clean Phase-10 migration: single paper sector + Orbs + Door + Policy + Kills + Books +
 * Positions + Missions + Journal + Composer Runtime + Full-Scope Studio Replay.
 */

// Ports (dependency-inversion boundary — zero @agentix/sandbox or @agentix/harness imports)
export * from "./ports";

// Activity (append-only journal & rooms relay)
export * from "./activity/journal";

// User (sectors, sector threads, orbs, connection)
export * from "./user/sectors";
export * from "./user/sector-threads";
export * from "./user/orbs";
export * from "./user/connect";

// Trading (engine, ledger books, positions, kills, policy, instruments, valuation, door, mission views, trading)
export {
  Refused,
  NO_KILLS,
  refusal,
  decideStart,
  decideExploration,
  decideEntry,
  decideClose,
  decideStop,
  settle,
  orbOf,
  missionOf,
  apply,
  type Level,
  type Act,
  type Step,
  type EngineRefusal,
  type Rules,
  type UsdMeasure,
  type Kills,
  type OrbView,
  type MissionView,
  type CloseDecision,
  type BookMission,
  type Book,
  type BookEvent,
} from "./trading/engine";
export * from "./trading/books";
export * from "./trading/positions";
export {
  LEVELS,
  REASONS,
  ReasonName,
  KillRefused,
  standingKills,
  raiseKill,
  sectorsBound,
  explorationCovered,
  liftKill,
  covers,
  killsOver,
  levelOf,
  missionTarget,
  orbTarget,
  type Kill,
  type Target,
} from "./trading/kills";
export * from "./trading/policy";
export * from "./trading/instruments";
export * from "./trading/dec-mid";
export * from "./trading/valuation";
export * from "./trading/door";
export * from "./trading/mission-list";
export * from "./trading/figures";
export { createTrading, Report, type Trading } from "./trading/trading";

// Strategy core & Composer runtime
export * from "./strategy/bars";
export * from "./strategy/lanes";
export * from "./strategy/needs";
export * from "./strategy/pure-tools";
export * from "./strategy/winding";
export * from "./strategy/thresholds";
export * from "./strategy/commands";
export * from "./strategy/composer/wasm";
export * from "./strategy/composer/surface";
export * from "./strategy/composer/system";
export * from "./strategy/composer/store";
export * from "./strategy/composer/schedule";
export * from "./strategy/composer/recorded-tool";
export {
  createHandleRegistry,
  createDoorBridge,
  answerLater,
  decimalOf,
  type OrderHandle,
  type AmendResult,
  type CancelResult,
  type CloseResult,
  type DoorReport,
  type DoorAsk,
  type HandleEntry,
  type HandleRegistry,
} from "./strategy/composer/door-bridge";
export {
  prepareRestartSave,
  startProgram,
  type ProgramDeps,
  type RunningProgram,
} from "./strategy/composer/runtime";
export * from "./strategy/composer/manager";

// Studio (fill math, deterministic replay engine, worker runner, quick replay)
export * from "./strategy/studio/fill-math";
export {
  makeInProcessInstance,
  subscribedClockRooms,
  streamBatchEvents,
  COSTS,
  replayBatch,
  runReplay,
  scoutYes,
  type ReplayLink,
  type CostName,
  type Costs,
  type BatchEvent,
  type Batch,
  type Ask,
  type EquityPoint,
  type ReplayFill,
  type ReplayReport,
} from "./strategy/studio/replay";
export {
  FILLS_TO_MEASURE,
  sweepCombinations,
  readSetup,
  createTest,
  moveTest,
  journalForDeployment,
  unsuppliedConnectionsFromRooms,
  prepareBatch,
  runInSandbox,
  runQuickReplay,
  type CostSettings,
  type TestSetup,
} from "./strategy/studio/studio";
export {
  preflightStrategyReplay,
  hashReplayBars,
  buildReplayReportKey,
  buildArbitrarySweepCandidates,
  type PreflightIssue,
  type ReplayPreflightResult,
  type ReplayPreflightInput,
  type ReplayReportKeyInput,
  type SweepOverride,
  type SweepCandidates,
} from "./strategy/studio/studio-helpers";
