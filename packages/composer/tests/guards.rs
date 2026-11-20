//! The guards on an entry that 6.6b builds here. Overview rule 12: an entry needs a stop whose price can be worked out,
//! checked before it is sent. In memory: the send is the host's, 6.8b's.
use agentix_composer::{block::{Mission, State, Step}, formula::Programs, group, tree};
use serde_json::{json, Value};

/// An entry, then the stop that guards it: the stop's price is `x - 2.0`.
fn entry_then_stop() -> Value {
    json!({ "tree": { "type": "line", "title": "t", "children": [
        { "type": "order", "title": "buy", "via": "venue", "bound": "once",
          "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" } },
          "ask": { "deadline": "1h", "catch": "up" } },
        { "type": "order", "title": "stop", "via": "venue", "bound": "once",
          "fields": { "side": "sell", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "x - 2.0" } },
          "ask": { "deadline": "1h", "catch": "up" } }
    ] } })
}

fn pass(doc: &Value, names: Value) -> (Mission, group::Passed) {
    let tree = tree::read(doc).unwrap();
    let mut mission = Mission::new(1, &tree);
    let step: Step = serde_json::from_value(json!({ "event": "e1", "names": names })).unwrap();
    let passed = group::pass(doc, &tree, &Programs::default(), &mut mission, &step);
    (mission, passed)
}

#[test]
fn an_entry_is_sent_when_the_price_of_its_stop_can_be_worked_out() {
    // proves: composer/overview.12
    let (mission, passed) = pass(&entry_then_stop(), json!({ "x": 10.0 }));
    assert_eq!(passed.outbox.len(), 1, "{:?}", passed.trace);
    assert_eq!(passed.outbox[0].body.pointer("/order/side"), Some(&json!("buy")), "{:?}", passed.outbox);
    assert_eq!(mission.state("1.1"), State::Waiting, "{:?}", passed.trace);
}

#[test]
fn an_entry_waits_while_the_price_of_its_stop_cannot_be_worked_out() {
    // proves: composer/overview.12
    let (mission, passed) = pass(&entry_then_stop(), json!({}));
    // No entry goes out; the can't say is journaled (overview rule 11), the one entry in the outbox.
    assert!(passed.outbox.iter().all(|a| a.to == agentix_composer::shapes::TO_JOURNAL), "no entry without a price for its stop: {:?}", passed.outbox);
    assert!(passed.outbox.iter().any(|a| a.body["type"] == "block.cant_say"), "the can't say is journaled: {:?}", passed.outbox);
    assert_eq!(mission.state("1.1"), State::Listening, "{:?}", passed.trace);
    assert!(passed.trace.iter().any(|line| line.contains("stop price")), "the hold is traced: {:?}", passed.trace);
}

#[test]
fn an_entry_with_no_stop_after_it_is_held_not_sent() {
    // proves: composer/overview.12
    let doc = json!({ "tree": { "type": "line", "title": "t", "children": [
        { "type": "order", "title": "buy", "via": "venue", "bound": "once",
          "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" } },
          "ask": { "deadline": "1h", "catch": "up" } }
    ] } });
    let (mission, passed) = pass(&doc, json!({ "x": 10.0 }));
    assert!(passed.outbox.is_empty(), "{:?}", passed.outbox);
    assert_eq!(mission.state("1.1"), State::Listening, "{:?}", passed.trace);
    assert!(passed.trace.iter().any(|line| line.contains("no stop")), "{:?}", passed.trace);
}

/// Copies of a buy, one per coin of `majors`, then a stop after the copies on each connection in `stops`.
fn copies_and_stops(stops: &[&str]) -> Value {
    let mut children = vec![json!({ "type": "line", "title": "per coin", "each": "majors", "children": [
        { "type": "order", "title": "buy", "via": "copy", "bound": "once", "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" } }, "ask": { "deadline": "1h", "catch": "up" } }
    ] })];
    for via in stops {
        children.push(json!({ "type": "order", "title": format!("stop {via}"), "via": via, "bound": "once",
            "fields": { "side": "sell", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "1.0" } },
            "ask": { "deadline": "1h", "catch": "up" } }));
    }
    json!({
        "connections": {
            "majors": { "room": "market.binance.{assets}.bar.1h", "assets": [["binance:SOL", "binance:USDT"], ["binance:ETH", "binance:USDT"]], "last": 200, "wake": "each" },
            "copy": { "trade": "binance", "mode": "spot" },
            "sol": { "trade": "binance", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] },
            "eth": { "trade": "binance", "mode": "spot", "assets": ["binance:ETH", "binance:USDT"] }
        },
        "tree": { "type": "line", "title": "t", "children": children }
    })
}

/// The two copies of `majors` the host gives a run: one coin each, in the order of the connection's lists.
fn sol_and_eth() -> Value {
    json!({ "majors": [
        { "word": "SOL", "names": {}, "assets": ["binance:SOL", "binance:USDT"] },
        { "word": "ETH", "names": {}, "assets": ["binance:ETH", "binance:USDT"] }
    ] })
}

/// One pass over `doc`, with the step's coins given.
fn pass_with_coins(doc: &Value, coins: Value) -> (Mission, group::Passed) {
    let tree = tree::read(doc).unwrap();
    let mut mission = Mission::new(1, &tree);
    let step: Step = serde_json::from_value(json!({ "event": "e1", "names": {}, "coins": coins })).unwrap();
    let passed = group::pass(doc, &tree, &Programs::default(), &mut mission, &step);
    (mission, passed)
}

#[test]
fn a_copy_whose_coin_no_stop_names_is_held_with_a_trace() {
    // proves: composer/overview.12, composer/groups/line.2
    let (_, passed) = pass_with_coins(&copies_and_stops(&["sol"]), sol_and_eth());
    let sent: Vec<_> = passed.outbox.iter().filter(|a| agentix_composer::shapes::is_door_to(&a.to)).collect();
    assert_eq!(sent.len(), 1, "only the SOL copy trades: {:?} {:?}", passed.outbox, passed.trace);
    assert_eq!(sent[0].body.get("coin"), Some(&json!(["binance:SOL", "binance:USDT"])), "{:?}", passed.outbox);
    assert!(passed.trace.iter().any(|line| line.contains("stop on another coin (binance:ETH/binance:USDT)")), "{:?}", passed.trace);
}

#[test]
fn a_stop_per_coin_sends_a_copy_on_each_coin() {
    // proves: composer/overview.12, composer/groups/line.2
    let (_, passed) = pass_with_coins(&copies_and_stops(&["sol", "eth"]), sol_and_eth());
    let sent: Vec<_> = passed.outbox.iter().filter(|a| agentix_composer::shapes::is_door_to(&a.to)).collect();
    assert_eq!(sent.len(), 2, "{:?} {:?}", passed.outbox, passed.trace);
    assert!(sent.iter().all(|a| a.body.get("coin").is_some()), "{:?}", passed.outbox);
}
