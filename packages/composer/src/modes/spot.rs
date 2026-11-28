//! `spot` portfolio mode implementation of `ModeSpec`.
//!
//! Spec: `docs/reference/modes/spot/overview.mdx`, `packages/spec/schemas/spot.order.schema.json`,
//! `packages/spec/schemas/composer.order.schema.json`.
use super::ModeSpec;
use serde_json::{json, Value};
use std::sync::OnceLock;

pub struct SpotMode;

pub static SPOT: SpotMode = SpotMode;

const SPOT_NUMBERS: [&str; 4] = ["qty", "quote_qty", "price", "trigger_price"];
const SPOT_ATTACHMENTS: [&str; 2] = ["stop_loss", "take_profit"];
const ALL_SPOT_TYPES: [&str; 7] = [
    "market",
    "limit",
    "stop_loss",
    "stop_loss_limit",
    "take_profit",
    "take_profit_limit",
    "oco",
];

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

impl ModeSpec for SpotMode {
    fn id(&self) -> &'static str {
        "spot"
    }

    fn numeric_fields(&self) -> &'static [&'static str] {
        &SPOT_NUMBERS
    }

    fn attachment_fields(&self) -> &'static [&'static str] {
        &SPOT_ATTACHMENTS
    }

    fn is_entry(&self, fields: &Value) -> bool {
        let order_type = fields.get("type").and_then(Value::as_str);
        order_type != Some("close") && fields.get("side").and_then(Value::as_str) == Some("buy")
    }

    fn is_close(&self, fields: &Value) -> bool {
        let order_type = fields.get("type").and_then(Value::as_str);
        order_type == Some("close")
            || (fields.get("side").and_then(Value::as_str) == Some("sell") && order_type == Some("market"))
    }

    fn is_venue_stop(&self, fields: &Value) -> bool {
        match fields.get("type").and_then(Value::as_str) {
            Some("stop_loss") => true,
            Some("oco") => {
                fields.get("side").and_then(Value::as_str) == Some("sell")
                    && fields.get("stop_loss").is_some_and(Value::is_object)
                    && fields.pointer("/stop_loss/price").is_none()
            }
            _ => false,
        }
    }

    fn stop_trigger_field<'a>(&self, fields: &'a Value) -> Option<&'a Value> {
        match fields.get("type").and_then(Value::as_str) {
            Some("stop_loss") => fields.get("trigger_price"),
            Some("oco") => fields.pointer("/stop_loss/trigger_price"),
            _ => None,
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
                    .any(|t| matches!(t, "stop_loss" | "oco"))
            })
    }

    fn allows_update_field(&self, order_type: &str, field_name: &str) -> bool {
        match order_type {
            "stop_loss" | "take_profit" => matches!(field_name, "trigger_price" | "qty"),
            "limit" => matches!(field_name, "price" | "qty" | "time_in_force" | "post_only"),
            "stop_loss_limit" | "take_profit_limit" => {
                matches!(field_name, "trigger_price" | "price" | "qty" | "time_in_force")
            }
            "oco" => matches!(field_name, "qty" | "stop_loss" | "take_profit"),
            _ => false,
        }
    }

    fn validate_composer_order(&self, fields: &Value) -> Result<(), String> {
        static VALIDATOR: OnceLock<(boon::Schemas, boon::SchemaIndex)> = OnceLock::new();
        let (schemas, index) = VALIDATOR.get_or_init(|| {
            let schema: Value =
                serde_json::from_str(include_str!("../../../spec/schemas/composer.order.schema.json"))
                    .expect("composer order schema is JSON");
            let (mut schemas, mut compiler) = (boon::Schemas::new(), boon::Compiler::new());
            let url = "https://agentix.invalid/schemas/composer.order.schema.json";
            compiler.add_resource(url, schema).expect("one composer order schema");
            let index = compiler.compile(url, &mut schemas).expect("composer order schema compiles");
            (schemas, index)
        });
        schemas
            .validate(fields, *index)
            .map_err(|e| format!("order fields do not match the composer order schema: {e}"))
    }

    fn validate_door_order(&self, v: &Value) -> Result<(), String> {
        static VALIDATOR: OnceLock<(boon::Schemas, boon::SchemaIndex)> = OnceLock::new();
        let (schemas, index) = VALIDATOR.get_or_init(|| {
            let schema: Value =
                serde_json::from_str(include_str!("../../../spec/schemas/spot.order.schema.json"))
                    .expect("spot order schema is JSON");
            let (mut schemas, mut compiler) = (boon::Schemas::new(), boon::Compiler::new());
            let url = "https://agentix.invalid/schemas/spot.order.schema.json";
            compiler.add_resource(url, schema).expect("one spot schema");
            let index = compiler.compile(url, &mut schemas).expect("spot schema compiles");
            (schemas, index)
        });
        fn normalized(v: &mut Value) -> Result<(), String> {
            if let Some(o) = v.as_object_mut() {
                for (key, value) in o.iter_mut() {
                    if value.is_number()
                        && matches!(key.as_str(), "qty" | "quote_qty" | "price" | "trigger_price")
                        && !value.as_f64().is_some_and(|n| n.is_finite() && n > 0.0)
                    {
                        return Err(format!("{key} must be above 0, got {value}"));
                    }
                    if (value.is_number() && matches!(key.as_str(), "qty" | "quote_qty"))
                        || (key == "qty" && value == "held")
                    {
                        *value = json!({"amount": "1", "asset": "validation", "decimals": 0});
                    } else if value.is_number() && matches!(key.as_str(), "price" | "trigger_price") {
                        *value = json!("1");
                    } else {
                        normalized(value)?;
                    }
                }
            }
            Ok(())
        }
        if v.get("qty") == Some(&json!("held")) && self.is_entry(v) {
            return Err("a buy can't be sized \"held\": it sells what is held, and a buy holds nothing yet".into());
        }
        // Universal `type: "close"` maps to a spot market sell at the door.
        let mut order = if v.get("type").and_then(Value::as_str) == Some("close") {
            let Some(qty) = v.get("qty") else {
                return Err("a close order needs qty (\"held\" or a positive number)".into());
            };
            json!({ "side": "sell", "type": "market", "qty": qty })
        } else {
            v.clone()
        };
        normalized(&mut order)?;
        if let Some(o) = order.as_object_mut() {
            o.insert("assets".into(), json!(["validation:base", "validation:quote"]));
        }
        schemas
            .validate(&json!({"spot": order}), *index)
            .map_err(|e| format!("resolved order {v} does not match the spot schema: {e}"))
    }

    fn order_schema(&self, capabilities: &Value, order_type: Option<&str>) -> Value {
        let declared: Vec<String> = capabilities
            .get("order_types")
            .and_then(Value::as_array)
            .map(|a| {
                a.iter()
                    .filter_map(Value::as_str)
                    .filter(|t| ALL_SPOT_TYPES.contains(t))
                    .map(str::to_string)
                    .collect()
            })
            .filter(|v: &Vec<String>| !v.is_empty())
            .unwrap_or_else(|| ALL_SPOT_TYPES.iter().map(|s| (*s).to_string()).collect());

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
                let is_vp = matches!(t.as_str(), "stop_loss" | "stop_loss_limit" | "take_profit" | "take_profit_limit" | "oco");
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
                fields.push(field_desc(
                    "qty",
                    "qty",
                    true,
                    "core",
                    json!({ "allows_held": true, "description": "\"held\" or positive number / CEL" }),
                ));
            }
            "market" => {
                fields.push(field_desc("side", "enum", true, "core", json!({ "values": ["buy", "sell"] })));
                fields.push(field_desc("qty", "qty", false, "size", json!({ "allows_held": true, "exclusive_with": "quote_qty" })));
                fields.push(field_desc("quote_qty", "number", false, "size", json!({ "exclusive_with": "qty" })));
                if brackets {
                    fields.push(field_desc("stop_loss", "bracket", false, "venue_protection", json!({ "protection": "venue", "fields": ["trigger_price", "price"] })));
                    fields.push(field_desc("take_profit", "bracket", false, "venue_protection", json!({ "protection": "venue", "fields": ["trigger_price", "price"] })));
                }
            }
            "limit" => {
                fields.push(field_desc("side", "enum", true, "core", json!({ "values": ["buy", "sell"] })));
                fields.push(field_desc("qty", "qty", true, "core", json!({ "allows_held": true })));
                fields.push(field_desc("price", "number", true, "core", json!({})));
                fields.push(field_desc("time_in_force", "enum", false, "execution", json!({ "values": ["gtc", "ioc", "fok"] })));
                fields.push(field_desc("post_only", "boolean", false, "execution", json!({})));
                if brackets {
                    fields.push(field_desc("stop_loss", "bracket", false, "venue_protection", json!({ "protection": "venue", "fields": ["trigger_price", "price"] })));
                    fields.push(field_desc("take_profit", "bracket", false, "venue_protection", json!({ "protection": "venue", "fields": ["trigger_price", "price"] })));
                }
            }
            "stop_loss" | "take_profit" => {
                fields.push(field_desc("side", "enum", true, "core", json!({ "values": ["buy", "sell"] })));
                fields.push(field_desc("qty", "qty", true, "core", json!({ "allows_held": true })));
                fields.push(field_desc("trigger_price", "number", true, "core", json!({})));
            }
            "stop_loss_limit" | "take_profit_limit" => {
                fields.push(field_desc("side", "enum", true, "core", json!({ "values": ["buy", "sell"] })));
                fields.push(field_desc("qty", "qty", true, "core", json!({ "allows_held": true })));
                fields.push(field_desc("trigger_price", "number", true, "core", json!({})));
                fields.push(field_desc("price", "number", true, "core", json!({})));
                fields.push(field_desc("time_in_force", "enum", false, "execution", json!({ "values": ["gtc", "ioc", "fok"] })));
            }
            "oco" => {
                fields.push(field_desc("side", "enum", true, "core", json!({ "values": ["sell"] })));
                fields.push(field_desc("qty", "qty", true, "core", json!({ "allows_held": true })));
                fields.push(field_desc("stop_loss", "bracket", true, "venue_protection", json!({ "protection": "venue", "fields": ["trigger_price", "price"] })));
                fields.push(field_desc("take_profit", "bracket", true, "venue_protection", json!({ "protection": "venue", "fields": ["trigger_price", "price"] })));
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
            "subtypes": subtypes,
            "brackets": brackets,
            "venue_supports_stops": supports_venue_stop,
            "supports_venue_stop": supports_venue_stop,
            "fields": fields,
        })
    }
}
