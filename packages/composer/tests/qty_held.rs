//! Red-first tests for 9.4d: a sell sized `"held"`, everything the trade holds, worked out by the door at placing time.
use agentix_composer::{check, load, next, take};
use serde_json::{json, Value};

fn surface() -> Value {
    json!({
        "rooms": {
            "market.x.bar": {
                "body": { "type": "object", "properties": { "close": { "type": "number" } }, "required": ["close"], "additionalProperties": false }
            }
        },
        "tools": {},
        "trading": { "binance": { "spot": { "order_types": ["market", "limit", "stop_loss", "take_profit", "oco"], "brackets": true } } }
    })
}

fn strategy(buy: Value, exit: Value) -> Value {
    json!({
        "agentix": 1,
        "name": "held",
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
                { "id": "n_1_1", "type": "logic", "title": "go", "pass": "bars.body[0].close > 0.0" },
                { "id": "n_1_2", "type": "order", "title": "buy", "via": "venue", "bound": "once", "fields": buy, "ask": { "deadline": "1h", "catch": "up" } },
                { "id": "n_1_3", "type": "order", "title": "exit", "via": "venue", "bound": "once", "fields": exit, "ask": { "deadline": "1h", "catch": "up" } }
            ]
        }
    })
}

fn checked(s: &Value) -> Value {
    serde_json::from_str(&check(&s.to_string(), &surface().to_string())).unwrap()
}

// The entry carries its own stop (composer/overview rule 8), so every exit below is checked on its own.
fn buy() -> Value {
    json!({ "side": "buy", "type": "market", "qty": { "cel": "1.0" }, "stop_loss": { "trigger_price": { "cel": "80.0" } } })
}

#[test]
fn a_sell_of_every_type_may_be_sized_held() {
    // proves: composer/blocks/order.13
    for exit in [
        json!({ "side": "sell", "type": "market", "qty": "held" }),
        json!({ "side": "sell", "type": "limit", "qty": "held", "price": { "cel": "110.0" } }),
        json!({ "side": "sell", "type": "stop_loss", "qty": "held", "trigger_price": { "cel": "90.0" } }),
        json!({ "side": "sell", "type": "stop_loss_limit", "qty": "held", "trigger_price": { "cel": "90.0" }, "price": { "cel": "89.0" } }),
        json!({ "side": "sell", "type": "take_profit", "qty": "held", "trigger_price": { "cel": "120.0" } }),
        json!({ "side": "sell", "type": "take_profit_limit", "qty": "held", "trigger_price": { "cel": "120.0" }, "price": { "cel": "119.0" } }),
        json!({ "side": "sell", "type": "oco", "qty": "held", "stop_loss": { "trigger_price": { "cel": "90.0" } }, "take_profit": { "trigger_price": { "cel": "120.0" } } }),
    ] {
        let s = strategy(buy(), exit.clone());
        let l: Value = serde_json::from_str(&load(&s.to_string(), "", "")).unwrap();
        assert!(l.get("refused").is_none(), "{exit}: {l}");
        let c = checked(&s);
        let refusals: Vec<&Value> = c["refusals"].as_array().into_iter().flatten().filter(|r| r["code"] != "order.unsupported_type").collect();
        assert!(refusals.is_empty(), "{exit}: {c}");
    }
}

#[test]
fn held_on_a_buy_is_refused_at_save() {
    // proves: composer/blocks/order.13
    for b in [
        json!({ "side": "buy", "type": "market", "qty": "held" }),
        json!({ "side": "buy", "type": "limit", "qty": "held", "price": { "cel": "100.0" } }),
    ] {
        let s = strategy(b.clone(), json!({ "side": "sell", "type": "stop_loss", "qty": "held", "trigger_price": { "cel": "90.0" } }));
        let c = checked(&s);
        assert!(
            c["refusals"].as_array().is_some_and(|r| r.iter().any(|r| r["code"] == "order.held_buy" && r["pointer"] == "/tree/children/1/fields/qty")),
            "{b}: {c}"
        );
    }
}

#[test]
fn held_is_passed_to_the_door_as_written() {
    let s = strategy(buy(), json!({ "side": "sell", "type": "stop_loss", "qty": "held", "trigger_price": { "cel": "90.0" } }));
    let l: Value = serde_json::from_str(&load(&s.to_string(), "", "")).unwrap();
    assert!(l.get("refused").is_none(), "{l}");
    assert!(take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string()).is_empty());
    let _: Value = serde_json::from_str(&next()).unwrap();
    assert!(take(&json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60000, "body": [{ "close": 100.0 }] }).to_string()).is_empty());
    let first: Value = serde_json::from_str(&next()).unwrap();
    let buy = first["outbox"].as_array().unwrap().iter().find(|a| a["to"] == "venue").unwrap_or_else(|| panic!("{first}"))["id"].clone();
    assert!(take(&json!({ "kind": "connection", "id": "d-buy", "connection": "venue", "body": { "ask": buy, "status": "done", "filled": "1" } }).to_string()).is_empty());
    let ans: Value = serde_json::from_str(&next()).unwrap();
    let asks: Vec<&Value> = ans["outbox"].as_array().unwrap().iter().filter(|a| a["to"] == "venue").collect();
    let stop = asks.iter().find(|a| a["body"]["order"]["type"] == "stop_loss").unwrap_or_else(|| panic!("{ans}"));
    assert_eq!(stop["body"]["order"]["qty"], json!("held"), "{ans}");
}

#[test]
fn an_out_modifier_sees_a_numeric_buy_and_a_held_sell_each_in_its_own_form() {
    // Two stages: the first copies the order and moves a stop's trigger; the second copies it on. A numeric buy keeps its
    // number, a held sell reaches the door as "held", and every result still fits the order (modifiers rule 3).
    let mut s = strategy(buy(), json!({ "side": "sell", "type": "stop_loss", "qty": "held", "trigger_price": { "cel": "90.0" } }));
    s["connections"]["venue"]["modifiers"] = json!({ "out": [
        "data.type == 'stop_loss' ? {'side': data.side, 'type': data.type, 'qty': data.qty, 'trigger_price': data.trigger_price + 1.0} : data",
        "data"
    ] });
    let c = checked(&s);
    assert_eq!(c["passed"], true, "{c}");
    let l: Value = serde_json::from_str(&load(&s.to_string(), "", "")).unwrap();
    assert!(l.get("refused").is_none(), "{l}");
    assert!(take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string()).is_empty());
    let _: Value = serde_json::from_str(&next()).unwrap();
    assert!(take(&json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60000, "body": [{ "close": 100.0 }] }).to_string()).is_empty());
    let first: Value = serde_json::from_str(&next()).unwrap();
    let entry = first["outbox"].as_array().unwrap().iter().find(|a| a["to"] == "venue").unwrap_or_else(|| panic!("{first}")).clone();
    assert_eq!(entry["body"]["order"]["qty"], json!(1.0), "{first}");
    assert!(take(&json!({ "kind": "connection", "id": "d-buy", "connection": "venue", "body": { "ask": entry["id"], "status": "done", "filled": "1" } }).to_string()).is_empty());
    let ans: Value = serde_json::from_str(&next()).unwrap();
    let stop = ans["outbox"].as_array().unwrap().iter().find(|a| a["to"] == "venue" && a["body"]["order"]["type"] == "stop_loss").unwrap_or_else(|| panic!("{ans}"));
    assert_eq!(stop["body"]["order"]["qty"], json!("held"), "{ans}");
    assert_eq!(stop["body"]["order"]["trigger_price"], json!(91.0), "{ans}");
}

#[test]
fn an_out_modifier_that_turns_a_held_sell_into_a_buy_sends_nothing() {
    let mut s = strategy(buy(), json!({ "side": "sell", "type": "market", "qty": "held" }));
    s["connections"]["venue"]["modifiers"] = json!({ "out": ["data.side == 'sell' ? {'side': 'buy', 'type': data.type, 'qty': data.qty} : data"] });
    let l: Value = serde_json::from_str(&load(&s.to_string(), "", "")).unwrap();
    assert!(l.get("refused").is_none(), "{l}");
    assert!(take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string()).is_empty());
    let _: Value = serde_json::from_str(&next()).unwrap();
    assert!(take(&json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60000, "body": [{ "close": 100.0 }] }).to_string()).is_empty());
    let first: Value = serde_json::from_str(&next()).unwrap();
    let entry = first["outbox"].as_array().unwrap().iter().find(|a| a["to"] == "venue").unwrap_or_else(|| panic!("{first}")).clone();
    assert!(take(&json!({ "kind": "connection", "id": "d-buy", "connection": "venue", "body": { "ask": entry["id"], "status": "done", "filled": "1" } }).to_string()).is_empty());
    let ans: Value = serde_json::from_str(&next()).unwrap();
    assert!(!ans["outbox"].as_array().unwrap().iter().any(|a| a["to"] == "venue" && a["body"]["order"]["qty"] == json!("held")), "{ans}");
}
