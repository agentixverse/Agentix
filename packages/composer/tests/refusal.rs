//! The refusal shape (packages/spec/schemas/composer.refusal.schema.json): every reason the check refuses a file with has
//! its block, its pointer and its reason, and no more. The check's answer (composer.check) is made of these.
use agentix_composer::file;
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;

fn spec() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../spec")
}

/// The refusal schema, compiled once for this test.
fn compiled() -> (boon::Schemas, boon::SchemaIndex) {
    let schema: Value = serde_json::from_str(&fs::read_to_string(spec().join("schemas/composer.refusal.schema.json")).unwrap()).unwrap();
    let (mut schemas, mut compiler) = (boon::Schemas::new(), boon::Compiler::new());
    compiler.add_resource("refusal.json", schema).unwrap();
    let index = compiler.compile("refusal.json", &mut schemas).unwrap();
    (schemas, index)
}

// proves: composer/runtime.15
#[test]
fn every_refusal_the_check_gives_fits_the_refusal_schema() {
    let (schemas, index) = compiled();
    // A valid strategy (runtime-cycle.json's first), broken three ways, each refusal naming its block; and files that aren't
    // strategies at all.
    let cycle: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/runtime-cycle.json")).unwrap()).unwrap();
    let strategy = cycle[0]["strategy"].clone();
    let mut unknown_property = strategy.clone();
    unknown_property["tree"]["children"][0]["colour"] = json!("red");
    let mut unknown_type = strategy.clone();
    unknown_type["tree"]["children"][0]["type"] = json!("bogus");
    let mut unknown_field = strategy.clone();
    unknown_field["connections"]["sol"]["colour"] = json!("red");
    let texts: Vec<String> = vec![
        unknown_property.to_string(),
        unknown_type.to_string(),
        unknown_field.to_string(),
        "not json at all".into(),
        json!({ "agentix": 1 }).to_string(),
    ];
    let mut seen = 0;
    for text in &texts {
        for refusal in file::check(text) {
            let value = serde_json::to_value(&refusal).unwrap();
            assert!(schemas.validate(&value, index).is_ok(), "{value} doesn't fit the refusal schema");
            seen += 1;
        }
    }
    assert!(seen >= 5, "only {seen} refusals were checked");
}

#[test]
fn a_refusal_has_its_three_parts_and_no_more() {
    let (schemas, index) = compiled();
    let fits = |value: Value| schemas.validate(&value, index).is_ok();
    assert!(fits(json!({ "block": "1.3a", "pointer": "/tree/children/0", "code": "tree.too_deep", "reason": "a reason" })));
    assert!(fits(json!({ "block": null, "pointer": "", "code": "file.not_json", "reason": "not JSON" })));
    assert!(fits(json!({ "block": "1a.1", "pointer": "/tree/children/1/children/0", "code": "tree.too_deep", "reason": "a reason" })));
    assert!(!fits(json!({ "block": "1.3a", "pointer": "/tree/children/0", "reason": "missing code" })), "the code is required");
    assert!(!fits(json!({ "pointer": "/tree", "code": "tree.too_deep", "reason": "no block" })), "the block is required");
    assert!(!fits(json!({ "block": "1.1", "reason": "no pointer" })), "the pointer is required");
    assert!(!fits(json!({ "block": "1.1", "pointer": "/tree", "reason": "" })), "the reason says something");
    assert!(!fits(json!({ "block": "1.1", "pointer": "/tree", "reason": "x", "severity": "high" })), "no more fields");
    assert!(!fits(json!({ "block": "one", "pointer": "/tree", "reason": "x" })), "a block is a number, such as 1.3a");
}

// proves: composer/expectations.9
#[test]
fn an_order_block_expectation_for_a_measure_it_cannot_carry_is_refused() {
    // Expectations rule 9: bar_late_seconds is never an order's (it's a bar measure), and
    // stop_resting_seconds is only a stop's. A market buy carrying either is refused at save
    // time, naming the block and the measure — the expectation never blocks the order itself.
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/explore-once.json")).unwrap()).unwrap();
    let strategy = cases[0]["strategy"].clone();
    let mut bad = strategy.clone();
    bad["tree"]["children"][0]["expect"] = json!({ "bar_late_seconds": { "normal": 5, "limit": 60 }, "stop_resting_seconds": { "normal": 5, "limit": 15 } });
    let doc: Value = serde_json::from_str(&bad.to_string()).unwrap();
    let tree = agentix_composer::tree::read(&doc).expect("the strategy tree reads");
    let refusals = agentix_composer::check::check(&doc, &tree);
    let codes: Vec<&str> = refusals.iter().map(|r| r.code.as_str()).collect();
    assert_eq!(codes.iter().filter(|c| **c == "expect.inapplicable_measure").count(), 2, "the market buy carries two measures it can't: {codes:?}");
    // The stop_loss child with the same stop_resting expectation saves cleanly.
    let mut good = strategy.clone();
    good["tree"]["children"][1]["expect"] = json!({ "stop_resting_seconds": { "normal": 5, "limit": 15 } });
    let doc: Value = serde_json::from_str(&good.to_string()).unwrap();
    let tree = agentix_composer::tree::read(&doc).expect("the strategy tree reads");
    let good_refusals = agentix_composer::check::check(&doc, &tree);
    let codes: Vec<&str> = good_refusals.iter().map(|r| r.code.as_str()).collect();
    assert!(!codes.contains(&"expect.inapplicable_measure"), "a stop carrying stop_resting should save: {codes:?}");
}
