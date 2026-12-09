"""Agentix Alpha — Scale-to-zero Modal KVM Sandbox control plane."""

import hmac
import os
from pathlib import Path
from typing import Optional

import modal

APP_NAME = os.environ.get("AGENTIX_MODAL_APP_NAME", "agentix-alpha-control")
CONFIG_DICT_NAME = os.environ.get("AGENTIX_MODAL_CONFIG_DICT", "agentix-alpha-config")
WORKSPACE_SECRET_NAME = os.environ.get("AGENTIX_WORKSPACE_SECRET_NAME", "agentix-workspace-env")
CONTROL_SECRET_NAME = os.environ.get("AGENTIX_CONTROL_SECRET_NAME", "agentix-control-secret")

SANDBOX_RUNTIME = "vm"
SANDBOX_CPU = (0.125, 1.0)
SANDBOX_MEMORY = (128, 1024)
SANDBOX_TIMEOUT = 24 * 60 * 60
HOST_PORT = 8080

app = modal.App(APP_NAME)
config_dict = modal.Dict.from_name(CONFIG_DICT_NAME, create_if_missing=True)

control_image = modal.Image.debian_slim(python_version="3.12").pip_install("fastapi[standard]")

START_HOST_SCRIPT = r"""
set -euo pipefail
IFS= read -r AGENTIX_MASTER_KEY
export AGENTIX_MASTER_KEY
export AGENTIX_HOST=0.0.0.0
export AGENTIX_PORT=8080
export AGENTIX_DATA_DIR=/var/lib/agentix-ws
export AGENTIX_DEV_MODE=0
export AGENTIX_DRAIN_MS=3000
export AGENTIX_THREADS_DIR=/opt/agentix/threads

mkdir -p "$AGENTIX_DATA_DIR"
cd /opt/agentix/host-old
nohup bun run src/main.ts >"$AGENTIX_DATA_DIR/host.log" 2>&1 </dev/null &
echo $! >"$AGENTIX_DATA_DIR/host.pid"

for _ in $(seq 1 120); do
  if curl -fsS http://127.0.0.1:8080/health 2>/dev/null | grep -q '"state":"open"'; then
    if [ -s "$AGENTIX_DATA_DIR/api.token" ]; then
      tr -d '\r\n' <"$AGENTIX_DATA_DIR/api.token"
      echo ""
      exit 0
    fi
  fi
  sleep 0.25
done

tail -n 50 "$AGENTIX_DATA_DIR/host.log" >&2 || true
exit 1
"""

STOP_HOST_SCRIPT = r"""
set -euo pipefail
PID_FILE=/var/lib/agentix-ws/host.pid
if [ -f "$PID_FILE" ]; then
  PID="$(cat "$PID_FILE" 2>/dev/null || true)"
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    kill -TERM "$PID" 2>/dev/null || true
    for _ in $(seq 1 32); do
      if ! kill -0 "$PID" 2>/dev/null; then
        break
      fi
      sleep 0.25
    done
  fi
  rm -f "$PID_FILE"
fi
"""


def _sandbox_app() -> modal.App:
    return modal.App.lookup(APP_NAME, create_if_missing=True)


def _workspace_secrets() -> list[modal.Secret]:
    if not WORKSPACE_SECRET_NAME:
        return []
    try:
        secret = modal.Secret.from_name(WORKSPACE_SECRET_NAME)
        secret.hydrate()
        return [secret]
    except modal.exception.NotFoundError:
        return []


def _start_host(sb: modal.Sandbox, master_key: str) -> str:
    proc = sb.exec("bash", "-lc", START_HOST_SCRIPT)
    proc.stdin.write(master_key.strip() + "\n")
    proc.stdin.write_eof()
    proc.stdin.drain()
    stdout = proc.stdout.read()
    stderr = proc.stderr.read()
    rc = proc.wait()
    if rc != 0:
        raise RuntimeError(f"host-old failed to start (rc={rc}): {stderr.strip()[-500:]}")
    lines = [line.strip() for line in stdout.splitlines() if line.strip()]
    if not lines:
        raise RuntimeError("host-old started without printing api.token")
    return lines[-1]


def _connect_creds(sb: modal.Sandbox) -> dict[str, str]:
    creds = sb.create_connect_token(port=HOST_PORT)
    return {"connectUrl": creds.url, "connectToken": creds.token}


@app.function(
    image=control_image,
    secrets=[modal.Secret.from_name(CONTROL_SECRET_NAME)],
    scaledown_window=60,
    min_containers=0,
)
@modal.asgi_app()
def control_plane():
    from fastapi import FastAPI, Header, HTTPException
    from pydantic import BaseModel

    def _verify_auth(authorization: Optional[str]) -> None:
        expected = os.environ.get("CONTROL_SECRET", "")
        if not expected:
            raise HTTPException(status_code=500, detail="CONTROL_SECRET is not configured")
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(status_code=401, detail="missing bearer token")
        provided = authorization.removeprefix("Bearer ").strip()
        if not hmac.compare_digest(provided, expected):
            raise HTTPException(status_code=401, detail="invalid bearer token")

    def _resolve_base_image() -> modal.Image:
        image_id = os.environ.get("AGENTIX_BASE_IMAGE_ID") or config_dict.get("base_image_id")
        if not image_id:
            raise HTTPException(
                status_code=500,
                detail="base_image_id not published; run `uvx modal run deploy/modal/app.py` first",
            )
        return modal.Image.from_id(str(image_id))

    class CreateRequest(BaseModel):
        workspaceId: str
        masterKey: str

    class PauseRequest(BaseModel):
        sandboxId: str

    class ResumeRequest(BaseModel):
        workspaceId: str
        snapshotImageId: Optional[str] = None
        masterKey: str

    class TerminateRequest(BaseModel):
        sandboxId: str

    web_app = FastAPI(title="Agentix Alpha Modal Control Plane")

    @web_app.get("/health")
    def health() -> dict[str, bool]:
        return {"ok": True}

    @web_app.post("/create")
    def create_workspace(req: CreateRequest, authorization: Optional[str] = Header(default=None)):
        _verify_auth(authorization)
        base_image = _resolve_base_image()
        sb = modal.Sandbox.create(
            "sleep",
            "infinity",
            app=_sandbox_app(),
            image=base_image,
            secrets=_workspace_secrets(),
            runtime=SANDBOX_RUNTIME,
            cpu=SANDBOX_CPU,
            memory=SANDBOX_MEMORY,
            timeout=SANDBOX_TIMEOUT,
            tags={"workspace_id": req.workspaceId},
        )
        try:
            host_token = _start_host(sb, req.masterKey)
            creds = _connect_creds(sb)
            return {
                "sandboxId": sb.object_id,
                "connectUrl": creds["connectUrl"],
                "connectToken": creds["connectToken"],
                "hostToken": host_token,
            }
        except Exception as exc:
            try:
                sb.terminate()
            except Exception:
                pass
            raise HTTPException(status_code=500, detail=f"failed to create workspace: {exc}") from exc

    @web_app.post("/pause")
    def pause_workspace(req: PauseRequest, authorization: Optional[str] = Header(default=None)):
        _verify_auth(authorization)
        try:
            sb = modal.Sandbox.from_id(req.sandboxId)
            proc = sb.exec("bash", "-lc", STOP_HOST_SCRIPT)
            proc.wait()
            snapshot = sb.snapshot_filesystem()
            try:
                sb.terminate()
            except Exception:
                pass
            return {"snapshotImageId": snapshot.object_id}
        except Exception as exc:
            raise HTTPException(status_code=500, detail=f"failed to pause workspace: {exc}") from exc

    @web_app.post("/resume")
    def resume_workspace(req: ResumeRequest, authorization: Optional[str] = Header(default=None)):
        _verify_auth(authorization)
        image = modal.Image.from_id(req.snapshotImageId) if req.snapshotImageId else _resolve_base_image()
        sb = modal.Sandbox.create(
            "sleep",
            "infinity",
            app=_sandbox_app(),
            image=image,
            secrets=_workspace_secrets(),
            runtime=SANDBOX_RUNTIME,
            cpu=SANDBOX_CPU,
            memory=SANDBOX_MEMORY,
            timeout=SANDBOX_TIMEOUT,
            tags={"workspace_id": req.workspaceId},
        )
        try:
            host_token = _start_host(sb, req.masterKey)
            creds = _connect_creds(sb)
            return {
                "sandboxId": sb.object_id,
                "connectUrl": creds["connectUrl"],
                "connectToken": creds["connectToken"],
                "hostToken": host_token,
            }
        except Exception as exc:
            try:
                sb.terminate()
            except Exception:
                pass
            raise HTTPException(status_code=500, detail=f"failed to resume workspace: {exc}") from exc

    @web_app.post("/terminate")
    def terminate_workspace(req: TerminateRequest, authorization: Optional[str] = Header(default=None)):
        _verify_auth(authorization)
        try:
            sb = modal.Sandbox.from_id(req.sandboxId)
            sb.terminate()
        except Exception:
            # Idempotent: swallow NotFound / already-terminated errors cleanly.
            pass
        return {"ok": True}

    return web_app


@app.local_entrypoint()
def publish_base_image() -> None:
    """Build the workspace base image from .build/agentix-runtime.tar.gz and record its ID in Modal Dict."""
    bundle_path = Path(__file__).parent / ".build" / "agentix-runtime.tar.gz"
    if not bundle_path.exists():
        raise SystemExit(
            f"Missing {bundle_path}. Run `bun run deploy/modal/build_bundle.ts` first."
        )

    image = (
        modal.Image.from_registry("oven/bun:1.4.3-debian")
        .run_commands(
            "apt-get update && apt-get install -y --no-install-recommends ca-certificates curl procps tar gzip && rm -rf /var/lib/apt/lists/*"
        )
        .add_local_file(bundle_path, "/tmp/agentix-runtime.tar.gz", copy=True)
        .run_commands(
            "mkdir -p /opt/agentix /var/lib/agentix-ws",
            "tar -xzf /tmp/agentix-runtime.tar.gz -C /opt/agentix",
            "rm -f /tmp/agentix-runtime.tar.gz",
            "cd /opt/agentix && bun install --no-progress",
        )
    )
    built = image.build(app)
    config_dict["base_image_id"] = built.object_id
    print(f"Published base_image_id={built.object_id} into Modal Dict '{CONFIG_DICT_NAME}'")
