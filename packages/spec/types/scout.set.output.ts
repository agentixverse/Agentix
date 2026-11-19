/* Made by packages/spec/build.ts from schemas/scout.set.output.schema.json. Don't edit: run `bun run build` there. */

export interface ScoutSetOutput {
  changed: string[];
  refused: {
    block: string;
    reason: string;
  }[];
}
