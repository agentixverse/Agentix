export type DeploymentStatus =
  | "draft"
  | "compiled"
  | "deployed"
  | "winding_down"
  | "archived";

export type UndeployChoice = "close_now" | "keep_managed";

export interface UndeployOpenPosition {
  mission_id: number;
  orb_id: number | null;
  trading_pair: string | null;
}

export interface UndeployRefusal {
  message: string;
  open_positions: UndeployOpenPosition[];
  choices: UndeployChoice[];
}

export interface UndeployResult {
  status: "undeployed" | "winding_down";
  closing: Array<{ mission_id: number; trading_pair: string }>;
  still_open: Array<{
    mission_id: number;
    trading_pair: string;
    reason: string;
  }>;
}
