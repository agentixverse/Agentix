//! Red-first tests for 6.7f ("the data plane, and connection modifiers").
use agentix_composer::{check, load, next, take};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;

fn spec() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../spec")
}

fn surface() -> Value {
    json!({
        "rooms": {
            "market.x.bar": {
                "body": { "type": "object", "properties": { "close": { "type": "number" } }, "required": ["close"], "additionalProperties": false }
            }
        },
        "tools": {},
        "trading": {
            "binance": {
                "spot": {
                    "order_types": ["market", "limit", "stop_loss"],
                    "brackets": true
                }
            }
        }
    })
}

#[test]
fn formula_reading_trade_answer_is_typed_at_save_and_run() {
    let ok_doc = json!({
        "agentix": 1,
        "name": "p",
        "directions": "d",
        "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": "market.x.bar", "last": 1, "wake": "each" },
            "venue": { "trade": "binance", "mode": "spot", "assets": ["binance:ETH", "binance:USDT"] }
        },
        "tree": {
            "id": "n_1",
            "type": "line",
            "title": "top",
            "children": [
                { "id": "n_1_1", "type": "logic", "title": "saw fill", "pass": "size(venue.body) > 0 && venue.body[0].status == 'done'" }
            ]
        }
    });
    let res: Value = serde_json::from_str(&check(&ok_doc.to_string(), &surface().to_string())).unwrap();
    assert_eq!(res["passed"], true, "{res}");
    assert_eq!(res["names"]["venue.body[].status"]["type"], "string", "{res}");

    let mut bad_doc = ok_doc.clone();
    bad_doc["tree"]["children"][0]["pass"] = json!("size(venue.body) > 0 && venue.body[0].bogus == 'x'");
    let bad_res: Value = serde_json::from_str(&check(&bad_doc.to_string(), &surface().to_string())).unwrap();
    assert_eq!(bad_res["passed"], false, "unknown field on trade answer must be refused: {bad_res}");
}

#[test]
fn data_plane_cases_pass() {
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/data-plane.json")).unwrap()).unwrap();
    for case in &cases {
        let s = &case["strategy"];
        let c: Value = serde_json::from_str(&check(&s.to_string(), &surface().to_string())).unwrap();
        assert_eq!(c["passed"], true, "{}: {c}", case["name"]);

        let l: Value = serde_json::from_str(&load(&s.to_string(), "")).unwrap();
        assert!(l.get("refused").is_none(), "{}: {l}", case["name"]);
        assert!(take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string()).is_empty());
        let _ = next();
        assert!(take(&json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60000, "body": [{ "close": 1.0 }] }).to_string()).is_empty());
        let ans: Value = serde_json::from_str(&next()).unwrap();
        assert_eq!(ans["answer"], "commit", "{}: {ans}", case["name"]);
        let outbox = ans["outbox"].as_array().unwrap();
        let order_ask = outbox.iter().find(|a| a["to"] == "venue").expect("order ask to venue");
        if let Some(tp) = case["expect"].get("trigger_price") {
            assert_eq!(order_ask["body"]["order"]["trigger_price"], *tp, "{ans}");
        }
        if let Some(p) = case["expect"].get("price") {
            assert_eq!(order_ask["body"]["order"]["price"], *p, "{ans}");
        }
        if case["expect"]["asked_to_sent"] == true {
            assert!(outbox.iter().any(|a| a["to"] == "journal" && a["body"]["type"] == "order.modified"), "asked -> sent journaled: {ans}");
        }
    }
}

#[test]
fn ten_door_answers_and_unsolicited_fill_and_resend_after_restart() {
    let s = json!({
        "agentix": 1,
        "name": "ten-and-unsolicited",
        "directions": "d",
        "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": "market.x.bar", "last": 1, "wake": "each" },
            "venue": {
                "trade": "binance",
                "mode": "spot",
                "assets": ["binance:ETH", "binance:USDT"],
                "modifiers": {
                    "out": ["data.type == 'limit' ? {'side': data.side, 'type': data.type, 'qty': data.qty, 'price': data.price + 0.5} : data"]
                }
            }
        },
        "tree": {
            "id": "n_1",
            "type": "line",
            "title": "top",
            "children": [
                { "id": "n_1_1", "type": "logic", "title": "go", "pass": "bars.body[0].close > 0.0" },
                { "id": "n_1_2", "type": "order", "title": "buy", "via": "venue", "bound": "once", "fields": { "side": "buy", "type": "limit", "qty": { "cel": "1.0" }, "price": { "cel": "100.0" } }, "ask": { "deadline": "1h", "catch": "up" } },
                { "id": "n_1_3", "type": "order", "title": "stop", "via": "venue", "bound": "once", "fields": { "side": "sell", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "90.0" } }, "ask": { "deadline": "1h", "catch": "up" } }
            ]
        }
    });
    let l: Value = serde_json::from_str(&load(&s.to_string(), "")).unwrap();
    assert!(l.get("refused").is_none(), "{l}");
    assert!(take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string()).is_empty());
    let _ = next();
    assert!(take(&json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60000, "body": [{ "close": 1.0 }] }).to_string()).is_empty());
    let first: Value = serde_json::from_str(&next()).unwrap();
    let ask_id = first["outbox"].as_array().unwrap().iter().find(|a| a["to"] == "venue").unwrap()["id"].as_str().unwrap().to_string();
    let sent_price = first["outbox"].as_array().unwrap().iter().find(|a| a["to"] == "venue").unwrap()["body"]["order"]["price"].clone();
    assert_eq!(sent_price, json!(100.5));

    // Resend after restart sends the exact same modified order under the same ask id.
    let reloaded: Value = serde_json::from_str(&load(&s.to_string(), &first["save"].to_string())).unwrap();
    assert!(reloaded.get("refused").is_none(), "{reloaded}");
    let resent: Value = serde_json::from_str(&next()).unwrap();
    let resent_ask = resent["outbox"].as_array().unwrap().iter().find(|a| a["to"] == "venue").unwrap();
    assert_eq!(resent_ask["id"], ask_id);
    assert_eq!(resent_ask["body"]["order"]["price"], json!(100.5));

    // Ten door answers in one cycle all reach the mission, none replaced.
    for i in 0..10 {
        let status = if i == 9 { "done" } else { "resting" };
        let filled = if i == 9 { Some("1.0") } else { None };
        let mut body = json!({ "ask": ask_id, "status": status });
        if let Some(f) = filled {
            body["filled"] = json!(f);
        }
        assert!(take(&json!({ "kind": "connection", "id": format!("d{i}"), "connection": "venue", "body": body }).to_string()).is_empty());
    }
    let after_ten: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(after_ten["save"]["missions"]["1"]["fills"][&ask_id]["filled"], "1.0", "{after_ten}");

    // Unsolicited fill (no open ask) carrying coin + side changes the holding.
    assert!(take(&json!({ "kind": "connection", "id": "u1", "connection": "venue", "body": { "status": "done", "filled": "0.4", "coin": "binance:ETH-binance:USDT", "side": "sell" } }).to_string()).is_empty());
    let after_unsolicited: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(after_unsolicited["save"]["missions"]["1"]["fills"]["u1"]["side"], "sell", "{after_unsolicited}");
    assert_eq!(after_unsolicited["save"]["missions"]["1"]["fills"]["u1"]["filled"], "0.4", "{after_unsolicited}");
}

#[test]
fn bad_out_modifier_is_error_on_connection_and_in_modifier_reshapes_traced_type() {
    // 1. Out modifier returning wrong shape is refused at save.
    let bad_shape = json!({
        "agentix": 1,
        "name": "bad-out-save",
        "directions": "d",
        "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": "market.x.bar", "last": 1, "wake": "each" },
            "venue": {
                "trade": "binance",
                "mode": "spot",
                "assets": ["binance:ETH", "binance:USDT"],
                "modifiers": { "out": ["42"] }
            }
        },
        "tree": {
            "id": "n_1",
            "type": "line",
            "title": "top",
            "children": [
                { "id": "n_1_1", "type": "logic", "title": "go", "pass": "bars.body[0].close > 0.0" }
            ]
        }
    });
    let res: Value = serde_json::from_str(&check(&bad_shape.to_string(), &surface().to_string())).unwrap();
    assert_eq!(res["passed"], false, "non-order out modifier must be refused at save: {res}");

    // 2. Out modifier whose runtime output violates order schema (e.g. qty <= 0) is an error on its connection and not sent.
    let bad_runtime = json!({
        "agentix": 1,
        "name": "bad-out-run",
        "directions": "d",
        "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": "market.x.bar", "last": 1, "wake": "each" },
            "venue": {
                "trade": "binance",
                "mode": "spot",
                "assets": ["binance:ETH", "binance:USDT"],
                "modifiers": {
                    "out": ["data.type == 'limit' ? {'side': data.side, 'type': data.type, 'qty': -1.0, 'price': data.price} : data"]
                }
            }
        },
        "tree": {
            "id": "n_1",
            "type": "line",
            "title": "top",
            "children": [
                { "id": "n_1_1", "type": "logic", "title": "go", "pass": "bars.body[0].close > 0.0" },
                { "id": "n_1_2", "type": "order", "title": "buy", "via": "venue", "bound": "once", "fields": { "side": "buy", "type": "limit", "qty": { "cel": "1.0" }, "price": { "cel": "10.0" } }, "ask": { "deadline": "1h", "catch": "up" } },
                { "id": "n_1_3", "type": "order", "title": "stop", "via": "venue", "bound": "once", "fields": { "side": "sell", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "9.0" } }, "ask": { "deadline": "1h", "catch": "up" } }
            ]
        }
    });
    let c_run: Value = serde_json::from_str(&check(&bad_runtime.to_string(), &surface().to_string())).unwrap();
    assert_eq!(c_run["passed"], true, "type-valid modifier passes save: {c_run}");
    let l: Value = serde_json::from_str(&load(&bad_runtime.to_string(), "")).unwrap();
    assert!(l.get("refused").is_none(), "{l}");
    assert!(take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string()).is_empty());
    let _ = next();
    assert!(take(&json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60000, "body": [{ "close": 1.0 }] }).to_string()).is_empty());
    let ans: Value = serde_json::from_str(&next()).unwrap();
    assert!(ans["outbox"].as_array().unwrap().iter().all(|a| a["to"] != "venue"), "invalid modified order must not be sent to venue: {ans}");

    // 3. In modifier reshapes freely and blocks read its traced type at save and run.
    let reshaped = json!({
        "agentix": 1,
        "name": "in-reshape",
        "directions": "d",
        "explore": { "every": "1h" },
        "connections": {
            "bars": {
                "room": "market.x.bar",
                "last": 1,
                "wake": "each",
                "modifiers": { "in": ["{'doubled': data.body[0].close * 2.0}"] }
            }
        },
        "tree": {
            "id": "n_1",
            "type": "line",
            "title": "top",
            "children": [
                { "id": "n_1_1", "type": "logic", "title": "go", "pass": "bars.doubled > 3.0" }
            ]
        }
    });
    let c_in: Value = serde_json::from_str(&check(&reshaped.to_string(), &surface().to_string())).unwrap();
    assert_eq!(c_in["passed"], true, "{c_in}");
    assert_eq!(c_in["names"]["bars.doubled"]["type"], "number", "{c_in}");

    let mut bad_in = reshaped.clone();
    bad_in["tree"]["children"][0]["pass"] = json!("bars.body[0].close > 0.0");
    let c_bad_in: Value = serde_json::from_str(&check(&bad_in.to_string(), &surface().to_string())).unwrap();
    assert_eq!(c_bad_in["passed"], false, "old shape field must be refused after in-modifier reshape: {c_bad_in}");

    let l_in: Value = serde_json::from_str(&load(&reshaped.to_string(), "")).unwrap();
    assert!(l_in.get("refused").is_none(), "{l_in}");
    assert!(take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string()).is_empty());
    let _ = next();
    assert!(take(&json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60000, "body": [{ "close": 2.0 }] }).to_string()).is_empty());
    let ans_in: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(ans_in["answer"], "commit", "{ans_in}");
    assert_eq!(ans_in["save"]["missions"]["1"]["mission"]["blocks"]["n_1_1"]["state"], json!("spent"), "bars.doubled (4.0) > 3.0 must pass: {ans_in}");
}
