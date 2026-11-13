//! Runs every strategy case file in packages/spec/cases through `check`, and holds the hand-written `Event`
//! and `Answer` to their schemas.
//!
//! A case `refused_by: "schema"` is refused here. A case refused by the zod source alone, or by a check a
//! later step makes (`refused_by: "source"` or `"check"`), passes the schema, so it passes here too until
//! its step: two titles alike is 6.4a's, an `if` with no `else` 6.6b's, the `each` checks 6.3's.
// proves: composer/strategy-file.3, composer/strategy-file.4, composer/strategy-file.5
use agentix_composer::{check, file, shapes};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;

fn spec() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../spec")
}

#[test]
fn every_strategy_case() {
    let mut files: Vec<_> = fs::read_dir(spec().join("cases"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.file_name().unwrap().to_string_lossy().starts_with("strategy-"))
        .collect();
    files.sort();
    assert_eq!(files.len(), 4, "the four strategies of build plan 6.1a");
    let (mut n, mut wrong) = (0, vec![]);
    for path in files {
        let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        for c in cases {
            n += 1;
            let answer: Value = serde_json::from_str(&check(&c["strategy"].to_string(), "{}")).unwrap();
            let schema_refuses = c["refused_by"] == "schema";
            if answer["passed"] == schema_refuses {
                wrong.push(format!("{}: {}: {answer}", path.file_name().unwrap().to_string_lossy(), c["name"]));
            }
        }
    }
    assert!(n >= 37, "{n} cases");
    assert!(wrong.is_empty(), "{wrong:#?}");
}

#[test]
fn an_unknown_field_is_refused_with_its_block() {
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/strategy-trend-trade.json")).unwrap()).unwrap();
    let case = cases.iter().find(|c| c["name"] == "a block with a field the schema doesn't know").expect("the case is there");
    let answer: Value = serde_json::from_str(&check(&case["strategy"].to_string(), "{}")).unwrap();
    assert_eq!(answer["passed"], false);
    let refusals = answer["refusals"].as_array().unwrap();
    assert_eq!(refusals.len(), 1, "{refusals:#?}");
    assert_eq!(refusals[0]["block"], "1.1");
    assert!(refusals[0]["reason"].as_str().unwrap().contains("colour"), "{refusals:#?}");
}

#[test]
fn a_file_that_is_not_json_is_refused() {
    let answer: Value = serde_json::from_str(&check("{ not json", "{}")).unwrap();
    assert_eq!(answer["passed"], false);
    assert_eq!(answer["refusals"][0]["block"], Value::Null);
}

#[test]
fn numbers_come_from_the_place_in_the_tree() {
    // proves: composer/strategy-file.5
    let doc = json!({ "tree": { "type": "line", "children": [
        { "type": "logic" },
        { "type": "if", "children": [ { "guard": "x", "children": [ { "type": "order" } ] }, { "children": [ { "type": "order" } ] } ] },
        { "type": "all", "children": [ { "type": "order" }, { "type": "line", "children": [ { "type": "logic" } ] } ] }
    ] } });
    for (pointer, number) in [
        ("/tree", "1"),
        ("/tree/children/0/pass", "1.1"),
        ("/tree/children/1/children/0/guard", "1.2a"),
        ("/tree/children/1/children/1/children/0/fields", "1.2b.1"),
        ("/tree/children/2/children/0/fields", "1.3·1"),
        ("/tree/children/2/children/1/children/0/pass", "1.3·2.1"),
    ] {
        assert_eq!(file::number_at(&doc, pointer).as_deref(), Some(number), "{pointer}");
    }
    assert_eq!(file::number_at(&doc, "/connections/sol"), None);
}

#[test]
fn a_refusal_under_an_if_at_the_top_fits_the_answer_schema() {
    // regime-switch's `if` made the whole tree, so its branches are 1a and 1b, and an unknown field on the
    // first block of the first branch is refused at 1a.1. The answer must fit composer.check's own schema.
    fn find_if(node: &Value) -> Option<Value> {
        if node["type"] == "if" { return Some(node.clone()); }
        node["children"].as_array()?.iter().find_map(find_if)
    }
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/strategy-regime-switch.json")).unwrap()).unwrap();
    let mut strategy = cases.iter().find(|c| c["refused_by"].is_null()).expect("a passing case")["strategy"].clone();
    strategy["tree"] = find_if(&strategy["tree"]).expect("regime-switch has an if");
    let first: Value = serde_json::from_str(&check(&strategy.to_string(), "{}")).unwrap();
    assert_eq!(first["passed"], true, "the if alone passes: {first}");
    strategy["tree"]["children"][0]["children"][0]["colour"] = json!("red");
    let answer: Value = serde_json::from_str(&check(&strategy.to_string(), "{}")).unwrap();
    assert_eq!(answer["passed"], false);
    assert_eq!(answer["refusals"][0]["block"], "1a.1", "{answer}");
    let schema: Value = serde_json::from_str(&fs::read_to_string(spec().join("schemas/composer.check.schema.json")).unwrap()).unwrap();
    let (mut schemas, mut compiler) = (boon::Schemas::new(), boon::Compiler::new());
    compiler.add_resource("s.json", schema).unwrap();
    let index = compiler.compile("s.json", &mut schemas).unwrap();
    assert!(schemas.validate(&answer, index).is_ok(), "check's answer fits its schema: {answer}");
}

/// The hand-written types accept what their schema accepts, and refuse what a wrong field, tag or missing
/// field breaks.
fn agrees<T: serde::de::DeserializeOwned>(schema: &str, samples: &[(Value, bool)]) {
    let schema: Value = serde_json::from_str(&fs::read_to_string(spec().join(format!("schemas/{schema}.schema.json"))).unwrap()).unwrap();
    let (mut schemas, mut compiler) = (boon::Schemas::new(), boon::Compiler::new());
    compiler.add_resource("s.json", schema).unwrap();
    let index = compiler.compile("s.json", &mut schemas).unwrap();
    for (sample, fits) in samples {
        assert_eq!(schemas.validate(sample, index).is_ok(), *fits, "the schema on {sample}");
        assert_eq!(serde_json::from_value::<T>(sample.clone()).is_ok(), *fits, "the Rust type on {sample}");
    }
}

#[test]
fn event_agrees_with_its_schema() {
    agrees::<shapes::Event>("composer.event", &[
        (json!({ "kind": "data", "id": "e1", "room": "market.binance.x.bar.1h", "items": [{ "id": "1", "time": 1, "body": { "close": 1.0 } }] }), true),
        (json!({ "kind": "data", "id": "e1", "room": "r", "error": { "kind": "venue_down", "message": "x" } }), true),
        (json!({ "kind": "door", "id": "e2", "ask": "a1", "status": "resting" }), true),
        (json!({ "kind": "clock", "id": "e3", "room": "clock.1s", "time": 1793106000000_i64 }), true),
        (json!({ "kind": "agent", "id": "e4", "mission": 7, "tool": "fill", "input": { "value": 80 } }), true),
        (json!({ "kind": "edit", "id": "e5", "mission": 7, "tool": "set", "input": {} }), true),
        (json!({ "kind": "mission", "id": "e6", "mission": 32 }), true),
        (json!({ "kind": "mission", "id": "e6", "mission": 32, "colour": "red" }), false),
        (json!({ "kind": "rumour", "id": "e7" }), false),
        (json!({ "kind": "door", "id": "e2", "ask": "a1", "status": "maybe" }), false),
        (json!({ "kind": "agent", "id": "e4", "mission": 7, "tool": "fill" }), false),
    ]);
}

#[test]
fn answer_agrees_with_its_schema() {
    agrees::<shapes::Answer>("composer.answer", &[
        (json!({ "answer": "idle" }), true),
        (json!({ "answer": "gather", "calls": [{ "connection": "sma50", "tool": "indicators.sma", "input": {}, "deadline_ms": 2000 }] }), true),
        (json!({ "answer": "commit", "save": { "any": "thing" }, "outbox": [{ "id": "k", "mission": 1, "block": "1.2", "to": "door", "body": {} }] }), true),
        (json!({ "answer": "idle", "extra": 1 }), false),
        (json!({ "answer": "commit", "save": {}, "outbox": [{ "id": "k", "mission": 1, "block": "1.2", "to": "nowhere", "body": {} }] }), false),
        (json!({ "answer": "sleep" }), false),
    ]);
}

#[test]
fn the_generated_shapes_read_the_example_strategy() {
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/strategy-trend-trade.json")).unwrap()).unwrap();
    let strategy: shapes::strategy::TheStrategyFile = serde_json::from_value(cases[0]["strategy"].clone()).expect("typify's structs read trend-trade");
    assert_eq!(serde_json::to_value(&strategy).unwrap()["name"], "trend-trade");
}
