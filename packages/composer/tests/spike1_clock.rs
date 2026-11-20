//! Spike 1 of build plan 6.6b: is a deadline on clock.1s exact enough? An ask ends on the first clock.1s tick whose time is
//! at or past its deadline (overview rule 11; runtime rule 11). The composer's own clock is the tick's time, so inside the
//! composer the decision is at most one tick late. The tick can also be delivered late. This runs the composer in-process
//! with ticks one second apart, and a 20-second ask whose deadline falls just after a tick, then adds the delivery lateness
//! the spec's spike gives (0 to 1,500 ms). The result is printed, and the rule it decides is recorded in the 6.6a report.
use agentix_composer::{load, next, take};
use serde_json::{json, Value};

fn strategy() -> Value {
    json!({
        "agentix": 1, "name": "spike1-clock", "directions": "A 20-second ask, and the clock decides it.",
        "explore": { "every": "1h" },
        "connections": { "venue": { "trade": "binance", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] } },
        "tree": { "id": "t_136", "type": "line", "title": "t", "children": [
            { "id": "t_137", "type": "order", "title": "buy", "via": "venue", "bound": "once",
              "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" } },
              "ask": { "deadline": "20s", "catch": "up" } },
            { "id": "t_138", "type": "order", "title": "stop", "via": "venue", "bound": "once",
              "fields": { "side": "sell", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "1.0" } },
              "ask": { "deadline": "1h", "catch": "up" } }
        ] }
    })
}

fn call_next() -> Value {
    serde_json::from_str(&next()).unwrap()
}

fn tick(time: i64) {
    let refused = take(&json!({ "kind": "clock", "id": format!("t{time}"), "room": "clock.1s", "time": time }).to_string());
    assert!(refused.is_empty(), "{refused}");
}

#[test]
fn spike1_a_deadline_on_clock_1s_is_decided_on_the_first_tick_past_it() {
    let loaded: Value = serde_json::from_str(&load(&strategy().to_string(), "", "")).unwrap();
    assert!(loaded.get("refused").is_none(), "{loaded}");
    // The ask starts at 1 ms, so its deadline is 20,001 ms: one millisecond past a tick.
    tick(1);
    assert_eq!(call_next()["answer"], "idle");
    assert!(take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string()).is_empty());
    let started = call_next();
    assert_eq!(started["outbox"][0]["block"], "1.1", "{started}");
    let deadline = started["save"]["missions"]["1"]["mission"]["blocks"]["t_137"]["out"]["deadline_at"].as_i64().unwrap();
    assert_eq!(deadline, 20_001, "{started}");

    let mut decided_at = None;
    for time in (1_000..=21_000).step_by(1_000) {
        tick(time);
        let answer = call_next();
        if answer["answer"] == "commit" && answer["outbox"].as_array().is_some_and(|o| o.iter().any(|a| a["to"] == "scout")) {
            decided_at = Some(time);
            break;
        }
        assert_eq!(answer["answer"], "idle", "at {time} ms no ask is due yet: {answer}");
    }
    let decided_at = decided_at.expect("the ask is decided by 21,000 ms");
    assert_eq!(decided_at, 21_000, "the first tick at or past 20,001 ms");

    // In the composer's own time the decision is 999 ms past the deadline. Delivery adds 0 to 1,500 ms, so the worst case
    // in wall time is 999 + 1,500 = 2,499 ms: more than the 2 seconds the plan's spike asks about, so it is reported.
    let composer_late = decided_at - deadline;
    let delivery_late_max = 1_500;
    let worst_wall = composer_late + delivery_late_max;
    println!("spike 1: decided at {decided_at} ms for a deadline of {deadline} ms; composer lateness {composer_late} ms; with delivery up to {delivery_late_max} ms, worst {worst_wall} ms");
    assert_eq!(composer_late, 999);
    assert_eq!(worst_wall, 2_499);
}
