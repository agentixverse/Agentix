// Journal entry content types (legacy journal API shapes rendered by the UI)

/** Every journal entry content carries a human-readable message. */
export interface JournalMessageContent {
  message: string;
}

export interface EnterPositionProposal {
  proposalType: "ENTER_POSITION";
  pair: string;
  amount: number;
  chain: string;
  dex: string;
  stopLossPrice?: number;
  takeProfitPrice?: number;
}

export interface ExitPositionProposal {
  proposalType: "EXIT_POSITION";
  positionId: string;
  exitAmount: number;
  exitType: string;
  chain: string;
}

export interface SwapProposal {
  proposalType: "SWAP";
  fromToken: string;
  toToken: string;
  amount: number;
  chain: string;
}

export type TradeProposal =
  | EnterPositionProposal
  | ExitPositionProposal
  | SwapProposal;

export interface AIAnalysisContent extends JournalMessageContent {
  analysis_type: string;
  key_metrics?: Record<string, string | number>;
}

export interface AIDecisionContent extends JournalMessageContent {
  decision_type: string;
  reasoning: string;
  affected_positions?: string[];
}

export interface TradeExecutionContent extends JournalMessageContent {
  status: string;
  trade_details?: TradeProposal;
}

export type JournalEntryContent =
  | JournalMessageContent
  | AIAnalysisContent
  | AIDecisionContent
  | TradeExecutionContent;

// User and Authentication Types
export interface User {
  id: number;
  email: string;
  settings?: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuthResponse {
  token: string;
  user: User;
}

export interface LoginCredentials {
  email: string;
  password: string;
}

export interface RegisterData {
  email: string;
  password: string;
  walletAddressEth?: string;
  walletAddressSol?: string;
}

/**
 * A trade action, exactly as `GET /api/trades/sector/:id` and
 * `/api/trades/aggregate` select it (`trade-action-service.ts`).
 *
 * What is NOT here matters as much as what is. The previous version of this
 * interface claimed `userId`, `orbId`, `trading_pair` and `tradeType` — none
 * of which the query selects — and camelCased the four fields it did get. So
 * every surface reading a trade rendered `undefined`: History filtered on
 * `trade.tradeType` (always undefined, so its type filter never matched),
 * three screens printed "UNDEFINED Trade #1", and every date read
 * `Invalid Date`. `tradeType` in particular does not exist on the table at
 * all — a buy/sell/swap distinction lives inside `trade_context`, which this
 * query does not select.
 *
 * The status union is the table's, which has five states — not the nine the
 * client used to list.
 */
/**
 * The mission lifecycle, exactly as the host enum declares it
 * (`schema.ts`: scouting | live | closed | pre_mission).
 */
// The NEW host's four (9.1b P2): exploring (was scouting), live, closing
// (new), closed.
export type MissionState = "exploring" | "live" | "closing" | "closed";

export interface Trade {
  id: number;
  sector_id: number;
  /** Primary orb id this mission traded on or was deployed to. */
  orb_id?: number | null;
  /** All orb ids attributed to this mission (actions union deployment_lanes). */
  orb_ids?: number[];
  /** Strategy name derived from the deployment file, if present. */
  strategy_name?: string | null;
  /** The old action-row status is gone on the new host (9.1b P2). */
  status: string;
  /**
   * WHERE THE MISSION IS — and, uniquely, whether money is at risk.
   *
   * Replaced every read of `is_active` in R25. That flag meant "the cycler
   * touched this", which was the closest available signal and never the same
   * question: a mission hunting for an entry and a mission holding a filled
   * position both read `is_active: 1`. So "3 open positions in this sector"
   * could mean three positions, three searches, or any mix — a number sitting
   * next to money that could not say which.
   *
   * `live` is set by the fill door from the stored `position_effect`, so
   * "holds a position" has exactly one authority: the ledger.
   *
   * `pre_mission` is a row migrated from before missions existed. It is NOT
   * closed, it is unknown, and it is rendered as such — see
   * `utils/mission-state.ts`, where the predicates live so that "open
   * position" cannot come to mean two things on two screens.
   */
  mission_state: MissionState;
  /**
   * What the mission MADE — the sign of this is what draws the outcome arrow.
   *
   * NULL is CANNOT SAY, never "nothing": no closings yet, a closing the venue
   * never graded, or closings graded in different currencies (the host refuses
   * a partial sum rather than reporting one). It renders neutral — a zero here
   * would say "broke even" on an icon trying to say something true.
   *
   * This is the field `MissionIcon` has been waiting for since R30. Until it
   * landed, every closed mission drew the working glyph because an arrow
   * without a grade is a guess about money.
   */
  realized: number | null;
  /**
   * On BOTH list reads and undeclared here until R34 — found by the compiler
   * when the Agents roster tried to name a mission's pair.
   *
   * `TradeDetail` declared it and `Trade` did not, so the same field was
   * readable on one screen and invisible on two. The split is the older bug
   * shape: a detail type that grew fields the list type also receives.
   *
   * Nullable on the wire — a scouting mission has not chosen a pair yet.
   */
  trading_pair: string | null;
  /**
   * The pair, split by the host (`decorateTrades`). Both null when there is no
   * pair to split — never empty strings, which is why they are typed as null
   * rather than defaulted.
   */
  base_asset: string | null;
  quote_asset: string | null;
  /** Canonical asset IDs on the mission (`[base, quote]`), when supplied by the host. */
  assets?: string[];
  /** Valuation figures computed by `GET /missions/:id` (realized/unrealized/fees in USD). */
  figures?: {
    avg_entry?: { amount: string; asset: string; decimals: number } | null;
    unrealized_usd?: { amount: string; asset: string; decimals: number } | null;
    realized_usd?: { amount: string; asset: string; decimals: number } | null;
    fees_usd?: { amount: string; asset: string; decimals: number } | null;
  };
  summary: string | null;
  created_at: string;
  updated_at: string;
  /** Present only on `/trades/aggregate`, which joins the sector name. */
  sector_name?: string;
  /**
   * WHICH strategy acted, and on which pinned artifact.
   *
   * Written since R12-A and unreadable until R15-A added them to all three
   * read selects (`getTradesBySector`, `getAggregateTradesByUser`,
   * `getTradeActionById`). Verified in source before consuming.
   *
   * The NAME arrives too as of R18-A — see `folder_name` below. R15 resolved
   * it client-side because these selects carried ids alone; that lookup is
   * gone.
   *
   * `null` on both is meaningful and NOT an error: trade actions created
   * before attribution existed, or by a path that had no strategy, genuinely
   * have no answer. "Unattributed" and "not yet loaded" are different states
   * and are rendered differently.
   */
  strategy_folder_id?: number | null;
  compilation_id?: number | null;
  /**
   * The strategy's name, joined by the host (R18-A).
   *
   * Replaces my R15 client-side lookup, and the difference is not cosmetic:
   * the client join answered "what is that folder called TODAY", this answers
   * "what was it called when it acted". They diverge the moment someone
   * renames a strategy after it has traded — and the history of a trade should
   * not change because a folder was renamed afterwards.
   */
  folder_name?: string | null;
}

export interface TradeStrategy {
  id: string;
  tradeActionId: string;
  strategyType: string;
  strategyParamsJson: Record<string, unknown>;
  isActive: boolean;
  createdAt: string;
}

// Journal Entry Types
/**
 * A journal entry as `journal_entries` stores it and
 * `GET /api/trades/:tradeId` embeds it under `journal`.
 *
 * No `userId` and no `metadata` column exists; `sector_id` does.
 */
export interface JournalEntry {
  id: number;
  sector_id: number;
  trade_action_id: number | null;
  type: string;
  content: JournalEntryContent;
  confidence_score: number | null;
  is_internal: boolean;
  created_at: string;
}

/** `GET /api/trades/:tradeId` — the action row with its journal embedded. */
export interface TradeDetail extends Trade {
  trade_context: Record<string, unknown> | null;
  trading_pair: string | null;
  orb_id: number | null;
  deployment_id?: number | null;
  journal: JournalEntry[];
  /** The mission view's actions (host `trading().view`), when the read carries them. */
  actions?: { id: string; kind: string; trade_id: string; state: string; trade: Record<string, unknown> | null; started_by: string; reason: string | null; filled: string }[];
}

// API Response Wrappers
export interface APIResponse<T> {
  data: T;
  success: boolean;
  message?: string;
}

export interface PaginatedResponse<T> {
  data: T[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

// Dashboard specific types

// Performance Metrics

// Thread Registry Types
export type ThreadType = "dex" | "bridge" | "lending" | "yield_farming" | "network_infra" | "other";

export interface ThreadRegistryEntry {
  id: string;
  name: string;
  version: string;
  provider_id: string;
  author: string;
  thread_type: ThreadType;
  supported_networks: string[];
  logic_path: string;
  ui_entry: string | null;
  agx_manifest: {
    description: string;
    ui?: {
      supports_iframe: boolean;
      responsive: boolean;
      dimensions: string;
    };
    storage_schema: Record<string, unknown>;
    api_endpoints: Record<string, string>;
    features: string[];
    permissions?: string[];
    created_at: string;
  };
  source_url: string;
  discovered_at: string;
  last_validated_at?: string;
}

export interface Thread {
  id: number;
  orb_id: number;
  registry_id: string;
  enabled: boolean;
  config_json: Record<string, unknown>;
  created_at: string;
  updated_at?: string;
  // Joined fields from thread_registry
  registry_name?: string;
  provider_id?: string;
  thread_type?: ThreadType;
  supported_networks?: string[];
  agx_manifest?: ThreadRegistryEntry['agx_manifest'];
}

export interface CreateThreadDto {
  orb_id: number;
  registry_id: string;
  enabled?: boolean;
  config_json?: Record<string, unknown>;
}

export interface UpdateThreadDto {
  enabled?: boolean;
  config_json?: Record<string, unknown>;
}
