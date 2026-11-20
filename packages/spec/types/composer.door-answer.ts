/* Made by packages/spec/build.ts from schemas/composer.door-answer.schema.json. Don't edit: run `bun run build` there. */

/**
 * The envelope a trade connection gives on its answer side, newest item first.
 */
export interface ComposerDoorAnswer {
  body: {
    ask: string;
    status: "refused" | "sent" | "unknown" | "resting" | "done" | "failed";
    filled?: string;
    /**
     * The fill price, when the action has filled.
     */
    price?: number;
    reason?: string;
    /**
     * The trade the action belongs to: an entry's own id, or the trade a sell closed. The composer records it (overview rule 6).
     */
    trade?: string;
  }[];
  as_of: number;
  age: number;
}
