//! `agentix: 2` static checker & Protection Posture tests.
use agentix_composer::check;
use serde_json::{json, Value};
use std::fs;
use std::path::Path;

fn surface() -> String {
    json!({
        "tools": {
            "indicators.ema": { "pure": true },
            "indicators.atr": { "pure": true },
            "indicators.rsi": { "pure": true },
            "indicators.min": { "pure": true },
            "scout.ask": { "pure": false },
            "scout.notify": { "pure": false },
            "telegram.send": { "pure": false }
        }
    })
    .to_string()
}

fn read_template(name: &str) -> String {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../templates")
        .join(name);
    fs::read_to_string(&path).unwrap_or_else(|e| panic!("read {}: {e}", path.display()))
}

#[test]
fn all_four_templates_pass_check_with_expected_protection() {
    let surf = surface();

    for (file, want_posture, want_updates_on) in [
        ("sol-smc-sweep.json", "venue_and_harness", Some("bars")),
        ("sol-mtf-reclaim.json", "venue_and_harness", Some("bars")),
        ("sol-pullback-paper.json", "venue_and_harness", Some("bars")),
        ("one-trade.json", "venue", None),
    ] {
        let raw = read_template(file);
        let out: Value = serde_json::from_str(&check(&raw, &surf)).unwrap();
        assert_eq!(out["passed"], json!(true), "{file} failed check: {out}");
        let prot = out["protection"].as_array().expect("protection array");
        assert_eq!(prot.len(), 1, "{file} should have 1 entry protection summary");
        assert_eq!(prot[0]["posture"], json!(want_posture), "{file} posture mismatch: {prot:?}");
        assert_eq!(prot[0]["survives_offline"], json!(true), "{file} survives_offline");
        assert_eq!(prot[0]["entry_block"], json!("entry_buy"));
        assert_eq!(prot[0]["via"], json!("main"));
        assert_eq!(prot[0]["venue_stop_block"], json!("place_stop"));
        assert_eq!(prot[0]["venue_stop_updates_on"], json!(want_updates_on));
        assert!(out["warnings"].as_array().unwrap().is_empty(), "{file} had warnings: {out}");
    }
}

#[test]
fn harness_only_and_none_postures_emit_warnings() {
    let surf = surface();

    let harness_only = json!({
        "agentix": 2,
        "name": "harness-only-test",
        "uses": { "main": { "orb": "paper-net" } },
        "inputs": {
            "pair": { "schema": { "type": "assets", "mode": "spot" }, "by": "fixed", "default": ["paper:sol", "paper:usdc"] }
        },
        "rooms": {
            "bars": { "from": "main", "room": "market.{assets}.bar.5m", "assets": ["pair"], "last": 20 }
        },
        "tree": {
            "id": "root",
            "kind": "line",
            "children": [
                { "id": "buy", "kind": "call", "tool": "main.trade", "input": { "spot": { "assets": { "cel": "pair" }, "side": "buy", "type": "market", "qty": 1.0 } }, "as": "entry" },
                { "id": "exit_wait", "kind": "wait", "if": "bars.body[0].close <= entry.price * 0.95" },
                { "id": "close_pos", "kind": "call", "tool": "main.close", "input": { "spot": { "assets": { "cel": "pair" }, "fraction": 1.0 } } }
            ]
        }
    });
    let out: Value = serde_json::from_str(&check(&harness_only.to_string(), &surf)).unwrap();
    assert_eq!(out["passed"], json!(true), "harness_only failed: {out}");
    assert_eq!(out["protection"][0]["posture"], json!("harness_only"));
    assert_eq!(out["protection"][0]["survives_offline"], json!(false));
    assert_eq!(out["warnings"][0]["code"], json!("protection.harness_only"));

    let unprotected = json!({
        "agentix": 2,
        "name": "unprotected-test",
        "uses": { "main": { "orb": "paper-net" } },
        "inputs": {
            "pair": { "schema": { "type": "assets", "mode": "spot" }, "by": "fixed", "default": ["paper:sol", "paper:usdc"] }
        },
        "tree": {
            "id": "root",
            "kind": "line",
            "children": [
                { "id": "buy", "kind": "call", "tool": "main.trade", "input": { "spot": { "assets": { "cel": "pair" }, "side": "buy", "type": "market", "qty": 1.0 } } }
            ]
        }
    });
    let out2: Value = serde_json::from_str(&check(&unprotected.to_string(), &surf)).unwrap();
    assert_eq!(out2["passed"], json!(true), "unprotected failed: {out2}");
    assert_eq!(out2["protection"][0]["posture"], json!("none"));
    assert_eq!(out2["protection"][0]["survives_offline"], json!(false));
    assert_eq!(out2["warnings"][0]["code"], json!("protection.none"));
}

#[test]
fn static_refusals_reject_v1_impure_cel_dead_wait_and_undeclared_set() {
    let surf = surface();

    // 1. agentix: 1 rejected
    let v1 = json!({ "agentix": 1, "name": "old", "uses": { "main": { "orb": "paper-net" } }, "tree": { "id": "w", "kind": "wait", "if": "now > 0" } });
    let r1: Value = serde_json::from_str(&check(&v1.to_string(), &surf)).unwrap();
    assert_eq!(r1["passed"], json!(false));

    // 2. pure: false tool in CEL refused
    let impure = json!({
        "agentix": 2,
        "name": "impure-cel",
        "uses": { "main": { "orb": "paper-net" }, "tg": { "thread": "telegram" } },
        "tree": { "id": "w", "kind": "wait", "if": "sys.now > 0 && tg.send({'text': 'hi'})" }
    });
    let r2: Value = serde_json::from_str(&check(&impure.to_string(), &surf)).unwrap();
    assert_eq!(r2["passed"], json!(false));
    assert!(r2["refusals"].as_array().unwrap().iter().any(|r| r["code"] == "cel.impure_tool"));

    // 3. dead static wait refused
    let dead_wait = json!({
        "agentix": 2,
        "name": "dead-wait",
        "uses": { "main": { "orb": "paper-net" } },
        "inputs": { "x": { "schema": { "type": "number" }, "by": "fixed", "default": 5.0 } },
        "tree": { "id": "w", "kind": "wait", "if": "x > 3.0" }
    });
    let r3: Value = serde_json::from_str(&check(&dead_wait.to_string(), &surf)).unwrap();
    assert_eq!(r3["passed"], json!(false));
    assert!(r3["refusals"].as_array().unwrap().iter().any(|r| r["code"] == "wait.never_wakes"));

    // 4. undeclared set state key refused
    let bad_set = json!({
        "agentix": 2,
        "name": "bad-set",
        "uses": { "main": { "orb": "paper-net" } },
        "tree": {
            "id": "root",
            "kind": "line",
            "children": [
                { "id": "s", "kind": "set", "values": { "nope": "1.0" } }
            ]
        }
    });
    let r4: Value = serde_json::from_str(&check(&bad_set.to_string(), &surf)).unwrap();
    assert_eq!(r4["passed"], json!(false));
    assert!(r4["refusals"].as_array().unwrap().iter().any(|r| r["code"] == "set.undeclared_state"));
}

/// The system's names (docs/reference/composer/system.mdx): never declared, `sys.now` the clock, bare `now` nothing.
#[test]
fn sys_is_the_system() {
    let surf = surface();
    let run = |doc: Value| -> Value { serde_json::from_str(&check(&doc.to_string(), &surf)).unwrap() };
    let codes = |out: &Value| -> Vec<String> { out["refusals"].as_array().unwrap().iter().map(|r| r["code"].as_str().unwrap().to_string()).collect() };

    // `sys.now` wakes a wait; `sys.scout.ask` and `sys.journal.note` need no `uses`.
    let ok = run(json!({
        "agentix": 2, "name": "ok", "uses": { "main": { "orb": "paper-net" } },
        "tree": { "id": "r", "kind": "line", "children": [
            { "id": "w", "kind": "wait", "if": "sys.now > 0" },
            { "id": "n", "kind": "call", "tool": "sys.journal.note", "input": { "text": "hi" } },
            { "id": "a", "kind": "call", "tool": "sys.scout.ask", "try": true, "input": { "prompt": "go?", "output_schema": { "type": "object", "properties": { "go": { "type": "boolean" } } } }, "as": "res" },
            { "id": "l", "kind": "let", "values": { "go": "res.ok && res.value.go", "m": "sys.mode" } }
        ] }
    }));
    assert_eq!(ok["passed"], json!(true), "{ok}");

    // Bare `now` is just an unknown name.
    let bare = run(json!({ "agentix": 2, "name": "b", "uses": { "main": { "orb": "paper-net" } }, "tree": { "id": "w", "kind": "wait", "if": "now > 0" } }));
    assert!(codes(&bare).contains(&"cel.unknown_name".to_string()), "{bare}");

    // An unknown field, an unknown system tool, and a note with no text.
    let bad = run(json!({
        "agentix": 2, "name": "bad", "uses": { "main": { "orb": "paper-net" } },
        "tree": { "id": "r", "kind": "line", "children": [
            { "id": "w", "kind": "wait", "if": "sys.clock > 0" },
            { "id": "x", "kind": "call", "tool": "sys.scout.trade", "input": {} },
            { "id": "n", "kind": "call", "tool": "sys.journal.note", "input": {} }
        ] }
    }));
    let c = codes(&bad);
    assert!(c.contains(&"cel.unknown_name".to_string()) && c.contains(&"call.unknown_tool".to_string()) && c.contains(&"call.missing_input".to_string()), "{bad}");
}
