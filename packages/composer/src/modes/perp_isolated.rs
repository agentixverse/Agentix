//! `perp::isolated` portfolio mode implementation of `ModeSpec`.
//!
//! Spec: `docs/reference/modes/perp-isolated/overview.mdx`,
//! `docs/reference/modes/contracts/overview.mdx`,
//! `packages/spec/schemas/tool.trade.input.schema.json` (`perp::isolated` variant).
//!
//! Bidirectional: both `long` and `short` open a position. Protective and
//! closing orders carry an explicit side (`short` stops a long, `long` stops a
//! short) — there are no bracket attachments on this mode (brackets are NULL:
//! `attachment_fields` is empty, per the trade input schema, which declares no
//! nested bracket objects; protections are separate resting orders).
use super::ModeSpec;
use serde_json::{json, Value};

pub struct PerpIsolatedMode;

pub static PERP_ISOLATED: PerpIsolatedMode = PerpIsolatedMode;

const PERP_NUMBERS: [&str; 5] = ["qty", "price", "trigger_price", "leverage", "margin"];
const PERP_TYPES: [&str; 6] = [
    "market",
    "limit",
    "stop_loss",
    "stop_loss_limit",
    "take_profit",
    "take_profit_limit",
];
/// Order types that close a position rather than open one.
const CLOSING_TYPES: [&str; 4] = ["stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit"];
const PRICE_TYPES: [&str; 3] = ["limit", "stop_loss_limit", "take_profit_limit"];

fn field_desc(name: &str, kind: &str, required: bool, group: &str, extra: Value) -> Value {
    let mut obj = json!({
        "name": name,
        "kind": kind,
        "required": required,
        "optional": !required,
        "group": group,
    });
    if let (Some(dst), Some(src)) = (obj.as_object_mut(), extra.as_object()) {
        for (k, v) in src {
            dst.insert(k.clone(), v.clone());
        }
    }
    obj
}

fn ok_positive_number(v: &Value) -> bool {
    match v {
        Value::Number(n) => n.as_f64().is_some_and(|n| n.is_finite() && n > 0.0),
        Value::String(s) => s.parse::<f64>().is_ok_and(|n| n.is_finite() && n > 0.0),
        _ => false,
    }
}

/// `qty` at composer level: a positive number, or `"held"`.
fn ok_qty(v: &Value) -> bool {
    v == "held" || ok_positive_number(v)
}

/// `qty` at the door: an `{amount, asset, decimals}` object with a positive whole amount.
fn ok_door_qty(v: &Value) -> bool {
    let Some(o) = v.as_object() else { return false };
    let amount_ok = o
        .get("amount")
        .and_then(Value::as_str)
        .is_some_and(|a| a.chars().all(|c| c.is_ascii_digit()) && a.trim_start_matches('0') != "");
    let asset_ok = o.get("asset").and_then(Value::as_str).is_some_and(|a| !a.is_empty());
    let decimals_ok = o
        .get("decimals")
        .and_then(Value::as_i64)
        .is_some_and(|d| (0..=9007199254740991).contains(&d));
    amount_ok && asset_ok && decimals_ok
}

impl ModeSpec for PerpIsolatedMode {
    fn id(&self) -> &'static str {
        "perp::isolated"
    }

    fn numeric_fields(&self) -> &'static [&'static str] {
        &PERP_NUMBERS
    }

    fn attachment_fields(&self) -> &'static [&'static str] {
        // No bracket attachments: the trade schema declares none for this mode.
        &[]
    }

    fn is_entry(&self, fields: &Value) -> bool {
        let side_ok = matches!(fields.get("side").and_then(Value::as_str), Some("long" | "short"));
        let reduce_only = fields.get("reduce_only") == Some(&Value::Bool(true));
        let order_type = fields.get("type").and_then(Value::as_str);
        side_ok && !reduce_only && !matches!(order_type, Some("close") | Some("stop_loss") | Some("stop_loss_limit") | Some("take_profit") | Some("take_profit_limit"))
    }

    fn is_close(&self, fields: &Value) -> bool {
        let order_type = fields.get("type").and_then(Value::as_str);
        order_type == Some("close")
            || fields.get("reduce_only") == Some(&Value::Bool(true))
            || matches!(
                order_type,
                Some("stop_loss") | Some("stop_loss_limit") | Some("take_profit") | Some("take_profit_limit")
            )
    }

    fn is_venue_stop(&self, fields: &Value) -> bool {
        matches!(fields.get("type").and_then(Value::as_str), Some("stop_loss" | "stop_loss_limit"))
            && fields.get("trigger_price").is_some()
    }

    fn stop_trigger_field<'a>(&self, fields: &'a Value) -> Option<&'a Value> {
        if self.is_venue_stop(fields) {
            fields.get("trigger_price")
        } else {
            None
        }
    }

    fn rests(&self, order_type: &str) -> bool {
        !matches!(order_type, "market" | "close")
    }

    fn supports_venue_stop(&self, capabilities: &Value) -> bool {
        if capabilities.get("brackets") == Some(&Value::Bool(true)) {
            return true;
        }
        capabilities
            .get("order_types")
            .and_then(Value::as_array)
            .is_some_and(|arr| {
                arr.iter()
                    .filter_map(Value::as_str)
                    .any(|t| matches!(t, "stop_loss" | "stop_loss_limit"))
            })
    }

    fn allows_update_field(&self, order_type: &str, field_name: &str) -> bool {
        match order_type {
            "stop_loss" | "take_profit" => matches!(field_name, "trigger_price" | "qty"),
            "limit" => matches!(field_name, "price" | "qty"),
            "stop_loss_limit" | "take_profit_limit" => matches!(field_name, "trigger_price" | "price" | "qty"),
            _ => false,
        }
    }

    fn validate_composer_order(&self, fields: &Value) -> Result<(), String> {
        self.validate_order(fields, false)
    }

    fn validate_door_order(&self, v: &Value) -> Result<(), String> {
        let order = v.get("perp::isolated").unwrap_or(v);
        // Universal `type: "close"` reaches the door as a `reduce_only` market order.
        let mapped = if order.get("type").and_then(Value::as_str) == Some("close") {
            let mut o = order.clone();
            if let Some(map) = o.as_object_mut() {
                map.insert("type".into(), json!("market"));
                map.insert("reduce_only".into(), json!(true));
            }
            o
        } else {
            order.clone()
        };
        self.validate_order(&mapped, true)
    }

    fn order_schema(&self, capabilities: &Value, order_type: Option<&str>) -> Value {
        let declared: Vec<String> = capabilities
            .get("order_types")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .filter(|t| PERP_TYPES.contains(t))
                    .map(str::to_string)
                    .collect()
            })
            .filter(|v: &Vec<String>| !v.is_empty())
            .unwrap_or_else(|| PERP_TYPES.iter().map(|s| (*s).to_string()).collect());

        let mut order_types = declared;
        if !order_types.iter().any(|t| t == "close") {
            order_types.push("close".into());
        }
        let brackets = capabilities.get("brackets") == Some(&Value::Bool(true));
        let supports_venue_stop = self.supports_venue_stop(capabilities);
        let selected = order_type.unwrap_or_else(|| order_types.first().map(String::as_str).unwrap_or("market"));

        let subtypes: Vec<Value> = order_types
            .iter()
            .map(|t| {
                let is_vp = matches!(t.as_str(), "stop_loss" | "stop_loss_limit" | "take_profit" | "take_profit_limit");
                let mut item = json!({
                    "type": t,
                    "category": if is_vp { "venue_protection" } else { "execution" },
                    "rests": self.rests(t),
                });
                if is_vp {
                    item["protection"] = json!("venue");
                } else if t == "close" {
                    item["protection"] = json!("harness");
                }
                item
            })
            .collect();

        let mut fields: Vec<Value> = vec![];
        match selected {
            "close" => {
                fields.push(field_desc("side", "enum", false, "core", json!({ "values": ["long", "short"] })));
                fields.push(field_desc(
                    "qty",
                    "qty",
                    true,
                    "core",
                    json!({ "allows_held": true, "description": "\"held\" or positive number / CEL" }),
                ));
            }
            "market" | "limit" => {
                fields.push(field_desc("assets", "assets", true, "core", json!({ "description": "[tracks, settles]" })));
                fields.push(field_desc("side", "enum", true, "core", json!({ "values": ["long", "short"] })));
                fields.push(field_desc("qty", "qty", true, "core", json!({ "allows_held": false })));
                if selected == "limit" {
                    fields.push(field_desc("price", "number", true, "core", json!({})));
                    fields.push(field_desc("post_only", "boolean", false, "execution", json!({})));
                    fields.push(field_desc("time_in_force", "enum", false, "execution", json!({ "values": ["gtc", "ioc", "fok"] })));
                }
                fields.push(field_desc("leverage", "number", false, "margin", json!({ "exclusive_minimum": 0 })));
                fields.push(field_desc("margin", "object", false, "margin", json!({})));
                fields.push(field_desc("reduce_only", "boolean", false, "margin", json!({})));
                fields.push(field_desc("subaccount", "integer", false, "margin", json!({ "minimum": 1, "maximum": 100 })));
            }
            "stop_loss" | "take_profit" => {
                fields.push(field_desc("assets", "assets", true, "core", json!({ "description": "[tracks, settles]" })));
                fields.push(field_desc("side", "enum", true, "core", json!({ "values": ["long", "short"] })));
                fields.push(field_desc("qty", "qty", true, "core", json!({ "allows_held": false })));
                fields.push(field_desc("trigger_price", "number", true, "core", json!({})));
                fields.push(field_desc("reduce_only", "boolean", false, "margin", json!({})));
                fields.push(field_desc("subaccount", "integer", false, "margin", json!({ "minimum": 1, "maximum": 100 })));
            }
            "stop_loss_limit" | "take_profit_limit" => {
                fields.push(field_desc("assets", "assets", true, "core", json!({ "description": "[tracks, settles]" })));
                fields.push(field_desc("side", "enum", true, "core", json!({ "values": ["long", "short"] })));
                fields.push(field_desc("qty", "qty", true, "core", json!({ "allows_held": false })));
                fields.push(field_desc("trigger_price", "number", true, "core", json!({})));
                fields.push(field_desc("price", "number", true, "core", json!({})));
                fields.push(field_desc("reduce_only", "boolean", false, "margin", json!({})));
                fields.push(field_desc("subaccount", "integer", false, "margin", json!({ "minimum": 1, "maximum": 100 })));
            }
            _ => {}
        }

        json!({
            "mode": self.id(),
            "built": true,
            "known": true,
            "order_type": selected,
            "rests": self.rests(selected),
            "order_types": order_types,
            "sides": ["long", "short"],
            "subtypes": subtypes,
            "brackets": brackets,
            "venue_supports_stops": supports_venue_stop,
            "supports_venue_stop": supports_venue_stop,
            "fields": fields,
        })
    }
}

impl PerpIsolatedMode {
    /// Shared validation for both surfaces; `door` selects door shapes (qty
    /// object, prices as strings) over composer shapes (numbers / "held").
    fn validate_order(&self, fields: &Value, door: bool) -> Result<(), String> {
        let Some(o) = fields.as_object() else {
            return Err("order fields must be an object".into());
        };
        let order_type = o.get("type").and_then(Value::as_str).unwrap_or("");
        if !PERP_TYPES.contains(&order_type) && order_type != "close" {
            return Err(format!("unknown order type `{order_type}`"));
        }
        // assets: [tracks, settles]
        let assets_ok = o
            .get("assets")
            .and_then(Value::as_array)
            .is_some_and(|a| a.len() == 2 && a.iter().all(|x| x.as_str().is_some_and(|s| !s.is_empty())));
        if !assets_ok {
            return Err("assets must be a 2-element array of non-empty strings".into());
        }
        // side: long | short (a universal close may omit it)
        match o.get("side").and_then(Value::as_str) {
            Some("long" | "short") => {}
            None if order_type == "close" => {}
            _ => return Err("side must be \"long\" or \"short\"".into()),
        }
        // qty
        let Some(qty) = o.get("qty") else {
            return Err("qty is required".into());
        };
        if door {
            if !ok_door_qty(qty) {
                return Err("qty must be an {amount, asset, decimals} object with a positive whole amount".into());
            }
        } else if !ok_qty(qty) {
            return Err("qty must be a positive number or \"held\"".into());
        }
        // optional leverage > 0
        if let Some(lev) = o.get("leverage") {
            if !ok_positive_number(lev) {
                return Err("leverage must be above 0".into());
            }
        }
        // optional margin: {amount, asset, decimals}
        if let Some(margin) = o.get("margin") {
            if !ok_door_qty(margin) {
                return Err("margin must be an {amount, asset, decimals} object with a whole amount".into());
            }
        }
        // optional reduce_only
        if let Some(ro) = o.get("reduce_only") {
            if !ro.is_boolean() {
                return Err("reduce_only must be a boolean".into());
            }
        }
        // optional subaccount 1..=100
        if let Some(sub) = o.get("subaccount") {
            if !sub.as_i64().is_some_and(|n| (1..=100).contains(&n)) {
                return Err("subaccount must be an integer in 1..=100".into());
            }
        }
        // price required on price-carrying types
        if PRICE_TYPES.contains(&order_type) {
            let Some(price) = o.get("price") else {
                return Err(format!("{order_type} orders need price")).into();
            };
            if door {
                if !price.as_str().is_some_and(|s| s.parse::<f64>().is_ok_and(|n| n.is_finite() && n > 0.0)) {
                    return Err("price must be a positive number string".into());
                }
            } else if !ok_positive_number(price) {
                return Err("price must be above 0".into());
            }
        }
        // trigger_price required on stop / take-profit orders
        if CLOSING_TYPES.contains(&order_type) {
            let Some(trigger) = o.get("trigger_price") else {
                return Err(format!("{order_type} orders need trigger_price")).into();
            };
            if door {
                if !trigger.as_str().is_some_and(|s| s.parse::<f64>().is_ok_and(|n| n.is_finite() && n > 0.0)) {
                    return Err("trigger_price must be a positive number string".into());
                }
            } else if !ok_positive_number(trigger) {
                return Err("trigger_price must be above 0".into());
            }
        }
        Ok(())
    }
}
