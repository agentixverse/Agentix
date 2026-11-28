//! Runs every strategy case file in packages/spec/cases through `check`, and holds the hand-written `Event`
//! and `Answer` to their schemas.
//!
//! A case `refused_by: "schema"` is refused here. A case refused by the zod source alone, or by a check a
//! later step makes (`refused_by: "source"` or `"check"`), passes the schema, so it passes here until the
//! step it names is built: two titles alike is 6.4a's (built), an `if` with no `else` 6.4b's (built), the `each`
//! checks 6.3's.
// proves: composer/strategy-file.3, composer/strategy-file.4, composer/strategy-file.5
use agentix_composer::{check, file, shapes};
use serde_json::{json, Value};
use std::fs;
use std::path::PathBuf;

/// The steps whose checks `check` makes now.
const BUILT: [&str; 4] = ["6.4a", "6.3", "6.4b", "6.6b"];

fn spec() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../spec")
}

#[test]
fn every_strategy_case() {
    let mut files: Vec<_> = fs::read_dir(spec().join("cases"))
        .unwrap()
        .map(|e| e.unwrap().path())
        .filter(|p| p.file_name().unwrap().to_string_lossy().starts_with("strategy-"))
        // A file of strategies to check: strategy-tie.json (9.4b) is a replay's scenario, with no strategy to check.
        .filter(|p| serde_json::from_str::<Vec<Value>>(&fs::read_to_string(p).unwrap()).unwrap().iter().all(|c| c.get("strategy").is_some()))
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
    assert!(n >= 33, "{n} cases: four moved to connections.json in 6.3");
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
    let doc = json!({ "tree": { "id": "t_1", "type": "line", "children": [
        { "id": "t_2", "type": "logic" },
        { "id": "t_3", "type": "if", "children": [ { "id": "t_48", "guard": "x", "children": [ { "id": "t_4", "type": "order" } ] }, { "id": "t_51", "children": [ { "id": "t_5", "type": "order" } ] } ] },
        { "id": "t_6", "type": "all", "children": [ { "id": "t_7", "type": "order" }, { "id": "t_8", "type": "line", "children": [ { "id": "t_9", "type": "logic" } ] } ] }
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
    // Alone, its buys need a way out: a stop attached to each (composer rule 7, 6.4c).
    for b in strategy["tree"]["children"].as_array_mut().unwrap() {
        b["children"][0]["fields"]["stop_loss"] = json!({ "trigger_price": "1.00" });
    }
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
    // proves: composer/overview.13
    agrees::<shapes::Event>("composer.event", &[
        (json!({ "kind": "scout_state", "id": "s1", "scout_down": true }), true),
        (json!({ "kind": "scout_state", "id": "s2", "scout_down": false }), true),
        (json!({ "kind": "scout_state", "id": "s3" }), false),
        (json!({ "kind": "scout_state", "id": "s4", "scout_down": true, "extra": 1 }), false),
        (json!({ "kind": "deployment", "id": "d1", "state": "deployed" }), true),
        (json!({ "kind": "deployment", "id": "d2", "state": "paused" }), true),
        (json!({ "kind": "deployment", "id": "d3", "state": "winding_down" }), true),
        (json!({ "kind": "deployment", "id": "d4" }), false),
        (json!({ "kind": "deployment", "id": "d5", "state": "stopped" }), false),
        (json!({ "kind": "deployment", "id": "d6", "state": "paused", "extra": 1 }), false),
        (json!({ "kind": "data", "id": "e1", "room": "market.binance.x.bar.1h", "time": 1, "body": [{ "close": 1.0 }] }), true),
        (json!({ "kind": "data", "id": "e1", "room": "r", "error": { "kind": "venue_down", "message": "x" } }), true),
        (json!({ "kind": "connection", "id": "e2", "connection": "venue", "body": { "ask": "a1", "status": "resting" } }), true),
        (json!({ "kind": "clock", "id": "e3", "room": "clock.1s", "time": 1793106000000_i64 }), true),
        (json!({ "kind": "connection", "id": "e4", "connection": "scout", "body": { "mission": 7, "tool": "fill", "input": { "value": 80 } } }), true),
        (json!({ "kind": "edit", "id": "e5", "mission": 7, "tool": "set", "input": {} }), true),
        (json!({ "kind": "connection", "id": "e6", "connection": "mission", "body": { "mission": 32 } }), true),
        (json!({ "kind": "connection", "id": "e6", "connection": "mission", "body": { "mission": 32 }, "colour": "red" }), false),
        (json!({ "kind": "rumour", "id": "e7" }), false),
        (json!({ "kind": "connection", "id": "e2" }), false),
        (json!({ "kind": "connection", "id": "e4" }), false),
    ]);
}

#[test]
fn answer_agrees_with_its_schema() {
    agrees::<shapes::Answer>("composer.answer", &[
        (json!({ "answer": "idle" }), true),
        (json!({ "answer": "gather", "event": "b1", "calls": [{ "connection": "sma50", "tool": "indicators.sma", "input": {}, "deadline_ms": 2000 }] }), true),
        (json!({ "answer": "gather", "calls": [{ "connection": "sma50", "tool": "indicators.sma", "input": {}, "deadline_ms": 2000 }] }), false),
        (json!({ "answer": "commit", "save": { "any": "thing" }, "outbox": [{ "id": "k", "mission": 1, "block": "1.2", "to": "venue", "body": {} }], "trace": trace() }), true),
        (json!({ "answer": "commit", "save": {}, "outbox": [], "trace": { "event": "e", "lines": [], "notes": [] }, "extra": 1 }), false),
        (json!({ "answer": "commit", "save": {}, "outbox": [] }), false),
        (json!({ "answer": "idle", "extra": 1 }), false),
        (json!({ "answer": "commit", "save": {}, "outbox": [{ "id": "k", "mission": 1, "block": "1.2", "body": {} }], "trace": trace() }), false),
        (json!({ "answer": "refused", "error": "commit_too_large", "reason": "too big", "bytes": 134217729, "limit": 134217728 }), true),
        (json!({ "answer": "refused", "error": "some_other_error", "reason": "too big", "bytes": 134217729, "limit": 134217728 }), false),
        (json!({ "answer": "sleep" }), false),
    ]);
}

/// A trace that one block moved, and one note, as a commit carries it.
fn trace() -> Value {
    json!({ "event": "e1", "lines": [{ "mission": 1, "block": "1.2", "from": "listening", "to": "waiting" }], "notes": ["1.2 waits: the door says sent"] })
}

#[test]
fn answers_agrees_with_its_schema() {
    agrees::<shapes::Answers>("composer.answers", &[
        (json!({ "answers": [{ "connection": "sma50", "answered_at": 1793106000500_i64, "output": 101.5 }] }), true),
        (json!({ "answers": [{ "connection": "sma50", "answered_at": 1793106000500_i64, "error": { "kind": "venue_down", "message": "x" } }] }), true),
        (json!({ "answers": [{ "connection": "sma50", "output": 101.5 }] }), false),
        (json!({ "answers": [{ "connection": "sma50", "answered_at": 1, "output": 1, "error": { "kind": "k", "message": "m" } }] }), false),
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
            let code = c["code"].as_str();
            let ok = match save {
                "accepted" => answer["passed"] == true,
                _ => {
                    code.is_some()
                        && answer["passed"] == false
                        && answer["refusals"].as_array().unwrap().iter().any(|r| {
                            r["code"].as_str() == code && r["reason"].as_str().unwrap().contains(because) && (selector.is_none() || r["block"] == "1.1")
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
    let doc = json!({ "tree": { "id": "t_10", "type": "all", "children": [ { "id": "t_11", "type": "order" }, { "title": "untyped", "children": [ { "id": "t_12", "type": "logic" } ] } ] } });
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
        // The checker is given what one block found is: each store's schema, from the case's values.
        let typed = |s: &str| -> (u64, Value) {
            let (n, items) = found(s);
            let stores: Vec<Value> = items.as_array().into_iter().flatten().map(|b| formula::schema_of_value(&b["store"])).collect();
            (n, formula::found_schema(s, &stores))
        };
        let refused = formula::refused(c["formula"].as_str().unwrap(), &names, &typed, wants);
        let because = c["because"].as_str().unwrap_or("");
        let code = c["code"].as_str();
        match (c["save"].as_str().unwrap(), &refused) {
            ("accepted", Some(why)) => wrong.push(format!("{name}: refused at save: {why}")),
            ("refused", None) => wrong.push(format!("{name}: accepted at save")),
            ("refused", Some(why)) if code.is_none() => wrong.push(format!("{name}: missing code in case")),
            ("refused", Some(why)) if Some(formula::code_of_reason(why)) != code => wrong.push(format!("{name}: code {:?} != expected {code:?} ({why})", formula::code_of_reason(why))),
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
    // A function nothing offers can't say, before it runs: even behind a branch that never reaches it.
    let closes = at("close(0) > 1", json!({ "open_missions": 0 }));
    assert_eq!(closes["result"], "cant_say");
    assert!(closes["reason"].as_str().unwrap().starts_with("it calls close"), "{closes}");
    assert_eq!(at("open_missions >= 0 || close(0) > 1", json!({ "open_missions": 0 }))["result"], "cant_say");
    let schema: Value = serde_json::from_str(&fs::read_to_string(spec().join("schemas/composer.threshold.schema.json")).unwrap()).unwrap();
    let (mut schemas, mut compiler) = (boon::Schemas::new(), boon::Compiler::new());
    compiler.add_resource("s.json", schema).unwrap();
    let index = compiler.compile("s.json", &mut schemas).unwrap();
    for a in [at("open_missions > 2", json!({ "open_missions": 3 })), at("x > 1", json!({}))] {
        assert!(schemas.validate(&a, index).is_ok(), "{a}");
    }
}

/// Every row of connections "Cases" that needs no host, and the checks 6.3 makes at save
/// (packages/spec/cases/connections.json): a file checked on its surface, the four names a block reads,
/// an `all` round, a room per list, and one call of `{ jobs }`.
// proves: composer/connections.1, composer/connections.2, composer/connections.3, composer/connections.4, composer/connections.5, composer/connections.6, composer/connections.7, composer/connections.8, composer/connections.9, composer/connections.10, composer/connections.11, composer/connections.12, modes/spot/overview.11
#[test]
fn every_connection_case() {
    use agentix_composer::{connection, formula};
    use std::collections::{BTreeMap, BTreeSet};
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/connections.json")).unwrap()).unwrap();
    assert!(cases.len() >= 25, "{} cases", cases.len());
    let mut wrong = vec![];
    for c in &cases {
        let name = c["name"].as_str().unwrap();
        if let Some(k) = c.get("check") {
            let answer: Value = serde_json::from_str(&check(&k["strategy"].to_string(), &k["surface"].to_string())).unwrap();
            let because = c["because"].as_str().unwrap_or("");
            let code = c["code"].as_str();
            let refusals = answer["refusals"].as_array().cloned().unwrap_or_default();
            let ok = if c["passed"] == true {
                answer["passed"] == true
            } else {
                code.is_some()
                    && answer["passed"] == false
                    && refusals.iter().any(|r| r["code"].as_str() == code && r["reason"].as_str().unwrap().contains(because) && (c.get("block").is_none() || r["block"] == c["block"]))
                    && (!name.contains("refused once") || refusals.len() == 1)
            };
            if !ok {
                wrong.push(format!("{name}: {answer}"));
            }
        } else if let Some(given) = c.get("names") {
            let mut values = BTreeMap::new();
            let mut cant = None;
            for (n, g) in given.as_object().unwrap() {
                let seen = if g.get("value").is_some() {
                    Ok(g["value"].clone())
                } else if g.get("answer").is_some() {
                    connection::function_names(g["answer"].as_object().map(|_| &g["answer"]), 0.0, 0.0)
                } else {
                    let items = g["items"].as_array().cloned().unwrap_or_default();
                    connection::room_names(&items, g["error"].as_str(), g["now"].as_f64().unwrap_or(0.0))
                };
                match seen {
                    Ok(v) => {
                        values.insert(n.clone(), v);
                    }
                    Err(why) => cant = Some(why),
                }
            }
            let result = match cant {
                Some(why) => Err(why),
                None => formula::compile(c["formula"].as_str().unwrap()).and_then(|f| f.run(&values, &[], formula::Wants::Bool)),
            };
            let ok = match (c.get("answer"), c.get("cant_say"), &result) {
                (Some(a), _, Ok(v)) => a == v,
                (None, Some(why), Err(e)) => e.contains(why.as_str().unwrap()),
                _ => false,
            };
            if !ok {
                wrong.push(format!("{name}: {result:?}"));
            }
        } else if let Some(a) = c.get("all") {
            let coins: Vec<(String, Value)> = (0..a["coins"].as_u64().unwrap()).map(|i| (format!("x:C{i}-x:USDT"), json!([format!("x:C{i}"), "x:USDT"]))).collect();
            let words: Vec<String> = coins.iter().map(|(w, _)| w.clone()).collect();
            let wait = connection::ms_of(a["wait"].as_str().unwrap()).unwrap();
            let mut round = connection::AllRound::open(3_600_000.0, &words[0], 1_000.0, wait);
            for w in words.iter().take(a["arrived"].as_u64().unwrap() as usize) {
                round.arrive(w);
            }
            let now = if a["at_deadline"] == true { 1_000.0 + wait } else { 1_500.0 };
            let missed = round.missed("majors", &coins);
            let n = missed.as_ref().map(|m| m["content"]["coins"].as_array().unwrap().len()).unwrap_or(0) as u64;
            if !round.ready(&words, now) || n != c["missed"].as_u64().unwrap() || missed.as_ref().is_some_and(|m| m["type"] != "connection.missed") {
                wrong.push(format!("{name}: ready {} missed {missed:?}", round.ready(&words, now)));
            }
            if a["at_deadline"] == true && round.ready(&words, now - 1.0) {
                wrong.push(format!("{name}: woke before its deadline"));
            }
        } else if let Some(r) = c.get("rooms") {
            let doc = json!({ "connections": { "majors": { "room": r["room"], "assets": r["assets"], "last": 1 } } });
            let found = connection::rooms(&connection::read(&doc)["majors"]);
            if json!(found) != c["want"] {
                wrong.push(format!("{name}: {found:?}"));
            }
        } else if let Some(j) = c.get("jobs") {
            let lists = j["assets"].as_array().unwrap().clone();
            let new: BTreeSet<String> = j["new"].as_array().unwrap().iter().map(|x| x.as_str().unwrap().to_string()).collect();
            let (words, call) = connection::jobs(&lists, &new, &|l| json!({ "values": [1.0], "for": l }));
            let back = connection::answers(&words, &json!({ "jobs": words.iter().map(|w| json!({ "value": w })).collect::<Vec<_>>() }));
            if json!(words) != c["want_words"] || call["jobs"].as_array().unwrap().len() != words.len() || back.iter().any(|(w, a)| a["value"] != *w) {
                wrong.push(format!("{name}: {words:?} {call}"));
            }
        } else if let Some(t) = c.get("in_test") {
            let kept = connection::read(&json!({ "connections": t }))["sol"].in_test.clone();
            if json!(kept) != c["want"] {
                wrong.push(format!("{name}: {kept:?}"));
            }
        } else {
            wrong.push(format!("{name}: a case of no kind this runner knows"));
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
}

#[test]
fn a_passed_check_gives_the_type_of_every_name() {
    // proves: composer/connections.3
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/connections.json")).unwrap()).unwrap();
    let trend = cases.iter().find(|c| c["name"] == "trend-trade, the strategy file page's example, on its surface").unwrap()["check"].clone();
    let answer: Value = serde_json::from_str(&check(&trend["strategy"].to_string(), &trend["surface"].to_string())).unwrap();
    assert_eq!(answer["passed"], true, "{answer}");
    let names = &answer["names"];
    assert_eq!(names["sol.body[].close"]["type"], "number", "{}", names);
    assert_eq!(names["sma50.body"]["type"], "number");
    assert_eq!(names["sol.body"]["type"], "array");
    assert_eq!(names["size"]["type"], "number");
    assert_eq!(names["self.state"]["type"], "string");
    assert_eq!(names["venue.body[].status"]["type"], "string");
    let schema: Value = serde_json::from_str(&fs::read_to_string(spec().join("schemas/composer.check.schema.json")).unwrap()).unwrap();
    let (mut schemas, mut compiler) = (boon::Schemas::new(), boon::Compiler::new());
    compiler.add_resource("s.json", schema).unwrap();
    let index = compiler.compile("s.json", &mut schemas).unwrap();
    assert!(schemas.validate(&answer, index).is_ok(), "the passed answer fits its schema");
    // A formula reading a name that isn't among them is refused at save, naming it.
    let mut doc = trend["strategy"].clone();
    doc["tree"]["children"][0]["pass"] = json!("sol.body[0].clos > sma50.body");
    let refused: Value = serde_json::from_str(&check(&doc.to_string(), &trend["surface"].to_string())).unwrap();
    assert_eq!(refused["passed"], false);
    assert!(refused["refusals"][0]["reason"].as_str().unwrap().contains("it reads clos"), "{refused}");
    assert_eq!(refused["refusals"][0]["block"], "1.1");
}

#[test]
fn invalid_or_incomplete_surfaces_are_refused() {
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/connections.json")).unwrap()).unwrap();
    let trend = &cases.iter().find(|c| c["name"] == "trend-trade, the strategy file page's example, on its surface").unwrap()["check"];
    for surface in ["not json", "null", "[]"] {
        let answer: Value = serde_json::from_str(&check(&trend["strategy"].to_string(), surface)).unwrap();
        assert_eq!(answer["passed"], false, "{surface}: {answer}");
    }
    let mut surface = trend["surface"].clone();
    let rooms = surface["rooms"].as_object_mut().unwrap();
    let (_, entry) = rooms.iter_mut().next().unwrap();
    entry.as_object_mut().unwrap().remove("body");
    let answer: Value = serde_json::from_str(&check(&trend["strategy"].to_string(), &surface.to_string())).unwrap();
    assert_eq!(answer["passed"], false, "{answer}");
    assert!(answer["refusals"].to_string().contains("schema is missing"), "{answer}");
}

#[test]
fn omitted_room_last_has_no_default_and_is_refused() {
    use agentix_composer::connection;
    let doc = json!({"connections": {"bars": {"room": "market.x.bar"}}, "tree": { "id": "t_13", "type": "line", "children": []}});
    let surface = json!({"rooms": {"market.x.bar": {"body": {"type": "number"}}}});
    assert_eq!(connection::names(&connection::read(&doc), &surface)["bars"].last, Some(0));
    let tree = agentix_composer::tree::read(&doc).unwrap();
    let refusals = connection::check(&doc, &tree, &surface);
    assert!(refusals.iter().any(|r| r.reason.contains("bars") && r.reason.contains("last")), "{refusals:?}");
}

#[test]
fn room_schema_local_refs_are_used_for_formula_checks() {
    use agentix_composer::{connection, formula};
    let doc = json!({"connections": {"bars": {"room": "market.x.bar", "last": 1}}});
    let surface = json!({"rooms": {"market.x.bar": {"body": {"$defs": {"bar": {"type": "object", "properties": {"close": {"type": "number"}}, "required": ["close"]}}, "$ref": "#/$defs/bar"}, "max": 200}}});
    let names = connection::names(&connection::read(&doc), &surface);
    let blocks = |_: &str| (0, json!([]));
    let why = formula::refused("true || bars.body[0].clos > 0.0", &names, &blocks, formula::Wants::Bool);
    assert!(why.as_deref().is_some_and(|s| s.contains("clos")), "{why:?}");
    assert!(formula::refused("bars.body[0].close >= 0.0", &names, &blocks, formula::Wants::Bool).is_none());
}

/// Every row of blocks "Cases", logic, listen, order "Refused when", and the line, if and all rules
/// (packages/spec/cases/blocks.json). A `check` case is a file on its surface; a `run` case steps one
/// mission through events, each pass checked against what it `expect`s. A reply's `"@1.2"` is the ask
/// block 1.2 has out.
// proves: composer/blocks/overview.3, composer/blocks/overview.6, composer/blocks/overview.8, composer/blocks/overview.13, composer/blocks/overview.16, composer/groups/if.2, composer/blocks/order.10
#[test]
fn every_block_case() {
    run_block_cases("blocks.json", 30);
}

/// Every row of blocks "Store and properties", "What is bounded", set, and runtime rule 15's dead-end checks
/// (packages/spec/cases/stores-and-sets.json), in blocks.json's form. A step may `expect` each block's store.
// proves: composer/blocks/overview.5, composer/blocks/overview.12, composer/scout-tools/set.1, composer/overview.7, composer/overview.17
#[test]
fn every_store_and_set_case() {
    run_block_cases("stores-and-sets.json", 15);
}

/// Every row of blocks "Store and properties", set, and each (packages/spec/cases/visibility.json), in blocks.json's form.
/// A `set` is a write: a block after it in the pass reads it (blocks rule 13), and two sets of one block in a pass, the
/// later winning, are both traced (rule 14). A sibling of an `all` doesn't see its siblings' sets until the `all` passes
/// (all rule 5). A copy of an `each` is isolated from the other copies, and the blocks after the `each` read every copy
/// (line rule 2). A step may give `coins`, the copies' coins.
// proves: composer/blocks/overview.13, composer/blocks/overview.14, composer/groups/all.5, composer/groups/line.2, composer/runtime.3, composer/runtime.4
#[test]
fn every_visibility_case() {
    run_block_cases("visibility.json", 8);
}

/// Every row of the composer-side events (packages/spec/cases/synthetic-events.json): a can't say journaled once for each
/// reason it gives (overview rule 11), a deployment that holds entries and lets exits run (rule 14), a stop the venue says
/// is gone placed again on a trade that still holds (rule 13), and an error that climbs to the top to the scout, or to you
/// when the scout can't take it (rule 18). The host sends these in 6.8a, 6.8b and 6.7d; until then they are synthetic.
// proves: composer/overview.11, composer/overview.13, composer/overview.14, composer/overview.17, composer/overview.18, composer/blocks/order.4
#[test]
fn every_synthetic_event_case() {
    run_block_cases("synthetic-events.json", 5);
}

/// Whether `got` has every field `want` names, at any depth; anything else must be equal.
fn subset(want: &Value, got: &Value) -> bool {
    match (want, got) {
        (Value::Object(w), Value::Object(g)) => w.iter().all(|(k, v)| g.get(k).is_some_and(|x| subset(v, x))),
        _ => want == got,
    }
}

/// Runs a block-case file, and returns every journal entry the runs wrote (their bodies, with `type`), for the schema check.
fn run_block_cases(file: &str, at_least: usize) -> Vec<Value> {
    use agentix_composer::block::{Mission, Step};
    use agentix_composer::{group, tree};
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases").join(file)).unwrap()).unwrap();
    assert!(cases.len() >= at_least, "{} cases", cases.len());
    let mut wrong = vec![];
    let mut journal: Vec<Value> = vec![];
    for c in &cases {
        let name = c["name"].as_str().unwrap();
        if let Some(k) = c.get("check") {
            let answer: Value = serde_json::from_str(&check(&k["strategy"].to_string(), &k["surface"].to_string())).unwrap();
            let because = c["because"].as_str().unwrap_or("");
            let code = c["code"].as_str();
            let ok = if c["passed"] == true {
                answer["passed"] == true
            } else {
                code.is_some()
                    && answer["passed"] == false
                    && answer["refusals"].as_array().unwrap().iter().any(|r| r["code"].as_str() == code && r["reason"].as_str().unwrap().contains(because) && (c.get("block").is_none() || r["block"] == c["block"]))
            };
            if !ok {
                wrong.push(format!("{name}: {answer}"));
            }
            continue;
        }
        let r = &c["run"];
        let doc = json!({
            "connections": r.get("connections").cloned().unwrap_or_else(|| json!({ "venue": { "trade": "binance", "mode": "spot", "assets": ["binance:BTC", "binance:USDT"] } })),
            "tree": r["tree"],
        });
        let t = tree::read(&doc).unwrap();
        let mut m = Mission::new(1, &t);
        let mut last_ids: std::collections::BTreeMap<String, String> = Default::default();
        for (i, s) in r["steps"].as_array().unwrap().iter().enumerate() {
            let at = format!("{name}, step {}", i + 1);
            let e = &s["expect"];
            let passed = if s["close"] == true {
                group::close(&mut m);
                group::Passed::default()
            } else {
                let mut step_json = json!({
                    "event": format!("e{}", i + 1), "now": s["now"].as_i64().unwrap_or(i as i64 * 1000),
                    "names": s.get("names").cloned().unwrap_or(json!({})), "new": s.get("new").cloned().unwrap_or(json!([])),
                    "holds": s["holds"] == true, "in_flight": s["in_flight"] == true,
                    "coins": s.get("coins").cloned().unwrap_or(json!({})),
                });
                // The composer-side events (overview rules 13, 14 and 18): a deployment's state, the stops the venue says are
                // gone (an ask written "@1.2" is the ask that block placed), and whether the scout can take a message.
                if let Some(deployment) = s.get("deployment") {
                    step_json["deployment"] = deployment.clone();
                }
                if let Some(down) = s.get("scout_down") {
                    step_json["scout_down"] = down.clone();
                }
                let key_of = |num: &str| tree::in_order(&t).find(|n| n.value().number == num).map(|n| tree::key(n.value()).to_string()).unwrap_or_else(|| num.to_string());
                if let Some(gone) = s.get("gone").and_then(Value::as_array) {
                    step_json["gone"] = gone
                        .iter()
                        .map(|g| {
                            let ask = g["ask"].as_str().unwrap_or_default();
                            let ask = match ask.strip_prefix('@') {
                                Some(block) => m.blocks[&key_of(block)].placed.clone().unwrap_or_default(),
                                None => ask.to_string(),
                            };
                            json!({ "ask": ask, "by_us": g["by_us"] == true })
                        })
                        .collect();
                }
                let mut step: Step = serde_json::from_value(step_json).unwrap();
                for reply in s["replies"].as_array().into_iter().flatten() {
                    let mut reply = reply.clone();
                    if let Some(block) = reply["ask"].as_str().and_then(|a| a.strip_prefix('@')) {
                        reply["ask"] = json!(m.blocks[&key_of(block)].out.as_ref().map(|o| o.id.clone()).unwrap_or_default());
                    }
                    step.replies.push(serde_json::from_value(reply).unwrap());
                }
                group::pass(&doc, &t, &agentix_composer::formula::Programs::default(), &mut m, &step)
            };
            let key_of = |num: &str| tree::in_order(&t).find(|n| n.value().number == num).map(|n| tree::key(n.value()).to_string()).unwrap_or_else(|| num.to_string());
            let said = format!("{:#?}", passed.trace);
            for a in passed.outbox.iter().filter(|a| a.body.get("type").is_some()) {
                journal.push(a.body.clone());
            }
            for (n, want) in e["states"].as_object().into_iter().flatten() {
                let k = key_of(n);
                if m.state(&k).word() != want.as_str().unwrap() {
                    wrong.push(format!("{at}: {n} is {}, wants {want}; trace {said}", m.state(&k).word()));
                }
            }
            for (n, want) in e["runs"].as_object().into_iter().flatten() {
                let k = key_of(n);
                if Some(m.blocks[&k].runs) != want.as_u64() {
                    wrong.push(format!("{at}: {n} ran {}, wants {want}", m.blocks[&k].runs));
                }
            }
            for (n, want) in e["stores"].as_object().into_iter().flatten() {
                let got = &m.blocks[&key_of(n)].store;
                let same = got.as_object().map(|o| o.len()) == want.as_object().map(|o| o.len())
                    && want.as_object().unwrap().iter().all(|(k, v)| got.get(k).is_some_and(|g| g.as_f64().zip(v.as_f64()).map_or(g == v, |(a, b)| (a - b).abs() < 1e-9)));
                if !same {
                    wrong.push(format!("{at}: {n}'s store is {got}, wants {want}; trace {said}"));
                }
            }
            for (n, want) in e["active"].as_object().into_iter().flatten() {
                let k = key_of(n);
                if Some(m.blocks[&k].active) != want.as_bool() {
                    wrong.push(format!("{at}: {n} active {}, wants {want}; trace {said}", m.blocks[&k].active));
                }
            }
            for want in e["trace"].as_array().into_iter().flatten() {
                if !passed.trace.iter().any(|l| l.contains(want.as_str().unwrap())) {
                    wrong.push(format!("{at}: no trace line says {want}: {said}"));
                }
            }
            if let Some(asks) = e["asks"].as_array() {
                // Journal entries are compared only when the case names one (overview rule 11): a case that doesn't name
                // them keeps its meaning, and the journal's own cases name theirs.
                let journal_named = asks.iter().any(|a| a["to"] == "journal");
                let out: Value = serde_json::to_value(passed.outbox.iter().filter(|a| journal_named || a.to != agentix_composer::shapes::TO_JOURNAL).collect::<Vec<_>>()).unwrap();
                let fits = |want: &Value, got: &Value| -> bool {
                    fn sub(w: &Value, g: &Value) -> bool {
                        match (w, g) {
                            (Value::Object(w), Value::Object(g)) => w.iter().all(|(k, v)| g.get(k).is_some_and(|x| sub(v, x))),
                            (Value::Number(a), Value::Number(b)) => (a.as_f64().unwrap() - b.as_f64().unwrap()).abs() < 1e-9,
                            _ => w == g,
                        }
                    }
                    got["block"] == want["block"] && got["to"] == want["to"] && sub(&want.get("body").cloned().unwrap_or(json!({})), &got["body"])
                };
                if out.as_array().unwrap().len() != asks.len() || !asks.iter().all(|w| out.as_array().unwrap().iter().any(|g| fits(w, g))) {
                    wrong.push(format!("{at}: the outbox is {out}, wants {}", Value::Array(asks.clone())));
                }
            }
            // The expected bodies of the step's asks that carry a type (scout messages included) are validated in full too.
            for want in e["asks"].as_array().into_iter().flatten() {
                if let Some(body) = want.get("body").filter(|b| b.get("type").is_some()) {
                    journal.push(body.clone());
                }
            }
            // The journal's entries of this step: exactly these, each with the block and the body fields it names (rule 11).
            if let Some(journal) = e["journal"].as_array() {
                let got: Vec<&agentix_composer::shapes::Ask> = passed.outbox.iter().filter(|a| a.to == agentix_composer::shapes::TO_JOURNAL).collect();
                let fits = got.len() == journal.len()
                    && journal.iter().all(|want| got.iter().any(|g| want.get("block").is_none_or(|b| b.as_str() == Some(g.block.as_str())) && subset(&want.get("body").cloned().unwrap_or(json!({})), &g.body)));
                if !fits {
                    wrong.push(format!("{at}: the journal is {:?}, wants {}", got.iter().map(|g| (&g.block, &g.body)).collect::<Vec<_>>(), Value::Array(journal.clone())));
                }
            }
            // Every expected journal entry is validated in full, as written: a subset match above must not hide a schema miss.
            for want in e["journal"].as_array().into_iter().flatten() {
                if let Some(body) = want.get("body") {
                    journal.push(body.clone());
                }
            }
            for (n, keys) in e["body_keys"].as_object().into_iter().flatten() {
                let body = passed.outbox.iter().find(|a| a.block == *n).map(|a| a.body.clone()).unwrap_or_default();
                let mut got: Vec<&String> = body.as_object().map(|o| o.keys().collect()).unwrap_or_default();
                got.sort();
                if json!(got) != *keys {
                    wrong.push(format!("{at}: {n}'s ask carries {got:?}, wants {keys}"));
                }
            }
            if let Some(n) = e["new_ask_id"].as_str() {
                let k = key_of(n);
                let now = m.blocks[&k].out.as_ref().map(|o| o.id.clone());
                if now.is_none() || now.as_ref() == last_ids.get(n) {
                    wrong.push(format!("{at}: {n}'s retry kept the id {now:?}"));
                }
            }
            for (n, p) in &m.blocks {
                if let Some(o) = &p.out {
                    last_ids.insert(n.clone(), o.id.clone());
                }
            }
        }
    }
    assert!(wrong.is_empty(), "{wrong:#?}");
    journal
}

/// Whether a journal entry's content fits its room.journal type (packages/spec/schemas/room.journal.schema.json): the type is one of
/// the room's narrative types, and the content is valid under that type's content schema.
fn journal_content_fits(room: &Value, entry: &Value) -> Result<(), String> {
    let kind = entry["type"].as_str().ok_or("the entry has no type")?;
    let variant = room["anyOf"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|v| v["properties"]["type"]["const"] == kind)
        .ok_or_else(|| format!("{kind} isn't a room.journal type"))?;
    let mut content = variant["properties"]["content"].clone();
    content["$defs"] = room["$defs"].clone();
    let (mut schemas, mut compiler) = (boon::Schemas::new(), boon::Compiler::new());
    compiler.add_resource("content.json", content).map_err(|e| e.to_string())?;
    let index = compiler.compile("content.json", &mut schemas).map_err(|e| e.to_string())?;
    schemas.validate(&entry["content"], index).map_err(|e| format!("{kind}: {e}"))
}

/// Every journal entry the composer writes in the case files fits room.journal: its type is a narrative type, and its content is valid
/// under that type. The case files are run to find the entries, so an entry that drifts from the room fails here, before the host does.
// proves: composer/overview.11, composer/overview.18
#[test]
fn every_journal_entry_fits_the_room_schema() {
    let room: Value = serde_json::from_str(&fs::read_to_string(spec().join("schemas/room.journal.schema.json")).unwrap()).unwrap();
    let mut entries: Vec<Value> = vec![];
    for file in ["blocks.json", "stores-and-sets.json", "visibility.json", "synthetic-events.json"] {
        entries.extend(run_block_cases(file, 0));
    }
    for file in ["runtime-cycle.json", "runtime-asks.json", "runtime-guards.json"] {
        let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases").join(file)).unwrap()).unwrap();
        for case in cases.iter().filter(|c| c.get("refused_at_load").is_none()) {
            for answer in execute(case) {
                let answer: Value = serde_json::from_str(&answer).unwrap();
                for a in answer["outbox"].as_array().into_iter().flatten() {
                    if a["body"].get("type").is_some() {
                        entries.push(a["body"].clone());
                    }
                }
            }
            // The expected outbox bodies of the case, validated in full as written.
            for step in case["expect"].as_array().into_iter().flatten() {
                for a in step["outbox"].as_array().into_iter().flatten() {
                    if a["body"].get("type").is_some() {
                        entries.push(a["body"].clone());
                    }
                }
            }
        }
    }
    assert!(!entries.is_empty(), "the case files give journal entries to check");
    let misfits: Vec<String> = entries.iter().filter_map(|e| journal_content_fits(&room, e).err()).collect();
    assert!(misfits.is_empty(), "{} journal entries don't fit room.journal: {misfits:#?}", misfits.len());
}

#[test]
fn a_bad_range_or_missing_last_is_refused_at_save() {
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/connections.json")).unwrap()).unwrap();
    let surface = &cases[0]["check"]["surface"];
    let mut doc = cases[0]["check"]["strategy"].clone();
    doc["connections"]["sol"].as_object_mut().unwrap().remove("last");
    let no_last: Value = serde_json::from_str(&check(&doc.to_string(), &surface.to_string())).unwrap();
    assert_eq!(no_last["passed"], false, "missing last must be refused: {no_last}");
    assert!(no_last["refusals"].as_array().unwrap().iter().any(|r| {
        r["pointer"].as_str().unwrap().contains("sol") && r["reason"].as_str().unwrap().contains("last")
    }), "{no_last}");
    let mut zero_last = cases[0]["check"]["strategy"].clone();
    zero_last["connections"]["sol"]["last"] = json!(0);
    let tree = agentix_composer::tree::read(&zero_last).unwrap();
    let conn_refusals = agentix_composer::connection::check(&zero_last, &tree, surface);
    assert!(conn_refusals.iter().any(|r| r.reason.contains("sol") && r.reason.contains("last")), "{conn_refusals:?}");

    let mut doc = cases[0]["check"]["strategy"].clone();
    doc["connections"]["sma50"]["input"] = json!("{'values': sol.range.map(b, b.body.close), 'period': 50}");
    let bad_range: Value = serde_json::from_str(&check(&doc.to_string(), &surface.to_string())).unwrap();
    assert_eq!(bad_range["passed"], false, "reading range must be refused: {bad_range}");
    assert!(bad_range["refusals"].as_array().unwrap().iter().any(|r| r["reason"].as_str().unwrap().contains("range") && r["reason"].as_str().unwrap().contains("body")), "{bad_range}");

    let mut doc = cases[0]["check"]["strategy"].clone();
    doc["tree"]["children"][0]["pass"] = json!("sol.latest.body.close > 0.0");
    let bad_latest: Value = serde_json::from_str(&check(&doc.to_string(), &surface.to_string())).unwrap();
    assert_eq!(bad_latest["passed"], false, "reading latest must be refused: {bad_latest}");
    assert!(bad_latest["refusals"].as_array().unwrap().iter().any(|r| r["reason"].as_str().unwrap().contains("latest") && r["reason"].as_str().unwrap().contains("body")), "{bad_latest}");
}

// ── runtime-cycle.json: a program run through its calls as a host runs it (runtime "Cases", build plan 6.6a) ──

/// Every case runs twice: the same events give the same answers, byte for byte (overview.20). Then each answer is
/// what its case expects.
#[test]
fn every_runtime_cycle_case() {
    use agentix_composer::load;
    let mut total = 0;
    let mut out_of_date: Vec<String> = vec![];
    // The runtime's case files: the cycle (6.6a), asks, guards and checks (6.6b).
    for file in ["runtime-cycle.json", "runtime-asks.json", "runtime-guards.json", "runtime-checks.json"] {
        let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases").join(file)).unwrap()).unwrap();
        total += cases.len();
        for case in &cases {
            let name = case["name"].as_str().unwrap();
            // A case the file refuses at load: each part it names is in the refusal.
            if let Some(wanted) = case.get("refused_at_load").and_then(Value::as_array) {
                let loaded: Value = serde_json::from_str(&load(&case["strategy"].to_string(), "", "")).unwrap();
                let text = loaded["refused"].to_string();
                assert!(loaded.get("refused").is_some(), "{name}: it should be refused at load: {loaded}");
                for part in wanted {
                    assert!(text.contains(part.as_str().unwrap()), "{name}: the refusal names {part}: {loaded}");
                }
                continue;
            }
            let first = execute(case);
            assert_eq!(first, execute(case), "{name}: the same events gave different answers");
            // Every case is checked, so one run shows each case that is out of date: each mismatch is printed as it happens.
            if std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| expect(name, case["expect"].as_array().unwrap(), &first))).is_err() {
                out_of_date.push(name.to_string());
            }
        }
    }
    assert!(total >= 10, "{total} cases");
    assert!(out_of_date.is_empty(), "{} cases are out of date: {out_of_date:#?}", out_of_date.len());
}

/// Runs a case's script through the library's calls, as the host does: `load`, `take`, `next`, `answer`. A
/// restart calls `load` again with the save of the last commit, or with nothing for a program that starts over.
/// Returns each answer's text, in order.
fn execute(case: &Value) -> Vec<String> {
    use agentix_composer::{answer, load, next, take};
    let file = case["strategy"].to_string();
    let name = case["name"].as_str().unwrap();
    let loaded: Value = serde_json::from_str(&load(&file, "", "")).unwrap();
    assert!(loaded.get("refused").is_none(), "{name}: refused {loaded}");
    let mut answers: Vec<String> = vec![];
    let mut last_save = String::new();
    // The id of the newest commit's first outbox entry: a door event names it as "$last_ask", since an ask's id is made
    // by the composer and a case can't know it in advance.
    let mut last_ask = String::new();
    for op in case["script"].as_array().unwrap() {
        let before = answers.len();
        if let Some(event) = op.get("take") {
            let mut event = event.clone();
            if event.get("ask").and_then(Value::as_str) == Some("$last_ask") {
                event["ask"] = json!(last_ask);
            }
            if event.pointer("/body/ask").and_then(Value::as_str) == Some("$last_ask") {
                event["body"]["ask"] = json!(last_ask);
            }
            let refused = take(&event.to_string());
            assert!(refused.is_empty(), "{name}: the event was refused: {refused}");
        } else if op == "next" {
            answers.push(next());
        } else if let Some(calls) = op.get("answer") {
            answers.push(answer(&calls.to_string()));
        } else if let Some(restart) = op.get("restart") {
            let saved = if restart == "last" { last_save.clone() } else { String::new() };
            let loaded: Value = serde_json::from_str(&load(&file, &saved, "")).unwrap();
            assert!(loaded.get("refused").is_none(), "{name}: the restart was refused {loaded}");
            continue;
        } else {
            panic!("{name}: an unknown script step {op}");
        }
        if answers.len() > before {
            let got: Value = serde_json::from_str(answers.last().unwrap()).unwrap();
            if got["answer"] == "commit" {
                last_save = got["save"].to_string();
                if let Some(first) = got["outbox"].get(0) {
                    last_ask = first["id"].as_str().unwrap_or_default().to_string();
                }
            }
        }
    }
    answers
}

/// Whether `actual` has every field `expected` names, with the same value.
fn json_eq(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => (x.as_f64().unwrap_or(f64::NAN) - y.as_f64().unwrap_or(f64::NAN)).abs() < 1e-9,
        (Value::Array(x), Value::Array(y)) => x.len() == y.len() && x.iter().zip(y).all(|(a, b)| json_eq(a, b)),
        (Value::Object(x), Value::Object(y)) => x.len() == y.len() && x.iter().all(|(k, v)| y.get(k).is_some_and(|yv| json_eq(v, yv))),
        _ => a == b,
    }
}

fn includes(actual: &Value, expected: &Value) -> bool {
    expected.as_object().unwrap().iter().all(|(key, value)| actual.get(key).is_some_and(|a| json_eq(a, value)))
}

/// Each answer is what its case says: its kind, its calls, its outbox, its lines and its notes.
fn expect(name: &str, expected: &[Value], answers: &[String]) {
    let got: Vec<Value> = answers.iter().map(|a| serde_json::from_str(a).unwrap()).collect();
    assert_eq!(got.len(), expected.len(), "{name}: {} answers, {} expected: {got:?}", got.len(), expected.len());
    for (i, (g, e)) in got.iter().zip(expected).enumerate() {
        assert_eq!(g["answer"], e["answer"], "{name}, answer {i}: {g}");
        if let Some(calls) = e.get("calls") {
            let calls = calls.as_array().unwrap();
            let got_calls = g["calls"].as_array().map(Vec::as_slice).unwrap_or(&[]);
            assert_eq!(got_calls.len(), calls.len(), "{name}, answer {i}: the calls are {g}");
            for (c, ec) in got_calls.iter().zip(calls) {
                assert!(includes(c, ec), "{name}, answer {i}: call {c} isn't {ec}");
            }
        }
        if let Some(outbox) = e.get("outbox") {
            let outbox = outbox.as_array().unwrap();
            // Journal entries are compared only when the case names one (overview rule 11), as in the block cases.
            let journal_named = outbox.iter().any(|a| a["to"] == "journal");
            let got_outbox: Vec<Value> = g["outbox"].as_array().unwrap().iter().filter(|a| journal_named || a["to"] != "journal").cloned().collect();
            assert_eq!(got_outbox.len(), outbox.len(), "{name}, answer {i}: the outbox is {}", g["outbox"]);
            for (a, ea) in got_outbox.iter().zip(outbox) {
                assert!(includes(a, ea), "{name}, answer {i}: outbox entry {a} isn't {ea}");
            }
        }
        if let Some(k) = e.get("outbox_same_as").and_then(Value::as_u64) {
            assert_eq!(g["outbox"], got[k as usize]["outbox"], "{name}, answer {i}: the outbox isn't answer {k}'s");
        }
        for line in e.get("lines").and_then(Value::as_array).into_iter().flatten() {
            let lines = g["trace"]["lines"].as_array().unwrap();
            assert!(lines.iter().any(|l| includes(l, line)), "{name}, answer {i}: no line {line} in {}", g["trace"]);
        }
        for text in e.get("notes_has").and_then(Value::as_array).into_iter().flatten() {
            let text = text.as_str().unwrap();
            let notes = g["trace"]["notes"].as_array().unwrap();
            assert!(notes.iter().any(|n| n.as_str().unwrap().contains(text)), "{name}, answer {i}: no note with {text:?} in {}", g["trace"]["notes"]);
        }
    }
}

/// Who reads each name is known at load (runtime rule 14): the listeners map, built from the formulas.
#[test]
fn the_listeners_are_known_at_load() {
    use agentix_composer::cycle::Program;
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/runtime-cycle.json")).unwrap()).unwrap();
    let program = Program::load(&cases[0]["strategy"], &Value::Null, &Value::Null).ok().unwrap();
    let listeners = program.listeners();
    assert_eq!(listeners["sol"], std::collections::BTreeSet::from(["n_1_1".to_string()]), "sol is read by block 1.1, and only it");
    assert_eq!(listeners["sma"], std::collections::BTreeSet::from(["n_1_1".to_string()]), "sma is read by block 1.1");
    assert!(!listeners.contains_key("1.0"), "a number read by no formula isn't a name");
}

/// Door, agent, edit and mission events queue, and none is merged or dropped (runtime rule 13; decision 14). Two
/// door answers and an agent's call arrive while a gather is out: each is taken after it, in order, and journaled.
// proves: composer/runtime.13
#[test]
// proves: composer/agent-channel.6, composer/agent-channel.7
fn a_door_or_agent_event_is_never_merged_or_dropped() {
    use agentix_composer::{answer, load, next, take};
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/runtime-cycle.json")).unwrap()).unwrap();
    let file = cases[0]["strategy"].to_string();
    assert!(load(&file, "", "").contains("\"rooms\""));
    let bar = |k: i64| json!({ "time": k * 60_000, "close": 100.0 + k as f64 });
    let list = json!({ "kind": "data", "id": "d5", "room": "market.binance.SOL-USDT.bar.1m", "time": 5 * 60_000, "body": (1..=5).rev().map(bar).collect::<Vec<_>>() });
    assert!(take(&list.to_string()).is_empty());
    let gather: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(gather["answer"], "gather", "{gather}");
    for door in ["dd", "dd2"] {
        assert!(take(&json!({ "kind": "connection", "id": door, "connection": "venue", "body": { "ask": "ask_nobody", "status": "done" } }).to_string()).is_empty());
    }
    assert!(take(&json!({ "kind": "connection", "id": "ag", "connection": "scout", "body": { "mission": 1, "tool": "fill", "input": {} } }).to_string()).is_empty());
    let answered: Value = serde_json::from_str(&answer(&json!({ "answers": [{ "connection": "sma", "answered_at": 300_500, "output": 103.0 }] }).to_string())).unwrap();
    assert_eq!(answered["answer"], "commit", "{answered}");
    // Queued door events drain together in one cycle; an agent call to an unknown mission receives a refusal.
    let commit: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(commit["answer"], "commit", "{commit}");
    assert_eq!(commit["trace"]["notes"].as_array().unwrap().len(), 2, "both door events noted: {commit}");
    assert_eq!(commit["outbox"], json!([]), "{commit}");
    let ag_commit: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(ag_commit["answer"], "commit", "{ag_commit}");
    assert!(ag_commit["outbox"].as_array().unwrap().iter().any(|a| a["to"] == "scout" && a["body"]["content"]["refused"][0]["reason"].as_str().is_some_and(|reason| reason.contains("mission"))), "the call is refused: {ag_commit}");
    assert_eq!(serde_json::from_str::<Value>(&next()).unwrap()["answer"], "idle");
}

/// A group under `each` runs a copy per coin; what the composer can't run yet is refused, by its part, at load: several
/// coins with no group running `each` over them, a function over several coins with no group running `each` over them,
/// a group that runs `each` over one room, and an `each` inside an `each` (line rule 2; connections rules 8 and 12).
// proves: composer/groups/line.2
#[test]
fn what_a_copy_cannot_run_yet_is_refused_at_load() {
    use agentix_composer::cycle::Program;
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/runtime-cycle.json")).unwrap()).unwrap();
    let coin = cases.iter().find(|c| c["name"].as_str().is_some_and(|n| n.contains("one copy per coin"))).unwrap();
    let codes = |file: &Value| -> Vec<String> {
        Program::load(file, &Value::Null, &Value::Null).err().unwrap_or_default().into_iter().map(|r| r.code).collect()
    };
    assert!(Program::load(&coin["strategy"], &Value::Null, &Value::Null).is_ok(), "the copies load");
    let mut outside = coin["strategy"].clone();
    let per_coin = outside["tree"].clone();
    outside["tree"] = json!({ "id": "t_14", "type": "line", "title": "top", "children": [per_coin, { "id": "t_15", "type": "logic", "title": "all at once", "pass": "coins.body[0].close > 1.0" }] });
    assert!(Program::load(&outside, &Value::Null, &Value::Null).is_ok(), "a block outside a copy sees every coin together (connections rule 8): {:?}", codes(&outside));
    let mut no_each = coin["strategy"].clone();
    no_each["tree"].as_object_mut().unwrap().remove("each");
    assert!(codes(&no_each).iter().any(|c| c == "connection.needs_each"), "{:?}", codes(&no_each));
    let mut over_one = coin["strategy"].clone();
    over_one["tree"]["each"] = json!("venue");
    assert!(codes(&over_one).iter().any(|c| c == "connection.each_no_coins"), "{:?}", codes(&over_one));
    let mut nested = coin["strategy"].clone();
    nested["tree"] = json!({ "id": "t_16", "type": "line", "title": "top", "children": [{ "id": "t_17", "type": "line", "title": "outer", "each": "coins", "children": [{ "id": "t_18", "type": "line", "title": "inner", "each": "coins", "children": [{ "id": "t_19", "type": "logic", "title": "b", "pass": "true" }] }] }] });
    assert!(codes(&nested).iter().any(|c| c == "tree.nested_each"), "{:?}", codes(&nested));
}

/// An order inside a coin's copy trades that coin: its body carries the copy's list, and its ask is the copy's own
/// (connections rule 10; line rule 2). The same block in another copy is a different ask.
// proves: composer/connections.10
#[test]
fn an_order_in_a_copy_trades_its_own_coin() {
    use agentix_composer::{answer, load, next, take};
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/runtime-cycle.json")).unwrap()).unwrap();
    let coin = cases.iter().find(|c| c["name"].as_str().is_some_and(|n| n.contains("one copy per coin"))).unwrap();
    assert!(load(&coin["strategy"].to_string(), "", "").contains("\"rooms\""));
    let bars = |room: &str| json!({ "kind": "data", "id": format!("d-{room}"), "room": room, "time": 5 * 60_000, "body": (1..=5).rev().map(|k: i64| json!({ "time": k * 60_000, "close": 100.0 + k as f64 })).collect::<Vec<_>>() });
    take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string());
    next();
    take(&bars("market.binance.binance:SOL-binance:USDT.bar.1m").to_string());
    next();
    let commit: Value = serde_json::from_str(&answer(&json!({ "answers": [{ "connection": "sma", "answered_at": 300_500, "output": { "jobs": [103.0] } }] }).to_string())).unwrap();
    assert_eq!(commit["answer"], "commit", "{commit}");
    let order = &commit["outbox"][0];
    assert_eq!(order["block"], "1.2@binance:SOL-binance:USDT", "{commit}");
    assert_eq!(order["body"]["coin"], json!(["binance:SOL", "binance:USDT"]), "{commit}");
    assert_eq!(order["body"]["via"], "venue", "{commit}");
}

#[test]
fn outside_each_names_give_the_coin_list() {
    // proves: composer/connections.8
    // A block outside a group that runs `each` over a connection reads every coin together, as a list in asset order
    // (connections rule 8). `check`'s names say so: the connection is the list, each coin's names are under `name[]`,
    // and inside a copy the same connection is that coin's own names.
    let surface = json!({ "rooms": { "market.binance.{assets}.bar.1h": { "body": { "type": "object", "properties": { "close": { "type": "number" } }, "required": ["close"] }, "max": 200 } } });
    let strategy = json!({
        "agentix": 1,
        "name": "outside",
        "directions": "A block outside the copies sees every coin.",
        "explore": { "every": "1h" },
        "connections": { "majors": { "room": "market.binance.{assets}.bar.1h", "assets": [["binance:BTC", "binance:USDT"], ["binance:ETH", "binance:USDT"]], "last": 200, "wake": "each" } },
        "tree": { "id": "t_20", "type": "line", "title": "outside", "children": [
            { "id": "t_21", "type": "line", "title": "per coin", "each": "majors", "children": [{ "id": "t_22", "type": "logic", "title": "in copy", "pass": "majors.body[0].close > 0.0" }] },
            { "id": "t_23", "type": "logic", "title": "outside view", "pass": "majors.map(c, c.body[0].close).size() > 0" }
        ] }
    });
    let answer: Value = serde_json::from_str(&check(&strategy.to_string(), &surface.to_string())).unwrap();
    assert_eq!(answer["passed"], true, "{answer}");
    let names = &answer["names"];
    assert_eq!(names["majors"]["type"], "array", "{names}");
    assert_eq!(names["majors[].body[].close"]["type"], "number", "{names}");
    assert_eq!(names["majors.body[].close"]["type"], "number", "the copy's own coin: {names}");
}

/// Runtime rule 17: a commit over the host's limit on one write is refused by name. The save holds a held answer of
/// `WRITE_LIMIT` bytes of JSON, so the commit is over it. Nothing is saved or sent, the refusal stays until the
/// program is loaded again, and a fresh load runs again.
#[test]
fn a_commit_over_the_write_limit_is_refused_by_name() {
    // proves: composer/runtime.17
    use agentix_composer::{answer, load, next, take};
    let file = json!({
        "agentix": 1,
        "name": "refusal",
        "directions": "A commit too large for one write.",
        "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": "market.x.bar", "last": 5, "wake": "each" },
            "sma": { "function": "indicators.sma", "when": "bars", "deadline": "2s", "input": "{'values': bars.body.map(b, b.close), 'period': 1}" }
        },
        "tree": { "id": "t_24", "type": "line", "title": "t", "children": [{ "id": "t_25", "type": "logic", "title": "l", "pass": "sma.body > 0.0" }] }
    });
    let loaded: Value = serde_json::from_str(&load(&file.to_string(), "", "")).unwrap();
    assert!(loaded["refused"].is_null(), "{loaded}");
    let data = json!({ "kind": "data", "id": "d1", "room": "market.x.bar", "time": 100, "body": [{ "close": 1.0 }] });
    assert_eq!(take(&data.to_string()), "");
    let gather: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(gather["answer"], "gather", "{gather}");
    // The save holds the answer, so a string of the limit's size puts the commit over it (the save adds its own bytes).
    let big = "a".repeat(agentix_composer::cycle::WRITE_LIMIT);
    let answers = json!({ "answers": [{ "connection": "sma", "answered_at": 500, "output": { "value": big } }] });
    let refused: Value = serde_json::from_str(&answer(&answers.to_string())).unwrap();
    assert_eq!(refused["answer"], "refused", "{refused:.200}");
    assert_eq!(refused["error"], "commit_too_large");
    assert_eq!(refused["limit"], agentix_composer::cycle::WRITE_LIMIT);
    assert!(refused["bytes"].as_u64().unwrap() > agentix_composer::cycle::WRITE_LIMIT as u64, "{refused:.200}");
    assert!(refused.get("save").is_none() && refused.get("outbox").is_none(), "nothing is saved or sent");
    let again: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(again["answer"], "refused", "the refusal stays: {again:.200}");
    let fresh: Value = serde_json::from_str(&load(&file.to_string(), "", "")).unwrap();
    assert!(fresh["refused"].is_null());
    let idle: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(idle["answer"], "idle", "a fresh load runs again: {idle}");
}

#[test]
fn unreadable_saved_state_is_refused() {
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/runtime-cycle.json")).unwrap()).unwrap();
    let file = cases[0]["strategy"].to_string();
    let result: Value = serde_json::from_str(&agentix_composer::load(&file, "{broken", "")).unwrap();
    assert_eq!(result["rooms"], json!([]));
    assert!(result["refused"][0].as_str().unwrap().contains("the saved state isn't readable"), "{result}");
}

#[test]
fn a_function_error_keeps_the_last_good_answer_for_later_cycles() {
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/runtime-cycle.json")).unwrap()).unwrap();
    let mut case = cases.into_iter().find(|c| c["name"].as_str().unwrap().starts_with("a missed deadline means")).unwrap();
    case["script"][7] = json!({"answer": {"answers": [{"connection":"sma", "answered_at":360500, "error":{"kind":"venue_down", "message":"unavailable"}}]}});
    case["expect"][4]["notes_has"] = json!(["answered an error"]);
    let answers = execute(&case);
    expect("a function error preserves the last good answer", case["expect"].as_array().unwrap(), &answers);
    let commits: Vec<Value> = answers.iter().map(|s| serde_json::from_str(s).unwrap()).collect();
    assert_eq!(commits[2]["save"]["answers"], commits[4]["save"]["answers"], "an error must not replace the held answer");
}

#[test]
fn unreadable_fill_does_not_look_flat() {
    use agentix_composer::instance::{Fill, Instance};
    let mut inst = Instance { mission: Default::default(), fills: Default::default(), asks: Default::default(), no_stop: Default::default(), answers: Default::default(), stale_rooms: Default::default() };
    inst.fills.insert("ask-1".into(), Fill { side: "buy".into(), filled: "not-an-amount".into(), coin: String::new(), block: String::new(), block_id: None, trade: None });
    assert!(inst.holds().unwrap_err().contains("ask-1"));
}

#[test]
fn unknown_holdings_block_entries_but_allow_exits() {
    use agentix_composer::{block::{Mission, Step}, formula::Programs, group, tree};
    for (side, expected_asks) in [("buy", 0), ("sell", 1)] {
        let doc = json!({"tree": { "id": "t_26", "type":"line", "title":"test", "children":[{ "id": "t_27", "type":"order", "title":"order", "via":"venue", "bound":"once",
            "fields":{"side":side,"type":"market","qty":{"cel":"1.0"}},
            "ask":{"deadline":"1h","catch":"up"}
        }]}});
        let tree = tree::read(&doc).unwrap();
        let mut mission = Mission::new(1, &tree);
        let step = Step { event:"e".into(), holds:true, holds_error:Some("fill is unreadable".into()), ..Default::default() };
        let result = group::pass(&doc, &tree, &Programs::default(), &mut mission, &step);
        assert_eq!(result.outbox.len(), expected_asks, "{side}: {:?}", result.trace);
        if side == "buy" { assert!(result.trace.iter().any(|line| line.contains("fill is unreadable")), "{:?}", result.trace); }
    }
}

#[test]
fn a_job_error_preserves_its_last_good_answer() {
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/runtime-cycle.json")).unwrap()).unwrap();
    let mut case = cases.into_iter().find(|c| c["name"].as_str().unwrap().starts_with("a missed deadline means")).unwrap();
    case["script"][7] = json!({"answer":{"answers":[{"connection":"sma","answered_at":360500,"output":{"jobs":[{"error":"unavailable"}]}}]}});
    case["expect"][4]["notes_has"] = json!(["answered an error"]);
    let answers = execute(&case);
    expect("a job error preserves its held answer", case["expect"].as_array().unwrap(), &answers);
    let answers: Vec<Value> = answers.iter().map(|a| serde_json::from_str(a).unwrap()).collect();
    assert_eq!(answers[2]["save"]["answers"], answers[4]["save"]["answers"]);
}

#[test]
fn unknown_holdings_keep_old_if_branch_and_its_exit_active() {
    use agentix_composer::{block::{Mission, Step}, formula::Programs, group, tree};
    let doc = json!({"tree":{ "id": "t_28", "type":"line","children":[{ "id": "t_29", "type":"if","children":[
        { "id": "t_49", "guard":"x > 0", "children":[{ "id": "t_30", "type":"order","title":"exit","via":"venue","bound":"once","fields":{"side":"sell","type":"market","qty":{"cel":"1.0"}},"ask":{"deadline":"1h","catch":"up"}}]},
        { "id": "t_52", "children":[{ "id": "t_31", "type":"order","title":"entry","via":"venue","bound":"once","fields":{"side":"buy","type":"market","qty":{"cel":"1.0"}},"ask":{"deadline":"1h","catch":"up"}}]}
    ]}]}});
    let tree = tree::read(&doc).unwrap();
    let mut mission = Mission::new(1, &tree);
    let programs = Programs::default();
    let first: Step = serde_json::from_value(json!({"event":"one","names":{"x":1},"route":[],"holds":true,"holds_error":"unreadable fill"})).unwrap();
    let initial = group::pass(&doc, &tree, &programs, &mut mission, &first);
    assert!(initial.outbox.iter().any(|a| a.body.pointer("/order/side") == Some(&json!("sell"))), "old branch exit must run: {:?}", initial.trace);
    let second: Step = serde_json::from_value(json!({"event":"two","names":{"x":0},"holds":true,"holds_error":"unreadable fill"})).unwrap();
    let result = group::pass(&doc, &tree, &programs, &mut mission, &second);
    assert!(result.trace.iter().any(|s| s.contains("holds its branch")), "{:?}", result.trace);
    assert!(!result.outbox.iter().any(|a| a.body.get("close").is_some()), "no synthetic close when holdings are unknown");
    assert!(!result.outbox.iter().any(|a| a.body.pointer("/order/side") == Some(&json!("buy"))), "no new entry");
}

#[test]
fn unknown_holdings_do_not_stop_an_all_groups_exit() {
    use agentix_composer::{block::{Mission, Step}, formula::Programs, group, tree};
    let doc = json!({"tree":{ "id": "t_32", "type":"all","title":"protect","children":[{ "id": "t_33", "type":"order","title":"exit","via":"venue","bound":"once","fields":{"side":"sell","type":"market","qty":{"cel":"1.0"}},"ask":{"deadline":"1h","catch":"up"}}]}});
    let tree = tree::read(&doc).unwrap();
    let mut mission = Mission::new(1, &tree);
    let step = Step { event:"e".into(), holds:true, holds_error:Some("fill is unreadable".into()), ..Default::default() };
    let result = group::pass(&doc, &tree, &Programs::default(), &mut mission, &step);
    assert!(result.outbox.iter().any(|a| a.body.pointer("/order/side") == Some(&json!("sell"))), "exit must run: {:?}", result.trace);
}

#[test]
fn unknown_holdings_allow_exit_that_becomes_ready_after_switch_request() {
    use agentix_composer::{block::{Mission, Step}, formula::Programs, group, tree};
    let doc = json!({"tree":{ "id": "t_34", "type":"line","children":[{ "id": "t_35", "type":"if","children":[
        { "id": "t_50", "guard":"x > 0", "children":[
            { "id": "t_36", "type":"logic","title":"wait for exit","pass":"ready"},
            { "id": "t_37", "type":"order","title":"exit","via":"venue","bound":"once","fields":{"side":"sell","type":"market","qty":{"cel":"1.0"}},"ask":{"deadline":"1h","catch":"up"}}
        ]},
        { "id": "t_53", "children":[{ "id": "t_38", "type":"order","title":"entry","via":"venue","bound":"once","fields":{"side":"buy","type":"market","qty":{"cel":"1.0"}},"ask":{"deadline":"1h","catch":"up"}}]}
    ]}]}});
    let tree = tree::read(&doc).unwrap();
    let mut mission = Mission::new(1, &tree);
    let programs = Programs::default();
    let initial: Step = serde_json::from_value(json!({"event":"one","names":{"x":1,"ready":false},"holds":true,"holds_error":"unreadable fill"})).unwrap();
    let first = group::pass(&doc, &tree, &programs, &mut mission, &initial);
    assert!(first.outbox.is_empty(), "exit not yet ready: {:?}", first.outbox);
    let switched: Step = serde_json::from_value(json!({"event":"two","names":{"x":0,"ready":true},"holds":true,"holds_error":"unreadable fill"})).unwrap();
    let result = group::pass(&doc, &tree, &programs, &mut mission, &switched);
    assert!(result.trace.iter().any(|s| s.contains("holds its branch")), "{:?}", result.trace);
    assert_eq!(result.outbox.len(), 1, "only the old branch exit: {:?}", result.outbox);
    assert_eq!(result.outbox[0].body.pointer("/order/side"), Some(&json!("sell")), "no synthetic close or new entry: {:?}", result.outbox);
}

#[test]
fn expectation_normal_must_not_exceed_limit() {
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/strategy-news-exit.json")).unwrap()).unwrap();
    let case = cases.iter().find(|c| c["name"] == "an expectation whose normal is past its limit").unwrap();
    let mut file = case["strategy"].clone();
    let invalid: Value = serde_json::from_str(&check(&file.to_string(), "{}")).unwrap();
    assert_eq!(invalid["passed"], false, "{invalid}");
    let refusal = invalid["refusals"].as_array().unwrap().iter().find(|r| r["pointer"].as_str().unwrap_or("").ends_with("/expect/slippage_bps/normal")).expect("normal range refusal");
    assert_eq!(refusal["block"], "1.2");
    assert!(refusal["reason"].as_str().unwrap().contains("exceeds limit"));
    file["tree"]["children"][1]["expect"]["slippage_bps"]["normal"] = json!(50);
    let equal: Value = serde_json::from_str(&check(&file.to_string(), "{}")).unwrap();
    assert!(!equal["refusals"].as_array().is_some_and(|r| r.iter().any(|x| x["reason"].as_str().unwrap_or("").contains("exceeds limit"))), "{equal}");
}

#[test]
fn load_repeats_file_only_validation_and_rejects_bad_saved_data() {
    use agentix_composer::{load, next};
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/runtime-cycle.json")).unwrap()).unwrap();
    let valid = cases[0]["strategy"].clone();
    let load_json = |file: &str, saved: &str| -> Value { serde_json::from_str(&load(file, saved, "")).unwrap() };
    assert!(load_json(&valid.to_string(), "").get("refused").is_none());
    let malformed = load_json("{bad", "");
    assert!(malformed["refused"].to_string().contains("isn't JSON"), "{malformed}");
    assert_eq!(serde_json::from_str::<Value>(&next()).unwrap()["answer"], "idle", "failed load clears old program");
    let mut missing = valid.clone();
    missing.as_object_mut().unwrap().remove("agentix");
    assert!(load_json(&missing.to_string(), "").get("refused").is_some(), "missing required field");
    let mut too_many = valid.clone();
    too_many["tree"]["children"] = Value::Array((0..501).map(|i| json!({ "id": "t_39", "type":"logic","title":format!("item {i}")})).collect());
    let limited = load_json(&too_many.to_string(), "");
    assert!(limited["refused"].to_string().contains("over 500"), "{limited}");
    for saved in ["{broken", r#"{"missions":"wrong"}"#] {
        let bad = load_json(&valid.to_string(), saved);
        assert!(bad["refused"].to_string().contains("saved state isn't readable"), "{bad}");
    }
}

#[test]
fn mixed_job_results_keep_failed_coin_and_update_successful_coin() {
    use agentix_composer::{answer, load, next, take};
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/runtime-cycle.json")).unwrap()).unwrap();
    let case = cases.iter().find(|c| c["name"].as_str().unwrap().starts_with("a missed deadline means")).unwrap();
    let loaded: Value = serde_json::from_str(&load(&case["strategy"].to_string(), "", "")).unwrap();
    assert!(loaded.get("refused").is_none(), "{loaded}");
    assert!(take(&case["script"][0]["take"].to_string()).is_empty());
    next();
    let mut sol = case["script"][2]["take"].clone();
    let mut eth = sol.clone();
    eth["room"] = json!(eth["room"].as_str().unwrap().replace("SOL", "ETH"));
    eth["id"] = json!("eth5");
    for event in [&sol, &eth] { assert!(take(&event.to_string()).is_empty()); }
    let gather: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(gather["calls"][0]["input"]["jobs"].as_array().unwrap().len(), 2, "{gather}");
    let first: Value = serde_json::from_str(&answer(&json!({"answers":[{"connection":"sma","answered_at":300500,"output":{"jobs":[103.0, 203.0]}}]}).to_string())).unwrap();
    let held = first["save"]["answers"].clone();
    sol = case["script"][5]["take"].clone();
    eth = sol.clone();
    eth["room"] = json!(eth["room"].as_str().unwrap().replace("SOL", "ETH"));
    eth["id"] = json!("eth6");
    for event in [&sol, &eth] { assert!(take(&event.to_string()).is_empty()); }
    let gather: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(gather["calls"][0]["input"]["jobs"].as_array().unwrap().len(), 2, "{gather}");
    let second: Value = serde_json::from_str(&answer(&json!({"answers":[{"connection":"sma","answered_at":360500,"output":{"jobs":[{"error":"unavailable"}, 204.0]}}]}).to_string())).unwrap();
    let after = &second["save"]["answers"];
    let keys: Vec<_> = held.as_object().unwrap().keys().cloned().collect();
    assert_eq!(keys.len(), 2, "{held}");
    let sol_key = keys.iter().find(|k| k.contains("SOL")).unwrap();
    let eth_key = keys.iter().find(|k| k.contains("ETH")).unwrap();
    assert_eq!(after[sol_key], held[sol_key], "failed coin keeps its previous answer");
    assert_ne!(after[eth_key], held[eth_key], "successful coin gets its new answer");
    assert!(second["trace"]["notes"].to_string().contains("answered an error"));
}

#[test]
fn clock_wakes_and_times_out_an_ask_in_an_each_copy() {
    use agentix_composer::{answer, load, next, take};
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/runtime-cycle.json")).unwrap()).unwrap();
    let case = cases.iter().find(|c| c["name"].as_str().is_some_and(|n| n.contains("one copy per coin"))).unwrap();
    let loaded: Value = serde_json::from_str(&load(&case["strategy"].to_string(), "", "")).unwrap();
    assert!(loaded.get("refused").is_none(), "{loaded}");
    take(&case["script"][0]["take"].to_string()); next();
    take(&case["script"][2]["take"].to_string());
    let gather: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(gather["answer"], "gather");
    let first: Value = serde_json::from_str(&answer(&case["script"][4]["answer"].to_string())).unwrap();
    assert_eq!(first["outbox"].as_array().unwrap().len(), 1, "{first}");
    take(&json!({"kind":"clock","id":"before-timeout","room":"clock.1s","time":3899999}).to_string());
    let before: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(before["answer"], "idle", "deadline must not fire early: {before}");
    take(&json!({"kind":"clock","id":"timeout-clock","room":"clock.1s","time":3900000}).to_string());
    let timed: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(timed["answer"], "commit", "a copy's deadline must wake a cycle: {timed}");
    assert!(timed["trace"].to_string().contains("timeout"), "{timed}");
}

#[test]
fn door_answer_reaches_the_coin_copy_that_asked() {
    use agentix_composer::{answer, load, next, take};
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/runtime-cycle.json")).unwrap()).unwrap();
    let case = cases.iter().find(|c| c["name"].as_str().is_some_and(|n| n.contains("one copy per coin"))).unwrap();
    let loaded: Value = serde_json::from_str(&load(&case["strategy"].to_string(), "", "")).unwrap();
    assert!(loaded.get("refused").is_none(), "{loaded}");
    take(&case["script"][0]["take"].to_string()); next();
    take(&case["script"][2]["take"].to_string()); next();
    let asked: Value = serde_json::from_str(&answer(&case["script"][4]["answer"].to_string())).unwrap();
    let id = asked["outbox"][0]["id"].as_str().unwrap();
    assert!(take(&json!({"kind":"connection","id":"reply","connection":"venue","body":{"ask":id,"status":"done","filled":"1"}}).to_string()).is_empty());
    let replied: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(replied["answer"], "commit", "{replied}");
    assert!(replied["trace"]["lines"].as_array().unwrap().iter().any(|line| line["block"] == "1.2" && line["coin"].is_string() && line["to"] == "passed"), "the copy must settle its answer: {replied}");
}

/// Staged writes are in memory until commit: a commit refused for size sends nothing from its pass, including the ask
/// the pass made after an earlier block wrote its store (runtime rules 7 and 17). This is the composer's answer, not a
/// host rollback: the host's persistence and send are 6.8b's.
#[test]
fn a_refused_commit_sends_nothing_from_the_pass() {
    use agentix_composer::{answer, load, next, take};
    let file = json!({
        "agentix": 1, "name": "refusal-staged", "directions": "A pass that stages a write and asks, then is refused.",
        "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": "market.x.bar", "last": 5, "wake": "each" },
            "sma": { "function": "indicators.sma", "when": "bars", "deadline": "2s", "input": "{'values': bars.body.map(b, b.close), 'period': 1}" },
            "venue": { "trade": "binance", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] }
        },
        "tree": { "id": "t_40", "type": "line", "title": "t", "children": [
            { "id": "t_41", "type": "logic", "title": "stage", "pass": "true", "keep": { "peak": "1.0" } },
            { "id": "t_42", "type": "order", "title": "buy", "via": "venue", "bound": "once", "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" } }, "ask": { "deadline": "1h", "catch": "up" } },
            { "id": "t_43", "type": "order", "title": "sell", "via": "venue", "bound": "once", "fields": { "side": "sell", "type": "market", "qty": { "cel": "1.0" } }, "ask": { "deadline": "1h", "catch": "up" } },
            { "id": "t_44", "type": "order", "title": "stop", "via": "venue", "bound": "once", "fields": { "side": "sell", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "1.0" } }, "ask": { "deadline": "1h", "catch": "up" } }
        ] }
    });
    assert!(load(&file.to_string(), "", "").contains("\"rooms\""));
    take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string());
    let started: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(started["answer"], "commit", "{started}");
    let bars = json!({ "kind": "data", "id": "d1", "room": "market.x.bar", "time": 100, "body": [{ "close": 1.0 }] });
    assert!(take(&bars.to_string()).is_empty());
    assert_eq!(serde_json::from_str::<Value>(&next()).unwrap()["answer"], "gather");
    let big = "a".repeat(agentix_composer::cycle::WRITE_LIMIT);
    let refused: Value = serde_json::from_str(&answer(&json!({ "answers": [{ "connection": "sma", "answered_at": 500, "output": { "jobs": [{ "value": big }] } }] }).to_string())).unwrap();
    assert_eq!(refused["answer"], "refused", "{:.200}", refused);
    assert!(refused.get("outbox").is_none() && refused.get("save").is_none(), "a refused commit carries neither the asks nor the save");
    assert_eq!(serde_json::from_str::<Value>(&next()).unwrap()["answer"], "refused", "the refusal stays until a load");
}

/// In memory, a later child's failure leaves the writes its earlier siblings staged in the mission, as the existing
/// commit does: the pass changes nothing it wasn't already going to (runtime rule 7). No ask goes out for the failed one.
#[test]
fn a_failed_child_keeps_the_writes_its_earlier_siblings_staged() {
    use agentix_composer::{block::{Mission, State, Step}, formula::Programs, group, tree};
    let doc = json!({ "tree": { "id": "t_45", "type": "line", "title": "t", "children": [
        { "id": "t_46", "type": "logic", "title": "stage", "pass": "true", "keep": { "peak": "1.0" } },
        { "id": "t_47", "type": "order", "title": "bad", "via": "venue", "bound": "once", "fields": { "side": "buy", "type": "market", "qty": { "cel": "0.0" } }, "ask": { "deadline": "1h", "catch": "up" } }
    ] } });
    let tree = tree::read(&doc).unwrap();
    let mut mission = Mission::new(1, &tree);
    let result = group::pass(&doc, &tree, &Programs::default(), &mut mission, &Step { event: "e".into(), ..Default::default() });
    assert_eq!(mission.blocks["t_46"].store, json!({ "peak": 1.0 }), "the earlier sibling's write is kept: {:?}", result.trace);
    assert_eq!(mission.state("t_47"), State::Idle, "its catch handed the failure up: {:?}", result.trace);
    assert!(result.trace.iter().any(|line| line.starts_with("1 failed")), "the failure reaches the top: {:?}", result.trace);
    assert!(result.outbox.iter().all(|a| a.to == agentix_composer::shapes::TO_SCOUT), "no door order goes out for the failed child: {:?}", result.outbox);
    assert_eq!(result.outbox.len(), 1, "only the failure reaches the scout (composer rule 18): {:?}", result.outbox);
}

// ── agent-channel.json: the scout's messages and tools through the composer's calls (build plan 6.7d) ──

/// Whether `actual` has every field `expected` names with the same value, at every depth. An array must be the same length, and
/// each of its items must match.
fn deep_match(actual: &Value, expected: &Value) -> bool {
    match (actual, expected) {
        (Value::Object(_), Value::Object(e)) => e.iter().all(|(key, value)| actual.get(key).is_some_and(|a| deep_match(a, value))),
        (Value::Array(a), Value::Array(e)) => a.len() == e.len() && a.iter().zip(e).all(|(a, e)| deep_match(a, e)),
        _ => json_eq(actual, expected),
    }
}

/// A fixture may require the entire body to match, while leaving generated envelope ids unspecified.
fn agent_entry_matches(actual: &Value, expected: &Value) -> bool {
    let mut partial = expected.clone();
    let exact = partial.as_object_mut().and_then(|o| o.remove("body_exact")) == Some(Value::Bool(true));
    deep_match(actual, &partial) && (!exact || actual.get("body").is_some_and(|b| partial.get("body").is_some_and(|pb| json_eq(b, pb))))
}

// proves: composer/agent-channel.7
#[test]
fn agent_case_matching_checks_named_values_and_every_array_item() {
    let expected = json!({"body":{"content":{"changed":["1.1"],"refused":[{"block":"1.2","reason":"not open"}]}}});
    let mut actual = expected.clone();
    assert!(deep_match(&actual, &expected));
    actual["body"]["content"]["refused"][0]["reason"] = json!("wrong reason");
    assert!(!deep_match(&actual, &expected));
    actual = expected.clone();
    actual["body"]["content"]["changed"] = json!(["1.1", "1.3"]);
    assert!(!deep_match(&actual, &expected));
    let expected = json!({"body":{"type":"block.notified","content":{"block":"1.1"}},"body_exact":true});
    let actual = json!({"body":{"type":"block.notified","content":{"block":"1.1","directions":"wrong"}}});
    assert!(!agent_entry_matches(&actual, &expected), "an omitted, wrong body field must not pass an exact fixture");
}

// proves: composer/scout-tools/read.1
#[test]
fn scout_read_returns_previous_block_trace() {
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/agent-channel.json")).unwrap()).unwrap();
    let case = cases.iter().find(|c| c["name"].as_str().is_some_and(|n| n.starts_with("select, read, fill and set"))).unwrap();
    let answers = execute(case);
    let read: Value = serde_json::from_str(&answers[2]).unwrap();
    let blocks = read["outbox"].as_array().unwrap().iter().find(|a| a["body"]["content"]["tool"] == "read").unwrap()["body"]["content"]["answer"].as_array().unwrap();
    let block = blocks.iter().find(|b| b["number"] == "1.1").unwrap();
    assert_eq!(block["fields"]["asks_scout"], "size", "read includes the block's configured fields: {block}");
    assert!(block["trace"].as_array().is_some_and(|lines| lines.iter().any(|l| l["from"] == "idle" && l["to"] == "waiting")), "read must include the prior move: {block}");
}

// proves: composer/scout-tools/select.1, composer/scout-tools/read.1, composer/scout-tools/fill.3, composer/scout-tools/set.3
#[test]
fn scout_tool_calls_and_answers_fit_their_schemas() {
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/agent-channel.json")).unwrap()).unwrap();
    let case = cases.iter().find(|c| c["name"].as_str().is_some_and(|n| n.starts_with("select, read, fill and set"))).unwrap();
    let mut checked = 0;
    for answer in execute(case) {
        let answer: Value = serde_json::from_str(&answer).unwrap();
        for entry in answer["outbox"].as_array().into_iter().flatten() {
            let content = &entry["body"]["content"];
            let Some(tool) = content["tool"].as_str() else { continue };
            let output = if tool == "select" || tool == "read" { content["answer"].clone() } else { json!({"changed":content["changed"],"refused":content["refused"]}) };
            for (direction, value) in [("input", &content["input"]), ("output", &output)] {
                let schema: Value = serde_json::from_str(&fs::read_to_string(spec().join(format!("schemas/scout.{tool}.{direction}.schema.json"))).unwrap()).unwrap();
                let (mut schemas, mut compiler) = (boon::Schemas::new(), boon::Compiler::new());
                compiler.add_resource("schema.json", schema).unwrap();
                let index = compiler.compile("schema.json", &mut schemas).unwrap();
                assert!(schemas.validate(value, index).is_ok(), "{tool} {direction}: {value}");
            }
            checked += 1;
        }
    }
    assert_eq!(checked, 4);
}

/// Each answer is what its case says. The outbox is compared entry by entry, in full, as `expect` does: journal entries only
/// when the case names one. `outbox_has` names entries the commit must hold, among others. `outbox_none` names the `to`s no
/// entry may go to. Each `body` is matched by subset, so a case names the fields it proves and no more.
fn expect_agent(name: &str, expected: &[Value], answers: &[String]) {
    let got: Vec<Value> = answers.iter().map(|a| serde_json::from_str(a).unwrap()).collect();
    assert_eq!(got.len(), expected.len(), "{name}: {} answers, {} expected: {got:?}", got.len(), expected.len());
    for (i, (g, e)) in got.iter().zip(expected).enumerate() {
        assert_eq!(g["answer"], e["answer"], "{name}, answer {i}: {g}");
        if let Some(outbox) = e.get("outbox") {
            let outbox = outbox.as_array().unwrap();
            let journal_named = outbox.iter().any(|a| a["to"] == "journal");
            let got_outbox: Vec<Value> = g["outbox"].as_array().unwrap().iter().filter(|a| journal_named || a["to"] != "journal").cloned().collect();
            assert_eq!(got_outbox.len(), outbox.len(), "{name}, answer {i}: the outbox is {}", g["outbox"]);
            for (a, ea) in got_outbox.iter().zip(outbox) {
                assert!(agent_entry_matches(a, ea), "{name}, answer {i}: outbox entry {a} isn't {ea}");
            }
        }
        for ea in e.get("outbox_has").and_then(Value::as_array).into_iter().flatten() {
            let found = g["outbox"].as_array().unwrap().iter().any(|a| agent_entry_matches(a, ea));
            assert!(found, "{name}, answer {i}: no outbox entry like {ea} in {}", g["outbox"]);
        }
        for to in e.get("outbox_none").and_then(Value::as_array).into_iter().flatten() {
            let sent = g["outbox"].as_array().unwrap().iter().any(|a| a["to"] == *to);
            assert!(!sent, "{name}, answer {i}: an entry goes to {to}: {}", g["outbox"]);
        }
        for line in e.get("lines").and_then(Value::as_array).into_iter().flatten() {
            let lines = g["trace"]["lines"].as_array().unwrap();
            assert!(lines.iter().any(|l| deep_match(l, line)), "{name}, answer {i}: no line {line} in {}", g["trace"]);
        }
        for text in e.get("notes_has").and_then(Value::as_array).into_iter().flatten() {
            let text = text.as_str().unwrap();
            let notes = g["trace"]["notes"].as_array().unwrap();
            assert!(notes.iter().any(|n| n.as_str().unwrap().contains(text)), "{name}, answer {i}: no note with {text:?} in {}", g["trace"]["notes"]);
        }
    }
}

/// Every agent-channel case runs through the composer's calls as the host runs them, and gives the same answers twice (overview
/// rule 20). Every case is checked, so one run shows each case that is out of date.
#[test]
fn every_agent_channel_case() {
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/agent-channel.json")).unwrap()).unwrap();
    assert!(cases.len() >= 18, "{} cases", cases.len());
    let mut out_of_date: Vec<String> = vec![];
    for case in &cases {
        let name = case["name"].as_str().unwrap();
        // A case whose events the composer refuses, or whose answers differ, is out of date; the others still run.
        let ran = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let first = execute(case);
            assert_eq!(first, execute(case), "{name}: the same events gave different answers");
            first
        }));
        let ok = match ran {
            Ok(first) => std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| expect_agent(name, case["expect"].as_array().unwrap(), &first))).is_ok(),
            Err(_) => false,
        };
        if !ok {
            out_of_date.push(name.to_string());
        }
    }
    assert!(out_of_date.is_empty(), "{} cases are out of date: {out_of_date:#?}", out_of_date.len());
}

/// Every journal entry the agent-channel cases make fits room.journal: its type is a narrative type, and its content is valid under
/// that type. Only the entries the composer writes are checked; the case files' expected bodies are partial, by design.
#[test]
fn every_agent_channel_entry_fits_the_room_schema() {
    let room: Value = serde_json::from_str(&fs::read_to_string(spec().join("schemas/room.journal.schema.json")).unwrap()).unwrap();
    let cases: Vec<Value> = serde_json::from_str(&fs::read_to_string(spec().join("cases/agent-channel.json")).unwrap()).unwrap();
    let mut entries: Vec<Value> = vec![];
    for case in &cases {
        for answer in execute(case) {
            let answer: Value = serde_json::from_str(&answer).unwrap();
            for a in answer["outbox"].as_array().into_iter().flatten() {
                if a["body"].get("type").is_some() {
                    entries.push(a["body"].clone());
                }
            }
        }
    }
    assert!(entries.len() >= 100, "the cases make {} journal entries", entries.len());
    let misfits: Vec<String> = entries.iter().filter_map(|e| journal_content_fits(&room, e).err()).collect();
    assert!(misfits.is_empty(), "{} journal entries don't fit room.journal: {misfits:#?}", misfits.len());
}
