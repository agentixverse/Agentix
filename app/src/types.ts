export type VisualGraphNodeKind = "signal" | "trigger" | "action";

export interface EditableField {
  inputKey: string;
  label: string;
  value: number | string;
  unit?: string;
  min?: number;
  max?: number;
  step?: number;
  type: "number" | "integer" | "string";
}

export interface TriggerRuleSummary {
  role: "entry" | "exit";
  label: string;
  expression: string;
  blockId: string;
  pills: EditableField[];
}

export type ProtectionPosture =
  | "venue_and_harness"
  | "venue"
  | "harness_only"
  | "none";

export interface SignalNodeData {
  pairLabel: string;
  pair: [string, string];
  interval: string;
  orb: string;
  threadBadge: string;
  indicators: string[];
  latestPrice?: number;
  priceChangePct?: number;
}

export interface TriggerNodeData {
  rules: TriggerRuleSummary[];
}

export interface ActionNodeData {
  side: "buy" | "sell";
  baseSymbol: string;
  orderUsd?: number;
  orderQty?: number;
  stopLossPct?: number;
  takeProfitPct?: number;
  maxHoldHours?: number;
  protectionPosture: ProtectionPosture;
  protectionBadge: string;
  sparklineSlot: true;
  entryBlockId?: string;
  stopBlockId?: string;
  exitBlockId?: string;
}

export interface VisualGraphNode {
  id: string;
  kind: VisualGraphNodeKind;
  title: string;
  subtitle: string;
  badge?: string;
  position: { x: number; y: number };
  blockIds: string[];
  fields: EditableField[];
  data: SignalNodeData | TriggerNodeData | ActionNodeData;
}

export interface VisualGraphEdge {
  id: string;
  source: string;
  target: string;
  label?: string;
  animated?: boolean;
}

export interface VisualGraph {
  strategyName: string;
  directions: string;
  nodes: VisualGraphNode[];
  edges: VisualGraphEdge[];
  blockToNodeId: Record<string, string>;
}

export type AgentixCapability =
  | { orb: string; in_test?: "pass" | "block" | "skip" }
  | { thread: string; in_test?: "pass" | "block" | "skip" };

export interface AgentixInputSpec {
  schema: Record<string, unknown>;
  by: "fixed" | "deploy";
  default?: unknown;
}

export interface AgentixRoomSpec {
  from: string;
  room: string;
  assets?: unknown[];
  last: number;
  wake?: "each" | { every: string } | { all: string };
  in_test?: "pass" | "block";
}

export interface AgentixNodeBase {
  id: string;
  title?: string;
  tags?: string[];
}

export type AgentixNode =
  | (AgentixNodeBase & {
      kind: "line" | "all" | "race";
      each?: string;
      state?: Record<string, string>;
      children: AgentixNode[];
    })
  | (AgentixNodeBase & {
      kind: "if";
      each?: string;
      state?: Record<string, string>;
      if: string;
      then: AgentixNode[];
      else?: AgentixNode[];
    })
  | (AgentixNodeBase & {
      kind: "watch";
      each?: string;
      state?: Record<string, string>;
      on: string;
      if?: string;
      children: AgentixNode[];
    })
  | (AgentixNodeBase & {
      kind: "wait";
      if: string;
      commit?: true;
    })
  | (AgentixNodeBase & {
      kind: "let" | "set";
      values: Record<string, string>;
    })
  | (AgentixNodeBase & {
      kind: "call";
      tool: string;
      input: Record<string, unknown>;
      try?: boolean;
      deadline?: string;
      retries?: number;
      as?: string;
      commit?: true;
    });

export interface AgentixStrategyFile {
  agentix: 2;
  name: string;
  directions?: string;
  explore?: "once" | { every: string };
  uses: Record<string, AgentixCapability>;
  inputs?: Record<string, AgentixInputSpec>;
  rooms?: Record<string, AgentixRoomSpec>;
  tree: AgentixNode;
}

export interface StrategySpec {
  archetype: "rsi" | "ema_pullback" | "cross" | "dip";
  name: string;
  title: string;
  directions: string;
  baseSymbol: string;
  quoteSymbol: string;
  pair: [string, string];
  orb: string;
  interval: "1m" | "5m" | "15m" | "1h" | "4h" | "1d";
  orderUsd: number;
  stopLossPct: number;
  takeProfitPct: number;
  maxHoldHours: number;
  rsiPeriod: number;
  rsiEntry: number;
  rsiExit: number;
  emaPeriod: number;
  fastMaPeriod: number;
  slowMaPeriod: number;
  maType: "ema" | "sma";
  dipPct: number;
  dipLookback: number;
}

export interface CheckRefusal {
  block?: string | null;
  pointer?: string;
  code: string;
  reason: string;
}

export interface CheckWarning {
  block?: string | null;
  pointer?: string;
  code: string;
  severity?: string;
  reason: string;
}

export interface CheckStrategyResult {
  passed: boolean;
  refusals?: CheckRefusal[];
  warnings?: CheckWarning[];
  protection?: unknown[];
}

export interface PoolInfo {
  address?: string;
  poolAddress?: string;
  name?: string;
  baseSymbol?: string;
  quoteSymbol?: string;
  dex?: string;
  network?: string;
  priceUsd?: number;
  latestPrice?: number;
  priceChange24h?: number;
  priceChangePct?: number;
  liquidityUsd?: number;
  volume24hUsd?: number;
  source?: string;
}

export interface OhlcvBar {
  at: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export interface EquityPoint {
  at: number;
  equityUsd: number;
  returnPct: number;
  benchmarkReturnPct?: number;
  benchmarkEquityUsd?: number;
  drawdownPct?: number;
  price?: number;
}

export interface BacktestFill {
  id: string;
  side: "buy" | "sell";
  price: number;
  qty?: number;
  quoteUsd?: number;
  at: number;
  barIndex?: number;
  blockId?: string;
  linkedNodeIds?: string[];
  reason?: string;
  exitCause?: string;
  feeUsd?: number;
  slippageBps?: number;
  pnlUsd?: number;
  pnlPct?: number;
  entryPrice?: number;
  holdMs?: number;
  signals?: Record<string, number | string>;
}

export interface BacktestSummary {
  totalReturnPct: number;
  benchmarkReturnPct?: number;
  alphaPct?: number;
  maxDrawdownPct: number;
  winRatePct: number;
  trades: number;
  roundTrips?: number;
  feesUsd: number;
  endingEquityUsd: number;
  startingCapitalUsd?: number;
  sharpe?: number;
  profitFactor?: number;
  avgHoldHours?: number;
}

export interface SweepRow {
  label: string;
  paramKey?: string;
  paramValue?: number | string;
  totalReturnPct: number;
  maxDrawdownPct: number;
  winRatePct?: number;
  trades: number;
  isCurrent?: boolean;
}

export interface StressRow {
  label: string;
  slippageBps?: number;
  feeBps?: number;
  totalReturnPct: number;
  maxDrawdownPct?: number;
  feesUsd?: number;
  deltaReturnPct?: number;
}

export interface BacktestResponse {
  hash?: string;
  /** when the host ran this replay (a kept replay keeps its own time) */
  replayedAt?: number;
  pool?: PoolInfo;
  bars: OhlcvBar[];
  benchmark?: {
    symbol?: string;
    totalReturnPct?: number;
    bars?: OhlcvBar[];
  };
  summary: BacktestSummary;
  equityCurve: EquityPoint[];
  fills: BacktestFill[];
  refusals?: CheckRefusal[];
  sweep?: SweepRow[];
  stress?: StressRow[];
  fidelityGaps?: Array<string | { code?: string; title?: string; detail?: string; description?: string }>;
  warnings?: Array<string | CheckWarning>;
}

export interface AuthorResponse {
  edit?: { changed: boolean; question: boolean; changes: { input: string; from: number; to: number; label: string }[] };
  strategy: AgentixStrategyFile;
  spec: StrategySpec;
  visualGraph: VisualGraph;
  pool?: PoolInfo;
  check?: CheckStrategyResult;
  summary: string;
  steps: string[];
  assistant: boolean;
}

export interface PatchResponse {
  strategy: AgentixStrategyFile;
  visualGraph: VisualGraph;
  check?: CheckStrategyResult;
}

export interface TradeExplanation {
  headline: string;
  summary: string;
  bullets: string[];
  blockIds: string[];
  assistant: boolean;
}

export interface OrbBalance {
  asset: string;
  symbol?: string;
  free?: number;
  locked?: number;
  total: number;
  usdValue?: number;
}

export interface OrbPosition {
  id?: string;
  assets?: [string, string] | string;
  symbol?: string;
  side?: "long" | "short" | "buy" | "sell";
  qty: number;
  entryPrice?: number;
  markPrice?: number;
  unrealizedPnlUsd?: number;
  unrealizedPnlPct?: number;
  stopLossPrice?: number;
  takeProfitPrice?: number;
}

export interface OrbStopOrder {
  id: string;
  assets?: [string, string] | string;
  symbol?: string;
  triggerPrice?: number;
  price?: number;
  qty?: number;
  state?: string;
  type?: string;
}

export interface PaperOrb {
  id: string;
  name: string;
  thread?: string;
  status: string;
  startingUsdc?: number;
  createdAt?: string | number;
  reconciliation?: { status: "matched" | "mismatch" | "unavailable"; at?: number; differences: string[] };
  policy?: Record<string, unknown>;
  manualPositions?: { missionId: number; assets: string[]; qty: number; entryPrice?: number }[];
  statement?: {
    asOf?: number;
    equityUsd?: number;
    cashUsdc?: number;
    balances?: OrbBalance[] | Record<string, number | { free?: number; locked?: number; total?: number; usdValue?: number }>;
    positions?: OrbPosition[];
    openOrders?: OrbStopOrder[];
    stops?: OrbStopOrder[];
  };
}

export interface ThreadStatus {
  version?: string;
  hosts?: string[];
  simulated?: boolean;
  tools?: string[];
  id?: string;
  name: string;
  kind?: string;
  runtime?: string;
  network?: string;
  status: string;
  description?: string;
  offline?: boolean;
  /** the thread's own panels: main, orb, card, connect (docs/reference/threads/panels.mdx) */
  ui?: string[];
  /** the rooms it publishes, as a strategy names them (relative, intervals spelled out) */
  rooms?: string[];
  /** a newer release waiting for you, because it asks for more than the installed one */
  update?: { hash: string; version: string; hosts: string[]; permissions: string[]; rooms: string[]; panels: string[] };
}

export interface StrategyTemplate {
  name: string;
  displayName: string;
  description: string;
  strategy: AgentixStrategyFile;
  visualGraph: VisualGraph;
}

export interface Deployment {
  versionId?: number;
  visualGraph?: VisualGraph;
  error?: string;
  runtime?: string;
  valuesHash?: string;
  id: string;
  name: string;
  orbId?: string;
  strategyName?: string;
  status: "live" | "running" | "paused" | "undeployed" | "stopped" | string;
  createdAt?: string | number;
  updatedAt?: string | number;
  strategy?: AgentixStrategyFile;
  fillsCount?: number;
  lastEvalAt?: string | number;
  /** The saved strategy (container) this run belongs to. */
  strategyId?: number;
}

export interface KillSwitch {
  id: string;
  level: "reduce" | "flatten";
  reason: string;
  scope?: "sector" | "orb";
  orbId?: string;
  active?: boolean;
  createdAt?: string | number;
}

export interface JournalEntry {
  isDirections?: boolean;
  deploymentId?: number;
  seq: number;
  id?: string;
  type: string;
  by_kind?: string;
  by?: string;
  at: string | number;
  missionId?: string;
  summary?: string;
  detail?: unknown;
  payload?: unknown;
  data?: unknown;
}

export interface SavedStrategyRecord {
  id: number;
  versionId: number;
  versionCount?: number;
  name: string;
  hash: string;
  createdAt: number;
  updatedAt?: number;
  pairLabel?: string;
  strategy: AgentixStrategyFile;
  visualGraph?: VisualGraph;
}

export interface SectorSummary {
  id: string;
  name: string;
  mode: string;
  current: boolean;
}

export interface BootstrapResponse {
  sectors?: SectorSummary[];
  starter: Pick<AuthorResponse, "strategy" | "visualGraph">;
  defaultOrbId: string;
  status?: {
    ok?: boolean;
    version?: string;
    mode?: string;
  };
  assistant?: {
    configured?: boolean;
    provider?: string;
    model?: string;
  };
  sector?: {
    id?: string;
    name?: string;
    policy?: Record<string, unknown>;
  };
  orbs: PaperOrb[];
  threads: ThreadStatus[];
  templates: StrategyTemplate[];
  strategies?: SavedStrategyRecord[];
  deployments: Deployment[];
  kills: KillSwitch[];
}

export interface StreamEvent {
  type: "journal" | "orb" | "deployment" | "kill" | "ping";
  data: unknown;
}

export type Panel = "new" | "edit" | "history" | "wallet" | "threads" | "runtime" | "guards" | "journal" | "code" | "deploy" | "fill" | "settings" | "report" | "rules";
export type Draft = Pick<AuthorResponse, "strategy" | "visualGraph"> & { label: string; at: number; days: TimeHorizonDays; poolAddress?: string; assistant?: boolean };
export type TimeHorizonDays = 7 | 30 | 90;

export interface MissionDetailData {
  id: number;
  state: string;
  sectorId: string;
  strategyId?: number;
  deploymentId?: number;
  deploymentStatus?: string;
  strategyName?: string;
  orbName?: string;
  pair?: string;
  interval?: string;
  createdAt: number;
  closedAt?: number;
  closedBy?: string;
  lastCheckedAt?: number;
  nextCheckAt?: number;
  waitingOn?: { id: string; title: string; rule?: string | null };
  steps: { id: string; title: string; state: "done" | "watching" | "upcoming"; rule?: string | null }[];
  realizedUsd?: number;
  unrealizedUsd?: number;
  feesUsd?: number;
  entryPrice?: number;
  markPrice?: number;
  qty?: number;
  stopPrice?: number;
  hasFills: boolean;
  entries: JournalEntry[];
  assistantConfigured: boolean;
}

export type AssistantView = "home" | "board" | "composer" | "orbs" | "journal" | "threads" | "guards";
export interface AssistantSelection {
  sectorId: string;
  view: AssistantView;
  tab?: string;
  panel?: string;
  selectedStep?: string;
  orbId?: string;
  strategyId?: number;
  draft?: AgentixStrategyFile;
  backtest?: BacktestSummary & { days: number };
}

export interface MissionResult {
  id: string;
  deploymentId: string;
  state: string;
  realizedUsd?: number;
  unrealizedUsd?: number;
  hasFills: boolean;
}
