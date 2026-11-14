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
    assert!(passed.outbox.iter().all(|a| a.to == agentix_composer::shapes::To::Journal), "no entry without a price for its stop: {:?}", passed.outbox);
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
