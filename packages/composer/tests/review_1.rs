//! The master's review 1 of 3 on 6.5, 6.3c and 6.3 (context/reports/6.5.md, 6.3c.md, 6.3.md): each finding's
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
fn the_example_passes() {
    let (doc, surface) = example();
    assert_eq!(answer(&doc, &surface)["passed"], true);
}

#[test]
fn finding_1_flatten_counts_inner_lists() {
    // proves: composer/cel.8
    let a = guard("sol.range.map(a, sol.range).flatten().map(a, sol.range).flatten().map(a, sol.range).flatten().size() > 0");
    assert_refused(&a, "over the limit");
}

#[test]
fn finding_2_dyn_never_satisfies_a_wanted_type() {
    // proves: composer/cel.3, composer/cel.7
    for f in ["dyn(sol.latest.body.close)", "dyn(sol.latest).body.clos > 1.0", "dyn(sol.latest.body.close) + 2 > 1.0"] {
        assert_refused(&guard(f), "dyn");
    }
    let (mut doc, surface) = example();
    doc["tree"]["children"][2]["fields"]["qty"] = json!({ "cel": "dyn('abc')" });
    assert_refused(&answer(&doc, &surface), "dyn");
    assert_refused(&guard("{'a': 1.0, 'b': true}['a'] > 1.0"), "mixes");
    assert_refused(&guard("[sol.latest.body.close, 'a'][0] > 1.0"), "mixes");
}

#[test]
fn finding_3_a_store_that_cant_be_kept_is_refused() {
    // proves: composer/connections.3
    let (mut doc, surface) = example();
    doc["tree"]["children"][0]["keep"] = json!({ "a": "timestamp('2020-01-01T00:00:00Z')" });
    let a = answer(&doc, &surface);
    assert_refused(&a, "1.1 keeps a");
    assert!(!a.to_string().contains("x-agx-refused"), "{a}");
    doc["tree"]["children"][0]["keep"] = json!({ "a": "dyn(1.0)" });
    assert_refused(&answer(&doc, &surface), "dyn");
}

#[test]
fn finding_4_a_cycle_nothing_anchors_is_refused() {
    // proves: composer/connections.3
    let (mut doc, surface) = example();
    doc["tree"]["children"][0]["keep"] = json!({ "a": "self.store.a" });
    assert_refused(&answer(&doc, &surface), "1.1 a reads only itself, so it never holds a value");
    doc["tree"]["children"][0]["keep"] = json!({ "a": "self.store.b", "b": "self.store.a" });
    assert_refused(&answer(&doc, &surface), "read only each other, so they never hold a value");
    // Anchored: only a number settles it.
    doc["tree"]["children"][0]["keep"] = json!({ "n": "has(self.store.n) ? self.store.n + 1.0 : 0.0" });
    assert_eq!(answer(&doc, &surface)["passed"], true);
}

#[test]
fn finding_5_flatten_keeps_a_literals_item_type() {
    let a = guard("[sol.range, sol.range].flatten().exists(b, b.body.close > 1.0)");
    assert_eq!(a["passed"], true, "{a}");
}

#[test]
fn finding_6_every_branch_of_an_input_is_checked() {
    // proves: composer/connections.5
    for op in [">=", "<"] {
        let (mut doc, surface) = example();
        doc["connections"]["sma50"]["input"] = json!(format!("sol.latest.body.close {op} 0.0 ? {{'values': sol.range.map(b, b.body.close), 'period': 50}} : {{'nope': true}}"));
        assert_refused(&answer(&doc, &surface), "sma50's input");
    }
}

#[test]
fn finding_7_a_written_value_fits_its_schema() {
    // proves: composer/connections.3
    for is in [json!("text"), json!(500)] {
        let (mut doc, surface) = example();
        doc["connections"]["size"] = json!({ "value": { "type": "number", "maximum": 150 }, "set_by": "written", "is": is });
        assert_refused(&answer(&doc, &surface), "size");
    }
    let (mut doc, surface) = example();
    doc["connections"]["size"] = json!({ "value": { "type": "number", "minimum": 50, "maximum": 10 }, "set_by": "scout" });
    assert_refused(&answer(&doc, &surface), "no value fits");
    doc["connections"]["size"] = json!({ "value": { "type": "number", "maximum": 150, "default": 200 }, "set_by": "scout" });
    assert_refused(&answer(&doc, &surface), "default");
}

#[test]
fn finding_8_a_block_names_a_connection_of_the_right_kind() {
    // proves: composer/connections.14
    let (base, surface) = example();
    let probes: [(&str, Value, &str); 6] = [
        ("/tree/children/2/via", json!("nope"), "via names nope"),
        ("/tree/children/2/via", json!("sol"), "via names sol"),
        ("/tree/children/3/children/2/children/0/on", json!("nope"), "on names nope"),
        ("/tree/children/3/children/2/children/0/on", json!("size"), "on names size"),
        ("/tree/children/1/asks_scout", json!("nope"), "asks_scout names nope"),
        ("/tree/children/3/each", json!("size"), "each names size"),
    ];
    for (at, v, because) in probes {
        for s in [surface.clone(), json!({})] {
            let mut doc = base.clone();
            let (parent, key) = at.rsplit_once('/').unwrap();
            doc.pointer_mut(parent).unwrap()[key] = v.clone();
            let a = answer(&doc, &s);
            assert_refused(&a, because);
            assert!(!a.to_string().contains("leave `assets` off"), "{because}: {a}");
        }
    }
}

#[test]
fn notes_one_refusal_per_cause_and_wording() {
    // One refusal per cause: the file check and the surface check don't both give it.
    for f in ["foo(1.0)", "sol.latest.body.close > 9007199254740993"] {
        let a = guard(f);
        assert_eq!(a["refusals"].as_array().unwrap().len(), 1, "{f}: {a}");
    }
    let (mut doc, surface) = example();
    doc["connections"]["size"] = json!({ "value": {}, "set_by": "scout" });
    let a = answer(&doc, &surface);
    assert_eq!(a["refusals"].as_array().unwrap().len(), 1, "an empty value schema is one cause: {a}");
    assert_refused(&a, "size's value schema");
    assert_refused(&guard("sol.range.map(b, b.body.close).sum() / size(sol.range) > 1.0"), "size() is a whole number: write double(size(…))");
    assert_refused(&guard("sol.latest.body.close in [1, 2]"), "write 1.0, 2.0");
    // A raw string is a string.
    let a = guard(r#"r"\d" != "" && sol.latest.body.close > 1.0"#);
    assert_eq!(a["passed"], true, "{a}");
}
