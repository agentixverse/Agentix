//! A block's store (decision 43): up to 64 values, each up to 1 MiB of JSON. A value over 1 MiB is not kept, and the trace
//! says why; the other values are kept. A store's 65th value is not kept either, and the trace says so. Built here in Rust,
//! because a value of a mebibyte can't be written in a case file.
use agentix_composer::{block::{Mission, Step}, formula::Programs, group, tree};
use serde_json::{json, Value};

#[test]
fn a_value_over_one_mib_is_not_kept_and_the_trace_says_why() {
    // proves: composer/blocks/overview.12
    let doc = json!({ "tree": { "type": "line", "title": "t", "children": [
        { "type": "logic", "title": "keep", "pass": "true", "keep": { "big": "blob", "small": "1.0" } }
    ] } });
    let tree = tree::read(&doc).unwrap();
    let mut mission = Mission::new(1, &tree);
    // A mebibyte of text: its JSON is the text plus two quotes, so two bytes past the limit.
    let blob: Value = json!("x".repeat(1024 * 1024));
    let step: Step = serde_json::from_value(json!({ "event": "e1", "names": { "blob": blob } })).unwrap();
    let passed = group::pass(&doc, &tree, &Programs::default(), &mut mission, &step);
    assert_eq!(mission.blocks["1.1"].store, json!({ "small": 1.0 }), "{:?}", passed.trace);
    assert!(passed.trace.iter().any(|line| line.contains("can't keep big") && line.contains("over 1048576")), "{:?}", passed.trace);
}

#[test]
fn a_value_one_byte_over_one_mib_of_json_is_not_kept() {
    // proves: composer/blocks/overview.12
    let doc = json!({ "tree": { "type": "line", "title": "t", "children": [
        { "type": "logic", "title": "keep", "pass": "true", "keep": { "big": "blob" } }
    ] } });
    let tree = tree::read(&doc).unwrap();
    let mut mission = Mission::new(1, &tree);
    // The value's JSON is its text plus two quotes: this text makes 1,048,577 bytes, one over the limit.
    let blob: Value = json!("x".repeat(1024 * 1024 - 1));
    let step: Step = serde_json::from_value(json!({ "event": "e1", "names": { "blob": blob } })).unwrap();
    let passed = group::pass(&doc, &tree, &Programs::default(), &mut mission, &step);
    assert!(mission.blocks["1.1"].store.get("big").is_none(), "{:?}", passed.trace);
    assert!(passed.trace.iter().any(|line| line.contains("can't keep big") && line.contains("1048577 bytes of JSON, over 1048576")), "{:?}", passed.trace);
}

#[test]
fn a_value_just_under_one_mib_is_kept() {
    // proves: composer/blocks/overview.12
    let doc = json!({ "tree": { "type": "line", "title": "t", "children": [
        { "type": "logic", "title": "keep", "pass": "true", "keep": { "big": "blob" } }
    ] } });
    let tree = tree::read(&doc).unwrap();
    let mut mission = Mission::new(1, &tree);
    // The value's JSON is its text plus two quotes: this one is 1,048,576 bytes exactly, which is the limit.
    let blob: Value = json!("x".repeat(1024 * 1024 - 2));
    let step: Step = serde_json::from_value(json!({ "event": "e1", "names": { "blob": blob } })).unwrap();
    let passed = group::pass(&doc, &tree, &Programs::default(), &mut mission, &step);
    assert_eq!(mission.blocks["1.1"].store.get("big").and_then(Value::as_str).map(str::len), Some(1024 * 1024 - 2), "{:?}", passed.trace);
}

#[test]
fn a_store_keeps_64_values_and_says_why_it_keeps_no_65th() {
    // proves: composer/blocks/overview.12
    let mut keep = serde_json::Map::new();
    for i in 0..65 {
        keep.insert(format!("k{i:02}"), json!("1.0"));
    }
    let doc = json!({ "tree": { "type": "line", "title": "t", "children": [
        { "type": "logic", "title": "keep", "pass": "true", "keep": keep }
    ] } });
    let tree = tree::read(&doc).unwrap();
    let mut mission = Mission::new(1, &tree);
    let step: Step = serde_json::from_value(json!({ "event": "e1" })).unwrap();
    let passed = group::pass(&doc, &tree, &Programs::default(), &mut mission, &step);
    let store = mission.blocks["1.1"].store.as_object().unwrap();
    assert_eq!(store.len(), 64, "{:?}", passed.trace);
    assert!(store.contains_key("k00") && store.contains_key("k63"), "{:?}", passed.trace);
    assert!(!store.contains_key("k64"), "{:?}", passed.trace);
    assert!(passed.trace.iter().any(|line| line.contains("can't keep k64") && line.contains("a store holds 64 values")), "{:?}", passed.trace);
}
