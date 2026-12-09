import os
import subprocess
from pathlib import Path

import modal

APP_NAME = "agentix-concordium-x402"
LOCAL_DIR = Path(__file__).resolve().parent
REMOTE_DIR = "/opt/concordium-x402"

app = modal.App(APP_NAME)

image = (
    modal.Image.from_registry("oven/bun:1.4.3-debian", add_python="3.12")
    .add_local_dir(
        str(LOCAL_DIR),
        remote_path=REMOTE_DIR,
        copy=True,
        ignore=[
            "node_modules",
            "dist",
            ".env",
            "*.export",
            "__pycache__",
            "*.pyc",
        ],
    )
    .workdir(REMOTE_DIR)
    .run_commands("bun install --frozen-lockfile && bun run build")
)


@app.function(
    image=image,
    min_containers=0,
    scaledown_window=60,
    secrets=[modal.Secret.from_name("agentix-concordium-x402-secret")],
)
@modal.web_server(8080, startup_timeout=30)
def signal_server():
    env = os.environ.copy()
    env.setdefault("HOST", "0.0.0.0")
    env.setdefault("PORT", "8080")
    subprocess.Popen(
        ["bun", "run", f"{REMOTE_DIR}/dist/server.js"],
        cwd=REMOTE_DIR,
        env=env,
    )
