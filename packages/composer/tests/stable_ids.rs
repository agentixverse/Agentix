use serde_json::{json, Value};

fn spec() -> std::path::PathBuf {
    std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../spec")
}

fn check(doc: &Value, surface: &Value) -> Value {
    serde_json::from_str(&agentix_composer::check(&doc.to_string(), &surface.to_string())).unwrap()
}

#[test]
fn missing_or_duplicate_node_ids_are_refused_naming_their_numbers() {
    let cases: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(spec().join("cases/connections.json")).unwrap()).unwrap();
    let trend = &cases[0]["check"];
    let surface = &trend["surface"];

    let mut missing = trend["strategy"].clone();
    missing["tree"]["children"][0].as_object_mut().unwrap().remove("id");
    let res = check(&missing, surface);
    assert_eq!(res["passed"], false, "missing id must be refused: {res}");
    assert!(res["refusals"].as_array().unwrap().iter().any(|r| r["reason"].as_str().unwrap().contains("1.1") && r["reason"].as_str().unwrap().contains("id")), "{res}");

    let mut dup = trend["strategy"].clone();
    let id0 = dup["tree"]["children"][0]["id"].clone();
    if id0.is_string() {
        dup["tree"]["children"][1]["id"] = id0;
    } else {
        dup["tree"]["children"][0]["id"] = json!("dup_id");
        dup["tree"]["children"][1]["id"] = json!("dup_id");
    }
    let res = check(&dup, surface);
    assert_eq!(res["passed"], false, "duplicate id must be refused: {res}");
    assert!(res["refusals"].as_array().unwrap().iter().any(|r| {
        let msg = r["reason"].as_str().unwrap();
        msg.contains("1.1") && msg.contains("1.2") && msg.contains("id")
    }), "{res}");
}

#[test]
fn inserting_a_block_before_two_others_keeps_their_states_and_stores_across_reload() {
    use agentix_composer::{load, next, take};

    let mut doc = json!({
        "agentix": 1,
        "name": "stable-ids",
        "directions": "test",
        "explore": { "every": "1h" },
        "connections": {
            "sol": { "room": "market.binance.SOL-USDT.bar.1h", "last": 10, "wake": "each" }
        },
        "tree": {
            "id": "g_root",
            "type": "line",
            "title": "root",
            "children": [
                { "id": "b_a", "type": "logic", "title": "a", "pass": "sol.body[0].close > 0.0", "keep": { "x": "10.0" } },
                { "id": "b_b", "type": "logic", "title": "b", "pass": "sol.body[0].close > 100.0", "keep": { "y": "20.0" } }
            ]
        }
    });

    assert!(!load(&doc.to_string(), "", "").contains("\"refused\""));
    assert!(take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string()).is_empty());
    let ev = json!({ "kind": "data", "id": "d1", "room": "market.binance.SOL-USDT.bar.1h", "time": 1000, "body": [{ "close": 100.0 }] });
    assert!(take(&ev.to_string()).is_empty());
    let commit: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(commit["answer"], "commit", "{commit}");
    let saved = commit["save"].clone();
    assert_eq!(saved["version"], 2, "new save must be version 2: {saved}");

    // Insert a new block before b_a and b_b, renumbering them from 1.1/1.2 to 1.2/1.3.
    let children = doc["tree"]["children"].as_array_mut().unwrap();
    children.insert(0, json!({ "id": "b_new", "type": "logic", "title": "new", "pass": "false" }));

    assert!(!load(&doc.to_string(), &saved.to_string(), "").contains("\"refused\""));
    let ev2 = json!({ "kind": "data", "id": "d2", "room": "market.binance.SOL-USDT.bar.1h", "time": 2000, "body": [{ "close": 101.0 }] });
    assert!(take(&ev2.to_string()).is_empty());
    let commit2: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(commit2["answer"], "commit", "{commit2}");
    let m = &commit2["save"]["missions"]["1"]["mission"];
    // b_a (now 1.2) stays passed with store x=10.0; b_b (now 1.3) stays listening with store y=20.0.
    assert_eq!(m["blocks"]["b_a"]["state"], "passed", "{m}");
    assert_eq!(m["blocks"]["b_a"]["store"]["x"], 10.0, "{m}");
    assert_eq!(m["blocks"]["b_b"]["state"], "passed", "{m}");
    assert_eq!(m["blocks"]["b_b"]["store"]["y"], 20.0, "{m}");
    // GroupProps.at restarted at b_new after b_b passed.
    assert_eq!(m["groups"]["g_root"]["at"], "b_new", "{m}");
}

#[test]
fn a_version_1_save_migrates_to_version_2_and_exempts_non_block_asks() {
    use agentix_composer::{load, next, take};

    let doc = json!({
        "agentix": 1,
        "name": "v1-migrate",
        "directions": "test",
        "explore": { "every": "1h" },
        "connections": {
            "sol": { "room": "market.binance.SOL-USDT.bar.1h", "last": 10, "wake": "each" }
        },
        "tree": {
            "id": "g_root",
            "type": "line",
            "title": "root",
            "children": [
                { "id": "b_a", "type": "logic", "title": "a", "pass": "sol.body[0].close > 0.0", "keep": { "x": "10.0" } },
                { "id": "b_b", "type": "logic", "title": "b", "pass": "sol.body[0].close > 100.0", "keep": { "y": "20.0" } }
            ]
        }
    });

    // Legacy v1 save (no version field, keyed by tree numbers "1", "1.1", "1.2", at: 1, asks with "-" and "sol").
    let v1_save = json!({
        "missions": {
            "1": {
                "mission": {
                    "id": 1,
                    "blocks": {
                        "1.1": { "state": "passed", "active": true, "runs": 1, "tries": 0, "passed_at": 1000, "store": { "x": 10.0 } },
                        "1.2": { "state": "listening", "active": true, "runs": 1, "tries": 0, "store": { "y": 20.0 } }
                    },
                    "groups": {
                        "1": { "started": true, "done": false, "failed": false, "any": false, "at": 1 }
                    },
                    "traces": {
                        "1.1": [{ "mission": 1, "block": "1.1", "from": "listening", "to": "passed" }]
                    }
                },
                "fills": {},
                "asks": {
                    "ask_block": { "side": "buy", "status": "out", "block": "1.1" }
                }
            }
        },
        "now": 1000,
        "outbox": [
            { "id": "ask_block", "mission": 1, "block": "1.1", "to": "scout", "body": {} },
            { "id": "ask_channel", "mission": 1, "block": "-", "to": "scout", "body": {} },
            { "id": "ask_missed", "mission": 1, "block": "sol", "to": "journal", "body": { "type": "connection.missed" } }
        ]
    });

    let loaded: Value = serde_json::from_str(&load(&doc.to_string(), &v1_save.to_string(), "")).unwrap();
    assert!(loaded.get("refused").is_none(), "v1 save must load: {loaded}");

    let ev = json!({ "kind": "clock", "id": "c1", "room": "clock.1s", "time": 2000 });
    assert!(take(&ev.to_string()).is_empty());
    let commit: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(commit["answer"], "commit", "{commit}");
    let save = &commit["save"];
    assert_eq!(save["version"], 2);
    let inst = &save["missions"]["1"];
    let m = &inst["mission"];
    assert_eq!(m["blocks"]["b_a"]["state"], "passed");
    assert_eq!(m["blocks"]["b_b"]["state"], "listening");
    assert_eq!(m["groups"]["g_root"]["at"], "b_b");
    assert!(m["traces"]["b_a"].is_array());
    assert_eq!(inst["asks"]["ask_block"]["block_id"], "b_a");
    assert!(save["outbox"].as_array().unwrap().iter().any(|a| a["id"] == "ask_block" && a["block_id"] == "b_a"), "{save}");
    assert!(save["outbox"].as_array().unwrap().iter().any(|a| a["id"] == "ask_channel" && a.get("block_id").is_none()), "{save}");
    assert!(save["outbox"].as_array().unwrap().iter().any(|a| a["id"] == "ask_missed" && a.get("block_id").is_none()), "{save}");
}
