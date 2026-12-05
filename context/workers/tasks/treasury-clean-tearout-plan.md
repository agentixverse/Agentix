# Build Plan: Treasury Clean Tear-Out (No Allowlist, No Chains Tab, Engines → Providers, Folders → Orbs)

**Status:** Active  
**Rule (Greenfield — `context/build-plan.md:5`):** **NO papering over skeletons. Clean tear-outs across DB, `packages/wallet`, `host-old`, `app`, and tests.** Carry ONE current contract forward — zero legacy aliases, zero dead allowlist code, zero engine leftovers.

---

## Locked Canonical Contract (Shared Across All 3 Packages)

### 1. Database Schema (`host-old/src/infrastructure/migrations.ts`, Migration `0054-providers-and-drop-allowlist`)
- `DROP TABLE IF EXISTS wallet_allowlist;`
- Replace `engine_connections` with `provider_connections`:
  ```sql
  CREATE TABLE provider_connections (
    id TEXT PRIMARY KEY,
    sector_id INTEGER NOT NULL REFERENCES sectors(id),
    name TEXT NOT NULL,
    provider TEXT NOT NULL,
    config TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    archived_at INTEGER
  ) STRICT;
  CREATE INDEX provider_connections_sector_idx ON provider_connections(sector_id);
  ```
  Copy any existing rows from `engine_connections` (`engine` → `provider`), rebuild `orb_addresses` (renaming `engine_connection_id` → `provider_connection_id REFERENCES provider_connections(id)` and `engine_ref` → `provider_ref`) and `retired_addresses` (renaming `engine_connection_id` → `provider_connection_id REFERENCES provider_connections(id)`), keep `address_networks` and `wallet_sends` intact, and `DROP TABLE engine_connections;` (must use explicit `CREATE TABLE` + `DROP TABLE` so `host-old/tests/unit/rules.test.ts` table ownership parser sees `provider_connections` and drops `engine_connections` & `wallet_allowlist`!).
- **Keep `chains` table intact** (internal RPC/decimals metadata needed for signing and `Add Network`).

### 2. `packages/wallet` Exports (`packages/wallet/src/**`)
- Delete `packages/wallet/src/engine.ts` → create **`packages/wallet/src/provider.ts`**:
  - Ownership header (checked by `rules.test.ts`):
    ```ts
    /**
     * Wallet Provider Contract (`packages/wallet/src/provider.ts`).
     * Owns: provider_connections, orb_addresses, address_networks, retired_addresses, system_secrets
     * Today: host-old/src/wallet/treasury-service.ts, host-old/src/sandbox/secrets.ts, host-old/src/wallet/transfers.ts, host-old/src/wallet/wallet-store.ts
     */
    ```
  - Renamed symbols (NO legacy aliases):
    - `BroadcastMode = "host" | "provider"`
    - `ProviderKind = "wallet" | "card"`
    - `ProviderCapabilities`
    - `ProviderDescriptor`
    - `ProviderDescriptorJson`
    - `ProviderSendRequest`
    - `ProviderHealth`
    - `ProviderConnectContext`
    - `ProviderSession`
    - `ProviderPlugin`
    - `AccountRef.providerRef` (replaces `engineRef`)
    - `descriptorToJson`, `parseEip155ChainId` (same names, typed with `ProviderDescriptor` / `ProviderDescriptorJson`)
- Delete `packages/wallet/src/engines/` → create **`packages/wallet/src/providers/`** (`index.ts`, `local.ts`, `openfort.ts`, `zerodev.ts`):
  - `ProviderRegistry`, `defaultProviderRegistry`
  - `localProviderPlugin`, `LOCAL_PROVIDER_DESCRIPTOR`, `encryptLocalPrivateKey`, `decryptLocalExportedKey`
  - `openfortProviderPlugin`, `OPENFORT_PROVIDER_DESCRIPTOR`, `DEFAULT_OPENFORT_BASE_URL`
  - `zerodevProviderPlugin`, `ZERODEV_PROVIDER_DESCRIPTOR`, `ENTRY_POINT_V07_ADDRESS`
- `packages/wallet/src/index.ts`: `export * from "./provider"; export * from "./providers";`
- `packages/wallet/src/pipeline.ts`: use `ProviderSession`, `provider` param/field (replaces `engine`), `broadcastMode === "provider"`.
- `packages/wallet/src/wallet/types.ts`, `addresses.ts`, `recover.ts`, `transfer.ts`:
  - **DELETE completely:** `ALLOWLIST_WAIT_MS`, `AllowlistRecord`, `WalletStore.findAllowlist`, and the entire allowlist check in `transfer.ts` (`destination_not_allowlisted` / `destination_not_mature`). External withdrawal validates `ct.parseAddress(input.to.external)` and executes directly.
  - **Rename:** `engineConnectionId` → `providerConnectionId`, `engineRef` → `providerRef`, `getEngine` → `getProvider`.
  - Keep `packages/wallet/src/chain-types/evm/provider.ts` EIP-712 `primaryTypes` signing scope intact (unrelated to withdrawal allowlist).

### 3. Host REST API & JSON Contract (`host-old/src/api/server.ts` + `context/build-plan.md` ledger)
- **DELETED endpoints:**
  - ~~`GET /sectors/:id/treasury/allowlist`~~
  - ~~`POST /sectors/:id/treasury/allowlist`~~
  - ~~`DELETE /sectors/:id/treasury/allowlist/:chain/:address`~~
- **RENAMED endpoints:**
  - `GET /wallet/providers` → `{ providers: ProviderDescriptorJson[] }`
  - `GET /sectors/:id/treasury/providers` → `{ providers: ProviderConnectionSummary[] }`
  - `POST /sectors/:id/treasury/providers/test` — body `{ provider: string, config: Record<string, unknown> }` → `ProviderHealth`
  - `POST /sectors/:id/treasury/providers` — body `{ name: string, provider: string, config: Record<string, unknown> }` → `{ connection: ProviderConnectionSummary }` (201)
  - `GET /sectors/:id/treasury/providers/:sub` → `{ connection: ProviderConnectionSummary }`
  - `POST /sectors/:id/treasury/providers/:sub/health` → `ProviderHealth`
  - `GET /sectors/:id/treasury/orbs` → `{ sectorId: number, orbs: OrbWalletEntry[], retiredAddresses: RetiredAddressEntry[] }` (`listOrbs` replaces `listFolders`)
- **KEPT endpoints (internal chain RPC config + transfers/networks/export):**
  - `GET /treasury/chains`, `PUT /treasury/chains/:id`, `POST /treasury/chains/:id/health`
  - `POST /sectors/:id/treasury/addresses/:sub/networks`
  - `POST /sectors/:id/treasury/export`
  - `POST /sectors/:id/treasury/withdraw` (now withdraws directly to any valid `toAddress` without allowlist!)
  - `POST /sectors/:id/treasury/orb-to-orb`
- **Request & Response Shapes:**
  - `ProviderConnectionSummary`: `{ id, sectorId, name, provider, custody, export, chainTypes, capabilities, health, addressCount, createdAt }`
  - `OrbAddressEntry`: `{ id, sectorId, orbId, chainType, providerConnectionId, address, accountType, networks, createdAt }`
  - `OrbWalletEntry`: `{ orbId, orbName, sectorId, archived, addresses: OrbAddressEntry[] }`
  - `RetiredAddressEntry`: `{ id, address, chainType, providerConnectionId, retiredAt }`
  - `CreateOrb.wallet`: `{ provider_connection_id?: string, provider_connections?: Record<string, string>, gas_reserve?: string, provisioning_id?: string }`

### 4. App UI & Hooks (`app/src/**`)
- `app/src/types/orb.ts`: `CreateOrbWalletDto.provider_connection_id: string`
- `app/src/api/hooks/use-treasury.ts`:
  - Delete all allowlist hooks/types/keys (`useSectorAllowlist`, `useAddAllowlistEntry`, `useRemoveAllowlistEntry`, `sectorAllowlist`).
  - Rename all engine/folder hooks/types/keys cleanly to provider/orb:
    - `ProviderDescriptorJson`, `ProviderConnectionSummary`, `OrbWalletEntry`, `SectorOrbsResponse`
    - `treasuryKeys.walletProviders`, `treasuryKeys.sectorProviders`, `treasuryKeys.sectorOrbs`
    - `useWalletProviders`, `useSectorProviderConnections`, `useCreateProviderConnection`, `useTestProviderConnection`, `useCheckProviderHealth`, `useSectorTreasuryOrbs`
  - Keep `useTreasuryChains` (used internally by `AddNetworkDialog`), `useAddAddressNetwork`, `useWithdrawFromOrb`, `useOrbToOrbTransfer`, `useExportAddressKey`.
- `app/src/routes/_main/observatory/treasury/index.tsx`:
  - **REMOVE `"Add Engine"` button from `PageHeader` completely!** (No `action` button in `PageHeader`.)
  - Subtitle: `"Orb wallets, addresses, and wallet providers for this sector."`
  - **ONLY 2 tabs:**
    - `Orbs` (`{orbs.length}`)
    - `Providers` (`{connections.length}`)
  - **DELETE `Allowlist` tab, `AllowlistSection`, and `Chains` tab completely!**
  - **`Providers` tab (built-in / internally supported — NEVER "installed"):**
    - If `connections.length > 0`, show **Connected** cards (`name`, provider badge, custody badge, chain types, address count, health badge, `Check` button).
    - Always show **Supported Providers** (`Local Keychain`, `Openfort`, `ZeroDev` from `useWalletProviders()`): each provider card displays its name, supported chain types, custody model, and an inline **`Connect`** button that opens `ConnectProviderDialog` pre-selected to that provider (`title: "Connect ${provider.name}"`, `description: "Configure a ${provider.name} connection for this sector."`, zero `"Install"` or `"Engine"` copy!).
  - **`WithdrawDialog`:** Plain `"Destination address"` input (`placeholder="0x... or base58 address"`) — zero allowlist prop or wording.
  - Update `app/src/routes/_main/observatory/treasury/treasury.test.tsx`.
- `app/src/components/organisms/orb-create-modal.tsx` + `app/src/components/organisms/orb-create-modal.test.tsx`:
  - Use `provider_connection_id`, `useSectorProviderConnections`, `ProviderConnectionSummary`, `"Wallet Provider"`, `"Select a wallet provider"`, `"Connect a wallet provider in Treasury"` — zero `"engine"` copy or fields.

---

## Execution Waves (Zero File Overlap)

### Wave 1 (Parallel)
- **Worker 3 (`gemini-4-neon`):** `packages/wallet/**` only (all src + tests). Verify `cd packages/wallet && bunx tsc --noEmit && bun test`.
- **Worker 4 (`gemini-4-neon`):** `app/**` only (`types/orb.ts`, `api/hooks/use-treasury.ts`, `routes/_main/observatory/treasury/*`, `components/organisms/orb-create-modal*`). Verify `cd app && bunx tsc --noEmit && bun test src/routes/_main/observatory/treasury/treasury.test.tsx src/components/organisms/orb-create-modal.test.tsx`.

### Wave 2 (Parallel, immediately after Wave 1)
- **Worker 3 (`gemini-4-neon`):** `host-old/src/**` + `context/build-plan.md` REST ledger (`migrations.ts`, `wallet-store.ts`, `transfers.ts`, `treasury-service.ts`, `sign-handler.ts`, `server.ts`, `context/build-plan.md`).
- **Worker 4 (`gemini-4-neon`):** `host-old/tests/**` (all treasury/wallet/solana/sign-handler tests updated to the new clean contract + direct withdrawal tests).

### Master Final Gate
1. `cd packages/wallet && bunx tsc --noEmit && bun test`
2. `cd host-old && bunx tsc --noEmit && bun test tests/unit/rules.test.ts tests/unit/treasury-transfers.test.ts tests/unit/solana-host.test.ts tests/unit/sign-handler.test.ts tests/unit/networks-and-d68.test.ts tests/unit/wallet-folders-migration.test.ts tests/unit/wallet-request-id.test.ts tests/unit/chain-door-limits.test.ts tests/integration/treasury-host.test.ts`
3. `cd app && bunx tsc --noEmit && bun test && bun run build`
4. Zero-skeleton grep check (`rg -i "wallet_allowlist|engine_connections|/treasury/allowlist|/treasury/engines|/wallet/engines|/treasury/folders|Add Engine" packages/wallet/src/ host-old/src/ app/src/` — excluding historical migrations 0047/0048/0054).
