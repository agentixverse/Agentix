/* Made by packages/spec/build.ts from schemas/kill.entry.schema.json. Don't edit: run `bun run build` there. */

export interface KillEntry {
  id: string;
  reason: string;
  scope:
    | {
        kind: "tradespace";
      }
    | {
        kind: "sector" | "orb" | "strategy" | "mission";
        id: number;
      }
    | {
        kind: "release";
        hash: string;
      };
  level: "reduce" | "flatten" | "freeze";
  why: string;
}
