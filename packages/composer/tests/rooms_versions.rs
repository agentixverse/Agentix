//! Per-version room windows and source routing (`prices` reuse across versions):
//! - `v1.prices` (from `main`, last 1) and `v2.prices` (from `hedge`, last 100) publish the
//!   same concrete room; `take()` broadcasts to both versions, so the source handle (`from`)
//!   must keep them apart and each version keeps its own window.
use agentix_composer::{answer, load, load_version, next, take};
use serde_json::{json, Value};

fn surface() -> String {
    json!({
        "tools": {
            "indicators.ema": { "pure": true },
            "scout.ask": { "pure": false },
            "telegram.send": { "pure": false }
        }
    })
    .to_string()
}

fn version_file(name: &str, handle: &str, last: i64) -> String {
    json!({
        "agentix": 2,
        "name": name,
        "uses": { handle: { "orb": "hsk-chain" } },
        "rooms": { "prices": { "from": handle, "room": "statement.{thread}", "last": last } },
        "tree": { "id": "root", "kind": "wait", "if": "prices.body[0].equity > 0" }
    })
    .to_string()
}

fn connect(mission: i64) {
    assert_eq!(
        take(&json!({ "kind": "connection", "id": format!("m{mission}"), "connection": "mission", "body": { "mission": mission } }).to_string()),
        ""
    );
    drain();
}

fn drain() -> Vec<Value> {
    let mut out = Vec::new();
    for _ in 0..8 {
        let n: Value = serde_json::from_str(&next()).unwrap();
        if n["answer"] == "idle" {
            break;
        }
        out.push(n);
    }
    out
}

fn send_data(from: &str, body: Vec<Value>) {
    assert_eq!(
        take(&json!({
            "kind": "data", "id": format!("ev-{}", if from == "main" { "main" } else { "hedge" }),
            "room": "statement.hsk-chain", "key": "prices", "from": from, "time": 1_700_000_000_000i64, "body": body
        }).to_string()),
        ""
    );
}

#[test]
fn reused_key_keeps_per_version_windows_and_sources() {
    let v1 = version_file("v1", "main", 1);
    let v2 = version_file("v2", "hedge", 100);
    let _ = load(&v1, "", &surface());
    connect(1);

    // The upgrade beside the live version: v1 keeps its windows and its missions.
    let loaded: Value = serde_json::from_str(&load_version(&v2, "", &surface())).unwrap();
    assert_eq!(loaded["rooms"].as_array().unwrap().len(), 1);
    connect(2);

    // Main's feed arrives first: only v1 (from main) wakes; v2's prices (from hedge) stay empty.
    // (answer() is only needed if a gather appears; tolerate it by draining steadily.)
    let _ = answer("[]");
    send_data("main", vec![json!({ "equity": 10.0 }), json!({ "equity": 11.0 }), json!({ "equity": 12.0 })]);
    let after_main = drain();
    let v1_commits: Vec<&Value> = after_main
        .iter()
        .filter(|a| a["answer"] == "commit" && a["version"] == v1)
        .collect();
    assert_eq!(v1_commits.len(), 1, "main must wake only v1: {after_main:?}");
    assert_eq!(
        v1_commits[0]["save"]["rooms"]["prices"]["body"],
        json!([{ "equity": 10.0 }]),
        "v1 keeps its 1-item window"
    );
    // v2 evaluates the broadcast (its wait can't say without prices) but stores nothing: no main rows leak in.
    for a in &after_main {
      if a["version"] == v2 {
        assert_eq!(a["save"]["rooms"], json!({}), "v2 must hold no prices from main's feed: {a:?}");
      }
    }

    // Hedge's feed: v2 gets its full (up to 100) window; no trace of main's rows.
    send_data("hedge", vec![json!({ "equity": 20.0 }), json!({ "equity": 21.0 }), json!({ "equity": 22.0 })]);
    let after_hedge = drain();
    let v2_commits: Vec<&Value> = after_hedge
        .iter()
        .filter(|a| a["answer"] == "commit" && a["version"] == v2 && a["save"]["rooms"]["prices"]["body"].is_array())
        .collect();
    assert_eq!(v2_commits.len(), 1, "hedge must wake only v2: {after_hedge:?}");
    assert_eq!(
        v2_commits[0]["save"]["rooms"]["prices"]["body"],
        json!([{ "equity": 20.0 }, { "equity": 21.0 }, { "equity": 22.0 }]),
        "v2 keeps its own rows, unmixed"
    );
    // A passed v1 must never receive hedge's rows.
    for a in &after_hedge {
      if a["version"] == v1 {
        assert_eq!(a["save"]["rooms"]["prices"]["body"], json!([{ "equity": 10.0 }]), "v1 never receives hedge's rows: {a:?}");
      }
    }
}
