/* Made by packages/spec/build.ts from schemas/composer.door-answer.schema.json. Don't edit: run `bun run build` there. */

/**
 * The envelope a trade connection gives on its answer side, newest item first.
 */
export interface ComposerDoorAnswer {
  body: {
    ask: string;
    status: "refused" | "sent" | "unknown" | "resting" | "done" | "failed";
    filled?: string;
    reason?: string;
  }[];
  as_of: number;
  age: number;
}
