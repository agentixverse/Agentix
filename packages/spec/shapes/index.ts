/**
 * Every shape the docs name, by its schema id. A new shape is one file in this folder and one line here.
 * The package's own exports, for code that imports the shapes, are below.
 */
import type { z } from "zod";
import { Block, Range } from "./block";
import { Answer } from "./composer.answer";
import { Answers } from "./composer.answers";
import { Commit } from "./composer.commit";
import { Trace } from "./composer.trace";
import { CheckResult } from "./composer.check";
import { Event } from "./composer.event";
import { Rooms } from "./composer.rooms";
import { ThresholdResult } from "./composer.threshold";
import { Connection } from "./connection";
import { ThreadError } from "./error";
import { Group } from "./group";
import { Entry, EntryHead } from "./journal";
import { Capabilities, Manifest } from "./manifest";
import { MoneyView } from "./money-view";
import { Item, Message } from "./room";
import { Bar } from "./rooms/bar";
import { ClockBody } from "./rooms/clock";
import { SpotOrder } from "./spot.order";
import { Strategy } from "./strategy";
import { Bars, BarsInput } from "./tools/bars";
import { CancelInput } from "./tools/cancel";
import { Depth, DepthInput } from "./tools/depth";
import { Funding, FundingInput } from "./tools/funding";
import { Instruments, InstrumentsInput } from "./tools/instruments";
import { Items, ItemsInput } from "./tools/items";
import { Mark, MarkInput } from "./tools/mark";
import { Quote, QuoteInput } from "./tools/quote";
import { Statement, StatementInput } from "./tools/statement";
import { AssetList, Money } from "./values";
import { StatusInput } from "./tools/status";
import { Report, TradeInput } from "./tools/trade";
import { TransferInput, TransferReport } from "./tools/transfer";

export const SHAPES: Record<string, z.ZodType> = {
  "spot.order": SpotOrder,
  strategy: Strategy,
  connection: Connection,
  block: Block,
  "expectation.range": Range,
  group: Group,
  "composer.check": CheckResult,
  "composer.rooms": Rooms,
  "composer.event": Event,
  "composer.answer": Answer,
  "composer.answers": Answers,
  "composer.commit": Commit,
  "composer.trace": Trace,
  "composer.threshold": ThresholdResult,
  item: Item,
  message: Message,
  error: ThreadError,
  manifest: Manifest,
  capabilities: Capabilities,
  money: Money,
  "money.view": MoneyView,
  assets: AssetList,
  "room.bar": Bar,
  "room.quote": Quote,
  "room.depth": Depth,
  "room.orders-report": Report,
  "room.statement": Statement,
  "room.clock": ClockBody,
  "room.journal": Entry,
  "journal.head": EntryHead,
  "tool.bars.input": BarsInput,
  "tool.bars.output": Bars,
  "tool.quote.input": QuoteInput,
  "tool.quote.output": Quote,
  "tool.depth.input": DepthInput,
  "tool.depth.output": Depth,
  "tool.mark.input": MarkInput,
  "tool.mark.output": Mark,
  "tool.funding.input": FundingInput,
  "tool.funding.output": Funding,
  "tool.items.input": ItemsInput,
  "tool.items.output": Items,
  "tool.instruments.input": InstrumentsInput,
  "tool.instruments.output": Instruments,
  "tool.trade.input": TradeInput,
  "tool.trade.output": Report,
  "tool.cancel.input": CancelInput,
  "tool.cancel.output": Report,
  "tool.status.input": StatusInput,
  "tool.status.output": Report,
  "tool.statement.input": StatementInput,
  "tool.statement.output": Statement,
  "tool.transfer.input": TransferInput,
  "tool.transfer.output": TransferReport,
};

export { SpotOrder, Amount } from "./spot.order";
export { AssetList, DECIMAL, Decimal, Money, Time } from "./values";
export { Item, itemOf, Message } from "./room";
export { ThreadError } from "./error";
export { Capabilities, Manifest } from "./manifest";
export { Bar } from "./rooms/bar";
export { ClockBody } from "./rooms/clock";
export { Quote, QuoteInput } from "./tools/quote";
export { Depth, DepthInput } from "./tools/depth";
export { Mark, MarkInput } from "./tools/mark";
export { Funding, FundingInput } from "./tools/funding";
export { Bars, BarsInput } from "./tools/bars";
export { Items, ItemsInput } from "./tools/items";
export { Instrument, Instruments, InstrumentsInput } from "./tools/instruments";
export { ActionId, Report, TradeInput } from "./tools/trade";
export { CancelInput } from "./tools/cancel";
export { StatusInput } from "./tools/status";
export { Statement, StatementInput } from "./tools/statement";
export { TransferInput, TransferReport } from "./tools/transfer";
export { Jobs, JobAnswers } from "./tools/jobs";
export { BY_KINDS, CONTENT, Entry, KILL_LEVELS, KillEntry, KillScope, NARRATIVE, UNWRITTEN, WRITTEN, type EntryType } from "./journal";
