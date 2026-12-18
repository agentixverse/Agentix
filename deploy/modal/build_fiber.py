"""Builds fiber.wasm for workerd on Modal, so the ~3 GiB local disk never holds a Rust target.

    uvx modal run deploy/modal/build_fiber.py

Pins (read from nervosnetwork/fiber at FIBER_REV):
- rust-toolchain.toml: channel 1.95.0, target wasm32-unknown-unknown
- Cargo.lock: wasm-bindgen 0.2.130 (the CLI must match the crate exactly)
- .cargo/config.toml: rustflags --cfg getrandom_backend="wasm_js" (applied by cargo inside the checkout)
- crates/fiber-wasm/webpack.config.js: upstream binds with --target web; so do we

The patch is deploy/propstream/fiber-workerd.patch: the BTreeMap store (fiber-store `browser-test`)
plus import_snapshot / export_snapshot / take_dirty, so no Worker, SharedArrayBuffer or IndexedDB.
Outputs land in threads/propstream/logic/ (fiber_wasm.js, fiber_wasm_bg.wasm, any snippets/).
"""

from pathlib import Path

import modal

FIBER_REPO = "https://github.com/nervosnetwork/fiber"
FIBER_REV = "1705ddcb84e015b353c2271bcbe4bd5b988c4061"
RUST_TOOLCHAIN = "1.95.0"
WASM_BINDGEN = "0.2.130"

REPO_ROOT = Path(__file__).resolve().parents[2]
PATCH = REPO_ROOT / "deploy" / "propstream" / "fiber-workerd.patch"
OUT_DIR = REPO_ROOT / "threads" / "propstream" / "logic"

CARGO = "/root/.cargo/bin"

image = (
    modal.Image.debian_slim(python_version="3.12")
    .apt_install("git", "curl", "ca-certificates", "build-essential", "clang", "pkg-config", "libssl-dev")
    .run_commands(
        "curl -sSf https://sh.rustup.rs | sh -s -- -y --profile minimal "
        f"--default-toolchain {RUST_TOOLCHAIN} --target wasm32-unknown-unknown",
        f"{CARGO}/cargo install wasm-bindgen-cli --version {WASM_BINDGEN} --locked",
    )
)

app = modal.App("agentix-fiber-build", image=image)


@app.function(cpu=8.0, memory=32768, timeout=3600)
def build(patch: bytes, rev: str = FIBER_REV) -> dict[str, bytes]:
    import os
    import subprocess

    env = {**os.environ, "PATH": f"{CARGO}:{os.environ.get('PATH', '/usr/bin:/bin')}"}

    def sh(cmd: str, cwd: str = "/w/fiber") -> None:
        print(f"$ {cmd}", flush=True)
        subprocess.run(cmd, shell=True, check=True, cwd=cwd, env=env)

    os.makedirs("/w", exist_ok=True)
    sh(f"git clone --filter=blob:none {FIBER_REPO} /w/fiber", cwd="/w")
    sh(f"git checkout --detach {rev}")
    Path("/w/fiber-workerd.patch").write_bytes(patch)
    sh("git apply --check /w/fiber-workerd.patch")
    sh("git apply /w/fiber-workerd.patch")
    # rust-toolchain.toml in the checkout selects 1.95.0; --locked keeps Cargo.lock's wasm-bindgen 0.2.130.
    sh("cargo build -p fiber-wasm --release --locked --target wasm32-unknown-unknown")
    sh(
        "wasm-bindgen --target web --out-name fiber_wasm --out-dir /w/out "
        "target/wasm32-unknown-unknown/release/fiber_wasm.wasm"
    )
    out = Path("/w/out")
    return {str(p.relative_to(out)): p.read_bytes() for p in sorted(out.rglob("*")) if p.is_file()}


@app.local_entrypoint()
def main(rev: str = FIBER_REV) -> None:
    files = build.remote(PATCH.read_bytes(), rev)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    for name, data in files.items():
        if name.endswith(".d.ts"):
            continue  # types only; the release never runs them
        dest = OUT_DIR / name
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(data)
        print(f"{dest.relative_to(REPO_ROOT)}  {len(data) / 1024:.1f} KiB")
