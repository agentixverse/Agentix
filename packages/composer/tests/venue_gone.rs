//! Part 1A: `venue_gone` event wires through take -> mailbox -> cycle -> Step.gone -> settle_gone.
use agentix_composer::{load, next, take};
use serde_json::{json, Value};

fn strategy() -> Value {
    json!({
        "agentix": 1, "name": "p", "directions": "d", "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": "market.x.bar", "last": 1, "wake": "each" },
            "venue": { "trade": "binance", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] }
        },
        "tree": { "id": "t_78", "type": "line", "title": "top", "children": [
            { "id": "t_79", "type": "if", "title": "pick", "children": [
                { "id": "t_130", "guard": "bars.body[0].close > 0.0", "children": [
                    { "id": "t_80", "type": "order", "title": "buy", "via": "venue", "bound": "once",
                      "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" } },
                      "ask": { "deadline": "5s", "catch": "up" } },
                    { "id": "t_81", "type": "order", "title": "stop", "via": "venue", "bound": "once",
                      "fields": { "side": "sell", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "1.0" } },
                      "ask": { "deadline": "5s", "catch": "up" } },
                    { "id": "t_82", "type": "logic", "title": "hold", "pass": "bars.body[0].close > 1000.0" }
                ] },
                { "id": "t_133", "children": [ { "id": "t_83", "type": "logic", "title": "flat", "pass": "true" } ] }
            ] }
        ] }
    })
}
fn send(event: Value) {
    let r = take(&event.to_string());
    assert!(r.is_empty(), "{event}: {r}");
}
fn nx() -> Value { serde_json::from_str(&next()).unwrap() }
fn door(id: &str, ask: &str, status: &str, filled: Option<&str>) -> Value {
    let mut body = json!({ "ask": ask, "status": status });
    if let Some(f) = filled { body["filled"] = json!(f); }
    json!({ "kind": "connection", "id": id, "connection": "venue", "body": body })
}
fn door_asks(v: &Value) -> Vec<Value> {
    v["outbox"].as_array().cloned().unwrap_or_default().into_iter().filter(|a| a["to"] != "scout" && a["to"] != "journal").collect()
}
/// Drive to a resting stop; returns its ask id.
fn resting_stop() -> String {
    let l = load(&strategy().to_string(), "", "");
    assert!(!l.contains("refused"), "load: {l}");
    send(json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }));
    nx();
    send(json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60_000, "body": [{ "close": 1.0 }] }));
    let buy = nx()["outbox"][0]["id"].as_str().unwrap().to_string();
    send(door("d1", &buy, "done", Some("1")));
    let stop = nx()["outbox"][0]["id"].as_str().unwrap().to_string();
    send(door("d2", &stop, "resting", None));
    nx();
    stop
}

#[test]
fn venue_gone_by_venue_rearms_a_resting_stop_with_a_fresh_ask() {
    let old = resting_stop();
    send(json!({ "kind": "venue_gone", "id": "g1", "gone": [{ "ask": old.clone(), "by_us": false }] }));
    let s = nx();
    let asks = door_asks(&s);
    assert_eq!(asks.len(), 1, "re-armed stop emits one door ask: {s}");
    let new_id = asks[0]["id"].as_str().unwrap().to_string();
    assert_ne!(new_id, old, "fresh id: {s}");
    // Old ask forgotten in the save: asks record holds new, not old.
    let saved_asks = s["save"]["missions"]["1"]["asks"].clone();
    assert!(saved_asks.get(&old).is_none(), "old ask forgotten: {saved_asks}");
    assert!(saved_asks.get(&new_id).is_some(), "new ask recorded: {saved_asks}");
}

#[test]
fn venue_gone_by_us_does_not_rearm_a_resting_stop() {
    let old = resting_stop();
    send(json!({ "kind": "venue_gone", "id": "g1", "gone": [{ "ask": old.clone(), "by_us": true }] }));
    let s = nx();
    assert!(door_asks(&s).is_empty(), "by_us: no re-arm: {s}");
    // Stop stays settled: its ask still resting in save.
    let saved_asks = s["save"]["missions"]["1"]["asks"].clone();
    assert!(saved_asks.get(&old).is_some(), "old ask still held: {saved_asks}");
}
