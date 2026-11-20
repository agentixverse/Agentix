//! A store typed from the surface refuses a write of the wrong type as the block's error,
//! and a fitting write passes (overview rule 18).
use agentix_composer::{cycle::Program, shapes};
use serde_json::{json, Value};

fn strategy() -> Value {
    json!({
        "agentix": 1,
        "name": "store-surface",
        "directions": "test",
        "explore": { "every": "1h" },
        "connections": {
            "r": { "room": "test.room", "last": 1, "wake": "each" }
        },
        "tree": {
            "type": "line", "title": "t", "id": "n_1",
            "children": [
                { "type": "logic", "title": "keep", "id": "n_1_1",
                  "pass": "true", "bound": { "max": 10 }, "keep": { "peak": "r.body[0].v" } }
            ]
        }
    })
}

fn surface() -> Value {
    json!({
        "rooms": {
            "test.room": {
                "body": {
                    "type": "object",
                    "properties": { "v": { "type": "number", "minimum": 50.0 } },
                    "required": ["v"]
                }
            }
        },
        "tools": {},
        "trading": {}
    })
}

fn data(id: &str, v: f64) -> shapes::Event {
    serde_json::from_value(json!({ "kind": "data", "id": id, "room": "test.room", "time": 1000, "body": [{ "v": v }] })).unwrap()
}

fn mission(id: &str, n: i64) -> shapes::Event {
    serde_json::from_value(json!({ "kind": "connection", "id": id, "connection": "mission", "body": { "mission": n } })).unwrap()
}

fn commit(program: &mut Program) -> Value {
    match program.next() {
        shapes::Answer::Commit(c) => serde_json::to_value(&c).unwrap(),
        other => panic!("expected a commit, got {other:?}"),
    }
}

#[test]
fn a_store_typed_from_a_room_refuses_a_write_below_its_minimum() {
    // proves: composer/overview.18
    let doc = strategy();
    let surf = surface();
    let checked: Value = serde_json::from_str(&agentix_composer::check(&doc.to_string(), &surf.to_string())).unwrap();
    assert_eq!(checked["passed"], true, "save passes: {checked}");
    let mut program = Program::load(&doc, &Value::Null, &surf).expect("load with the surface");
    program.take(data("d1", 60.0));
    program.take(mission("m1", 1));
    let first = commit(&mut program);
    assert_eq!(first["save"]["missions"]["1"]["mission"]["blocks"]["n_1_1"]["store"]["peak"], json!(60.0), "{first}");
    program.take(data("d2", 2.0));
    let second = commit(&mut program);
    assert_eq!(second["save"]["missions"]["1"]["mission"]["blocks"]["n_1_1"]["store"]["peak"], json!(60.0), "the old value stays: {second}");
    let trace = second["trace"]["notes"].to_string() + &second["trace"]["lines"].to_string();
    assert!(trace.contains("peak") && trace.contains("50"), "the trace names the store and the rule: {second}");
}

#[test]
fn a_fitting_store_write_passes() {
    // proves: composer/overview.18
    let doc = strategy();
    let surf = surface();
    let mut program = Program::load(&doc, &Value::Null, &surf).expect("load with the surface");
    program.take(data("d1", 60.0));
    program.take(mission("m1", 1));
    let first = commit(&mut program);
    assert_eq!(first["save"]["missions"]["1"]["mission"]["blocks"]["n_1_1"]["store"]["peak"], json!(60.0), "{first}");
}
