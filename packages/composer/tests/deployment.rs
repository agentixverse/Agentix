//! The deployment's state reaches the composer as a newest-wins event (overview rule 14).
//! A paused deployment holds a new entry but still runs an exit; the newest event wins.
use agentix_composer::{cycle::Program, shapes};
use serde_json::{json, Value};

fn strategy() -> Value {
    json!({
        "agentix": 1,
        "name": "deployment-test",
        "directions": "test",
        "explore": { "every": "1h" },
        "connections": {
            "venue": { "trade": "binance", "mode": "spot", "assets": ["binance:BTC", "binance:USDT"] }
        },
        "tree": {
            "type": "line", "title": "t", "id": "n_1",
            "children": [
                { "type": "all", "title": "trade", "id": "n_1_1", "children": [
                    { "type": "order", "title": "buy", "via": "venue", "bound": "once",
                      "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" },
                                 "stop_loss": { "trigger_price": { "cel": "1.0" } } },
                      "ask": { "deadline": "1h", "catch": "up" }, "id": "n_1_1_1" },
                    { "type": "order", "title": "sell", "via": "venue", "bound": "once",
                      "fields": { "side": "sell", "type": "market", "qty": { "cel": "1.0" } },
                      "ask": { "deadline": "1h", "catch": "up" }, "id": "n_1_1_2" }
                ] }
            ]
        }
    })
}

fn deployment(id: &str, state: &str) -> shapes::Event {
    serde_json::from_value(json!({ "kind": "deployment", "id": id, "state": state })).expect("the deployment event parses")
}

fn mission(id: &str, n: i64) -> shapes::Event {
    serde_json::from_value(json!({ "kind": "connection", "id": id, "connection": "mission", "body": { "mission": n } })).expect("the mission event parses")
}

fn commit_outbox(program: &mut Program) -> Value {
    match program.next() {
        shapes::Answer::Commit(c) => serde_json::to_value(&c.outbox).unwrap(),
        other => panic!("expected a commit, got {other:?}"),
    }
}

#[test]
fn a_paused_deployment_refuses_a_new_entry_and_still_runs_an_exit() {
    // proves: composer/overview.14, composer/blocks/order.4
    let doc = strategy();
    let mut program = Program::load(&doc, &Value::Null, &Value::Null).expect("the strategy loads");
    program.take(deployment("d1", "paused"));
    program.take(mission("m1", 1));
    let outbox = commit_outbox(&mut program);
    let asks: Vec<&Value> = outbox.as_array().unwrap().iter().collect();
    assert!(asks.iter().any(|a| a["block"] == "1.1·2" && a["to"] == "venue"), "the exit still asks the door: {outbox}");
    assert!(!asks.iter().any(|a| a["block"] == "1.1·1" && a["to"] == "venue"), "the entry is held while paused: {outbox}");
}

#[test]
fn the_newest_deployment_event_wins() {
    // proves: composer/overview.14
    let doc = strategy();
    let mut program = Program::load(&doc, &Value::Null, &Value::Null).expect("the strategy loads");
    program.take(deployment("d1", "paused"));
    program.take(deployment("d2", "deployed"));
    program.take(mission("m1", 1));
    let outbox = commit_outbox(&mut program);
    assert!(outbox.as_array().unwrap().iter().any(|a| a["block"] == "1.1·1" && a["to"] == "venue"), "deployed wins, so the entry asks: {outbox}");

    let mut program = Program::load(&doc, &Value::Null, &Value::Null).expect("the strategy loads");
    program.take(deployment("d1", "deployed"));
    program.take(deployment("d2", "paused"));
    program.take(mission("m1", 2));
    let outbox = commit_outbox(&mut program);
    assert!(!outbox.as_array().unwrap().iter().any(|a| a["block"] == "1.1·1" && a["to"] == "venue"), "paused wins, so the entry is held: {outbox}");
}
