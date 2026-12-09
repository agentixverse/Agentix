# Agentix Alpha — Modal KVM Sandbox Control Plane

Self-contained scale-to-zero Modal control plane for provisioning, pausing (filesystem snapshot), resuming, and terminating isolated `host-old` workspaces on Modal KVM Sandboxes (`runtime="vm"`).

## Prerequisites

1. Build the frontend and composer WASM artifacts from the repo root (if not already built):
   ```bash
   bun run build:app
   bun run build:composer
   ```
2. Create the Modal secrets:
   - `agentix-control-secret` (required):
     ```bash
     uvx modal secret create agentix-control-secret CONTROL_SECRET="<random-32b-secret>"
     ```
   - `agentix-workspace-env` (optional operator env injected into workspaces — e.g. CMC key, trade cap, model config; safely skipped if absent):
     ```bash
     uvx modal secret create agentix-workspace-env \
       AGENTIX_DEMO_MAX_TRADES=25 \
       AGENTIX_THREAD_UNISWAP_COINMARKETCAP_API_KEY="<cmc-key>" \
       AGENTIX_MODEL="openai/gpt-4o" \
       OPENAI_API_KEY="<openai-key>"
     ```

## Deploy (2 steps)

1. Build the runtime tarball and publish the workspace base image (records `base_image_id` in Modal Dict `agentix-alpha-config`):
   ```bash
   bun run deploy/modal/build_bundle.ts
   uvx modal run deploy/modal/app.py
   ```
2. Deploy the scale-to-zero control plane:
   ```bash
   uvx modal deploy deploy/modal/app.py
   ```

## Endpoints

All mutating endpoints require `Authorization: Bearer <CONTROL_SECRET>`:

- `GET /health` — unauthenticated liveness check (`{ "ok": true }`)
- `POST /create` — `{ workspaceId, masterKey }` → `{ sandboxId, connectUrl, connectToken, hostToken }`
- `POST /pause` — `{ sandboxId }` → `{ snapshotImageId }`
- `POST /resume` — `{ workspaceId, snapshotImageId?, masterKey }` → `{ sandboxId, connectUrl, connectToken, hostToken }` (falls back to published `base_image_id` when `snapshotImageId` is null/omitted)
- `POST /terminate` — `{ sandboxId }` → `{ "ok": true }`
