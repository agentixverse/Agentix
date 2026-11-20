//! Tests for 6.7j ("the composer's parts as shells"):
//! - A block's type is answered by its shell (`BlockShell::header().gives()`).
//! - An outgoing order and a door answer are checked against `composer.order.schema.json`
//!   and `composer.door-answer.schema.json` at save, while trade connections expose no
//!   runtime name until 6.7f.
use agentix_composer::block::{block_shells, order};
use agentix_composer::check;
use agentix_composer::connection::connection_shells;
use agentix_composer::tree;
use serde_json::{json, Value};

fn surface() -> Value {
    json!({
        "rooms": {
            "market.x.bar": {
                "body": { "type": "object", "properties": { "close": { "type": "number" } }, "required": ["close"], "additionalProperties": false }
            }
        },
        "tools": {},
        "trading": {
            "venue": {
                "spot": {
                    "order_types": ["market", "limit", "stop_loss"],
                    "brackets": true
                }
            }
        }
    })
}

#[test]
fn a_blocks_type_is_answered_by_its_shell() {
    let doc = json!({
        "agentix": 1,
        "name": "p",
        "directions": "d",
        "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": "market.x.bar", "last": 1, "wake": "each" }
        },
        "tree": {
            "id": "g1",
            "type": "line",
            "title": "top",
            "children": [
                {
                    "id": "b1",
                    "type": "logic",
                    "title": "watch",
                    "pass": "bars.body[0].close > 0.0",
                    "keep": { "peak": "bars.body[0].close", "flag": "true" }
                }
            ]
        }
    });
    let t = tree::read(&doc).unwrap();
    let shells = block_shells(&doc, &t, &surface());
    let shell = &shells["b1"];
    assert_eq!(shell.header().id, "b1");
    assert_eq!(shell.keep().len(), 2);
    let gives = shell.header().gives();
    assert_eq!(gives["properties"]["peak"]["type"], "number", "{gives}");
    assert_eq!(gives["properties"]["flag"]["type"], "boolean", "{gives}");
}

#[test]
fn order_and_door_answer_are_checked_at_save_without_runtime_trade_name() {
    let valid = json!({
        "agentix": 1,
        "name": "p",
        "directions": "d",
        "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": "market.x.bar", "last": 1, "wake": "each" },
            "venue": { "trade": "venue", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] }
        },
        "tree": {
            "id": "g1",
            "type": "line",
            "title": "top",
            "children": [
                {
                    "id": "o1",
                    "type": "order",
                    "title": "buy",
                    "via": "venue",
                    "bound": "once",
                    "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" } },
                    "ask": { "deadline": "1h", "catch": "up" }
                },
                {
                    "id": "o2",
                    "type": "order",
                    "title": "stop",
                    "via": "venue",
                    "bound": "once",
                    "fields": { "side": "sell", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "bars.body[0].close * 0.9" } },
                    "ask": { "deadline": "1h", "catch": "up" }
                }
            ]
        }
    });
    let res: Value = serde_json::from_str(&check(&valid.to_string(), &surface().to_string())).unwrap();
    assert_eq!(res["passed"], true, "{res}");
    // Trade connections expose no runtime name until 6.7f.
    assert!(res["names"].get("venue").is_none(), "no runtime trade name yet: {}", res["names"]);

    // TradeShell carries both compiled schemas on its ports.
    let t = tree::read(&valid).unwrap();
    let conns = connection_shells(&valid, &t, &surface());
    let trade = &conns["venue"];
    assert_eq!(trade.header().ports.takes["$id"], "composer.order.schema.json");
    assert_eq!(trade.header().ports.gives_inside["$id"], "composer.door-answer.schema.json");

    // Door answer validation against composer.door-answer.schema.json.
    assert!(order::validate_door_answer(&json!({
        "body": [{ "ask": "ask_1", "status": "done", "filled": "1.0" }],
        "as_of": 60000,
        "age": 0
    })).is_ok());
    assert!(order::validate_door_answer(&json!({
        "body": [{ "ask": "ask_1", "status": "bogus" }],
        "as_of": 60000,
        "age": 0
    })).is_err());

    // Invalid order fields (zero qty) are refused against composer.order.schema.json at save.
    let mut bad = valid.clone();
    bad["tree"]["children"][0]["fields"]["qty"] = json!(0);
    let bad_res: Value = serde_json::from_str(&check(&bad.to_string(), &surface().to_string())).unwrap();
    assert_eq!(bad_res["passed"], false, "{bad_res}");
}
