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

fn refused(a: &Value, code: &str) -> bool {
    a["passed"] == false && a["refusals"].as_array().unwrap().iter().any(|r| r["code"].as_str() == Some(code))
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

const GOOD: &str = "{'values': sol.body.map(b, b.close), 'period': 50}";

#[test]
fn the_tools_schema_is_read_through_types_rs() {
    // proves: composer/connections.5
    let text = "{'values': sol.body.map(b, b.close), 'period': 'x'}";
    for period in [json!({ "type": ["integer", "null"] }), json!({ "anyOf": [{ "type": "integer" }, { "type": "null" }] }), json!({ "enum": [14, 50] })] {
        let a = with_input(sma(period.clone()), text);
        assert!(refused(&a, "type.input_mismatch"), "period {period}: {a}");
        assert_eq!(with_input(sma(period.clone()), GOOD)["passed"], true, "period {period} with 50");
    }
    let a = with_input(sma(json!({ "enum": [14, 50] })), "{'values': sol.body.map(b, b.close), 'period': 20}");
    assert!(refused(&a, "type.input_mismatch"), "20 isn't one of 14, 50: {a}");
    let all = json!({ "allOf": [sma(json!({ "type": "integer" }))] });
    assert!(refused(&with_input(all.clone(), "{'nope': true}"), "type.input_mismatch"));
    assert_eq!(with_input(all, GOOD)["passed"], true);
}

#[test]
fn a_field_counts_as_given_only_if_its_schema_requires_it() {
    // proves: composer/connections.5
    let (doc, mut surface) = example();
    if let Some(req) = surface["rooms"]["data.cryptonews.news-sol"]["body"]["required"].as_array_mut() {
        req.retain(|v| v != "score");
    }
    let score = json!({ "type": "object", "properties": { "score": { "type": "number" } }, "required": ["score"] });
    let mut s = surface;
    s["tools"]["indicators.sma"]["input"] = score;
    let mut d = doc;
    d["connections"]["sma50"]["input"] = json!("news.body[0]");
    let a = answer(&d, &s);
    assert!(refused(&a, "type.input_mismatch"), "news's score isn't required: {a}");
}

#[test]
fn no_wrong_refusals_an_extra_key_and_an_empty_list() {
    // proves: composer/connections.5
    let a = with_input(sma(json!({ "type": "integer" })), "{'values': sol.body.map(b, b.close), 'period': 50, 'extra': 1.0}");
    assert_eq!(a["passed"], true, "{a}");
    let a = with_input(sma(json!({ "type": "integer" })), "{'values': [], 'period': 50}");
    assert_eq!(a["passed"], true, "{a}");
    let mut closed = sma(json!({ "type": "integer" }));
    closed["additionalProperties"] = json!(false);
    assert!(refused(&with_input(closed, "{'values': sol.body.map(b, b.close), 'period': 50, 'extra': 1.0}"), "type.input_mismatch"));
}

#[test]
fn a_buy_needs_its_own_stop_not_a_sell_on_any_connection() {
    // proves: composer/overview.12
    // Without a venue stop, a buy with a downstream market sell passes with an `entry.app_side_exit_only` warning;
    // with the stop back it passes with no warnings.
    let (mut doc, surface) = example();
    let stop = doc["tree"]["children"][3]["children"][0].clone();
    doc["tree"]["children"][3]["children"][0] = json!({ "id": "t_64", "type":"logic", "title":"no stop", "pass":"true"});
    let a = answer(&doc, &surface);
    assert_eq!(a["passed"], true, "downstream market sell satisfies app-side exit with warning: {}", a["refusals"]);
    assert!(a["warnings"].as_array().unwrap().iter().any(|w| w["code"] == "entry.app_side_exit_only"), "expected warning: {a}");
    doc["tree"]["children"][3]["children"][0] = stop;
    let a = answer(&doc, &surface);
    assert_eq!(a["passed"], true, "the buy's stop is its way out: {}", a["refusals"]);
    assert!(a["warnings"].as_array().unwrap().is_empty(), "expected no warnings with venue stop: {a}");
}

#[test]
fn a_sell_in_the_other_branch_is_no_way_out_for_a_buy() {
    // proves: composer/overview.12
    let (mut doc, surface) = example();
    let buy = doc["tree"]["children"][2].clone();
    let sell = doc["tree"]["children"][3]["children"][1]["children"][1].clone();
    doc["tree"] = json!({ "id": "t_65", "type":"if", "title":"choose", "children":[
        {"title":"buy branch", "guard":"true", "children":[buy]},
        {"title":"sell branch", "children":[sell]}
    ]});
    let a = answer(&doc, &surface);
    assert!(refused(&a, "entry.no_exit"), "a sell in the other branch is no way out for the buy: {}", a["refusals"]);
}

#[test]
fn a_sell_is_no_way_out_for_a_buy_in_an_all_or_a_line() {
    // proves: composer/overview.12, composer/groups/all.2, composer/groups/all.4
    let (mut doc, surface) = example();
    let buy = doc["tree"]["children"][2].clone();
    let sell = doc["tree"]["children"][3]["children"][1]["children"][1].clone();
    let stop = doc["tree"]["children"][3]["children"][0].clone();
    let all = |children: Vec<Value>| json!({ "id": "t_66", "type":"all", "title":"parallel", "children":children});
    let line = |children: Vec<Value>| json!({ "id": "t_67", "type":"line", "title":"ordered", "children":children});
    let wait = json!({ "id": "t_68", "type":"logic", "title":"wait", "pass":"false"});

    // A sell in another branch of an `all` is not in the buy's branch -> refused.
    doc["tree"] = all(vec![buy.clone(), sell.clone()]);
    let a = answer(&doc, &surface);
    assert!(refused(&a, "entry.no_exit"), "a sell beside the buy in another branch is no way out: {}", a["refusals"]);

    // A market sell in the same line or after the all passes with an `entry.app_side_exit_only` warning.
    doc["tree"] = all(vec![line(vec![buy.clone(), sell.clone()]), wait.clone()]);
    let a = answer(&doc, &surface);
    assert_eq!(a["passed"], true, "a market sell in the same line is an app-side exit: {}", a["refusals"]);
    assert!(a["warnings"].as_array().unwrap().iter().any(|w| w["code"] == "entry.app_side_exit_only"), "{a}");

    doc["tree"] = line(vec![all(vec![buy.clone(), wait.clone()]), sell.clone()]);
    let a = answer(&doc, &surface);
    assert_eq!(a["passed"], true, "a market sell after the all is an app-side exit: {}", a["refusals"]);
    assert!(a["warnings"].as_array().unwrap().iter().any(|w| w["code"] == "entry.app_side_exit_only"), "{a}");

    doc["tree"] = line(vec![all(vec![buy, wait]), stop, sell]);
    let a = answer(&doc, &surface);
    assert_eq!(a["passed"], true, "a stop after the buy is its way out, whatever sells follow: {}", a["refusals"]);
}

#[test]
fn every_store_in_a_cycle_needs_a_path_to_its_first_value() {
    // proves: composer/connections.3
    let (mut doc, surface) = example();
    doc["tree"]["children"][0]["keep"] = json!({
        "a": "has(self.store.b) ? self.store.b : 0.0",
        "b": "self.store.a + self.store.c",
        "c": "self.store.b + 1.0"
    });
    let a = answer(&doc, &surface);
    assert!(refused(&a, "store.no_first_value"), "initializing a alone leaves b and c stuck: {}", a["refusals"]);
}

#[test]
fn a_sell_of_another_group_is_no_way_out_for_a_buy() {
    // proves: composer/overview.12, composer/connections.10
    // Rule 12 finds a buy's stop in tree order. Matching a stop to its group's coins is not part of that rule, so this test
    // asserts only the sell (no stop) and a stop in the same copy.
    let (mut doc, surface) = example();
    let buy = doc["tree"]["children"][2].clone();
    let sell = doc["tree"]["children"][3]["children"][1]["children"][1].clone();
    let stop = doc["tree"]["children"][3]["children"][0].clone();
    doc["connections"]["eth"] = doc["connections"]["sol"].clone();
    doc["connections"]["eth"]["assets"] = json!([["binance:ETH", "binance:USDT"]]);
    doc["connections"]["sol"]["assets"] = json!([["binance:SOL", "binance:USDT"]]);
    doc["connections"]["venue"].as_object_mut().unwrap().remove("assets");
    doc["tree"] = json!({ "id": "t_69", "type":"line", "title":"sequence", "children":[
        { "id": "t_70", "type":"line", "title":"buy sol", "each":"sol", "children":[buy.clone()]},
        { "id": "t_71", "type":"line", "title":"sell eth", "each":"eth", "children":[sell.clone()]}
    ]});
    let a = answer(&doc, &surface);
    assert!(refused(&a, "entry.no_exit"), "an ETH sell is no way out for a SOL buy: {}", a["refusals"]);
    doc["tree"] = json!({ "id": "t_72", "type":"line", "title":"same copy", "each":"sol", "children":[buy, stop]});
    let a = answer(&doc, &surface);
    assert_eq!(a["passed"], true, "a buy and its stop in one copy trade the same list: {}", a["refusals"]);
}

#[test]
fn a_selector_index_reads_only_its_chosen_block() {
    // proves: composer/connections.3, composer/cel.2
    let (mut doc, surface) = example();
    let buy = doc["tree"]["children"][2].clone();
    let sell = doc["tree"]["children"][3]["children"][0].clone();
    doc["tree"] = json!({ "id": "t_73", "type":"line", "title":"sequence", "children":[
        { "id": "t_74", "type":"logic", "title":"first", "pass":"true", "keep":{"a":"$(\"logic\")[1].store.a + sol.body[0].close"}},
        { "id": "t_75", "type":"logic", "title":"second", "pass":"true", "keep":{"a":"1.0"}}, buy, sell
    ]});
    let a = answer(&doc, &surface);
    assert_eq!(a["passed"], true, "index 1 reads the independently initialized second block: {}", a["refusals"]);
    doc["tree"]["children"][0]["keep"]["a"] = json!("$(\"logic\")[0].store.a + sol.body[0].close");
    let a = answer(&doc, &surface);
    assert!(refused(&a, "store.no_first_value"), "index 0 reads itself: {}", a["refusals"]);
}

#[test]
fn a_negated_presence_test_can_initialize_a_store() {
    // proves: composer/connections.3
    let (mut doc, surface) = example();
    doc["tree"]["children"][0]["keep"] = json!({ "n": "!has(self.store.n) ? 0.0 : self.store.n + 1.0" });
    let a = answer(&doc, &surface);
    assert_eq!(a["passed"], true, "the absent branch supplies zero: {}", a["refusals"]);
}

#[test]
fn a_presence_test_must_produce_a_first_value() {
    // proves: composer/connections.3
    let (mut doc, surface) = example();
    doc["tree"]["children"][0]["keep"] = json!({ "n": "has(self.store.n) ? self.store.n + 1.0 : self.store.n + 2.0" });
    let a = answer(&doc, &surface);
    assert!(refused(&a, "store.no_first_value"), "an absent n is read in both branches: {a}");
}

#[test]
fn a_cross_block_cycle_needs_a_first_value() {
    // proves: composer/connections.3
    let (mut doc, surface) = example();
    doc["tree"]["children"][0]["keep"] = json!({ "a": "$(\"#pick-size\")[0].store.b + 1.0" });
    doc["tree"]["children"][1]["keep"] = json!({ "b": "$(\"#breakout\")[0].store.a + sol.body[0].close" });
    let a = answer(&doc, &surface);
    assert!(refused(&a, "store.no_first_value"), "neither block has the other's initial store: {}", a["refusals"]);
    doc["tree"]["children"][0]["keep"] = json!({ "a": "has($(\"#pick-size\")[0].store.b) ? $(\"#pick-size\")[0].store.b + 1.0 : 0.0" });
    doc["tree"]["children"][1]["keep"] = json!({ "b": "has($(\"#breakout\")[0].store.a) ? $(\"#breakout\")[0].store.a + sol.body[0].close : sol.body[0].close" });
    let a = answer(&doc, &surface);
    assert_eq!(a["passed"], true, "a guarded cross-block cycle can initialize: {}", a["refusals"]);
}

#[test]
fn a_back_catch_cannot_target_a_group() {
    // proves: composer/runtime.15
    let (mut doc, surface) = example();
    doc["tree"]["children"][0] = json!({ "id": "t_76", "type":"line", "title":"earlier group", "children":[{ "id": "t_77", "type":"logic", "title":"inside", "pass":"true"}]});
    doc["tree"]["children"][1]["ask"]["catch"] = json!({"back":"earlier group"});
    let a = answer(&doc, &surface);
    assert!(refused(&a, "ask.bad_back_catch"), "groups cannot be back targets: {a}");
}

#[test]
fn a_mixed_union_in_an_input_fits_any_branch() {
    // proves: composer/connections.5
    let mixed = json!({ "anyOf": [{ "type": "number" }, { "type": "string" }] });
    for period in ["50", "'fifty'"] {
        let a = with_input(sma(mixed.clone()), &format!("{{'values': sol.body.map(b, b.close), 'period': {period}}}"));
        assert_eq!(a["passed"], true, "period {period}: {a}");
    }
    let a = with_input(sma(mixed), "{'values': sol.body.map(b, b.close), 'period': true}");
    assert!(refused(&a, "type.input_mismatch"), "a bool fits neither: {a}");
}
