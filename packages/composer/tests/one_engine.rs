//! Build plan 6.3c's Done-when: one CEL engine, cel-core, checks and runs every formula, and `names` types
//! what a store keeps and what a selector finds.
use agentix_composer::check;
use agentix_composer::formula::{self, Name, Wants};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::fs;
use std::path::PathBuf;

fn spec() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../spec")
}

/// trend-trade on its surface, from the connections cases.
fn trend() -> (Value, Value) {
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/connections.json")).unwrap()).unwrap();
    let c = &cases.iter().find(|c| c["name"] == "trend-trade, the strategy file page's example, on its surface").unwrap()["check"];
    (c["strategy"].clone(), c["surface"].clone())
}

fn checked(doc: &Value, surface: &Value) -> Value {
    serde_json::from_str(&check(&doc.to_string(), &surface.to_string())).unwrap()
}

#[test]
fn a_store_kept_from_a_connection_is_typed_and_read_through_a_selector() {
    // proves: composer/connections.3
    let (mut doc, surface) = trend();
    doc["tree"]["children"][0]["keep"] = json!({ "peak": "sol.latest.body.close + 1.0" });
    doc["tree"]["children"][1]["pass"] = json!("$(\"#breakout\").exists(b, has(b.store.peak) && b.store.peak > 0.0)");
    let answer = checked(&doc, &surface);
    assert_eq!(answer["passed"], true, "{answer}");
    assert_eq!(answer["names"]["$(\"#breakout\").store.peak"]["type"], "number", "{}", answer["names"]);
    assert_eq!(answer["names"]["$(\"#breakout\").store.peak"]["type"], "number");
    // Read as text, it's refused, naming why.
    doc["tree"]["children"][1]["pass"] = json!("$(\"#breakout\").exists(b, has(b.store.peak) && b.store.peak == 'high')");
    let refused = checked(&doc, &surface);
    assert_eq!(refused["passed"], false, "{refused}");
    // A field it doesn't keep is refused by name.
    doc["tree"]["children"][1]["pass"] = json!("$(\"#breakout\").exists(b, b.store.pekk > 0.0)");
    let refused = checked(&doc, &surface);
    assert!(refused["refusals"][0]["reason"].as_str().unwrap().contains("pekk"), "{refused}");
}

#[test]
fn a_store_reading_itself_is_settled_and_a_cycle_that_cant_be_is_refused_naming_its_stores() {
    let (mut doc, surface) = trend();
    // peak follows itself: one type, a number, settles it.
    doc["tree"]["children"][0]["keep"] = json!({ "peak": "has(self.store.peak) ? [self.store.peak, sol.latest.body.close].max() : sol.latest.body.close" });
    let answer = checked(&doc, &surface);
    assert_eq!(answer["passed"], true, "{answer}");
    assert_eq!(answer["names"]["$(\"#breakout\").store.peak"]["type"], "number");
    // a reads b as a number and b reads a as text: no one type settles them. `sol` anchors the cycle, so it is
    // refused for its types, not as a cycle that never holds a value (the master's review 2).
    doc["tree"]["children"][0]["keep"] = json!({ "a": "self.store.b + sol.latest.body.close", "b": "self.store.a + 'x'" });
    let refused = checked(&doc, &surface);
    let reason = refused["refusals"].as_array().unwrap().iter().map(|r| r["reason"].as_str().unwrap()).find(|r| r.contains("cycle")).unwrap_or_else(|| panic!("{refused}")).to_string();
    assert!(reason.contains("1.1 a") && reason.contains("1.1 b"), "{reason}");
}

#[test]
fn comparisons_mix_exactly_at_2_53_both_ways() {
    // proves: composer/cel.9
    let names = BTreeMap::from([("x".to_string(), Name { schema: json!({"type": "number"}), last: None })]);
    let none = |_: &str| (0, formula::found_schema("", &[]));
    let at = json!(9007199254740992.0_f64);
    let run = |text: &str| formula::compile(text).unwrap().run(&BTreeMap::from([("x".to_string(), at.clone())]), &[], Wants::Bool).unwrap();
    for (text, want) in [
        ("x < 9007199254740992", false), ("x == 9007199254740992", true), ("x >= 9007199254740992", true),
        ("9007199254740992 == x", true), ("9007199254740992 > x", false), ("9007199254740992 <= x", true),
        ("x != 9007199254740992", false), ("x > 9007199254740991", true), ("9007199254740991 < x", true),
        ("-9007199254740992 < x", true), ("x > -9007199254740992", true),
    ] {
        assert_eq!(formula::refused(text, &names, &none, Wants::Bool), None, "{text}");
        assert_eq!(run(text), json!(want), "{text}");
    }
    // Past 2^53, a whole number can't be written: refused at save (rule 9).
    for text in ["x < 9007199254740993", "9007199254740993 > x", "x == -9007199254740993"] {
        assert!(formula::compile(text).unwrap_err().contains("too large to compare exactly"), "{text}");
    }
    assert!(formula::exact(f64::NAN, 1).is_none());
    // A whole number one past a decimal that holds it exactly compares as larger, both ways.
    assert_eq!(formula::exact(9007199254740992.0, 9007199254740991), Some(std::cmp::Ordering::Greater));
    assert_eq!(formula::exact(-9007199254740992.0, -9007199254740991), Some(std::cmp::Ordering::Less));
}

#[test]
fn every_member_read_is_checked_in_untaken_branches_and_macros() {
    let names = BTreeMap::from([("feed".to_string(), Name { schema: json!({"type":"object", "properties": {
        "latest": {"type":"object", "required": ["body"], "properties": {"body": {"type":"object", "required": ["price"], "properties": {"price": {"type":"number"}}}}},
        "range": {"type":"array", "items": {"type":"object", "required": ["price"], "properties": {"price": {"type":"number"}}}}
    }, "required": ["latest", "range"]}), last: Some(1) })]);
    let none = |_: &str| (0, formula::found_schema("", &[]));
    for text in ["true ? 1.0 : feed.latest.body.missing", "true ? 1.0 : feed.range[0].missing", "true || feed.range.exists(x, x.missing > 0.0)", "self.store.peak > 0.0"] {
        assert!(formula::refused(text, &names, &none, Wants::Any).is_some(), "{text}");
    }
    assert_eq!(formula::refused("true ? feed.latest.body.price : 1.0", &names, &none, Wants::Number), None);
    assert!(formula::refused("feed.latest.body.price * 2 > 1.0", &names, &none, Wants::Bool).unwrap().contains("2.0 for 2"));
}

#[test]
fn schemas_cel_types_unions_recursion_and_open_keys() {
    let none = |_: &str| (0, formula::found_schema("", &[]));
    let names = |schema: Value| BTreeMap::from([("n".to_string(), Name { schema, last: None })]);
    // Recursion through a local $ref is typed as it is read.
    let tree = json!({ "$defs": { "node": { "type": "object", "properties": { "v": { "type": "number" }, "next": { "$ref": "#/$defs/node" } } } }, "$ref": "#/$defs/node" });
    assert_eq!(formula::refused("has(n.next.next.next.v) && n.next.next.next.v > 0.0", &names(tree), &none, Wants::Bool), None);
    // A union of one type, or with null, is that type; of several, refused by name when read.
    assert_eq!(formula::refused("n > 0.0", &names(json!({ "type": ["number", "null"] })), &none, Wants::Bool), None);
    assert_eq!(formula::refused("n > 0.0", &names(json!({ "anyOf": [{ "type": "number" }, { "type": "integer" }] })), &none, Wants::Bool), None);
    let why = formula::refused("n > 0.0", &names(json!({ "anyOf": [{ "type": "number" }, { "type": "string" }] })), &none, Wants::Bool).unwrap();
    assert!(why.contains("n is one of several types"), "{why}");
    // Dynamic keys: typed when additionalProperties gives their schema, refused when left open.
    assert_eq!(formula::refused("n['sol'] > 0.0", &names(json!({ "type": "object", "additionalProperties": { "type": "number" } })), &none, Wants::Bool), None);
    let why = formula::refused("n.sol > 0.0", &names(json!({ "type": "object" })), &none, Wants::Bool).unwrap();
    assert!(why.contains("whose fields aren't declared"), "{why}");
    // allOf brings its branches' fields together.
    let both = json!({ "allOf": [{ "type": "object", "required": ["a"], "properties": { "a": { "type": "number" } } }, { "type": "object", "required": ["b"], "properties": { "b": { "type": "string" } } }] });
    assert_eq!(formula::refused("n.a > 0.0 && n.b == 'x'", &names(both), &none, Wants::Bool), None);
}

#[test]
fn self_reads_and_selector_self_matches_use_existing_snapshot_rules() {
    let (mut doc, surface) = trend();
    doc["tree"]["children"][0]["pass"] = json!("self.runs >= 0");
    let own = checked(&doc, &surface);
    assert_eq!(own["passed"], true, "self properties are documented: {own}");
    doc["tree"]["children"][0]["pass"] = json!("$(\"#breakout\").exists(b, b.runs >= 0)");
    let selector = checked(&doc, &surface);
    assert_eq!(selector["passed"], true, "selector matching this block reads a snapshot: {selector}");
    doc["tree"]["children"][0]["pass"] = json!("true");
    doc["tree"]["children"][0]["keep"] = json!({"n": "has(self.store.n) ? self.store.n + 1.0 : 0.0"});
    let anchored = checked(&doc, &surface);
    assert_eq!(anchored["passed"], true, "initialized self.store cycle is documented: {anchored}");
    doc["tree"]["children"][0]["keep"] = json!({"n": "self.store.n + 1.0"});
    let unanchored = checked(&doc, &surface);
    assert_eq!(unanchored["passed"], false, "an uninitialized store dependency cannot produce a first value: {unanchored}");
}
