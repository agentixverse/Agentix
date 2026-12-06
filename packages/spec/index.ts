/**
 * The spec, as the code reads it. Every schema in schemas/ is the source: this file gives each one its zod
 * schema (what the host parses with) and its generated type (what the host is typed with), under the names the
 * code has always imported. Nothing here restates a shape. What it does write is the names, the journal's groups,
 * and the runtime's rules (runtime/).
 *
 * Only the six names the code has always used as types are types here (AssetList, EntryType, Statement,
 * Instrument, Block, Strategy). The rest are values, as they were.
 *
 * Spec: docs/reference/conventions.mdx, rule 5
 */
import type { z } from "zod";
import { SCHEMA_JSON } from "./runtime/schemas";
import { load, loadDef } from "./runtime/load";
import { BY_KINDS, CONTENT, KILL_LEVELS, NARRATIVE, UNWRITTEN, WRITTEN, type EntryType } from "./runtime/journal";
import { typed } from "./runtime/typed";
import { AssetList as AssetListValue, DECIMAL } from "./runtime/values";
import type { AListOfAssets } from "./types/assets";
import type { Block as BlockT } from "./types/block";
import type { Capabilities as CapabilitiesT } from "./types/capabilities";
import type { ComposerAmendResult as ComposerAmendResultT } from "./types/composer.amend-result";
import type { ComposerAnswer as ComposerAnswerT } from "./types/composer.answer";
import type { ComposerAnswers as ComposerAnswersT } from "./types/composer.answers";
import type { ComposerCancelResult as ComposerCancelResultT } from "./types/composer.cancel-result";
import type { ComposerChannelResult as ComposerChannelResultT } from "./types/composer.channel-result";
import type { ComposerCheck as ComposerCheckT } from "./types/composer.check";
import type { ComposerCloseResult as ComposerCloseResultT } from "./types/composer.close-result";
import type { ComposerCommit as ComposerCommitT } from "./types/composer.commit";
import type { ComposerEvent as ComposerEventT } from "./types/composer.event";
import type { ComposerGatherPlan as ComposerGatherPlanT } from "./types/composer.gather-plan";
import type { ComposerOrderHandle as ComposerOrderHandleT } from "./types/composer.order-handle";
import type { ComposerRooms as ComposerRoomsT } from "./types/composer.rooms";
import type { ComposerThreshold as ComposerThresholdT } from "./types/composer.threshold";
import type { ComposerTrace as ComposerTraceT } from "./types/composer.trace";
import type { ComposerTryResult as ComposerTryResultT } from "./types/composer.try-result";
import type { Connection as ConnectionT } from "./types/connection";
import type { Error as ThreadErrorT } from "./types/error";
import type { ExpectationRange as RangeT } from "./types/expectation.range";
import type { Group as GroupT } from "./types/group";
import type { JournalHead as EntryHeadT } from "./types/journal.head";
import type { KillEntry as KillEntryT } from "./types/kill.entry";
import type { KillScope as KillScopeT } from "./types/kill.scope";
import type { Manifest as ManifestT } from "./types/manifest";
import type { Message as MessageT } from "./types/message";
import type { Money as MoneyT } from "./types/money";
import type { MoneyView as MoneyViewT } from "./types/money.view";
import type { RoomBar as BarT } from "./types/room.bar";
import type { RoomClock as ClockBodyT } from "./types/room.clock";
import type { RoomDepth as DepthT } from "./types/room.depth";
import type { RoomJournal as EntryT } from "./types/room.journal";
import type { RoomQuote as QuoteT } from "./types/room.quote";
import type { SpotOrder as SpotOrderT } from "./types/spot.order";
import type { Strategy as StrategyT } from "./types/strategy";
import type { ToolAddNetworkInput as AddNetworkInputT } from "./types/tool.add-network.input";
import type { ToolAddNetworkOutput as AddNetworkOutputT } from "./types/tool.add-network.output";
import type { ToolAssetsInput as AssetsInputT } from "./types/tool.assets.input";
import type { AnAsset as AssetItemT, ToolAssetsOutput as AssetsT } from "./types/tool.assets.output";
import type { ToolBarsInput as BarsInputT } from "./types/tool.bars.input";
import type { ToolBarsOutput as BarsT } from "./types/tool.bars.output";
import type { ToolCancelInput as CancelInputT } from "./types/tool.cancel.input";
import type { ToolDepthInput as DepthInputT } from "./types/tool.depth.input";
import type { ToolFundingInput as FundingInputT } from "./types/tool.funding.input";
import type { ToolFundingOutput as FundingT } from "./types/tool.funding.output";
import type { AnInstrument as InstrumentT } from "./types/tool.instruments.output";
import type { ToolInstrumentsInput as InstrumentsInputT } from "./types/tool.instruments.input";
import type { ToolInstrumentsOutput as InstrumentsT } from "./types/tool.instruments.output";
import type { ToolItemsInput as ItemsInputT } from "./types/tool.items.input";
import type { ToolItemsOutput as ItemsT } from "./types/tool.items.output";
import type { ToolMarkInput as MarkInputT } from "./types/tool.mark.input";
import type { ToolMarkOutput as MarkT } from "./types/tool.mark.output";
import type { ToolQuoteInput as QuoteInputT } from "./types/tool.quote.input";
import type { ToolStatementInput as StatementInputT } from "./types/tool.statement.input";
import type { ToolStatementOutput as StatementT } from "./types/tool.statement.output";
import type { ToolStatusInput as StatusInputT } from "./types/tool.status.input";
import type { ToolTradeInput as TradeInputT } from "./types/tool.trade.input";
import type { ToolTradeOutput as ReportT } from "./types/tool.trade.output";
import type { ToolTransferInput as TransferInputT } from "./types/tool.transfer.input";
import type { ToolTransferOutput as TransferReportT } from "./types/tool.transfer.output";

// ── Every schema, by its id: the same ids the docs and the composer name ──

const shapeOf = (id: string): z.ZodType => (id === "assets" ? AssetListValue : load(id));

/** Every committed schema as a zod schema, by id. The host passes these to `z.toJSONSchema` and to its checks. */
export const SHAPES: Record<string, z.ZodType> = Object.fromEntries(Object.keys(SCHEMA_JSON).sort().map((id) => [id, shapeOf(id)]));

// ── Values, and the journal's groups ──

export type AssetList = AListOfAssets;
export const AssetList = AssetListValue;
export { DECIMAL };
export { BY_KINDS, CONTENT, KILL_LEVELS, NARRATIVE, UNWRITTEN, WRITTEN };
export type { EntryType };

// ── Each name the code imports: its zod schema, typed by the generated type ──

export type Block = BlockT;
export const Block = typed<BlockT>(load("block"));

export type Strategy = StrategyT;
export const Strategy = typed<StrategyT>(load("strategy"));

export type SpotOrder = SpotOrderT;
export const SpotOrder = typed<SpotOrderT>(load("spot.order"));
export type Connection = ConnectionT;
export const Connection = typed<ConnectionT>(load("connection"));
export const Range = typed<RangeT>(load("expectation.range"));
export type Group = GroupT;
export const Group = typed<GroupT>(load("group"));
export const CheckResult = typed<ComposerCheckT>(load("composer.check"));
export type OrderHandle = ComposerOrderHandleT;
export const OrderHandle = typed<ComposerOrderHandleT>(load("composer.order-handle"));
export type AmendResult = ComposerAmendResultT;
export const AmendResult = typed<ComposerAmendResultT>(load("composer.amend-result"));
export type CancelResult = ComposerCancelResultT;
export const CancelResult = typed<ComposerCancelResultT>(load("composer.cancel-result"));
export type CloseResult = ComposerCloseResultT;
export const CloseResult = typed<ComposerCloseResultT>(load("composer.close-result"));
export type TryResult = ComposerTryResultT;
export const TryResult = typed<ComposerTryResultT>(load("composer.try-result"));
export type ChannelResult = ComposerChannelResultT;
export const ChannelResult = typed<ComposerChannelResultT>(load("composer.channel-result"));
export type GatherPlan = ComposerGatherPlanT;
export const GatherPlan = typed<ComposerGatherPlanT>(load("composer.gather-plan"));
export const Rooms = typed<ComposerRoomsT>(load("composer.rooms"));
export const Event = typed<ComposerEventT>(load("composer.event"));
export const Answer = typed<ComposerAnswerT>(load("composer.answer"));
export const Answers = typed<ComposerAnswersT>(load("composer.answers"));
export const Commit = typed<ComposerCommitT>(load("composer.commit"));
export const Trace = typed<ComposerTraceT>(load("composer.trace"));
export const ThresholdResult = typed<ComposerThresholdT>(load("composer.threshold"));
export const Message = typed<MessageT>(load("message"));
export const ThreadError = typed<ThreadErrorT>(load("error"));
export const Manifest = typed<ManifestT>(load("manifest"));
export const Capabilities = typed<CapabilitiesT>(load("capabilities"));
export const Money = typed<MoneyT>(load("money"));
export const MoneyView = typed<MoneyViewT>(load("money.view"));
export const Bar = typed<BarT>(load("room.bar"));
export const ClockBody = typed<ClockBodyT>(load("room.clock"));
export type Quote = QuoteT;
export const Quote = typed<QuoteT>(load("room.quote"));
export const Depth = typed<DepthT>(load("room.depth"));
export const Report = typed<ReportT>(load("tool.trade.output"));
export const Statement = typed<StatementT>(load("tool.statement.output"));
export type Statement = StatementT;
export const Entry = typed<EntryT>(load("room.journal"));
export const EntryHead = typed<EntryHeadT>(load("journal.head"));
export const KillEntry = typed<KillEntryT>(load("kill.entry"));
export const KillScope = typed<KillScopeT>(load("kill.scope"));
export { SectorPolicy, OrbPolicy, TradespacePolicy, type SectorPolicyT, type OrbPolicyT, type TradespacePolicyT } from "./runtime/policy";
export const Instrument = typed<InstrumentT>(loadDef("tool.instruments.output", "instrument"));
export type Instrument = InstrumentT;
export const Instruments = typed<InstrumentsT>(load("tool.instruments.output"));
export const InstrumentsInput = typed<InstrumentsInputT>(load("tool.instruments.input"));

// ── The tools' inputs and outputs ──

export const AddNetworkInput = typed<AddNetworkInputT>(load("tool.add-network.input"));
export const AddNetworkOutput = typed<AddNetworkOutputT>(load("tool.add-network.output"));
export const AssetsInput = typed<AssetsInputT>(load("tool.assets.input"));
export const Assets = typed<AssetsT>(load("tool.assets.output"));
export type AssetItem = AssetItemT;
export const BarsInput = typed<BarsInputT>(load("tool.bars.input"));
export const Bars = typed<BarsT>(load("tool.bars.output"));
export const QuoteInput = typed<QuoteInputT>(load("tool.quote.input"));
export const DepthInput = typed<DepthInputT>(load("tool.depth.input"));
export const MarkInput = typed<MarkInputT>(load("tool.mark.input"));
export const Mark = typed<MarkT>(load("tool.mark.output"));
export const FundingInput = typed<FundingInputT>(load("tool.funding.input"));
export const Funding = typed<FundingT>(load("tool.funding.output"));
export const ItemsInput = typed<ItemsInputT>(load("tool.items.input"));
export const Items = typed<ItemsT>(load("tool.items.output"));
export const TradeInput = typed<TradeInputT>(load("tool.trade.input"));
export const CancelInput = typed<CancelInputT>(load("tool.cancel.input"));
export const StatusInput = typed<StatusInputT>(load("tool.status.input"));
export const StatementInput = typed<StatementInputT>(load("tool.statement.input"));
export const TransferInput = typed<TransferInputT>(load("tool.transfer.input"));
export const TransferReport = typed<TransferReportT>(load("tool.transfer.output"));
