/* Made by packages/spec/build.ts from schemas/scout.read.output.schema.json. Don't edit: run `bun run build` there. */

export type ScoutReadOutput =
  | {
      number: string;
      title?: string;
      type: string;
      tags: string[];
      state: "idle" | "listening" | "waiting" | "passed" | "spent" | "locked" | "failed";
      active: boolean;
      runs: number;
      store: {
        [k: string]: unknown;
      };
      passed_at?: number;
      fields: {
        [k: string]: unknown;
      };
      trace: {
        mission: number;
        block: string;
        id?: string;
        coin?: string;
        from: "idle" | "listening" | "waiting" | "passed" | "spent" | "locked" | "failed";
        to: "idle" | "listening" | "waiting" | "passed" | "spent" | "locked" | "failed";
      }[];
    }[]
  | {
      error: string;
    };
