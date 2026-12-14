/* Made by packages/spec/build.ts from schemas/scout.fill.output.schema.json. Don't edit: run `bun run build` there. */

export interface ScoutFillOutput {
  changed: string[];
  refused: {
    block: string;
    reason: string;
  }[];
}
