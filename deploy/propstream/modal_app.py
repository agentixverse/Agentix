"""Propstream Arena on Modal: the Arena server (deploy/propstream/server) and, optionally, its own fnn node.

    uvx modal secret create propstream-arena-secret ...   # once, see README.md
    uvx modal deploy deploy/propstream/modal_app.py

Two modes, chosen by the secret `propstream-arena-secret`:
1. External node: set FIBER_RPC_URL (and FIBER_RPC_TOKEN if the node asks for one). The image holds only Bun and the server.
2. Co-located node: leave FIBER_RPC_URL unset and deploy with PROPSTREAM_FNN=build. The image then builds `fnn`
   at FIBER_REV (the same rev as threads/propstream's fiber.wasm, deploy/modal/build_fiber.py), and the container runs
   it on 127.0.0.1:8227 with its store in the volume. The Arena waits for `node_info` to answer before it serves.

One always-on container (min_containers=1, max_containers=1: SQLite has one writer), 0.25 vCPU, 512 MiB.
The volume `propstream-arena-data` at /var/lib/propstream holds arena.db and the fnn store.

Every env var passed to the server is one deploy/propstream/server/src/main.ts reads:
FIBER_RPC_URL, FIBER_RPC_TOKEN, FIBER_CURRENCY, ARENA_DB, ARENA_PAIRS, ARENA_BUY_IN_CKB, COINGECKO_API_KEY,
COINGECKO_PLAN, TAPE_POLL_MS, PORT.
"""

from __future__ import annotations

import json
import os
import subprocess
import threading
import time
import urllib.request
from pathlib import Path

import modal

APP_NAME = "propstream-arena"
SECRET_NAME = "propstream-arena-secret"
VOLUME_NAME = "propstream-arena-data"
DATA_DIR = "/var/lib/propstream"
SERVER_DIR = "/opt/propstream/server"
PORT = 4949
FNN_RPC = "127.0.0.1:8227"

FIBER_REPO = "https://github.com/nervosnetwork/fiber"
FIBER_REV = "1705ddcb84e015b353c2271bcbe4bd5b988c4061"  # deploy/modal/build_fiber.py: one rev for fnn and fiber.wasm
RUST_TOOLCHAIN = "1.95.0"
CARGO = "/root/.cargo/bin"

# Read at deploy time: "build" bakes fnn into the image for the co-located mode.
WITH_FNN = os.environ.get("PROPSTREAM_FNN", "") == "build"

LOCAL_SERVER = Path(__file__).resolve().parent / "server"

image = modal.Image.from_registry("oven/bun:1.4.3-debian", add_python="3.12")
if WITH_FNN:
    image = image.apt_install("git", "curl", "ca-certificates", "build-essential", "clang", "pkg-config", "libssl-dev").run_commands(
        "curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal " f"--default-toolchain {RUST_TOOLCHAIN}",
        f"git clone --filter=blob:none {FIBER_REPO} /opt/fiber && cd /opt/fiber && git checkout --detach {FIBER_REV}",
        # VERIFY on the first build: the node binary is `fnn` in the workspace root crate at this rev.
        f"cd /opt/fiber && {CARGO}/cargo build --release --locked --bin fnn && cp target/release/fnn /usr/local/bin/fnn && rm -rf target",
    )
# The server uses only built-in Bun APIs (no node_modules), so it is copied as-is.
image = image.add_local_dir(
    str(LOCAL_SERVER),
    remote_path=SERVER_DIR,
    copy=True,
    ignore=["node_modules", "*.sqlite", "*.sqlite-*", "arena.db*", ".env", "__pycache__", "*.pyc"],
)

app = modal.App(APP_NAME)
volume = modal.Volume.from_name(VOLUME_NAME, create_if_missing=True)

# fnn testnet config at FIBER_REV (config/testnet/config.yml), with the RPC bound to loopback only.
# The same fiber scripts as threads/propstream/src/worker.ts FIBER_TESTNET_CONFIG.
FNN_CONFIG = f"""
fiber:
  listening_addr: "/ip4/0.0.0.0/tcp/8228"
  bootnode_addrs: []
  announce_listening_addr: false
  chain: testnet
  scripts:
    - name: FundingLock
      script:
        code_hash: 0x6c67887fe201ee0c7853f1682c0b77c0e6214044c156c7558269390a8afa6d7c
        hash_type: type
        args: 0x
      cell_deps:
        - type_id:
            code_hash: 0x00000000000000000000000000000000000000000000000000545950455f4944
            hash_type: type
            args: 0x3cb7c0304fe53f75bb5727e2484d0beae4bd99d979813c6fc97c3cca569f10f6
        - cell_dep:
            out_point:
              tx_hash: 0x12c569a258dd9c5bd99f632bb8314b1263b90921ba31496467580d6b79dd14a7
              index: 0x0
            dep_type: code
    - name: CommitmentLock
      script:
        code_hash: 0x740dee83f87c6f309824d8fd3fbdd3c8380ee6fc9acc90b1a748438afcdf81d8
        hash_type: type
        args: 0x
      cell_deps:
        - type_id:
            code_hash: 0x00000000000000000000000000000000000000000000000000545950455f4944
            hash_type: type
            args: 0xf7e458887495cf70dd30d1543cad47dc1dfe9d874177bf19291e4db478d5751b
        - cell_dep:
            out_point:
              tx_hash: 0x12c569a258dd9c5bd99f632bb8314b1263b90921ba31496467580d6b79dd14a7
              index: 0x0
            dep_type: code
rpc:
  listening_addr: "{FNN_RPC}"
ckb:
  rpc_url: "https://testnet.ckbapp.dev/"
services:
  - fiber
  - rpc
  - ckb
"""


def _node_info(url: str, token: str | None) -> dict | None:
    """One fnn `node_info` call; None while the node isn't answering."""
    body = json.dumps({"jsonrpc": "2.0", "id": 1, "method": "node_info", "params": [{}]}).encode()
    headers = {"content-type": "application/json"}
    if token:
        headers["authorization"] = f"Bearer {token}"
    try:
        with urllib.request.urlopen(urllib.request.Request(url, data=body, headers=headers), timeout=5) as res:
            return json.loads(res.read()).get("result")
    except Exception:
        return None


def _wait_for_node(url: str, token: str | None, seconds: int) -> dict:
    deadline = time.time() + seconds
    while time.time() < deadline:
        info = _node_info(url, token)
        if info and info.get("pubkey"):
            return info
        time.sleep(2)
    raise RuntimeError(f"the Fiber node at {url} didn't answer node_info within {seconds}s")


def _start_fnn(env: dict) -> str:
    """Runs the co-located fnn with its store in the volume. Needs FNN_CKB_PRIVATE_KEY and FIBER_SECRET_KEY_PASSWORD."""
    if not Path("/usr/local/bin/fnn").exists():
        raise RuntimeError("no FIBER_RPC_URL and no fnn in the image: set FIBER_RPC_URL, or deploy with PROPSTREAM_FNN=build")
    key = env.get("FNN_CKB_PRIVATE_KEY", "").strip().removeprefix("0x")
    if not key or not env.get("FIBER_SECRET_KEY_PASSWORD"):
        raise RuntimeError("the co-located node needs FNN_CKB_PRIVATE_KEY and FIBER_SECRET_KEY_PASSWORD in the secret")
    base = Path(DATA_DIR) / "fnn"
    (base / "ckb").mkdir(parents=True, exist_ok=True)
    key_file = base / "ckb" / "key"
    if not key_file.exists():
        key_file.write_text(key)
        key_file.chmod(0o600)
    config = base / "config.yml"
    config.write_text(FNN_CONFIG)
    log = open(base / "fnn.log", "ab")
    # VERIFY: fnn's flags at FIBER_REV are -c <config> -d <base dir>.
    subprocess.Popen(["fnn", "-c", str(config), "-d", str(base)], env=env, stdout=log, stderr=subprocess.STDOUT)
    return f"http://{FNN_RPC}"


def _commit_volume_forever(every_s: float) -> None:
    """Modal persists a volume on commit. SQLite and the fnn store are committed every few seconds (see README, Risks)."""
    while True:
        time.sleep(every_s)
        try:
            volume.commit()
        except Exception as error:  # a failed commit is retried on the next turn
            print(f"volume commit failed: {error}", flush=True)


@app.function(
    image=image,
    secrets=[modal.Secret.from_name(SECRET_NAME)],
    volumes={DATA_DIR: volume},
    min_containers=1,
    max_containers=1,  # one writer: the arena's SQLite ledger and the node's store
    cpu=0.25,
    memory=512,
    timeout=24 * 60 * 60,
)
@modal.concurrent(max_inputs=100)
@modal.web_server(PORT, startup_timeout=600)
def arena():
    env = os.environ.copy()
    Path(DATA_DIR).mkdir(parents=True, exist_ok=True)
    token = env.get("FIBER_RPC_TOKEN") or None

    if env.get("FIBER_RPC_URL"):
        fiber_url = env["FIBER_RPC_URL"]
        wait_s = 60
    else:
        fiber_url = _start_fnn(env)
        env["FIBER_RPC_URL"] = fiber_url
        wait_s = 540  # a fresh node syncs its graph before it answers
    info = _wait_for_node(fiber_url, token, wait_s)
    print(f"fiber node {info['pubkey']} answers at {fiber_url}", flush=True)

    env.setdefault("ARENA_DB", f"{DATA_DIR}/arena.db")
    env.setdefault("FIBER_CURRENCY", "Fibt")
    env["PORT"] = str(PORT)
    threading.Thread(target=_commit_volume_forever, args=(5.0,), daemon=True).start()
    subprocess.Popen(["bun", "run", "src/main.ts"], cwd=SERVER_DIR, env=env)
