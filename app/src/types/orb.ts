export type Chain = "ethereum" | "solana" | "sei" | "hyperliquid" | "icp" | "paper";

export interface Orb {
  id: number;
  sector_id: number;
  command_id: string;
  name: string;
  context: string | null;
  /** The network id (`paper` for the bundled paper-net release). */
  network: string;
  address: string | null;
  last_error: string | null;
  state: string;
  /** The host instance id backing this orb's network thread (used for `/instances/:id/secrets`). */
  instance_id?: number | null;
  /** Its attached threads (fixed network thread plus extras), as the host serves it. */
  threads?: { id: number; name: string; release_hash: string; role: "network"; state: "attached" | "detached" }[];
}

/**
 * A thread attached to an orb, as `GET /api/threads/:orbId` returns it.
 *
 * The row is the join of `threads` with its `thread_registry` entry, so the
 * registry's `thread_type` / `registry_name` / `provider_id` come along with
 * the attachment. Transcribed from an observed response, not guessed.
 *
 * `enabled` arrives as SQLite's **integer 0/1**, not a boolean — coerce, never
 * compare with `===  true`, which would read every enabled thread as disabled.
 */
export interface OrbThread {
  id: number;
  orb_id: number;
  registry_id: string;
  enabled: number | boolean;
  config_json: Record<string, unknown> | null;
  created_at: string;
  updated_at: string | null;
  registry_name: string;
  provider_id: string;
  thread_type:
    | "dex"
    | "bridge"
    | "lending"
    | "yield_farming"
    | "network_infra"
    | "other";
  supported_networks: string[];
}

export interface CreateOrbWalletDto {
  provider_connection_id: string;
  gas_reserve?: string;
  provisioning_id: string;
}

// What the NEW host takes to create an orb (server.ts CreateOrb): the pick of
// a network-thread registry row is the `network` — the host names which
// installed release it wants — and the old trading-pairs fields go nowhere.
export interface CreateOrbDto {
  sectorId?: number; // For frontend use
  sector_id: number;
  name: string;
  network: string;
  context?: string;
  wallet?: CreateOrbWalletDto;
}
