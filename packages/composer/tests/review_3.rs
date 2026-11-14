//! The master's review 3 of 3 on 6.3c: each finding's
//! probe, through `check(file, surface)` on trend-trade, the strategy file page's example on its surface.
use agentix_composer::check;
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;

fn example() -> (Value, Value) {
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../spec/cases/connections.json");
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
    (cases[0]["check"]["strategy"].clone(), cases[0]["check"]["surface"].clone())
}

fn answer(doc: &Value, surface: &Value) -> Value {
    serde_json::from_str(&check(&doc.to_string(), &surface.to_string())).unwrap()
}

fn refused(a: &Value, because: &str) -> bool {
    a["passed"] == false && a["refusals"].as_array().unwrap().iter().any(|r| r["reason"].as_str().unwrap().contains(because))
}

/// The example with sma50's tool input schema changed, and sma50's input written.
fn with_input(tool_input: Value, input: &str) -> Value {
    let (mut doc, mut surface) = example();
    surface["tools"]["indicators.sma"]["input"] = tool_input;
    doc["connections"]["sma50"]["input"] = json!(input);
    answer(&doc, &surface)
}

fn sma(period: Value) -> Value {
    json!({ "type": "object", "properties": { "values": { "type": "array", "items": { "type": "number" } }, "period": period }, "required": ["values", "period"] })
}

const GOOD: &str = "{'values': sol.range.map(b, b.body.close), 'period': 50}";

#[test]
fn the_tools_schema_is_read_through_types_rs() {
    // proves: composer/connections.5
    let text = "{'values': sol.range.map(b, b.body.close), 'period': 'x'}";
    for period in [json!({ "type": ["integer", "null"] }), json!({ "anyOf": [{ "type": "integer" }, { "type": "null" }] }), json!({ "enum": [14, 50] })] {
        let a = with_input(sma(period.clone()), text);
        assert!(refused(&a, "sma50's input"), "period {period}: {a}");
        assert_eq!(with_input(sma(period.clone()), GOOD)["passed"], true, "period {period} with 50");
    }
    let a = with_input(sma(json!({ "enum": [14, 50] })), "{'values': sol.range.map(b, b.body.close), 'period': 20}");
    assert!(refused(&a, "sma50's input"), "20 isn't one of 14, 50: {a}");
    let all = json!({ "allOf": [sma(json!({ "type": "integer" }))] });
    assert!(refused(&with_input(all.clone(), "{'nope': true}"), "sma50's input"));
    assert_eq!(with_input(all, GOOD)["passed"], true);
}

#[test]
fn a_field_counts_as_given_only_if_its_schema_requires_it() {
    // proves: composer/connections.5
    let score = json!({ "type": "object", "properties": { "score": { "type": "number" } }, "required": ["score"] });
    let a = with_input(score, "news.latest.body");
    assert!(refused(&a, "sma50's input"), "news's score isn't required: {a}");
}

#[test]
fn no_wrong_refusals_an_extra_key_and_an_empty_list() {
    // proves: composer/connections.5
    let a = with_input(sma(json!({ "type": "integer" })), "{'values': sol.range.map(b, b.body.close), 'period': 50, 'extra': 1.0}");
    assert_eq!(a["passed"], true, "{a}");
    let a = with_input(sma(json!({ "type": "integer" })), "{'values': [], 'period': 50}");
    assert_eq!(a["passed"], true, "{a}");
    let mut closed = sma(json!({ "type": "integer" }));
    closed["additionalProperties"] = json!(false);
    assert!(refused(&with_input(closed, "{'values': sol.range.map(b, b.body.close), 'period': 50, 'extra': 1.0}"), "extra"));
}

#[test]
fn a_mixed_union_in_an_input_fits_any_branch() {
    // proves: composer/connections.5
    let mixed = json!({ "anyOf": [{ "type": "number" }, { "type": "string" }] });
    for period in ["50", "'fifty'"] {
        let a = with_input(sma(mixed.clone()), &format!("{{'values': sol.range.map(b, b.body.close), 'period': {period}}}"));
        assert_eq!(a["passed"], true, "period {period}: {a}");
    }
    let a = with_input(sma(mixed), "{'values': sol.range.map(b, b.body.close), 'period': true}");
    assert!(refused(&a, "sma50's input"), "a bool fits neither: {a}");
}
