use agentix_composer::formula::{compile, Name, Wants};
use agentix_composer::types::Types;
use serde_json::{json, Value};
use std::{collections::BTreeMap, fs, path::PathBuf};

#[test]
fn pass_through_preserves_source_schema() {
    // proves: composer/types.1
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../spec/cases/types.json");
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
    for case in cases.iter().filter(|case| case.get("expression").is_some()) {
        let names = BTreeMap::from([("xs".into(), Name { schema: case["source"].clone(), last: None })]);
        let types = Types::new();
        let formula = compile(case["expression"].as_str().unwrap()).unwrap();
        let result = formula.output_schema(&names, &|_| (0, json!({})), Wants::Any, &types).unwrap();
        assert_eq!(result, case["schema"], "{}", case["name"]);
    }
}

#[test]
fn record_fields_keep_their_types() {
    // proves: composer/types.2
    let types = Types::new();
    let source = json!({"type":"object", "properties":{"x":{"type":"number"}, "y":{"type":"string"}}, "required":["x","y"], "additionalProperties":false});
    let names = BTreeMap::from([("p".into(), Name { schema: source, last: None })]);
    let formula = compile("{'x': p.x, 'z': p.y}").unwrap();
    let record = formula.output_schema(&names, &|_| (0, json!({})), Wants::Any, &types).unwrap();
    let names = BTreeMap::from([("out".into(), Name { schema: record, last: None })]);
    assert!(compile("out.z == 'a'").unwrap().typed(&names, &|_| (0, json!({})), Wants::Bool, &Types::new()).is_ok());
    assert!(compile("out.y").unwrap().typed(&names, &|_| (0, json!({})), Wants::Any, &Types::new()).is_err());
    assert!(compile("out.z > 3.0").unwrap().typed(&names, &|_| (0, json!({})), Wants::Bool, &Types::new()).is_err());
}

#[test]
fn optional_fields_require_a_guard() {
    // proves: composer/types.3
    let schema = json!({"type":"object", "properties":{"x":{"type":"string"}}, "additionalProperties":false});
    let names = BTreeMap::from([("p".into(), Name { schema, last: None })]);
    let check = |text| compile(text).unwrap().typed(&names, &|_| (0, json!({})), Wants::Bool, &Types::new());
    assert!(check("p.x == 'a'").is_err());
    assert!(check("has(p.x) && p.x == 'a'").is_ok());
}

#[test]
fn tagged_choice_requires_tag_check() {
    // proves: composer/types.4
    let choice = json!({"oneOf":[
        {"type":"object","properties":{"kind":{"const":"buy"},"size":{"type":"number"}},"required":["kind","size"],"additionalProperties":false},
        {"type":"object","properties":{"kind":{"const":"wait"}},"required":["kind"],"additionalProperties":false}
    ]});
    let names = BTreeMap::from([("s".into(), Name { schema: choice, last: None })]);
    let check = |text| compile(text).unwrap().typed(&names, &|_| (0, json!({})), Wants::Bool, &Types::new());
    assert!(check("s.size > 0.5").is_err());
    assert!(check("s.kind == 'buy' && s.size > 0.5").is_ok());
}

#[test]
fn ternary_records_form_a_tagged_choice() {
    // proves: composer/types.4
    let names = BTreeMap::from([("c".into(), Name { schema: json!({"type":"boolean"}), last: None })]);
    let types = Types::new();
    let schema = compile("c ? {'kind': 'buy', 'size': 1.0} : {'kind': 'wait'}").unwrap()
        .output_schema(&names, &|_| (0, json!({})), Wants::Any, &types).unwrap();
    let names = BTreeMap::from([("s".into(), Name { schema, last: None })]);
    let check = |text| compile(text).unwrap().typed(&names, &|_| (0, json!({})), Wants::Bool, &Types::new());
    assert!(check("s.size > 0.5").is_err());
    assert!(check("s.kind == 'buy' && s.size > 0.5").is_ok());
}

#[test]
fn refuses_mixed_list_and_untagged_branches() {
    // proves: composer/types.5
    let names = BTreeMap::from([("c".into(), Name { schema: json!({"type":"boolean"}), last: None })]);
    let check = |text| compile(text).unwrap().output_schema(&names, &|_| (0, json!({})), Wants::Any, &Types::new());
    assert!(check("[1.0, 'a']").is_err());
    assert!(check("c ? {'x': 1.0} : {'x': 'a'}").is_err());
}

#[test]
fn source_union_is_refused_at_connection() {
    // proves: composer/types.6
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../spec/cases/connections.json");
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
    let strategy = &cases[0]["check"]["strategy"];
    let mut surface = cases[0]["check"]["surface"].clone();
    surface["rooms"]["data.cryptonews.news-sol"]["body"] = json!({"type":["number","string"]});
    let result: Value = serde_json::from_str(&agentix_composer::check(&strategy.to_string(), &surface.to_string())).unwrap();
    assert!(result["refusals"].as_array().unwrap().iter().any(|r| r["pointer"] == "/connections/news"), "{result}");
}

#[test]
fn filter_by_tag_narrows_list() {
    // proves: composer/types.7
    let choice = json!({"oneOf":[
        {"type":"object","properties":{"kind":{"const":"buy"},"size":{"type":"number"}},"required":["kind","size"]},
        {"type":"object","properties":{"kind":{"const":"wait"}},"required":["kind"]}
    ]});
    let names = BTreeMap::from([("xs".into(), Name { schema: json!({"type":"array","items":choice}), last: None })]);
    let result = compile("xs.filter(x, x.kind == 'buy').map(x, x.size)").unwrap()
        .typed(&names, &|_| (0, json!({})), Wants::Any, &Types::new());
    assert!(result.is_ok(), "{result:?}");
}

#[test]
fn choice_field_with_different_types_requires_its_tag() {
    // proves: composer/types.4
    let choice = json!({"oneOf":[
        {"type":"object","properties":{"kind":{"const":"amount"},"qty":{"type":"number"}},"required":["kind","qty"]},
        {"type":"object","properties":{"kind":{"const":"all"},"qty":{"type":"string"}},"required":["kind","qty"]}
    ]});
    let names = BTreeMap::from([
        ("s".into(), Name { schema: choice.clone(), last: None }),
        ("xs".into(), Name { schema: json!({"type":"array","items":choice}), last: None }),
    ]);
    let check = |text, wants| compile(text).unwrap().typed(&names, &|_| (0, json!({})), wants, &Types::new());
    assert!(check("s.qty > 1.0", Wants::Bool).is_err());
    assert!(check("has(s.qty) && s.qty > 1.0", Wants::Bool).is_err());
    assert!(check("s.kind == 'amount' && s.qty > 1.0", Wants::Bool).is_ok());
    assert!(check("s.kind == 'all' && s.qty == 'all'", Wants::Bool).is_ok());
    assert!(check("s.kind == 'amount' && s.qty == 'all'", Wants::Bool).is_err());
    assert!(check("s.kind == 'amount' ? s.qty : 0.0", Wants::Number).is_ok());
    assert!(check("s.kind != 'amount' ? 0.0 : s.qty", Wants::Number).is_ok());
    assert!(check("s.kind == 'amount' ? s.qty == 'all' : false", Wants::Bool).is_err());
    assert!(check("xs.filter(x, x.kind == 'amount').map(x, x.qty + 1.0)", Wants::Any).is_ok());
    assert!(check("xs.filter(x, x.kind == 'amount').map(x, x.qty == 'all')", Wants::Any).is_err());
}

#[test]
fn optional_news_score_needs_has() {
    // proves: composer/types.3
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../spec/cases/types.json");
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
    let case = cases.iter().find(|c| c["name"] == "optional news score needs has").unwrap();
    let names = BTreeMap::from([("news".into(), Name { schema: case["source"].clone(), last: None })]);
    let check = |text| compile(text).unwrap().typed(&names, &|_| (0, json!({})), Wants::Bool, &Types::new());
    assert!(check(case["unguarded"].as_str().unwrap()).is_err());
    assert!(check(case["guarded"].as_str().unwrap()).is_ok());
}

#[test]
fn tool_input_may_accept_unspecified_items_but_output_may_not() {
    // proves: composer/types.6
    let path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../spec/cases/connections.json");
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(path).unwrap()).unwrap();
    let strategy = &cases[0]["check"]["strategy"];
    let mut surface = cases[0]["check"]["surface"].clone();
    surface["tools"]["indicators.atr"]["input"]["properties"]["bars"] = json!({"type":"array"});
    let check = |surface: &Value| -> Value { serde_json::from_str(&agentix_composer::check(&strategy.to_string(), &surface.to_string())).unwrap() };
    let input = check(&surface);
    assert!(!input["refusals"].as_array().into_iter().flatten().any(|r| r["pointer"] == "/connections/atr14"), "{input}");
    surface["tools"]["indicators.atr"]["output"] = json!({"type":"array"});
    let output = check(&surface);
    assert!(output["refusals"].as_array().into_iter().flatten().any(|r| r["pointer"] == "/connections/atr14"), "{output}");
}

#[test]
fn nullable_field_is_optional_at_save_and_run() {
    // proves: composer/types.8
    let schema = json!({"type":"object","properties":{"x":{"type":["number","null"]}},"required":["x"]});
    let names = BTreeMap::from([("p".into(), Name { schema, last: None })]);
    let formula = compile("has(p.x) && p.x > 1.0").unwrap();
    assert!(compile("p.x > 1.0").unwrap().typed(&names, &|_| (0, json!({})), Wants::Bool, &Types::new()).is_err());
    assert!(formula.typed(&names, &|_| (0, json!({})), Wants::Bool, &Types::new()).is_ok());
    assert_eq!(formula.run(&BTreeMap::from([("p".into(), json!({"x":null}))]), &[], Wants::Bool).unwrap(), json!(false));
    assert_eq!(compile("p").unwrap().run(&BTreeMap::from([("p".into(), json!({"x":null}))]), &[], Wants::Any).unwrap(), json!({"x":null}));
}
