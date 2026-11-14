# cel-core, vendored

A copy of `crates/cel-core` from https://github.com/ponix-dev/cel-core at revision `c0ae6f905cc064bd58116be9115fb50c57282d48` (PR 75), with its LICENSE files.

One change: `chrono` and `chrono-tz` are taken with `default-features = false` (`chrono` with `std` and `clock`, `chrono-tz` with `std`). Their defaults turn on chrono's `wasmbind`, which brings `wasm-bindgen` and `js-sys` into `wasm32-unknown-unknown`, and the composer's module must import nothing to run in workerd. The workspace fields of the original `Cargo.toml` are written out, since this copy has no workspace; nothing else changed.

It is deleted once a released cel-core has PR 75 and this change (build plan, the composer's ledger row). The patch to send upstream is in `context/reports/6.3c.md`.
