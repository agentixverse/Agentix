//! `perp::isolated` composer tests: ModeSpec semantics (bidirectional
//! entry/close, venue stops on either side), order schema, composer/door
//! validation, and the Protection Posture Analyzer for long and short.
use agentix_composer::check;
use agentix_composer::modes::{self, ModeSpec};
use serde_json::{json, Value};

fn spec() -> &'static dyn ModeSpec {
    modes::get("perp::isolated").expect("perp::isolated is built")
}

fn entry(side: &str, order_type: &str) -> Value {
    json!({ "assets": ["paper:SOL", "paper:USDC"], "side": side, "type": order_type, "qty": 1.0 })
}

#[test]
fn long_and_short_both_open() {
    assert!(spec().is_entry(&entry("long", "market")));
    assert!(spec().is_entry(&entry("short", "market")));
    assert!(spec().is_entry(&entry("long", "limit")));
    assert!(spec().is_entry(&entry("short", "limit")));
}

#[test]
fn reduce_only_and_close_types_are_not_entries() {
    let mut f = entry("long", "market");
    f["reduce_only"] = json!(true);
    assert!(!spec().is_entry(&f));
    for t in ["close", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit"] {
        let mut f = entry("short", t);
        f["trigger_price"] = json!(1.0);
        assert!(!spec().is_entry(&f), "{t} must not open");
    }
    assert!(!spec().is_entry(&entry("buy", "market")));
}

#[test]
fn close_variants() {
    assert!(spec().is_close(&entry("short", "close")));
    let mut f = entry("long", "market");
    f["reduce_only"] = json!(true);
    assert!(spec().is_close(&f));
    for t in ["stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit"] {
        assert!(spec().is_close(&entry("long", t)), "{t} closes");
    }
    assert!(!spec().is_close(&entry("long", "market")));
    assert!(!spec().is_close(&entry("short", "limit")));
}

#[test]
fn venue_stop_on_either_side() {
    // A long's stop is a short stop_loss; a short's stop is a long stop_loss.
    let long_stop = json!({ "side": "short", "type": "stop_loss", "trigger_price": 100.0, "qty": 1.0 });
    let short_stop = json!({ "side": "long", "type": "stop_loss_limit", "trigger_price": 200.0, "price": 199.0, "qty": 1.0 });
    assert!(spec().is_venue_stop(&long_stop));
    assert!(spec().is_venue_stop(&short_stop));
    assert_eq!(spec().stop_trigger_field(&long_stop), Some(&json!(100.0)));
    // No trigger price yet: not a stop.
    let bare = json!({ "side": "short", "type": "stop_loss", "qty": 1.0 });
    assert!(!spec().is_venue_stop(&bare));
    // A take-profit is not a venue stop.
    let tp = json!({ "side": "short", "type": "take_profit", "trigger_price": 150.0, "qty": 1.0 });
    assert!(!spec().is_venue_stop(&tp));
}

#[test]
fn rests_and_updates() {
    assert!(!spec().rests("market"));
    assert!(!spec().rests("close"));
    for t in ["limit", "stop_loss", "stop_loss_limit", "take_profit", "take_profit_limit"] {
        assert!(spec().rests(t), "{t} rests");
    }
    assert!(spec().allows_update_field("limit", "price"));
    assert!(spec().allows_update_field("stop_loss", "trigger_price"));
    assert!(spec().allows_update_field("stop_loss_limit", "qty"));
    assert!(!spec().allows_update_field("market", "price"));
    assert!(!spec().allows_update_field("limit", "side"));
}

#[test]
fn supports_venue_stop_from_capabilities() {
    assert!(spec().supports_venue_stop(&json!({ "order_types": ["market", "stop_loss"] })));
    assert!(spec().supports_venue_stop(&json!({ "order_types": ["market"], "brackets": true })));
    assert!(!spec().supports_venue_stop(&json!({ "order_types": ["market", "limit"] })));
    assert!(!spec().supports_venue_stop(&json!({})));
}

#[test]
fn order_schema_for_perp() {
    let schema = modes::order_schema(
        &json!({ "trading": { "binance": { "perp::isolated": { "order_types": ["market", "limit", "stop_loss"] } } } }),
        "binance",
        "perp::isolated",
        Some("market"),
    );
    assert_eq!(schema["built"], json!(true));
    assert_eq!(schema["mode"], json!("perp::isolated"));
    assert_eq!(schema["sides"], json!(["long", "short"]));
    assert!(schema["order_types"].as_array().unwrap().iter().any(|t| t == "close"));
    let fields: Vec<&str> = schema["fields"].as_array().unwrap().iter().filter_map(|f| f["name"].as_str()).collect();
    for want in ["assets", "side", "qty", "leverage", "margin", "reduce_only", "subaccount"] {
        assert!(fields.contains(&want), "missing field {want}: {fields:?}");
    }
    let limit_schema = modes::order_schema(&json!({}), "binance", "perp::isolated", Some("limit"));
    let fields: Vec<&str> = limit_schema["fields"].as_array().unwrap().iter().filter_map(|f| f["name"].as_str()).collect();
    assert!(fields.contains(&"price"));
    assert!(fields.contains(&"post_only"));
    let stop_schema = modes::order_schema(&json!({}), "binance", "perp::isolated", Some("stop_loss"));
    let fields: Vec<&str> = stop_schema["fields"].as_array().unwrap().iter().filter_map(|f| f["name"].as_str()).collect();
    assert!(fields.contains(&"trigger_price"));
    assert_eq!(stop_schema["rests"], json!(true));
}

#[test]
fn validate_composer_order_rules() {
    assert!(spec().validate_composer_order(&entry("long", "market")).is_ok());
    assert!(spec().validate_composer_order(&entry("short", "limit")).is_err());
    let mut f = entry("short", "limit");
    f["price"] = json!(100.0);
    f["leverage"] = json!(10.0);
    f["subaccount"] = json!(3);
    assert!(spec().validate_composer_order(&f).is_ok());
    let mut f = entry("long", "market");
    f["leverage"] = json!(0.0);
    assert!(spec().validate_composer_order(&f).is_err());
    let mut f = entry("long", "market");
    f["subaccount"] = json!(0);
    assert!(spec().validate_composer_order(&f).is_err());
    let mut f = entry("long", "market");
    f["assets"] = json!(["paper:SOL"]);
    assert!(spec().validate_composer_order(&f).is_err());
    assert!(spec().validate_composer_order(&entry("long", "stop_loss")).is_err());
    let mut f = entry("long", "take_profit");
    f["trigger_price"] = json!(120.0);
    assert!(spec().validate_composer_order(&f).is_ok());
    assert!(spec().validate_composer_order(&entry("buy", "market")).is_err());
}

#[test]
fn validate_door_order_rules() {
    let door = json!({
        "perp::isolated": {
            "assets": ["paper:SOL", "paper:USDC"],
            "side": "long",
            "type": "market",
            "qty": { "amount": "1000000", "asset": "paper:SOL", "decimals": 6 },
            "leverage": 5.0,
            "margin": { "amount": "1000000", "asset": "paper:USDC", "decimals": 6 }
        }
    });
    assert!(spec().validate_door_order(&door).is_ok());
    let bad_qty = json!({
        "perp::isolated": {
            "assets": ["paper:SOL", "paper:USDC"],
            "side": "short",
            "type": "limit",
            "qty": { "amount": "0", "asset": "paper:SOL", "decimals": 6 },
            "price": "100.5"
        }
    });
    assert!(spec().validate_door_order(&bad_qty).is_err());
}

#[test]
fn protection_for_long_and_short() {
    let surf = json!({
        "tools": {},
        "trading": { "paper-net": { "perp::isolated": { "order_types": ["market", "limit", "stop_loss", "stop_loss_limit"] } } }
    })
    .to_string();
    for (side, stop_side) in [("long", "short"), ("short", "long")] {
        let strat = json!({
            "agentix": 2,
            "name": "perp-test",
            "uses": { "main": { "orb": "paper-net" } },
            "inputs": {
                "pair": { "schema": { "type": "assets", "mode": "perp::isolated" }, "by": "fixed", "default": ["paper:SOL", "paper:USDC"] }
            },
            "rooms": {
                "bars": { "from": "main", "room": "market.{assets}.bar.5m", "assets": ["pair"], "last": 20 }
            },
            "tree": {
                "id": "root",
                "kind": "line",
                "children": [
                    { "id": "entry", "kind": "call", "tool": "main.trade", "input": { "perp::isolated": { "assets": { "cel": "pair" }, "side": side, "type": "market", "qty": 1.0 } }, "as": "pos" },
                    { "id": "stop", "kind": "call", "tool": "main.trade", "input": { "perp::isolated": { "assets": { "cel": "pair" }, "side": stop_side, "type": "stop_loss", "qty": 1.0, "trigger_price": 100.0 } } },
                    { "id": "exit_wait", "kind": "wait", "if": "bars.body[0].close <= pos.price * 0.95" },
                    { "id": "close_pos", "kind": "call", "tool": "main.trade", "input": { "perp::isolated": { "assets": { "cel": "pair" }, "side": stop_side, "type": "market", "qty": 1.0, "reduce_only": true } } }
                ]
            }
        });
        let out: Value = serde_json::from_str(&check(&strat.to_string(), &surf)).unwrap();
        assert_eq!(out["passed"], json!(true), "{side} failed check: {out}");
        let prot = out["protection"].as_array().expect("protection array");
        assert_eq!(prot.len(), 1, "{side} should have 1 entry: {prot:?}");
        assert_eq!(prot[0]["entry_block"], json!("entry"));
        assert_eq!(prot[0]["posture"], json!("venue_and_harness"), "{side}: {prot:?}");
        assert_eq!(prot[0]["venue_stop_block"], json!("stop"));
        assert_eq!(prot[0]["survives_offline"], json!(true));
    }
}

#[test]
fn numeric_and_attachment_fields() {
    assert_eq!(spec().numeric_fields(), ["qty", "price", "trigger_price", "leverage", "margin"]);
    assert!(spec().attachment_fields().is_empty());
    assert_eq!(spec().id(), "perp::isolated");
}
