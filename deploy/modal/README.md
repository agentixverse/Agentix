# Agentix Alpha — Modal KVM Sandbox Control Plane

Self-contained scale-to-zero Modal control plane for provisioning, pausing (closed-checkpoint SQLite export into per-workspace `modal.Volume` generations with SHA-256 verification), resuming onto the latest base image (including legacy v1 snapshot cutover), terminating sandboxes (`/terminate`), and permanently purging expired workspaces and their Volumes (`/purge`) on Modal KVM Sandboxes (`runtime="vm"`).

## Prerequisites

1. Build the frontend from the repo root:
   ```bash
   bun run build:app
   ```
2. Create or update the Modal secrets:
   - `agentix-control-secret` (required):
     ```bash
     uvx modal secret create agentix-control-secret CONTROL_SECRET="<random-32b-secret>"
     ```
   - `agentix-workspace-env` (operator env injected into workspaces — LLM model + CoinGecko API key):
     ```bash
     uvx modal secret create --force agentix-workspace-env \
       AGENTIX_MODEL="<provider/model>" \
       AGENTIX_MODEL_URL="<base-url>" \
       AGENTIX_MODEL_KEY="<model-api-key>" \
       AGENTIX_THREAD_COINGECKO_COINGECKO_API_KEY="<coingecko-api-key>" \
       AGENTIX_THREAD_COINGECKO_COINGECKO_PLAN="demo"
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
