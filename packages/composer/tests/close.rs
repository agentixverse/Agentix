//! A close an `if` asks for when its branch switches (overview rule 19): a refused close is asked again as a new try, and
//! after its third failed try the commit reports it and it stays open, so no close is dropped. In memory only: the host's
//! persistence and send are 6.8b's.
use agentix_composer::{load, next, take};
use serde_json::{json, Value};

/// A branch that buys while the bar closes up, a flat branch when it closes down, and an exit after the `if`, so the buy
/// has a way out (runtime rule 7).
fn strategy() -> Value {
    json!({
        "agentix": 1,
        "name": "close",
        "directions": "Buy while the bar closes up; close the trade when it closes down.",
        "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": "market.x.bar", "last": 1, "wake": "each" },
            "venue": { "trade": "binance", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] }
        },
        "tree": { "id": "t_54", "type": "line", "title": "top", "children": [
            { "id": "t_55", "type": "if", "title": "pick", "children": [
                { "id": "t_62", "guard": "bars.body[0].close > 0.0", "children": [
                    { "id": "t_56", "type": "order", "title": "buy", "via": "venue", "bound": "once",
                      "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" } },
                      "ask": { "deadline": "1h", "catch": "up" } },
                    { "id": "t_57", "type": "logic", "title": "hold", "pass": "bars.body[0].close > 1000.0" }
                ] },
                { "id": "t_63", "children": [ { "id": "t_58", "type": "logic", "title": "flat", "pass": "true" } ] }
            ] },
            { "id": "t_59", "type": "logic", "title": "gate", "pass": "bars.body[0].close > 100.0" },
            { "id": "t_60", "type": "order", "title": "sell", "via": "venue", "bound": "once",
              "fields": { "side": "sell", "type": "market", "qty": { "cel": "1.0" } },
              "ask": { "deadline": "1h", "catch": "up" } },
            { "id": "t_61", "type": "order", "title": "stop", "via": "venue", "bound": "once",
              "fields": { "side": "sell", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "1.0" } },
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

/// Opens a trade on the buy, then switches the branch with the bar's close: the `if` asks the door to close the trade,
/// and returns that ask's id.
fn open_trade_then_switch() -> String {
    let loaded: Value = serde_json::from_str(&load(&strategy().to_string(), "", "")).unwrap();
    assert!(loaded.get("refused").is_none(), "{loaded}");
    send(json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }));
    assert_eq!(call_next()["answer"], "commit");
    send(bar("b1", 60_000, 1.0));
    let bought = call_next();
    let buy = bought["outbox"][0]["id"].as_str().unwrap().to_string();
    assert_eq!(bought["outbox"][0]["body"]["order"]["side"], "buy", "{bought}");
    send(json!({ "kind": "connection", "id": "d-buy", "connection": "venue", "body": { "ask": buy, "status": "done", "filled": "1" } }));
    call_next();
    send(bar("b2", 120_000, -1.0));
    let switched = call_next();
    assert_eq!(switched["outbox"][0]["block"], "1.1", "the close is asked by the if: {switched}");
    assert_eq!(switched["outbox"][0]["body"]["close"], "1.1a", "the close is asked for the branch that held the trade: {switched}");
    assert_eq!(switched["outbox"][0]["body"]["sell"], "everything it holds", "{switched}");
    switched["outbox"][0]["id"].as_str().unwrap().to_string()
}

#[test]
fn a_refused_close_is_asked_again_as_a_new_try_and_reported_after_three() {
    let first = open_trade_then_switch();
    send(json!({ "kind": "connection", "id": "d-c0", "connection": "venue", "body": { "ask": first, "status": "refused", "reason": "venue down" } }));
    let retry1 = call_next();
    let second = retry1["outbox"][0]["id"].as_str().unwrap().to_string();
    assert_ne!(second, first, "a retry is a new try, so a new id: {retry1}");
    send(json!({ "kind": "connection", "id": "d-c1", "connection": "venue", "body": { "ask": second, "status": "refused", "reason": "venue down" } }));
    let retry2 = call_next();
    let third = retry2["outbox"][0]["id"].as_str().unwrap().to_string();
    assert_ne!(third, second, "{retry2}");
    send(json!({ "kind": "connection", "id": "d-c2", "connection": "venue", "body": { "ask": third, "status": "refused", "reason": "venue down" } }));
    let reported = call_next();
    assert_eq!(reported["answer"], "commit", "{reported}");
    // No fourth try: what goes out is the no-stop report (decision 50), never another close.
    assert!(reported["outbox"].as_array().unwrap().iter().all(|a| a["to"] != "venue"), "no fourth try: {reported}");
    assert_eq!(reported["close_failed"][0]["ask"], third, "{reported}");
    assert_eq!(reported["close_failed"][0]["tries"], 3, "{reported}");
    assert_eq!(reported["close_failed"][0]["block"], "1.1", "{reported}");
    assert_eq!(reported["save"]["missions"]["1"]["mission"]["closes"][&third]["failed"], true, "the close stays open: {reported}");
}

#[test]
fn a_close_the_door_does_is_done_and_the_new_branch_wakes() {
    let ask = open_trade_then_switch();
    send(json!({ "kind": "connection", "id": "d-c0", "connection": "venue", "body": { "ask": ask, "status": "done", "filled": "1" } }));
    let done = call_next();
    assert_eq!(done["answer"], "commit", "{done}");
    assert!(done.get("close_failed").is_none(), "{done}");
    assert!(done["save"]["missions"]["1"]["mission"]["closes"].as_object().unwrap().is_empty(), "the close is done: {done}");
    assert!(done["trace"]["notes"].to_string().contains("wakes"), "the flat branch wakes once the sell has landed: {done}");
}
