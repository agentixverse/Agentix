//! Red-first tests for 6.7f ("the data plane, and connection modifiers").
use agentix_composer::{answer, check, load, next, take};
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

        let l: Value = serde_json::from_str(&load(&s.to_string(), "", "")).unwrap();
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
    let l: Value = serde_json::from_str(&load(&s.to_string(), "", "")).unwrap();
    assert!(l.get("refused").is_none(), "{l}");
    assert!(take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string()).is_empty());
    let _ = next();
    assert!(take(&json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60000, "body": [{ "close": 1.0 }] }).to_string()).is_empty());
    let first: Value = serde_json::from_str(&next()).unwrap();
    let ask_id = first["outbox"].as_array().unwrap().iter().find(|a| a["to"] == "venue").unwrap()["id"].as_str().unwrap().to_string();
    let sent_price = first["outbox"].as_array().unwrap().iter().find(|a| a["to"] == "venue").unwrap()["body"]["order"]["price"].clone();
    assert_eq!(sent_price, json!(100.5));

    // Resend after restart sends the exact same modified order under the same ask id.
    let reloaded: Value = serde_json::from_str(&load(&s.to_string(), &first["save"].to_string(), "")).unwrap();
    assert!(reloaded.get("refused").is_none(), "{reloaded}");
    let resent: Value = serde_json::from_str(&next()).unwrap();
    let resent_ask = resent["outbox"].as_array().unwrap().iter().find(|a| a["to"] == "venue").unwrap();
    assert_eq!(resent_ask["id"], ask_id);
    assert_eq!(resent_ask["body"]["order"]["price"], json!(100.5));

    // Ten door answers in one cycle all reach the mission, none replaced.
    for i in 0..10 {
        let status = if i == 9 { "done" } else { "resting" };
        // `filled` is the base's smallest unit, a whole number (instance.rs, `Fill`): 1 ETH is 10^18.
        let filled = if i == 9 { Some("1000000000000000000") } else { None };
        let mut body = json!({ "ask": ask_id, "status": status });
        if let Some(f) = filled {
            body["filled"] = json!(f);
        }
        assert!(take(&json!({ "kind": "connection", "id": format!("d{i}"), "connection": "venue", "body": body }).to_string()).is_empty());
    }
    let after_ten: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(after_ten["save"]["missions"]["1"]["fills"][&ask_id]["filled"], "1000000000000000000", "{after_ten}");
    assert_eq!(after_ten["save"]["missions"]["1"]["answers"]["venue"][0].as_array().unwrap().len(), 10, "every answer reaches the mission: {after_ten}");
    let coin = "binance:ETH-binance:USDT";
    assert_eq!(mission(&after_ten["save"], 1).holds_of(coin), Ok(true), "{after_ten}");

    // A fill no ask made, carrying its coin and side, changes the holding: the whole of it is sold on the venue's site.
    assert!(take(&json!({ "kind": "connection", "id": "u1", "connection": "venue", "body": { "status": "done", "filled": "1000000000000000000", "coin": coin, "side": "sell" } }).to_string()).is_empty());
    let after_unsolicited: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(after_unsolicited["save"]["missions"]["1"]["fills"]["u1"]["side"], "sell", "{after_unsolicited}");
    assert_eq!(mission(&after_unsolicited["save"], 1).holds_of(coin), Ok(false), "{after_unsolicited}");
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
    let l: Value = serde_json::from_str(&load(&bad_runtime.to_string(), "", "")).unwrap();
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

    let l_in: Value = serde_json::from_str(&load(&reshaped.to_string(), "", "")).unwrap();
    assert!(l_in.get("refused").is_none(), "{l_in}");
    assert!(take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string()).is_empty());
    let _ = next();
    assert!(take(&json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60000, "body": [{ "close": 2.0 }] }).to_string()).is_empty());
    let ans_in: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(ans_in["answer"], "commit", "{ans_in}");
    assert_eq!(ans_in["save"]["missions"]["1"]["mission"]["blocks"]["n_1_1"]["state"], json!("spent"), "bars.doubled (4.0) > 3.0 must pass: {ans_in}");
}

// ── The master's review of 6.7f: findings 1, 3 and 4 ──

/// A strategy over `bars` and `venue`, with `out` modifiers on `venue`, buying then placing its stop.
fn buy_then_stop(out: &[&str]) -> Value {
    json!({
        "agentix": 1,
        "name": "buy-then-stop",
        "directions": "d",
        "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": "market.x.bar", "last": 1, "wake": "each" },
            "venue": { "trade": "binance", "mode": "spot", "assets": ["binance:ETH", "binance:USDT"], "modifiers": { "out": out } }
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
    })
}

fn commit(event: Value) -> Value {
    assert!(take(&event.to_string()).is_empty(), "{event}");
    let ans: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(ans["answer"], "commit", "{ans}");
    ans
}

fn start(s: &Value, missions: &[i64]) {
    let l: Value = serde_json::from_str(&load(&s.to_string(), "", "")).unwrap();
    assert!(l.get("refused").is_none(), "{l}");
    for m in missions {
        commit(json!({ "kind": "connection", "id": format!("m{m}"), "connection": "mission", "body": { "mission": m } }));
    }
}

fn mission(save: &Value, m: i64) -> agentix_composer::instance::Instance {
    serde_json::from_value(save["missions"][m.to_string()].clone()).unwrap()
}

fn door_asks(ans: &Value, m: i64) -> Vec<Value> {
    ans["outbox"].as_array().unwrap().iter().filter(|a| a["to"] == "venue" && a["mission"] == m).cloned().collect()
}

#[test]
fn a_failed_out_modifier_fails_its_block_stores_no_ask_and_no_stop_still_fires() {
    // proves: composer/modifiers.3, composer/overview.18
    // Build plan 6.7f "leaving data isn't sent and its block's error climbs", decision 50.
    let s = buy_then_stop(&["data.type == 'stop_loss' ? {'side': data.side, 'type': data.type, 'qty': -1.0, 'trigger_price': data.trigger_price} : data"]);
    start(&s, &[1]);
    let first = commit(json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60000, "body": [{ "close": 1.0 }] }));
    let buy = door_asks(&first, 1).pop().expect("the entry is sent unchanged");
    // The entry fills: 1 ETH in its smallest unit is a whole number.
    let ans = commit(json!({ "kind": "connection", "id": "d1", "connection": "venue", "time": 61000, "body": { "ask": buy["id"], "status": "done", "filled": "1000000000000000000" } }));
    assert!(door_asks(&ans, 1).is_empty(), "the stop whose modifier failed isn't sent: {ans}");
    let inst = mission(&ans["save"], 1);
    assert!(inst.asks.is_empty(), "no open ask is stored for an order that wasn't sent: {:?}", inst.asks);
    assert_ne!(ans["save"]["missions"]["1"]["mission"]["blocks"]["n_1_3"]["state"], "waiting", "the stop doesn't wait on an ask never sent: {ans}");
    let outbox = ans["outbox"].as_array().unwrap();
    let failed = outbox.iter().find(|a| a["body"]["type"] == "block.failed" && a["body"]["content"]["id"] == "n_1_3").unwrap_or_else(|| panic!("the stop's error climbs: {ans}"));
    assert_eq!(failed["body"]["content"]["error"]["code"], "connection.modifier_mismatch", "{failed}");
    assert!(
        outbox.iter().any(|a| a["body"]["type"] == "block.failed" && a["body"]["content"]["error"]["code"] == "stop.none"),
        "the held trade with no stop is reported: {ans}"
    );
}

#[test]
fn an_unsolicited_fill_goes_to_the_mission_that_holds_its_coin() {
    // proves: composer/data-plane.4, composer/missions.8
    // Each mission is its own.
    let s = buy_then_stop(&[]);
    start(&s, &[1, 2]);
    let first = commit(json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60000, "body": [{ "close": 1.0 }] }));
    let (a1, a2) = (door_asks(&first, 1).pop().unwrap(), door_asks(&first, 2).pop().unwrap());
    commit(json!({ "kind": "connection", "id": "d1", "connection": "venue", "time": 61000, "body": { "ask": a1["id"], "status": "refused", "reason": "no" } }));
    let held = commit(json!({ "kind": "connection", "id": "d2", "connection": "venue", "time": 62000, "body": { "ask": a2["id"], "status": "done", "filled": "1000" } }));
    let coin = "binance:ETH-binance:USDT";
    assert_eq!(mission(&held["save"], 2).holds_of(coin), Ok(true));
    assert_eq!(mission(&held["save"], 1).holds_of(coin), Ok(false));
    // A sale on the venue's own site: no ask of the composer's behind it.
    let after = commit(json!({ "kind": "connection", "id": "u1", "connection": "venue", "time": 63000, "body": { "status": "done", "filled": "1000", "coin": coin, "side": "sell" } }));
    assert_eq!(mission(&after["save"], 2).holds_of(coin), Ok(false), "mission 2 held the coin, so the sale is its: {after}");
    assert!(!mission(&after["save"], 1).fills.contains_key("u1"), "mission 1 held nothing of the coin: {after}");
}

#[test]
fn an_unsolicited_fill_no_mission_holds_is_refused_naming_its_coin() {
    // proves: composer/data-plane.4
    // Never guessing a mission.
    let s = buy_then_stop(&[]);
    start(&s, &[1, 2]);
    let coin = "binance:ETH-binance:USDT";
    let after = commit(json!({ "kind": "connection", "id": "u1", "connection": "venue", "time": 63000, "body": { "status": "done", "filled": "1000", "coin": coin, "side": "sell" } }));
    for m in [1, 2] {
        assert!(mission(&after["save"], m).fills.is_empty(), "{after}");
    }
    assert!(after["trace"]["notes"].as_array().unwrap().iter().any(|n| n.as_str().unwrap().contains(coin)), "the note names the coin: {after}");
}

#[test]
fn a_missions_trade_answers_are_its_own() {
    // proves: composer/missions.8
    // One mission's door answers never reach another's `body`.
    let mut s = buy_then_stop(&[]);
    let stop = s["tree"]["children"][2].clone();
    s["tree"]["children"][2] = json!({ "id": "n_1_4", "type": "logic", "title": "saw", "pass": "size(venue.body) == 1" });
    s["tree"]["children"].as_array_mut().unwrap().push(stop);
    start(&s, &[1, 2]);
    let first = commit(json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60000, "body": [{ "close": 1.0 }] }));
    let (a1, a2) = (door_asks(&first, 1).pop().unwrap(), door_asks(&first, 2).pop().unwrap());
    let one = commit(json!({ "kind": "connection", "id": "d1", "connection": "venue", "time": 61000, "body": { "ask": a1["id"], "status": "resting" } }));
    assert_eq!(one["save"]["missions"]["1"]["mission"]["blocks"]["n_1_4"]["state"], "passed", "{one}");
    let two = commit(json!({ "kind": "connection", "id": "d2", "connection": "venue", "time": 62000, "body": { "ask": a2["id"], "status": "resting" } }));
    assert_eq!(two["save"]["missions"]["2"]["mission"]["blocks"]["n_1_4"]["state"], "passed", "mission 2 reads only its own answer: {two}");
}

fn tool_surface() -> Value {
    let mut s = surface();
    s["tools"] = json!({
        "ind.sma": {
            "input": { "type": "object", "properties": { "period": { "type": "number", "minimum": 1 } }, "required": ["period"], "additionalProperties": false },
            "output": { "type": "object", "properties": { "v": { "type": "number" } }, "required": ["v"], "additionalProperties": false }
        }
    });
    s
}

fn with_sma(out: &str) -> Value {
    json!({
        "agentix": 1,
        "name": "sma-out",
        "directions": "d",
        "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": "market.x.bar", "last": 1, "wake": "each" },
            "sma": { "function": "ind.sma", "when": "bars", "input": "{'period': 10.0}", "modifiers": { "out": [out] } }
        },
        "tree": { "id": "n_1", "type": "line", "title": "top", "children": [
            { "id": "n_1_1", "type": "logic", "title": "go", "pass": "sma.body.v > 0.0" }
        ] }
    })
}

#[test]
fn out_modifiers_run_on_a_functions_input() {
    // proves: composer/modifiers.1
    // On a function connection: the tool takes what the last modifier gives.
    let s = with_sma("{'period': data.period * 2.0}");
    let c: Value = serde_json::from_str(&check(&s.to_string(), &tool_surface().to_string())).unwrap();
    assert_eq!(c["passed"], true, "{c}");
    start(&s, &[1]);
    assert!(take(&json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60000, "body": [{ "close": 1.0 }] }).to_string()).is_empty());
    let gather: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(gather["answer"], "gather", "{gather}");
    assert_eq!(gather["calls"][0]["input"]["period"], 20.0, "{gather}");

    // A modifier that fails at run makes no call; its readers can't say.
    let bad = with_sma("{'period': [1.0][data.period > 5.0 ? 3 : 0]}");
    start(&bad, &[1]);
    let ans = commit(json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60000, "body": [{ "close": 1.0 }] }));
    assert!(ans["trace"]["notes"].as_array().unwrap().iter().any(|n| n.as_str().unwrap().contains("connection.modifier_failed")), "{ans}");
}

#[test]
fn in_modifiers_show_in_the_trace_run_in_copies_and_in_reading_order() {
    // proves: composer/modifiers.6, composer/modifiers.4, composer/modifiers.2
    // The trace shows each modifier's input and output, `in` runs inside `each`, and reading order handles later-named connections.
    let s = json!({
        "agentix": 1,
        "name": "in-order",
        "directions": "d",
        "explore": { "every": "1h" },
        "connections": {
            "a": { "room": "market.x.bar", "last": 1, "wake": "each", "modifiers": { "in": ["{'v': data.body[0].close * z.k}"] } },
            "z": { "value": { "type": "object", "properties": { "k": { "type": "number" } }, "required": ["k"], "additionalProperties": false }, "set_by": "written", "is": { "k": 2.0 } }
        },
        "tree": { "id": "n_1", "type": "line", "title": "top", "children": [
            { "id": "n_1_1", "type": "logic", "title": "go", "pass": "a.v > 3.0" }
        ] }
    });
    let c: Value = serde_json::from_str(&check(&s.to_string(), &surface().to_string())).unwrap();
    assert_eq!(c["passed"], true, "{c}");
    start(&s, &[1]);
    let ans = commit(json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60000, "body": [{ "close": 2.0 }] }));
    assert_eq!(ans["save"]["missions"]["1"]["mission"]["blocks"]["n_1_1"]["state"], "spent", "a.v is 4.0: {ans}");
    assert!(ans["trace"]["notes"].as_array().unwrap().iter().any(|n| n.as_str().unwrap().starts_with("a in[0]:")), "{ans}");

    let each = json!({
        "agentix": 1,
        "name": "in-each",
        "directions": "d",
        "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": "market.{assets}.bar", "assets": [["binance:ETH", "binance:USDT"]], "last": 1, "wake": "each", "modifiers": { "in": ["{'doubled': data.body[0].close * 2.0}"] } }
        },
        "tree": { "id": "n_1", "type": "line", "title": "top", "children": [
            { "id": "n_1_1", "type": "line", "title": "per coin", "each": "bars", "children": [
                { "id": "n_1_1_1", "type": "logic", "title": "go", "pass": "bars.doubled > 3.0" }
            ] }
        ] }
    });
    let mut each_surface = surface();
    each_surface["rooms"] = json!({ "market.{assets}.bar": surface()["rooms"]["market.x.bar"].clone() });
    let c: Value = serde_json::from_str(&check(&each.to_string(), &each_surface.to_string())).unwrap();
    assert_eq!(c["passed"], true, "{c}");
    start(&each, &[1]);
    let ans = commit(json!({ "kind": "data", "id": "b1", "room": "market.binance:ETH-binance:USDT.bar", "time": 60000, "body": [{ "close": 2.0 }] }));
    let coin = &ans["save"]["missions"]["1"]["mission"]["coins"]["binance:ETH-binance:USDT"];
    assert_eq!(coin["blocks"]["n_1_1_1"]["state"], "spent", "the copy reads its coin's modified record: {ans}");
}

#[test]
fn the_scout_journal_and_mission_are_connections_written_into_the_saved_file() {
    // proves: composer/data-plane.1
    // Build plan 6.7f: under fixed names, written into every saved file.
    let s = buy_then_stop(&[]);
    let c: Value = serde_json::from_str(&check(&s.to_string(), &surface().to_string())).unwrap();
    assert_eq!(c["passed"], true, "{c}");
    for name in ["scout", "journal", "mission"] {
        assert_eq!(c["file"]["connections"][name]["channel"], name, "{c}");
    }
    // The written file checks and loads as it is.
    let again: Value = serde_json::from_str(&check(&c["file"].to_string(), &surface().to_string())).unwrap();
    assert_eq!(again["passed"], true, "{again}");
    assert_eq!(again["file"], c["file"]);

    // A modifier on the journal's way out shapes what a block writes there.
    let mut noted = s.clone();
    noted["connections"]["journal"] = json!({ "channel": "journal", "modifiers": { "out": ["{'type': data.type, 'content': {'block': data.content.block, 'values': data.content.values, 'title': 'shaped'}}"] } });
    noted["tree"]["children"][0] = json!({ "id": "n_1_1", "type": "listen", "title": "go", "on": "bars", "pass": "bars.body[0].close > 0.0", "notify": true });
    let c: Value = serde_json::from_str(&check(&noted.to_string(), &surface().to_string())).unwrap();
    assert_eq!(c["passed"], true, "{c}");
    start(&noted, &[1]);
    let ans = commit(json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60000, "body": [{ "close": 1.0 }] }));
    let note = ans["outbox"].as_array().unwrap().iter().find(|a| a["body"]["type"] == "block.notified").unwrap_or_else(|| panic!("{ans}"));
    assert_eq!(note["body"]["content"]["title"], "shaped", "{note}");

    // Another kind under a fixed name is refused.
    let mut wrong = s.clone();
    wrong["connections"]["scout"] = json!({ "room": "market.x.bar", "last": 1 });
    let c: Value = serde_json::from_str(&check(&wrong.to_string(), &surface().to_string())).unwrap();
    assert_eq!(c["passed"], false, "{c}");
    assert!(c["refusals"].as_array().unwrap().iter().any(|r| r["code"] == "connection.fixed_name"), "{c}");
}

#[test]
fn in_modifiers_run_on_what_the_scout_and_the_mission_send() {
    // proves: composer/modifiers.1
    // On the scout's and the mission's connections.
    let mut s = buy_then_stop(&[]);
    // The mission's start is shifted by the author: mission 7 arrives as mission 8.
    s["connections"]["mission"] = json!({ "channel": "mission", "modifiers": { "in": ["{'mission': data.mission + 1.0}"] } });
    let c: Value = serde_json::from_str(&check(&s.to_string(), &surface().to_string())).unwrap();
    assert_eq!(c["passed"], true, "{c}");
    let l: Value = serde_json::from_str(&load(&s.to_string(), "", "")).unwrap();
    assert!(l.get("refused").is_none(), "{l}");
    let ans = commit(json!({ "kind": "connection", "id": "m7", "connection": "mission", "body": { "mission": 7 } }));
    assert!(ans["save"]["missions"].get("8").is_some() && ans["save"]["missions"].get("7").is_none(), "{ans}");
    assert!(ans["trace"]["notes"].as_array().unwrap().iter().any(|n| n.as_str().unwrap().starts_with("mission in[0]:")), "{ans}");

    // What doesn't read as the mission's start isn't run, and the error is on the connection.
    s["connections"]["mission"] = json!({ "channel": "mission", "modifiers": { "in": ["{'mission': 'seven'}"] } });
    let l: Value = serde_json::from_str(&load(&s.to_string(), "", "")).unwrap();
    assert!(l.get("refused").is_none(), "{l}");
    let ans = commit(json!({ "kind": "connection", "id": "m7", "connection": "mission", "body": { "mission": 7 } }));
    assert_eq!(ans["save"]["missions"], json!({}), "{ans}");
    assert!(ans["trace"]["notes"].as_array().unwrap().iter().any(|n| n.as_str().unwrap().contains("connection.modifier_mismatch")), "{ans}");

    // A scout's call reshaped on its way in: `read` becomes `select` on the same selector.
    s["connections"]["mission"] = json!({ "channel": "mission" });
    s["connections"]["scout"] = json!({ "channel": "scout", "modifiers": { "in": ["{'mission': data.mission, 'tool': 'select', 'input': {'selector': data.input.selector}}"] } });
    let c: Value = serde_json::from_str(&check(&s.to_string(), &surface().to_string())).unwrap();
    assert_eq!(c["passed"], true, "{c}");
    start(&s, &[1]);
    let ans = commit(json!({ "kind": "connection", "id": "s1", "connection": "scout", "body": { "mission": 1, "tool": "read", "input": { "selector": "order" } } }));
    let answer = ans["outbox"].as_array().unwrap().iter().find(|a| a["to"] == "scout").unwrap_or_else(|| panic!("{ans}"));
    assert!(answer["id"].as_str().unwrap().contains(".select."), "the scout's call ran as select: {answer}");
}

#[test]
fn an_out_modifier_may_change_any_field_so_long_as_what_it_gives_fits() {
    // proves: composer/modifiers.3
    // Decision 51: the only rule on `out` is that the result fits the receiver's schema. Here
    // the author's modifier turns a limit into a market order, dropping its price.
    let s = buy_then_stop(&["data.type == 'limit' ? {'side': data.side, 'type': 'market', 'qty': data.qty} : data"]);
    let c: Value = serde_json::from_str(&check(&s.to_string(), &surface().to_string())).unwrap();
    assert_eq!(c["passed"], true, "{c}");
    start(&s, &[1]);
    let ans = commit(json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60000, "body": [{ "close": 1.0 }] }));
    let sent = door_asks(&ans, 1).pop().unwrap_or_else(|| panic!("{ans}"));
    assert_eq!(sent["body"]["order"], json!({ "side": "buy", "type": "market", "qty": 1.0 }), "{ans}");
    let modified = ans["outbox"].as_array().unwrap().iter().find(|a| a["body"]["type"] == "order.modified").unwrap_or_else(|| panic!("{ans}"));
    assert_eq!(modified["body"]["content"]["asked"]["type"], "limit", "{modified}");
}

#[test]
fn an_orders_schema_check_reads_self_and_selected_blocks() {
    // proves: composer/blocks/order.1
    // Refused when its fields don't fit composer.order, for fields that read `self` or `$()`:
    // the master's review of 6.7f, 5. An attached stop whose trigger is text, not a price, is refused whether the stop
    // reads a connection, `self` or another block.
    for sl in ["bars.body[0].close > 0.0 ? {'trigger_price': 'x'} : {'trigger_price': 'y'}", "self.store.sl", "$('#go')[0].store.sl"] {
        let mut s = buy_then_stop(&[]);
        s["tree"]["children"][0]["keep"] = json!({ "sl": "{'trigger_price': 'x'}" });
        s["tree"]["children"][1]["keep"] = json!({ "sl": "{'trigger_price': 'x'}" });
        s["tree"]["children"][1]["fields"]["stop_loss"] = json!({ "cel": sl });
        let c: Value = serde_json::from_str(&check(&s.to_string(), &surface().to_string())).unwrap();
        assert!(c["refusals"].as_array().is_some_and(|r| r.iter().any(|r| r["code"] == "order.invalid" && r["pointer"] == "/tree/children/1/fields")), "{sl}: {c}");
    }
}

#[test]
fn a_gather_names_the_event_it_is_taking() {
    // The host journals `tool.answered` against the event a gather names, so a replay can find it (runtime, "Asks").
    let s = with_sma("data");
    start(&s, &[1]);
    let bar = |id: &str, time: i64| json!({ "kind": "data", "id": id, "room": "market.x.bar", "time": time, "body": [{ "close": 1.0 }] });
    assert!(take(&bar("b1", 60_000).to_string()).is_empty());
    let first: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(first["answer"], "gather", "{first}");
    assert_eq!(first["event"], "b1", "the gather names the event being taken: {first}");
    // Asked again, the same gather names the same event.
    let again: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(again["event"], "b1", "{again}");
    let done: Value = serde_json::from_str(&answer(&json!({ "answers": [{ "connection": "sma", "answered_at": 60_001, "output": { "v": 1.0 } }] }).to_string())).unwrap();
    assert_eq!(done["answer"], "commit", "{done}");
    assert!(take(&bar("b2", 120_000).to_string()).is_empty());
    let second: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(second["answer"], "gather", "{second}");
    assert_eq!(second["event"], "b2", "the next event's gather names its own id: {second}");
}
