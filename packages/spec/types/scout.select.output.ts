/* Made by packages/spec/build.ts from schemas/scout.select.output.schema.json. Don't edit: run `bun run build` there. */

export type ScoutSelectOutput =
  | {
      number: string;
      title: string | null;
      type: string;
      state: "idle" | "listening" | "waiting" | "passed" | "spent" | "locked" | "failed";
    }[]
  | {
      error: string;
    };
