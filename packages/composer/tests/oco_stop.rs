//! Step 9.4f: An oco is an entry's stop (Master D7), and a lost oco is re-placed sized "held".
use agentix_composer::{check, load, next, take};
use serde_json::{json, Value};

fn surface(order_types: Value, brackets: bool) -> Value {
    json!({
        "rooms": {
            "market.x.bar": {
                "body": {
                    "type": "object",
                    "properties": { "close": { "type": "number" } },
                    "required": ["close"]
                }
            }
        },
        "tools": {},
        "trading": {
            "binance": {
                "spot": {
                    "order_types": order_types,
                    "brackets": brackets
                }
            }
        }
    })
}

fn oco_strategy(stop_loss_field: Value, qty_field: Value) -> Value {
    json!({
        "agentix": 1, "name": "oco-stop", "directions": "d", "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": "market.x.bar", "last": 1, "wake": "each" },
            "venue": { "trade": "binance", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] }
        },
        "tree": { "id": "t_top", "type": "line", "title": "top", "children": [
            { "id": "t_if", "type": "if", "title": "pick", "children": [
                { "id": "t_br", "guard": "true", "children": [
                    { "id": "t_buy", "type": "order", "title": "buy", "via": "venue", "bound": "once",
                      "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" } },
                      "ask": { "deadline": "5s", "catch": "up" } },
                    { "id": "t_oco", "type": "order", "title": "oco", "via": "venue", "bound": "once",
                      "fields": {
                          "side": "sell",
                          "type": "oco",
                          "qty": qty_field,
                          "stop_loss": stop_loss_field,
                          "take_profit": { "trigger_price": { "cel": "bars.body[0].close * 1.05" } }
                      },
                      "ask": { "deadline": "5s", "catch": "up" } },
                    { "id": "t_hold", "type": "logic", "title": "hold", "pass": "bars.body[0].close > 100000.0" }
                ] },
                { "id": "t_else", "children": [ { "id": "t_flat", "type": "logic", "title": "flat", "pass": "true" } ] }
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

#[test]
fn oco_only_stop_loads_guards_entry_and_protects_without_brackets() {
    let strat = oco_strategy(
        json!({ "trigger_price": { "cel": "bars.body[0].close * 0.95" } }),
        json!("held"),
    );
    let surf = surface(json!(["market", "oco"]), false);
    let c: Value = serde_json::from_str(&check(&strat.to_string(), &surf.to_string())).unwrap();
    assert_eq!(c["passed"], true, "oco-only strategy must pass save check without brackets: {c}");
    let l: Value = serde_json::from_str(&load(&strat.to_string(), "", &surf.to_string())).unwrap();
    assert!(l.get("refused").is_none(), "oco-only strategy must load without brackets: {l}");

    // Start mission before any bar arrives: entry must hold because oco's stop_loss.trigger_price
    // reads bars.body[0].close (cannot be worked out yet).
    send(json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }));
    let s0 = nx();
    assert!(door_asks(&s0).is_empty(), "entry must hold while oco stop trigger cannot be worked out: {s0}");

    // Now a bar arrives: wake scan must wake the entry because it depends on oco's stop_loss.trigger_price.
    send(json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60_000, "body": [{ "close": 100.0 }] }));
    let s1 = nx();
    let asks1 = door_asks(&s1);
    assert_eq!(asks1.len(), 1, "entry must fire once bar arrives: {s1}");
    assert_eq!(asks1[0]["body"]["order"]["side"], "buy");
    let buy = asks1[0]["id"].as_str().unwrap().to_string();

    send(door("d1", &buy, "done", Some("1")));
    let s2 = nx();
    let asks2 = door_asks(&s2);
    assert_eq!(asks2.len(), 1, "oco must fire after entry fills: {s2}");
    assert_eq!(asks2[0]["body"]["order"]["type"], "oco");
    assert_eq!(asks2[0]["body"]["order"]["qty"], "held");
    let oco = asks2[0]["id"].as_str().unwrap().to_string();

    send(door("d2", &oco, "resting", None));
    let s3 = nx();
    // No `no_stop` failure may be reported when the oco rests.
    let failed: Vec<_> = s3["outbox"].as_array().cloned().unwrap_or_default()
        .into_iter()
        .filter(|a| a["body"]["error"] == "no_stop" || a["body"]["type"] == "block.failed")
        .collect();
    assert!(failed.is_empty(), "resting oco must protect the holding with no no_stop failure: {s3}");
}

#[test]
fn oco_with_stop_loss_limit_leg_does_not_qualify_as_entry_stop() {
    // Master D7: an oco whose stop_loss leg has a limit `price` is a stop_loss_limit leg,
    // which does NOT count as guaranteed stop protection under overview rule 12.
    let strat = oco_strategy(
        json!({ "trigger_price": { "cel": "bars.body[0].close * 0.95" }, "price": { "cel": "bars.body[0].close * 0.94" } }),
        json!("held"),
    );
    let surf = surface(json!(["market", "oco"]), false);
    let c: Value = serde_json::from_str(&check(&strat.to_string(), &surf.to_string())).unwrap();
    assert_eq!(c["passed"], false, "oco with stop_loss_limit leg must be refused as only stop: {c}");
    let codes: Vec<&str> = c["refusals"].as_array().unwrap().iter().filter_map(|r| r["code"].as_str()).collect();
    assert!(codes.contains(&"entry.no_exit"), "expected entry.no_exit refusal, got: {c}");
}

#[test]
fn oco_checked_against_oco_declaration_not_brackets() {
    let strat = oco_strategy(
        json!({ "trigger_price": { "cel": "bars.body[0].close * 0.95" } }),
        json!("held"),
    );
    // Venue declares brackets: true, but does NOT declare oco in order_types.
    let surf = surface(json!(["market", "stop_loss"]), true);
    let c: Value = serde_json::from_str(&check(&strat.to_string(), &surf.to_string())).unwrap();
    assert_eq!(c["passed"], false, "oco without oco declaration must be refused: {c}");
    let codes: Vec<&str> = c["refusals"].as_array().unwrap().iter().filter_map(|r| r["code"].as_str()).collect();
    assert!(codes.contains(&"order.unsupported_type"), "expected order.unsupported_type refusal: {c}");
    assert!(!codes.contains(&"order.no_brackets"), "must NOT refuse with order.no_brackets: {c}");
}

fn drive_to_resting_oco(qty_field: Value) -> String {
    let strat = oco_strategy(
        json!({ "trigger_price": { "cel": "bars.body[0].close * 0.95" } }),
        qty_field,
    );
    let surf = surface(json!(["market", "oco"]), false);
    let l: Value = serde_json::from_str(&load(&strat.to_string(), "", &surf.to_string())).unwrap();
    assert!(l.get("refused").is_none(), "load: {l}");
    send(json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }));
    nx();
    send(json!({ "kind": "data", "id": "b1", "room": "market.x.bar", "time": 60_000, "body": [{ "close": 100.0 }] }));
    let buy = door_asks(&nx())[0]["id"].as_str().unwrap().to_string();
    send(door("d1", &buy, "done", Some("1")));
    let oco = door_asks(&nx())[0]["id"].as_str().unwrap().to_string();
    send(door("d2", &oco, "resting", None));
    nx();
    oco
}

#[test]
fn lost_oco_replaces_sized_held_even_when_block_wrote_numeric_qty() {
    let old = drive_to_resting_oco(json!({ "cel": "1.0" }));
    send(json!({ "kind": "venue_gone", "id": "g1", "gone": [{ "ask": old.clone(), "by_us": false }] }));
    let s = nx();
    let asks = door_asks(&s);
    assert_eq!(asks.len(), 1, "lost oco must emit one re-placement ask: {s}");
    let new_id = asks[0]["id"].as_str().unwrap().to_string();
    assert_ne!(new_id, old);
    assert_eq!(asks[0]["body"]["order"]["type"], "oco");
    assert_eq!(asks[0]["body"]["order"]["qty"], "held", "re-placed oco must be sized \"held\": {s}");
    let saved_asks = s["save"]["missions"]["1"]["asks"].clone();
    assert!(saved_asks.get(&old).is_none(), "old oco ask forgotten: {saved_asks}");
    assert!(saved_asks.get(&new_id).is_some(), "new oco ask recorded: {saved_asks}");
}

#[test]
fn lost_oco_by_us_is_not_replaced() {
    let old = drive_to_resting_oco(json!("held"));
    send(json!({ "kind": "venue_gone", "id": "g1", "gone": [{ "ask": old.clone(), "by_us": true }] }));
    let s = nx();
    assert!(door_asks(&s).is_empty(), "by_us=true must not re-place oco: {s}");
}
