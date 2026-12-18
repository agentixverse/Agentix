"""Agentix Alpha — Scale-to-zero Modal KVM Sandbox control plane.

Storage model (v2):
- Live SQLite (`agentix.db`) runs on VM local disk (`/var/lib/agentix-ws`).
- On `/pause`, the host is stopped cleanly (confirmed exit), SQLite is checkpointed
  with `PRAGMA wal_checkpoint(TRUNCATE)` + `PRAGMA integrity_check`, and ONLY the
  strict allowlist (`agentix.db`, `sector`, `releases/<hex-hash>/...`) is exported
  into an immutable generation (`/<genId>/`) on a private per-workspace `modal.Volume`
  with a per-file SHA-256 `manifest.json` and read-back verification.
- On `/resume`, a fresh sandbox ALWAYS boots from the latest `_resolve_base_image()`
  and restores `/var/lib/agentix-ws` from the verified Volume generation (or stage-extracts
  a legacy v1 `snapshotImageId` without executing old app code).
- `/terminate` stops a sandbox only (waiting for confirmed termination).
- `/purge` stops any running sandbox AND permanently deletes the named `modal.Volume`.
"""

import hashlib
import hmac
import io
import json
import os
import posixpath
import re
import secrets
import sys
import tarfile
import time
from pathlib import Path
from typing import Any, Optional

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
VOLUME_PREFIX = "agentix-ws-"

WORKSPACE_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,47}$")
RELEASE_HASH_RE = re.compile(r"^[a-f0-9]{16,128}$")
FORBIDDEN_BASENAMES = frozenset({"api.token", "host.pid", "host.log"})
FORBIDDEN_SUFFIXES = (".pid", ".log", ".lock", "-wal", "-shm", "-journal")
SQLITE_HEADER = b"SQLite format 3\x00"


def volume_name_for(workspace_id: str) -> str:
    clean = workspace_id.strip().lower()
    if not WORKSPACE_ID_RE.match(clean):
        raise ValueError(f"invalid workspaceId: {workspace_id!r}")
    return f"{VOLUME_PREFIX}{clean}"


def is_allowed_checkpoint_path(rel_path: str) -> bool:
    """Enforce the strict checkpoint allowlist: agentix.db, sector, releases/<hex-hash>/..."""
    if not rel_path or rel_path.startswith("/"):
        return False
    cleaned = rel_path[2:] if rel_path.startswith("./") else rel_path
    if not cleaned or cleaned in (".", ".."):
        return False
    norm = posixpath.normpath(cleaned)
    if norm.startswith("/") or norm == ".." or norm.startswith("../"):
        return False
    parts = norm.split("/")
    if any(p in ("", ".", "..") for p in parts):
        return False

    base = parts[-1]
    if base in FORBIDDEN_BASENAMES or base.endswith(FORBIDDEN_SUFFIXES):
        return False

    if norm in ("agentix.db", "sector", "releases"):
        return True
    if len(parts) >= 2 and parts[0] == "releases" and RELEASE_HASH_RE.match(parts[1]):
        return True
    return False


def validate_and_manifest_checkpoint(
    archive_bytes: bytes,
    workspace_id: str,
    generation_id: str,
    build_id: Optional[str] = None,
) -> tuple[dict[str, Any], bytes, str]:
    """Validate a checkpoint tar.gz against the strict allowlist and build its SHA-256 manifest."""
    if not archive_bytes:
        raise ValueError("checkpoint archive is empty")

    files: dict[str, dict[str, Any]] = {}
    db_header: Optional[bytes] = None
    with tarfile.open(fileobj=io.BytesIO(archive_bytes), mode="r:gz") as tf:
        for member in tf.getmembers():
            raw_name = member.name[2:] if member.name.startswith("./") else member.name
            if not raw_name or raw_name == ".":
                continue
            if not (member.isfile() or member.isdir()):
                raise ValueError(f"unsupported tar entry type for {member.name!r}")
            if not is_allowed_checkpoint_path(raw_name):
                raise ValueError(f"disallowed path in checkpoint archive: {member.name!r}")
            norm = posixpath.normpath(raw_name)
            if member.isfile():
                extracted = tf.extractfile(member)
                if extracted is None:
                    raise ValueError(f"failed to read tar entry {norm!r}")
                data = extracted.read()
                if norm == "agentix.db":
                    db_header = data[: len(SQLITE_HEADER)]
                files[norm] = {
                    "sha256": hashlib.sha256(data).hexdigest(),
                    "size": len(data),
                }

    db_meta = files.get("agentix.db")
    if not db_meta or db_meta.get("size", 0) <= 0:
        raise ValueError("checkpoint archive missing non-empty agentix.db")
    if db_header != SQLITE_HEADER:
        raise ValueError("checkpoint agentix.db has invalid SQLite header")

    archive_sha256 = hashlib.sha256(archive_bytes).hexdigest()
    manifest: dict[str, Any] = {
        "version": 1,
        "workspaceId": workspace_id,
        "generationId": generation_id,
        "buildId": build_id,
        "archiveSha256": archive_sha256,
        "archiveBytes": len(archive_bytes),
        "files": dict(sorted(files.items())),
    }
    manifest_bytes = json.dumps(manifest, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return manifest, manifest_bytes, archive_sha256


def verify_checkpoint_readback(
    manifest_bytes: bytes,
    archive_bytes: bytes,
    expected_sha256: Optional[str] = None,
) -> dict[str, Any]:
    """Verify read-back manifest + archive SHA-256 and per-file digests (fail-closed)."""
    manifest = json.loads(manifest_bytes.decode("utf-8"))
    if not isinstance(manifest, dict) or manifest.get("version") != 1:
        raise ValueError("unsupported or invalid checkpoint manifest version")

    declared_archive_sha = manifest.get("archiveSha256")
    if not isinstance(declared_archive_sha, str) or not declared_archive_sha:
        raise ValueError("checkpoint manifest missing archiveSha256")

    actual_archive_sha = hashlib.sha256(archive_bytes).hexdigest()
    if not hmac.compare_digest(actual_archive_sha, declared_archive_sha):
        raise ValueError("checkpoint archive SHA-256 mismatch against manifest")
    if expected_sha256 and not hmac.compare_digest(actual_archive_sha, expected_sha256):
        raise ValueError("checkpoint archive SHA-256 mismatch against expected D1 digest")

    declared_files = manifest.get("files")
    if not isinstance(declared_files, dict):
        raise ValueError("checkpoint manifest missing files map")

    observed_files: dict[str, dict[str, Any]] = {}
    db_header: Optional[bytes] = None
    with tarfile.open(fileobj=io.BytesIO(archive_bytes), mode="r:gz") as tf:
        for member in tf.getmembers():
            raw_name = member.name[2:] if member.name.startswith("./") else member.name
            if not raw_name or raw_name == ".":
                continue
            if not (member.isfile() or member.isdir()):
                raise ValueError(f"unsupported tar entry type on readback: {member.name!r}")
            if not is_allowed_checkpoint_path(raw_name):
                raise ValueError(f"disallowed path on readback: {member.name!r}")
            norm = posixpath.normpath(raw_name)
            if member.isfile():
                extracted = tf.extractfile(member)
                if extracted is None:
                    raise ValueError(f"failed to read tar entry on readback: {norm!r}")
                data = extracted.read()
                if norm == "agentix.db":
                    db_header = data[: len(SQLITE_HEADER)]
                observed_files[norm] = {
                    "sha256": hashlib.sha256(data).hexdigest(),
                    "size": len(data),
                }

    db_meta = observed_files.get("agentix.db")
    if not db_meta or db_meta.get("size", 0) <= 0:
        raise ValueError("checkpoint readback missing non-empty agentix.db")
    if db_header != SQLITE_HEADER:
        raise ValueError("checkpoint readback agentix.db has invalid SQLite header")

    if observed_files != declared_files:
        raise ValueError("checkpoint file inventory or per-file SHA-256 mismatch")

    return manifest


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
export AGENTIX_REQUIRE_TOKEN=1
export AGENTIX_DRAIN_MS=3000
export AGENTIX_THREADS_DIR=/opt/agentix/threads
export AGENTIX_TEMPLATES_DIR=/opt/agentix/templates
export AGENTIX_APP_DIST=/opt/agentix/app/dist

mkdir -p "$AGENTIX_DATA_DIR"
cd /opt/agentix/host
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
  PID="$(tr -d '[:space:]' <"$PID_FILE" 2>/dev/null || true)"
  if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then
    kill -TERM "$PID" 2>/dev/null || true
    STOPPED=0
    for _ in $(seq 1 40); do
      if ! kill -0 "$PID" 2>/dev/null; then
        STOPPED=1
        break
      fi
      sleep 0.25
    done
    if [ "$STOPPED" -ne 1 ]; then
      echo "host process $PID did not exit within drain timeout" >&2
      exit 1
    fi
  fi
  rm -f "$PID_FILE"
fi
"""

EXPORT_CHECKPOINT_SCRIPT = r"""
set -euo pipefail
SRC_DIR="${AGENTIX_EXPORT_SRC:-/var/lib/agentix-ws}"
STAGE_DIR=/tmp/agentix-export-stage
DB_WORK=/tmp/agentix-db-work
OUT_TAR=/tmp/agentix-export.tar.gz

rm -rf "$STAGE_DIR" "$DB_WORK" "$OUT_TAR"
mkdir -p "$STAGE_DIR" "$DB_WORK"

if [ -f "$SRC_DIR/agentix.db" ]; then
  cp "$SRC_DIR/agentix.db" "$DB_WORK/agentix.db"
  [ -f "$SRC_DIR/agentix.db-wal" ] && cp "$SRC_DIR/agentix.db-wal" "$DB_WORK/agentix.db-wal" || true
  [ -f "$SRC_DIR/agentix.db-shm" ] && cp "$SRC_DIR/agentix.db-shm" "$DB_WORK/agentix.db-shm" || true
  bun -e '
    import { Database } from "bun:sqlite";
    const db = new Database("/tmp/agentix-db-work/agentix.db");
    db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
    const row = db.query("PRAGMA integrity_check;").get() as Record<string, unknown> | null;
    db.close();
    if (!row || Object.values(row)[0] !== "ok") {
      console.error("SQLite integrity_check failed:", row);
      process.exit(1);
    }
  '
  cp "$DB_WORK/agentix.db" "$STAGE_DIR/agentix.db"
fi

if [ -f "$SRC_DIR/sector" ]; then
  cp "$SRC_DIR/sector" "$STAGE_DIR/sector"
fi

if [ -d "$SRC_DIR/releases" ]; then
  for entry in "$SRC_DIR/releases"/*; do
    [ -d "$entry" ] || continue
    name="$(basename "$entry")"
    if echo "$name" | grep -Eq '^[a-f0-9]{16,128}$'; then
      mkdir -p "$STAGE_DIR/releases"
      cp -a "$entry" "$STAGE_DIR/releases/$name"
    fi
  done
fi

tar -czf "$OUT_TAR" -C "$STAGE_DIR" .
rm -rf "$STAGE_DIR" "$DB_WORK"
"""

RESTORE_CHECKPOINT_SCRIPT = r"""
set -euo pipefail
DATA_DIR=/var/lib/agentix-ws
IN_TAR=/tmp/agentix-restore.tar.gz
mkdir -p "$DATA_DIR"
find "$DATA_DIR" -mindepth 1 -maxdepth 1 -exec rm -rf {} +
tar -xzf "$IN_TAR" -C "$DATA_DIR"
rm -f "$IN_TAR" "$DATA_DIR/api.token" "$DATA_DIR/host.pid"
"""

READ_BUILD_ID_SCRIPT = r"""
if [ -f /opt/agentix/build-info.json ]; then
  bun -e '
    import { readFileSync } from "node:fs";
    const data = JSON.parse(readFileSync("/opt/agentix/build-info.json", "utf8"));
    if (typeof data.buildId === "string") console.log(data.buildId);
  ' 2>/dev/null || true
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


def _read_build_id(sb: modal.Sandbox) -> Optional[str]:
    try:
        proc = sb.exec("bash", "-lc", READ_BUILD_ID_SCRIPT)
        out = proc.stdout.read().strip()
        proc.wait()
        return out or None
    except Exception:
        return None


def _start_host(sb: modal.Sandbox, master_key: str) -> str:
    proc = sb.exec("bash", "-lc", START_HOST_SCRIPT)
    proc.stdin.write(master_key.strip() + "\n")
    proc.stdin.write_eof()
    proc.stdin.drain()
    stdout = proc.stdout.read()
    stderr = proc.stderr.read()
    rc = proc.wait()
    if rc != 0:
        print(f"[modal-control] host start failed rc={rc}: {stderr.strip()[-500:]}", file=sys.stderr)
        raise RuntimeError(f"host failed to start (rc={rc})")
    lines = [line.strip() for line in stdout.splitlines() if line.strip()]
    if not lines:
        raise RuntimeError("host started without printing api.token")
    return lines[-1]


def _stop_host_verified(sb: modal.Sandbox) -> None:
    proc = sb.exec("bash", "-lc", STOP_HOST_SCRIPT)
    stderr = proc.stderr.read()
    rc = proc.wait()
    if rc != 0:
        print(f"[modal-control] host stop failed rc={rc}: {stderr.strip()[-300:]}", file=sys.stderr)
        raise RuntimeError(f"host failed to stop cleanly (rc={rc})")


def _export_from_sandbox_to_volume(
    sb: modal.Sandbox,
    workspace_id: str,
    src_dir: str = "/var/lib/agentix-ws",
    build_id: Optional[str] = None,
) -> dict[str, Any]:
    """Export allowlisted data from a sandbox into an immutable verified Volume generation."""
    proc = sb.exec("env", f"AGENTIX_EXPORT_SRC={src_dir}", "bash", "-lc", EXPORT_CHECKPOINT_SCRIPT)
    stderr = proc.stderr.read()
    rc = proc.wait()
    if rc != 0:
        print(f"[modal-control] export failed rc={rc}: {stderr.strip()[-300:]}", file=sys.stderr)
        raise RuntimeError(f"checkpoint export failed (rc={rc})")

    read_proc = sb.exec("cat", "/tmp/agentix-export.tar.gz", text=False)
    archive_bytes = read_proc.stdout.read()
    read_rc = read_proc.wait()
    if read_rc != 0 or not archive_bytes:
        raise RuntimeError(f"failed to read checkpoint archive from sandbox (rc={read_rc})")

    # Best-effort cleanup of temp tar inside sandbox
    try:
        sb.exec("rm", "-f", "/tmp/agentix-export.tar.gz").wait()
    except Exception:
        pass

    generation_id = f"gen-{int(time.time() * 1000)}-{secrets.token_hex(6)}"
    manifest, manifest_bytes, archive_sha256 = validate_and_manifest_checkpoint(
        archive_bytes=archive_bytes,
        workspace_id=workspace_id,
        generation_id=generation_id,
        build_id=build_id,
    )

    vol_name = volume_name_for(workspace_id)
    vol = modal.Volume.from_name(vol_name, create_if_missing=True)
    archive_remote = f"/{generation_id}/checkpoint.tar.gz"
    manifest_remote = f"/{generation_id}/manifest.json"

    with vol.batch_upload(force=False) as batch:
        batch.put_file(io.BytesIO(archive_bytes), archive_remote)
        batch.put_file(io.BytesIO(manifest_bytes), manifest_remote)

    # Independent read-back verification before declaring export complete.
    rb_manifest = b"".join(vol.read_file(manifest_remote))
    rb_archive = b"".join(vol.read_file(archive_remote))
    verify_checkpoint_readback(rb_manifest, rb_archive, expected_sha256=archive_sha256)

    return {
        "storageVersion": 2,
        "volumeName": vol_name,
        "generationId": generation_id,
        "sha256": archive_sha256,
        "buildId": build_id,
        "fileCount": len(manifest["files"]),
    }


def _restore_bytes_into_sandbox(sb: modal.Sandbox, archive_bytes: bytes) -> None:
    write_proc = sb.exec("bash", "-lc", "cat > /tmp/agentix-restore.tar.gz", text=False)
    chunk_size = 256 * 1024
    for i in range(0, len(archive_bytes), chunk_size):
        write_proc.stdin.write(archive_bytes[i : i + chunk_size])
        write_proc.stdin.drain()
    write_proc.stdin.write_eof()
    write_proc.stdin.drain()
    write_rc = write_proc.wait()
    if write_rc != 0:
        raise RuntimeError(f"failed to stream checkpoint into sandbox (rc={write_rc})")

    restore_proc = sb.exec("bash", "-lc", RESTORE_CHECKPOINT_SCRIPT)
    stderr = restore_proc.stderr.read()
    restore_rc = restore_proc.wait()
    if restore_rc != 0:
        print(f"[modal-control] restore failed rc={restore_rc}: {stderr.strip()[-300:]}", file=sys.stderr)
        raise RuntimeError(f"failed to extract checkpoint in sandbox (rc={restore_rc})")


def _read_verified_volume_generation(
    volume_name: str,
    generation_id: str,
    expected_sha256: Optional[str] = None,
) -> tuple[dict[str, Any], bytes]:
    vol = modal.Volume.from_name(volume_name, create_if_missing=False)
    manifest_bytes = b"".join(vol.read_file(f"/{generation_id}/manifest.json"))
    archive_bytes = b"".join(vol.read_file(f"/{generation_id}/checkpoint.tar.gz"))
    manifest = verify_checkpoint_readback(manifest_bytes, archive_bytes, expected_sha256=expected_sha256)
    return manifest, archive_bytes


def _connect_creds(sb: modal.Sandbox) -> dict[str, str]:
    creds = sb.create_connect_token(port=HOST_PORT)
    return {"connectUrl": creds.url, "connectToken": creds.token}


def _terminate_sandbox_verified(sb: modal.Sandbox) -> None:
    """Terminate a sandbox and wait for confirmed stop."""
    try:
        sb.terminate(wait=True)
    except modal.exception.NotFoundError:
        return


def _cleanup_duplicate_sandboxes(sb_app: modal.App, workspace_id: str, keep_sandbox_id: Optional[str]) -> None:
    """Terminate any older running sandboxes for the same workspace_id."""
    try:
        for existing in modal.Sandbox.list(app_id=sb_app.app_id, tags={"workspace_id": workspace_id}):
            if (keep_sandbox_id is None or existing.object_id != keep_sandbox_id) and existing.poll() is None:
                try:
                    existing.terminate(wait=True)
                except Exception:
                    pass
    except Exception:
        pass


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
                detail="base_image_id not published",
            )
        return modal.Image.from_id(str(image_id))

    class CreateRequest(BaseModel):
        workspaceId: str
        masterKey: str

    class PauseRequest(BaseModel):
        sandboxId: str
        workspaceId: str
        masterKey: Optional[str] = None

    class InspectRequest(BaseModel):
        sandboxId: str

    class ResumeRequest(BaseModel):
        workspaceId: str
        masterKey: str
        snapshotImageId: Optional[str] = None
        volumeName: Optional[str] = None
        generationId: Optional[str] = None
        sha256: Optional[str] = None

    class TerminateRequest(BaseModel):
        sandboxId: str

    class PurgeRequest(BaseModel):
        workspaceId: str
        sandboxId: Optional[str] = None
        volumeName: Optional[str] = None

    web_app = FastAPI(title="Agentix Alpha Modal Control Plane")

    @web_app.get("/health")
    def health() -> dict[str, bool]:
        return {"ok": True}

    @web_app.post("/create")
    def create_workspace(req: CreateRequest, authorization: Optional[str] = Header(default=None)):
        _verify_auth(authorization)
        vol_name = volume_name_for(req.workspaceId)
        base_image = _resolve_base_image()
        sb_app = _sandbox_app()
        sb = modal.Sandbox.create(
            "sleep",
            "infinity",
            app=sb_app,
            image=base_image,
            secrets=_workspace_secrets(),
            runtime=SANDBOX_RUNTIME,
            cpu=SANDBOX_CPU,
            memory=SANDBOX_MEMORY,
            timeout=SANDBOX_TIMEOUT,
            tags={"workspace_id": req.workspaceId},
        )
        try:
            # Ensure per-workspace Volume exists up front.
            modal.Volume.from_name(vol_name, create_if_missing=True)
            build_id = _read_build_id(sb)
            host_token = _start_host(sb, req.masterKey)
            creds = _connect_creds(sb)
            return {
                "sandboxId": sb.object_id,
                "connectUrl": creds["connectUrl"],
                "connectToken": creds["connectToken"],
                "hostToken": host_token,
                "buildId": build_id,
                "volumeName": vol_name,
            }
        except Exception as exc:
            print(f"[modal-control] /create failed for {req.workspaceId}: {exc}", file=sys.stderr)
            try:
                _terminate_sandbox_verified(sb)
            except Exception:
                pass
            raise HTTPException(status_code=500, detail="failed to create workspace") from exc

    @web_app.post("/inspect")
    def inspect_workspace(req: InspectRequest, authorization: Optional[str] = Header(default=None)):
        _verify_auth(authorization)
        try:
            sb = modal.Sandbox.from_id(req.sandboxId)
            exit_code = sb.poll()
            return {"alive": exit_code is None, "exitCode": exit_code}
        except modal.exception.NotFoundError:
            return {"alive": False, "exitCode": None}
        except Exception as exc:
            print(f"[modal-control] /inspect failed for {req.sandboxId}: {exc}", file=sys.stderr)
            raise HTTPException(status_code=500, detail="failed to inspect sandbox") from exc

    @web_app.post("/pause")
    def pause_workspace(req: PauseRequest, authorization: Optional[str] = Header(default=None)):
        _verify_auth(authorization)
        sb: Optional[modal.Sandbox] = None
        host_stopped = False
        try:
            sb = modal.Sandbox.from_id(req.sandboxId)
            build_id = _read_build_id(sb)
            _stop_host_verified(sb)
            host_stopped = True
            exported = _export_from_sandbox_to_volume(
                sb=sb,
                workspace_id=req.workspaceId,
                src_dir="/var/lib/agentix-ws",
                build_id=build_id,
            )
            _terminate_sandbox_verified(sb)
            return exported
        except Exception as exc:
            print(f"[modal-control] /pause failed for {req.workspaceId}: {exc}", file=sys.stderr)
            if sb is not None and host_stopped and req.masterKey:
                try:
                    if sb.poll() is None:
                        _start_host(sb, req.masterKey)
                except Exception as restart_exc:
                    print(
                        f"[modal-control] /pause recovery host restart failed for {req.workspaceId}: {restart_exc}",
                        file=sys.stderr,
                    )
            raise HTTPException(status_code=500, detail="failed to pause workspace") from exc

    @web_app.post("/resume")
    def resume_workspace(req: ResumeRequest, authorization: Optional[str] = Header(default=None)):
        _verify_auth(authorization)
        sb_app = _sandbox_app()
        base_image = _resolve_base_image()
        vol_name = req.volumeName or volume_name_for(req.workspaceId)

        sb = modal.Sandbox.create(
            "sleep",
            "infinity",
            app=sb_app,
            image=base_image,
            secrets=_workspace_secrets(),
            runtime=SANDBOX_RUNTIME,
            cpu=SANDBOX_CPU,
            memory=SANDBOX_MEMORY,
            timeout=SANDBOX_TIMEOUT,
            tags={"workspace_id": req.workspaceId},
        )
        try:
            build_id = _read_build_id(sb)
            generation_id = req.generationId
            sha256 = req.sha256

            if generation_id:
                # v2 Volume restore: verify manifest + SHA-256 before writing local disk.
                _, archive_bytes = _read_verified_volume_generation(
                    volume_name=vol_name,
                    generation_id=generation_id,
                    expected_sha256=sha256,
                )
                _restore_bytes_into_sandbox(sb, archive_bytes)
            elif req.snapshotImageId:
                # Legacy v1 cutover: mount old snapshot at staging path without running old app code,
                # export allowlisted data to Volume, verify read-back, then restore into fresh VM.
                staging_mount = "/mnt/legacy-snapshot"
                sb.mount_image(staging_mount, modal.Image.from_id(req.snapshotImageId))
                try:
                    exported = _export_from_sandbox_to_volume(
                        sb=sb,
                        workspace_id=req.workspaceId,
                        src_dir=f"{staging_mount}/var/lib/agentix-ws",
                        build_id=build_id,
                    )
                finally:
                    sb.unmount_image(staging_mount)
                vol_name = exported["volumeName"]
                generation_id = exported["generationId"]
                sha256 = exported["sha256"]
                _, archive_bytes = _read_verified_volume_generation(
                    volume_name=vol_name,
                    generation_id=generation_id,
                    expected_sha256=sha256,
                )
                _restore_bytes_into_sandbox(sb, archive_bytes)

            host_token = _start_host(sb, req.masterKey)
            creds = _connect_creds(sb)

            res: dict[str, Any] = {
                "sandboxId": sb.object_id,
                "connectUrl": creds["connectUrl"],
                "connectToken": creds["connectToken"],
                "hostToken": host_token,
                "buildId": build_id,
            }
            if generation_id:
                res.update(
                    {
                        "storageVersion": 2,
                        "volumeName": vol_name,
                        "generationId": generation_id,
                        "sha256": sha256,
                    }
                )
            return res
        except Exception as exc:
            print(f"[modal-control] /resume failed for {req.workspaceId}: {exc}", file=sys.stderr)
            try:
                _terminate_sandbox_verified(sb)
            except Exception:
                pass
            raise HTTPException(status_code=500, detail="failed to resume workspace") from exc

    @web_app.post("/terminate")
    def terminate_workspace(req: TerminateRequest, authorization: Optional[str] = Header(default=None)):
        _verify_auth(authorization)
        try:
            sb = modal.Sandbox.from_id(req.sandboxId)
            _terminate_sandbox_verified(sb)
            return {"ok": True}
        except modal.exception.NotFoundError:
            return {"ok": True}
        except Exception as exc:
            print(f"[modal-control] /terminate failed for {req.sandboxId}: {exc}", file=sys.stderr)
            raise HTTPException(status_code=500, detail="failed to terminate sandbox") from exc

    @web_app.post("/purge")
    def purge_workspace(req: PurgeRequest, authorization: Optional[str] = Header(default=None)):
        _verify_auth(authorization)
        vol_name = req.volumeName or volume_name_for(req.workspaceId)
        try:
            if req.sandboxId:
                try:
                    sb = modal.Sandbox.from_id(req.sandboxId)
                    _terminate_sandbox_verified(sb)
                except modal.exception.NotFoundError:
                    pass
            _cleanup_duplicate_sandboxes(_sandbox_app(), req.workspaceId, keep_sandbox_id=None)
            modal.Volume.objects.delete(vol_name, allow_missing=True)
            return {"ok": True, "volumeName": vol_name}
        except Exception as exc:
            print(f"[modal-control] /purge failed for {req.workspaceId}: {exc}", file=sys.stderr)
            raise HTTPException(status_code=500, detail="failed to purge workspace") from exc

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
