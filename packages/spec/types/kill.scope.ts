/* Made by packages/spec/build.ts from schemas/kill.scope.schema.json. Don't edit: run `bun run build` there. */

export type KillScope = Tradespace | SectorOrbStrategyOrMission | Release;

export interface Tradespace {
  kind: "tradespace";
}
export interface SectorOrbStrategyOrMission {
  kind: "sector" | "orb" | "strategy" | "mission";
  id: number;
}
export interface Release {
  kind: "release";
  hash: string;
}
