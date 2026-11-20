//! The faults of 2026-11-07 that end with the reflex (build plan 6.8c). Each case proves, on the composer, the rule the
//! reflex broke. Faults 2 and 10 are proved by cases already here: `an_order_in_a_copy_trades_its_own_coin`
//! (cases.rs) and "a late answer from the scout is a no" (spec cases, blocks.json).
use agentix_composer::{cycle::Program, shapes};
use serde_json::{json, Value};

fn strategy(room: &str) -> Value {
    json!({
        "agentix": 1,
        "name": "faults",
        "directions": "test",
        "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": room, "last": 3, "wake": "each" },
            "venue": { "trade": "binance", "mode": "spot", "assets": ["binance:BTC", "binance:USDT"] }
        },
        "tree": {
            "type": "line", "title": "t", "id": "n_1",
            "children": [
                { "type": "order", "title": "buy", "via": "venue", "bound": "once",
                  "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" },
                             "stop_loss": { "trigger_price": { "cel": "1.0" } } },
                  "ask": { "deadline": "1h", "catch": "up" }, "id": "n_1_1" }
            ]
        }
    })
}

fn mission(id: &str, n: i64) -> shapes::Event {
    serde_json::from_value(json!({ "kind": "connection", "id": id, "connection": "mission", "body": { "mission": n } })).expect("the mission event parses")
}

fn entries_of(program: &mut Program, m: i64) -> usize {
    match program.next() {
        shapes::Answer::Commit(c) => {
            let outbox = serde_json::to_value(&c.outbox).unwrap();
            outbox.as_array().unwrap().iter().filter(|a| a["to"] == "venue" && a["mission"] == m).count()
        }
        other => panic!("expected a commit, got {other:?}"),
    }
}

/// Fault 1: the reflex kept one `latestBars` for every deployment. A program is one deployment's, and inside it each
/// mission keeps its own block states: a `once` order that asked for mission 1 still asks for mission 2.
// proves: composer/missions.8
#[test]
fn fault_1_each_mission_keeps_its_own_block_states() {
    let mut program = Program::load(&strategy("market.binance.BTC-USDT.bar.1m"), &Value::Null, &Value::Null).expect("the strategy loads");
    program.take(mission("m1", 1));
    assert_eq!(entries_of(&mut program, 1), 1, "mission 1 asks once");
    program.take(mission("m2", 2));
    assert_eq!(entries_of(&mut program, 2), 1, "mission 2's once is its own, not mission 1's");
}

/// Fault 6: the reflex's `wanted()` ignored the reads a deployment was fitted with. A program subscribes to the rooms
/// of its own connections, and nothing else, so one deployment never hears what only another reads.
// proves: composer/runtime.14
#[test]
fn fault_6_a_program_subscribes_to_its_own_connections_rooms_only() {
    let a = Program::load(&strategy("market.binance.BTC-USDT.bar.1m"), &Value::Null, &Value::Null).expect("a loads");
    let b = Program::load(&strategy("market.binance.ETH-USDT.bar.1m"), &Value::Null, &Value::Null).expect("b loads");
    let rooms = |p: &Program| p.rooms().into_iter().map(|(r, _)| r).collect::<Vec<_>>();
    assert_eq!(rooms(&a), vec!["clock.1s".to_string(), "market.binance.BTC-USDT.bar.1m".to_string()]);
    assert_eq!(rooms(&b), vec!["clock.1s".to_string(), "market.binance.ETH-USDT.bar.1m".to_string()]);
    assert_eq!(a.rooms().into_iter().find(|(r, _)| r.starts_with("market")).map(|(_, last)| last), Some(3), "it asks for the `last` its connection names");
}
