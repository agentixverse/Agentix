//! The master's review 2 of 3 on 6.5, 6.3c and 6.3: each finding's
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

/// The example with block 1.1's `pass` replaced.
fn guard(pass: &str) -> Value {
    let (mut doc, surface) = example();
    doc["tree"]["children"][0]["pass"] = json!(pass);
    answer(&doc, &surface)
}

fn refused(a: &Value, because: &str) -> bool {
    a["passed"] == false && a["refusals"].as_array().unwrap().iter().any(|r| r["reason"].as_str().unwrap().contains(because))
}

#[track_caller]
fn assert_refused(a: &Value, because: &str) {
    assert!(refused(a, because), "wants a refusal saying {because:?}: {a}");
}

#[test]

#[test]
fn issue_6_3c_an_input_is_checked_by_its_full_type() {
    // proves: composer/connections.5
    for input in [
        "{'values': ['a', 'b'], 'period': 50}",
        "{'values': sol.range, 'period': 50}",
        "sol.latest.body",
        "[{'values': [1.0], 'period': 50}, {'nope': true}][0]",
        "(sol.latest.body.close > 0.0 ? [{'nope': true}] : [{'nope': true}])[0]",
    ] {
        let (mut doc, surface) = example();
        doc["connections"]["sma50"]["input"] = json!(input);
        assert_refused(&answer(&doc, &surface), "sma50's input");
    }
    let (mut doc, surface) = example();
    doc["connections"]["sma50"]["input"] = json!("{'values': sol.range.map(b, b.body.close), 'period': 50}");
    assert_eq!(answer(&doc, &surface)["passed"], true);
}

#[test]
fn note_6_5_joined_lists_count_their_sizes() {
    // proves: composer/cel.8
    use agentix_composer::formula;
    let joined = vec!["sol.range"; 60].join(" + ");
    let f = formula::compile(&format!("({joined}).map(b, b.body.close).size() > 0")).unwrap();
    let cost = f.cost(&[("sol".to_string(), 200)].into_iter().collect(), &[]);
    assert!(cost >= 12_000, "60 lists of 200 loop 12,000 items, counted {cost}");
}

#[test]
fn note_6_3c_a_store_that_reads_only_itself_is_refused() {
    // proves: composer/connections.3
    let (mut doc, surface) = example();
    for keep in ["self.store.a == self.store.a", "self.store.a", "[self.store.a][0]"] {
        doc["tree"]["children"][0]["keep"] = json!({ "a": keep });
        assert_refused(&answer(&doc, &surface), "reads only itself, so it never holds a value");
    }
    doc["tree"]["children"][0]["keep"] = json!({ "n": "has(self.store.n) ? self.store.n + 1.0 : 0.0" });
    assert_eq!(answer(&doc, &surface)["passed"], true);
}

#[test]
fn note_6_3_each_over_a_room_with_no_lists() {
    // proves: composer/connections.14
    let (mut doc, surface) = example();
    doc["tree"]["children"][3]["each"] = json!("news");
    let a = answer(&doc, &surface);
    assert_refused(&a, "each names news, which has no asset lists to copy over");
    assert_eq!(a["refusals"].as_array().unwrap().len(), 1, "{a}");
}

#[test]
fn note_6_3_asks_scout_names_a_value_the_scout_sets() {
    // proves: composer/connections.14
    let (mut doc, surface) = example();
    doc["connections"]["size"] = json!({ "value": { "type": "number" }, "set_by": "written", "is": 100 });
    assert_refused(&answer(&doc, &surface), "asks_scout names size, which is written");
}
