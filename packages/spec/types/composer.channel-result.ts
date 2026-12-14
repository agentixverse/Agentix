/* Made by packages/spec/build.ts from schemas/composer.channel-result.schema.json. Don't edit: run `bun run build` there. */

/**
 * Standardized outputs for channel send (`ChannelSendResult`) and channel ask (`ChannelAskResult`).
 */
export type ComposerChannelResult = ChannelSendResult | ChannelAskResult;

export interface ChannelSendResult {
  message_id: string;
  sent_at: number;
}
export interface ChannelAskResult {
  text: string;
  from: string;
  replied_at: number;
  value?: unknown;
}
