//! Tracks `strategy.schema.json` changes so `file.rs` recompiles whenever the schema changes.
use std::{env, path::Path};

fn main() {
    let dir = Path::new(&env::var("CARGO_MANIFEST_DIR").unwrap()).join("../spec/schemas");
    for id in [
        "strategy",
        "composer.check",
        "composer.answer",
        "composer.gather-plan",
        "composer.order-handle",
    ] {
        let path = dir.join(format!("{id}.schema.json"));
        println!("cargo:rerun-if-changed={}", path.display());
    }
}
