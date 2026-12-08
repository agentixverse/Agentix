//! Modular portfolio-mode registry for the composer (10.1c: one file per mode, one registry table).
//!
//! No other module branches on `"spot"` or hardcodes spot schemas/fields. Each built mode implements
//! `ModeSpec` in its own file (`spot.rs`, and future `perp_isolated.rs`, `cfd.rs`, etc.). Unbuilt
//! modes declared in `KNOWN_MODES` are recognized by name and cleanly reported as `built: false`
//! (mode-spec.mdx rule 2).
pub mod perp_isolated;
pub mod spot;

use serde_json::{json, Value};

/// Contract every built portfolio mode implements for composer validation, runtime dispatch,
/// and progressive UI schema generation (`order_schema`).
pub trait ModeSpec: Sync {
    /// Canonical mode identifier, e.g. `"spot"`, `"perp::isolated"`, `"cfd"`.
    fn id(&self) -> &'static str;

    /// Field names whose formulas must evaluate to positive numbers.
    fn numeric_fields(&self) -> &'static [&'static str];

    /// Optional attached bracket field names (require `capabilities.brackets == true`).
    fn attachment_fields(&self) -> &'static [&'static str];

    /// Whether these order fields open/increase a position.
    fn is_entry(&self, fields: &Value) -> bool;

    /// Whether these order fields close/reduce a position (always `true` for universal `type: "close"`).
    fn is_close(&self, fields: &Value) -> bool;

    /// Whether these order fields qualify as a venue-resting stop protecting an entry.
    fn is_venue_stop(&self, fields: &Value) -> bool;

    /// The trigger price field of a qualifying venue stop, if any.
    fn stop_trigger_field<'a>(&self, fields: &'a Value) -> Option<&'a Value>;

    /// Whether an order of `order_type` rests on the venue (false for `market` and `close`).
    fn rests(&self, order_type: &str) -> bool;

    /// Whether a venue's capability object for this mode declares any venue-native stop support
    /// (`stop_loss`, `oco`, or `brackets: true`).
    fn supports_venue_stop(&self, capabilities: &Value) -> bool;

    /// Whether `field_name` is a valid updatable field for `order_type` (for declarative `update.fields`).
    fn allows_update_field(&self, order_type: &str, field_name: &str) -> bool;

    /// Validate strategy-side resolved order fields against this mode's composer order schema.
    fn validate_composer_order(&self, fields: &Value) -> Result<(), String>;

    /// Validate door-shaped resolved order fields against this mode's canonical door order schema.
    fn validate_door_order(&self, fields: &Value) -> Result<(), String>;

    /// Build the progressive sparse-JSON order schema descriptor for `(capabilities, order_type?)`.
    /// Returned JSON is consumed by both Rust checks and the Strategy Builder UI via WASM.
    fn order_schema(&self, capabilities: &Value, order_type: Option<&str>) -> Value;
}

/// Built modes registry (one entry per built mode).
static BUILT: &[&'static dyn ModeSpec] = &[&spot::SPOT, &perp_isolated::PERP_ISOLATED];

/// Every mode name defined in `docs/reference/modes/` (built and settled-unbuilt).
pub const KNOWN_MODES: &[&str] = &[
    "spot",
    "spot::isolated",
    "spot::cross",
    "perp::isolated",
    "perp::cross",
    "future",
    "option",
    "option::written",
    "cfd",
    "pool",
    "pool::liquidity",
    "lend::supply",
    "lend::borrow",
    "stake",
    "stock",
    "outcome",
];

/// Look up a built `ModeSpec` by canonical mode name.
pub fn get(mode: &str) -> Option<&'static dyn ModeSpec> {
    BUILT.iter().copied().find(|m| m.id() == mode)
}

/// Look up the `ModeSpec` for a trade connection, defaulting to `"spot"` only when a legacy fixture
/// omits `mode` (strategy schema requires `mode` on trade connections).
pub fn for_connection(conn: &Value) -> Option<&'static dyn ModeSpec> {
    let mode = conn.get("mode").and_then(Value::as_str).unwrap_or("spot");
    get(mode)
}

/// Progressive order schema descriptor for `(surface, trade, mode, order_type?)`,
/// exposed via Rust and WASM (`composer_order_schema`) as the single source of truth for the UI.
pub fn order_schema(surface: &Value, trade: &str, mode: &str, order_type: Option<&str>) -> Value {
    let capabilities = surface
        .pointer(&format!("/trading/{trade}/{mode}"))
        .cloned()
        .unwrap_or_else(|| json!({}));

    let Some(spec) = get(mode) else {
        let known = KNOWN_MODES.contains(&mode);
        return json!({
            "trade": trade,
            "mode": mode,
            "built": false,
            "known": known,
            "error": if known {
                format!("mode {mode} is settled in the spec but not yet built")
            } else {
                format!("unknown portfolio mode {mode}")
            },
            "order_types": [],
            "brackets": false,
            "supports_venue_stop": false,
            "fields": []
        });
    };

    let mut out = spec.order_schema(&capabilities, order_type);
    if let Some(obj) = out.as_object_mut() {
        obj.insert("trade".into(), json!(trade));
    }
    out
}
