//! The close an `if` asks for when its branch switches names the trades it closes (if rule 4; overview rule 6): the trades
//! the old branch's order blocks opened on that coin, by the ids the door gave on their answers, and no other branch's.
use agentix_composer::{load, next, take};
use serde_json::{json, Value};

/// Two branches that each buy SOL, picked by the bar's close, and an `else` that holds nothing.
fn strategy() -> Value {
    json!({
        "agentix": 1,
        "name": "if-trades",
        "directions": "Buy in the low band or the high band; each band's close sells only its own trade.",
        "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": "market.x.bar", "last": 1, "wake": "each" },
            "venue": { "trade": "binance", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] }
        },
        "tree": { "id": "t_70", "type": "line", "title": "top", "children": [
            { "id": "t_71", "type": "if", "title": "band", "children": [
                { "id": "t_72", "guard": "bars.body[0].close > 0.0 && bars.body[0].close < 10.0", "children": [
                    { "id": "t_73", "type": "order", "title": "low buy", "via": "venue", "bound": "once",
                      "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" } },
                      "ask": { "deadline": "1h", "catch": "up" } },
                    { "id": "t_74", "type": "logic", "title": "low hold", "pass": "bars.body[0].close > 1000.0" }
                ] },
                { "id": "t_75", "guard": "bars.body[0].close >= 10.0", "children": [
                    { "id": "t_76", "type": "order", "title": "high buy", "via": "venue", "bound": "once",
                      "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" } },
                      "ask": { "deadline": "1h", "catch": "up" } },
                    { "id": "t_77", "type": "logic", "title": "high hold", "pass": "bars.body[0].close > 1000.0" }
                ] },
                { "id": "t_78", "children": [ { "id": "t_79", "type": "logic", "title": "flat", "pass": "true" } ] }
            ] },
            { "id": "t_80", "type": "logic", "title": "gate", "pass": "bars.body[0].close > 100.0" },
            { "id": "t_81", "type": "order", "title": "stop", "via": "venue", "bound": "once",
              "fields": { "side": "sell", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "0.5" } },
              "ask": { "deadline": "1h", "catch": "up" } }
        ] }
    })
}

fn bar(id: &str, time: i64, close: f64) -> Value {
    json!({ "kind": "data", "id": id, "room": "market.x.bar", "time": time, "body": [{ "close": close }] })
}

fn send(event: Value) {
    let refused = take(&event.to_string());
    assert!(refused.is_empty(), "{event}: {refused}");
}

fn call_next() -> Value {
    serde_json::from_str(&next()).unwrap()
}

fn door(id: &str, ask: &str, trade: &str) {
    send(json!({ "kind": "connection", "id": id, "connection": "venue", "body": { "ask": ask, "status": "done", "filled": "1", "trade": trade } }));
}

/// The first ask to the venue in a commit.
fn venue_ask(commit: &Value) -> Value {
    commit["outbox"].as_array().unwrap().iter().find(|a| a["to"] == "venue").cloned().unwrap_or_else(|| panic!("no ask to the venue: {commit}"))
}

/// The low branch buys (trade T-low), the guards switch to the high branch, the low branch's close names T-low and is done,
/// and the high branch buys (trade T-high). Returns the last commit.
fn both_branches_open() -> Value {
    let loaded: Value = serde_json::from_str(&load(&strategy().to_string(), "", "")).unwrap();
    assert!(loaded.get("refused").is_none(), "{loaded}");
    send(json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }));
    call_next();
    send(bar("b1", 60_000, 1.0));
    let low = venue_ask(&call_next());
    assert_eq!(low["body"]["order"]["side"], "buy", "{low}");
    door("d-low", low["id"].as_str().unwrap(), "T-low");
    call_next();
    send(bar("b2", 120_000, 20.0));
    let close = venue_ask(&call_next());
    assert_eq!(close["body"]["trades"], json!(["T-low"]), "the low branch's close names its own trade: {close}");
    door("d-close-low", close["id"].as_str().unwrap(), "T-low");
    let woke = call_next();
    let high = venue_ask(&woke);
    assert_eq!(high["body"]["order"]["side"], "buy", "the high branch wakes and buys: {woke}");
    door("d-high", high["id"].as_str().unwrap(), "T-high");
    call_next()
}

#[test]
fn a_branch_close_names_only_the_old_branchs_trade() {
    both_branches_open();
    send(bar("b3", 180_000, 1.0));
    let switched = call_next();
    let close = venue_ask(&switched);
    assert_eq!(close["body"]["close"], "1.1b", "{switched}");
    assert_eq!(close["body"]["trades"], json!(["T-high"]), "only the high branch's trade, never the low one's: {switched}");
}

#[test]
fn the_record_of_trades_survives_load_from_a_save() {
    let saved = both_branches_open()["save"].clone();
    let fill = saved["missions"]["1"]["fills"].as_object().unwrap().values().find(|f| f["trade"] == "T-high").cloned();
    assert!(fill.is_some(), "the save keeps each fill's trade: {saved}");
    let loaded: Value = serde_json::from_str(&load(&strategy().to_string(), &saved.to_string(), "")).unwrap();
    assert!(loaded.get("refused").is_none(), "{loaded}");
    send(bar("b3", 180_000, 1.0));
    let close = venue_ask(&call_next());
    assert_eq!(close["body"]["trades"], json!(["T-high"]), "{close}");
}
