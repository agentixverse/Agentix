//! Runs every strategy case file in packages/spec/cases through `check`, and holds the hand-written `Event`
//! and `Answer` to their schemas.
//!
//! A case `refused_by: "schema"` is refused here. A case refused by the zod source alone, or by a check a
//! later step makes (`refused_by: "source"` or `"check"`), passes the schema, so it passes here until the
//! step it names is built: two titles alike is 6.4a's (built), an `if` with no `else` 6.6b's, the `each`
//! checks 6.3's.
// proves: composer/strategy-file.3, composer/strategy-file.4, composer/strategy-file.5
use agentix_composer::{check, file, shapes};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;

/// The steps whose checks `check` makes now.
const BUILT: [&str; 1] = ["6.4a"];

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
            let refused = c["refused_by"] == "schema" || c["step"].as_str().is_some_and(|s| BUILT.contains(&s));
            if answer["passed"] == refused {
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

/// Every row of selectors "Schema", "Example" and "Cases", over the strategy file page's example
/// (packages/spec/cases/selectors.json). A case `finds` the numbers it names, in tree order, on its
/// snapshot; one with `save` puts its selector in block 1.1's `on_pass` and is checked as a file; one with
/// `patch` changes the example first.
// proves: composer/selectors.1, composer/selectors.2, composer/selectors.3, composer/selectors.4, composer/selectors.5, composer/selectors.6, composer/selectors.7, composer/selectors.9, composer/blocks/overview.1, composer/strategy-file.8, composer/strategy-file.10
#[test]
fn every_selector_case() {
    use agentix_composer::{select, tree};
    let trend: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/strategy-trend-trade.json")).unwrap()).unwrap();
    let example = trend.iter().find(|c| c["name"] == "trend-trade, the strategy file page's example").expect("the example")["strategy"].clone();
    assert_eq!(serde_json::from_str::<Value>(&check(&example.to_string(), "{}")).unwrap()["passed"], true, "the example passes as it stands");
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/selectors.json")).unwrap()).unwrap();
    assert!(cases.len() >= 30, "{} cases", cases.len());
    let mut wrong = vec![];
    for c in &cases {
        let name = c["name"].as_str().unwrap();
        let mut doc = example.clone();
        for p in c["patch"].as_array().into_iter().flatten() {
            *doc.pointer_mut(p[0].as_str().unwrap()).expect("the patch's place") = p[1].clone();
        }
        let selector = c["selector"].as_str();
        if let Some(save) = c["save"].as_str() {
            if let Some(s) = selector {
                doc["tree"]["children"][0]["on_pass"] = json!([[s, "active", false]]);
            }
            let answer: Value = serde_json::from_str(&check(&doc.to_string(), "{}")).unwrap();
            let because = c["because"].as_str().unwrap_or("");
            let ok = match save {
                "accepted" => answer["passed"] == true,
                _ => {
                    answer["passed"] == false
                        && answer["refusals"].as_array().unwrap().iter().any(|r| {
                            r["reason"].as_str().unwrap().contains(because) && (selector.is_none() || r["block"] == "1.1")
                        })
                }
            };
            if !ok {
                wrong.push(format!("{name}: {answer}"));
            }
        }
        if let (Some(s), Some(finds)) = (selector, c["finds"].as_array()) {
            let t = tree::read(&doc).unwrap();
            let snapshot: select::Snapshot = serde_json::from_value(c.get("snapshot").cloned().unwrap_or(json!({}))).unwrap();
            let found = select::find(&t, &select::parse(s).unwrap(), &snapshot);
            let want: Vec<String> = finds.iter().map(|x| x.as_str().unwrap().to_string()).collect();
            if found != want {
                wrong.push(format!("{name}: found {found:?}, wants {want:?}"));
            }
        }
    }
    // Regime-switch includes an `if` whose branches have no type. Give the first branch a title so
    // selectors must navigate through, and can select, that actual branch node.
    let regime: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/strategy-regime-switch.json")).unwrap()).unwrap();
    let mut doc = regime.iter().find(|c| c["fits"] == true).unwrap()["strategy"].clone();
    doc["tree"]["children"][2]["children"][0]["title"] = json!("calm branch");
    let t = tree::read(&doc).unwrap();
    let snapshot: select::Snapshot = serde_json::from_value(json!({ "1.3a.1": { "state": "waiting" } })).unwrap();
    for (selector, expected) in [
        ("#calm-branch", vec!["1.3a"]),
        ("if > #calm-branch > order", vec!["1.3a.1"]),
        ("if:has(order[state=waiting])", vec!["1.3"]),
    ] {
        let found = select::find(&t, &select::parse(selector).unwrap(), &snapshot);
        assert_eq!(found, expected, "{selector}");
    }
    for selector in ["order:is(#missing)", "order:not(.missing)", "order:where([colour=red])"] {
        assert!(select::refused(&t, selector).is_some(), "unknown nested name accepted: {selector}");
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}

#[test]
fn a_node_with_no_type_is_numbered_by_where_it_sits() {
    // The master's review of 6.1e: a node the file left untyped is numbered from its place, as its parent
    // says, not as a line's child.
    let doc = json!({ "tree": { "type": "all", "children": [ { "type": "order" }, { "title": "untyped", "children": [ { "type": "logic" } ] } ] } });
    assert_eq!(file::number_at(&doc, "/tree/children/1/title").as_deref(), Some("1·2"));
    assert_eq!(file::number_at(&doc, "/tree/children/1/children/0/pass").as_deref(), Some("1·2.1"));
}

/// Every row of cel "Cases" and its rules, and the formulas moved over from today's engine with the answer
/// cel-go gives on the same bars (packages/spec/cases/cel.json). A case is checked at save on a sample
/// made from each name's schema, then, with `run`, run on the values the case gives.
// proves: composer/cel.1, composer/cel.2, composer/cel.3, composer/cel.4, composer/cel.5, composer/cel.6, composer/cel.7, composer/cel.8, composer/cel.9, composer/selectors.8
#[test]
fn every_cel_case() {
    use agentix_composer::formula::{self, Name, Wants};
    use std::collections::BTreeMap;
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/cel.json")).unwrap()).unwrap();
    assert!(cases.len() >= 20, "{} cases", cases.len());
    let mut wrong = vec![];
    for c in &cases {
        let name = c["name"].as_str().unwrap();
        let wants = match c["wants"].as_str().unwrap() { "bool" => Wants::Bool, "number" => Wants::Number, _ => Wants::Any };
        let given = c["names"].as_object().unwrap();
        let names: BTreeMap<String, Name> = given.iter().map(|(k, v)| (k.clone(), Name { schema: v["schema"].clone(), last: v["last"].as_u64() })).collect();
        let blocks = c["blocks"].clone();
        let found = |s: &str| -> (u64, Value) {
            let items = blocks.get(s).cloned().unwrap_or(json!([]));
            (items.as_array().map(|a| a.len() as u64).unwrap_or(0), items)
        };
        let refused = formula::refused(c["formula"].as_str().unwrap(), &names, &found, wants);
        let because = c["because"].as_str().unwrap_or("");
        match (c["save"].as_str().unwrap(), &refused) {
            ("accepted", Some(why)) => wrong.push(format!("{name}: refused at save: {why}")),
            ("refused", None) => wrong.push(format!("{name}: accepted at save")),
            ("refused", Some(why)) if !why.contains(because) => wrong.push(format!("{name}: refused, but {why:?} doesn't say {because:?}")),
            _ => {}
        }
        let Some(run) = c.get("run") else { continue };
        let f = formula::compile(c["formula"].as_str().unwrap()).unwrap();
        let values: BTreeMap<String, Value> = given.iter().map(|(k, v)| (k.clone(), v["value"].clone())).collect();
        let items: Vec<Value> = f.selectors.iter().map(|s| found(s).1).collect();
        let answer = f.run(&values, &items, wants);
        let again = f.run(&values, &items, wants);
        match (run.get("answer"), run.get("cant_say"), &answer) {
            (Some(want), _, Ok(got)) if got.as_f64().zip(want.as_f64()).map_or(got == want, |(a, b)| (a - b).abs() < 1e-9) => {}
            (None, Some(why), Err(got)) if got.contains(why.as_str().unwrap()) => {}
            _ => wrong.push(format!("{name}: ran to {answer:?}, and the case says {run}")),
        }
        if run.get("twice").is_some() && answer != again {
            wrong.push(format!("{name}: two runs differ"));
        }
        if let (Some(go), Ok(got)) = (c.get("cel_go"), &answer) {
            let same = got.as_f64().zip(go["answer"].as_f64()).map_or(*got == go["answer"], |(a, b)| (a - b).abs() < 1e-9);
            if !same {
                wrong.push(format!("{name}: {got} here, and cel-go gives {}", go["answer"]));
            }
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}

#[test]
fn threshold_answers_true_false_or_cant_say() {
    // proves: composer/cel.7
    use agentix_composer::threshold;
    let at = |f: &str, facts: Value| -> Value { serde_json::from_str(&threshold(f, &facts.to_string())).unwrap() };
    assert_eq!(at("open_missions > 2 || realized < -100.0", json!({ "open_missions": 3, "realized": 0 }))["result"], true);
    assert_eq!(at("open_missions > 2", json!({ "open_missions": 1 }))["result"], false);
    assert_eq!(at("open_missions > 2", json!({}))["result"], "cant_say");
    assert_eq!(at("open_missions", json!({ "open_missions": 1 }))["result"], "cant_say");
    let schema: Value = serde_json::from_str(&fs::read_to_string(spec().join("schemas/composer.threshold.schema.json")).unwrap()).unwrap();
    let (mut schemas, mut compiler) = (boon::Schemas::new(), boon::Compiler::new());
    compiler.add_resource("s.json", schema).unwrap();
    let index = compiler.compile("s.json", &mut schemas).unwrap();
    for a in [at("open_missions > 2", json!({ "open_missions": 3 })), at("x > 1", json!({}))] {
        assert!(schemas.validate(&a, index).is_ok(), "{a}");
    }
}
