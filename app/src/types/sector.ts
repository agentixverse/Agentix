// The new host's sector shape (9.1b P2): the new host's sectors table carries
// no user_id and no created_at; `mode` is "paper"|"live" and `state` is
// "active"|"archived" (sectors.ts listSectors/decode).
export type SectorType = "live" | "simulated";

export interface Sector {
  id: number;
  name: string;
  mode: "paper" | "live";
  state: "active" | "archived";
}

export interface CreateSectorDto {
  name: string;
  type: SectorType;
}

export interface UpdateSectorDto {
  name?: string;
}
