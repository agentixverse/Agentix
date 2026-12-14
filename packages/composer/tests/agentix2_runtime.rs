//! `agentix: 2` runtime tests:
//! - Phase 1 Cap'n Web Pure Gather Plan (CSE dedup, `$ref` pipelining, multi-wave)
//! - Phase 2 Commit & Outbox, auto-commit on `main.trade`, `try: true` + `in_test: "skip"`
//! - Live `OrderHandle` fill waking `wait`, `watch` + `set` + `main.amend`, `race` cancellation
use agentix_composer::{answer, load_with_context, next, take, threshold};
use serde_json::{json, Value};

fn surface() -> String {
    json!({
        "tools": {
            "indicators.ema": { "pure": true },
            "indicators.atr": { "pure": true },
            "indicators.rsi": { "pure": true },
            "indicators.min": { "pure": true },
            "scout.ask": { "pure": false },
            "telegram.send": { "pure": false }
        }
    })
    .to_string()
}

#[test]
fn phase1_cse_dedup_and_ref_pipelining() {
    let strat = json!({
        "agentix": 2,
        "name": "pipe-test",
        "uses": {
            "main": { "orb": "paper-net" },
            "indicators": { "thread": "indicators" }
        },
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
                {
                    "id": "sig",
                    "kind": "wait",
                    // Duplicate atr call (must CSE dedup to 1) + pipelined ema(rsi(...)) (must emit $ref)
                    "if": "indicators.atr({'high': bars.body.map(b, b.high), 'low': bars.body.map(b, b.low), 'close': bars.body.map(b, b.close), 'time_period': 14})[0] > 0.5 && indicators.atr({'high': bars.body.map(b, b.high), 'low': bars.body.map(b, b.low), 'close': bars.body.map(b, b.close), 'time_period': 14})[0] < 10.0 && indicators.ema({'real': indicators.rsi({'real': bars.body.map(b, b.close), 'time_period': 14}), 'time_period': 9})[0] > 50.0"
                },
                {
                    "id": "buy",
                    "kind": "call",
                    "tool": "main.trade",
                    "input": { "spot": { "assets": { "cel": "pair" }, "side": "buy", "type": "market", "qty": 1.0 } },
                    "as": "entry"
                }
            ]
        }
    });

    let loaded: Value = serde_json::from_str(&load_with_context(&strat.to_string(), "", &surface(), "{}")).unwrap();
    assert_eq!(loaded["rooms"].as_array().unwrap().len(), 1);

    assert_eq!(take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string()), "");
    let c0: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(c0["answer"], json!("commit"));

    // Push a bar event -> should trigger Phase 1 Gather with 3 plan nodes (atr deduped, rsi, ema with $ref to rsi)
    let bar_ev = json!({
        "kind": "data",
        "id": "ev-bar-1",
        "room": "bars",
        "time": 1_700_000_000_000i64,
        "body": [{ "open": 100.0, "high": 102.0, "low": 99.0, "close": 101.0, "volume": 50.0 }]
    });
    assert_eq!(take(&bar_ev.to_string()), "");
    let g: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(g["answer"], json!("gather"), "expected gather: {g}");
    let plan = g["plan"].as_object().unwrap();
    assert_eq!(plan.len(), 3, "expected 3 deduped plan nodes (atr, rsi, ema), got: {plan:?}");

    // Verify ema references rsi via { "$ref": "p1" }
    let rsi_id = plan.iter().find(|(_, v)| v["tool"] == "rsi").map(|(k, _)| k.clone()).unwrap();
    let ema_node = plan.values().find(|v| v["tool"] == "ema").unwrap();
    assert_eq!(ema_node["input"]["real"], json!({ "$ref": rsi_id }));

    // Supply resolved pure answers -> Phase 2 passes wait and emits main.trade outbox ask!
    let atr_id = plan.iter().find(|(_, v)| v["tool"] == "atr").map(|(k, _)| k.clone()).unwrap();
    let ema_id = plan.iter().find(|(_, v)| v["tool"] == "ema").map(|(k, _)| k.clone()).unwrap();
    let ans = json!({
        "answers": {
            atr_id: [2.0],
            rsi_id: [55.0],
            ema_id: [54.0]
        }
    });
    let commit: Value = serde_json::from_str(&answer(&ans.to_string())).unwrap();
    assert_eq!(commit["answer"], json!("commit"), "expected commit: {commit}");
    let outbox = commit["outbox"].as_array().unwrap();
    assert_eq!(outbox.len(), 1);
    assert_eq!(outbox[0]["to"], json!("main"));
    assert_eq!(outbox[0]["body"]["tool"], json!("main.trade"));
    assert_eq!(outbox[0]["body"]["commit"], json!(true));
}

#[test]
fn multi_wave_pure_gather_resolves_dynamic_branch() {
    let strat = json!({
        "agentix": 2,
        "name": "wave-test",
        "uses": {
            "main": { "orb": "paper-net" },
            "indicators": { "thread": "indicators" }
        },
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
                {
                    "id": "dyn_wait",
                    "kind": "wait",
                    // Wave 1: atr -> determines time_period -> Wave 2: ema
                    "if": "indicators.ema({'real': bars.body.map(b, b.close), 'time_period': indicators.atr({'high': bars.body.map(b, b.high), 'low': bars.body.map(b, b.low), 'close': bars.body.map(b, b.close), 'time_period': 14})[0] > 3.0 ? 10 : 50})[0] > 90.0"
                },
                {
                    "id": "buy",
                    "kind": "call",
                    "tool": "main.trade",
                    "input": { "spot": { "assets": { "cel": "pair" }, "side": "buy", "type": "market", "qty": 1.0 } }
                }
            ]
        }
    });

    load_with_context(&strat.to_string(), "", &surface(), "{}");
    take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string());
    next();

    take(&json!({ "kind": "data", "id": "ev1", "room": "bars", "time": 1000, "body": [{ "open": 95.0, "high": 105.0, "low": 94.0, "close": 100.0, "volume": 10.0 }] }).to_string());
    let w1: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(w1["answer"], json!("gather"));
    assert_eq!(w1["plan"]["p0"]["tool"], json!("atr"));

    // Answer Wave 1 with atr = 4.0 (> 3.0) -> Wave 2 should gather ema with time_period = 10
    let w2: Value = serde_json::from_str(&answer(&json!({ "answers": { "p0": [4.0] } }).to_string())).unwrap();
    assert_eq!(w2["answer"], json!("gather"), "expected wave 2 gather: {w2}");
    assert_eq!(w2["plan"]["p0"]["tool"], json!("ema"));
    assert_eq!(w2["plan"]["p0"]["input"]["time_period"], json!(10));

    let done: Value = serde_json::from_str(&answer(&json!({ "answers": { "p0": [95.0] } }).to_string())).unwrap();
    assert_eq!(done["answer"], json!("commit"));
    assert_eq!(done["outbox"][0]["body"]["tool"], json!("main.trade"));
}

#[test]
fn in_test_skip_try_watch_amend_and_live_order_handle_race_cancel() {
    let strat = json!({
        "agentix": 2,
        "name": "full-lifecycle",
        "uses": {
            "main": { "orb": "paper-net" },
            "tg": { "thread": "telegram", "in_test": "skip" }
        },
        "inputs": {
            "pair": { "schema": { "type": "assets", "mode": "spot" }, "by": "fixed", "default": ["paper:sol", "paper:usdc"] }
        },
        "rooms": {
            "bars": { "from": "main", "room": "market.{assets}.bar.5m", "assets": ["pair"], "last": 10 }
        },
        "tree": {
            "id": "root",
            "kind": "line",
            "state": { "high_water": "0.0" },
            "children": [
                {
                    "id": "tell_tg",
                    "kind": "call",
                    "tool": "tg.send",
                    "try": true,
                    "input": { "text": "go?" },
                    "as": "scout_res"
                },
                {
                    "id": "pick_qty",
                    "kind": "let",
                    "values": { "qty": "scout_res.ok ? 3.0 : 2.5" }
                },
                {
                    "id": "buy",
                    "kind": "call",
                    "tool": "main.trade",
                    "input": { "spot": { "assets": { "cel": "pair" }, "side": "buy", "type": "market", "qty": { "cel": "qty" } } },
                    "as": "entry"
                },
                {
                    "id": "place_stop",
                    "kind": "call",
                    "tool": "main.trade",
                    "input": { "spot": { "assets": { "cel": "pair" }, "side": "sell", "type": "stop_loss", "qty": { "cel": "entry.qty" }, "trigger_price": { "cel": "entry.price - 5.0" } } },
                    "as": "stop_ord"
                },
                {
                    "id": "exits",
                    "kind": "race",
                    "children": [
                        { "id": "stop_filled", "kind": "wait", "if": "stop_ord.state == 'filled'" },
                        {
                            "id": "trail",
                            "kind": "watch",
                            "on": "bars",
                            "if": "bars.body[0].close > state.high_water",
                            "children": [
                                { "id": "bump", "kind": "set", "values": { "high_water": "bars.body[0].close" } },
                                {
                                    "id": "amend_stop",
                                    "kind": "call",
                                    "tool": "main.amend",
                                    "try": true,
                                    "input": { "handle": { "cel": "stop_ord.handle" }, "trigger_price": { "cel": "state.high_water - 5.0" } }
                                }
                            ]
                        }
                    ]
                }
            ]
        }
    });

    // Load in_test=true so tg.send (in_test: skip) skips immediately under try: true and falls back to qty = 2.5!
    load_with_context(&strat.to_string(), "", &surface(), &json!({ "in_test": true }).to_string());
    take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string());
    let c1: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(c1["answer"], json!("commit"));
    assert_eq!(c1["outbox"].as_array().unwrap().len(), 1);
    assert_eq!(c1["outbox"][0]["body"]["tool"], json!("main.trade"));
    assert_eq!(c1["outbox"][0]["body"]["input"]["spot"]["qty"], json!(2.5));
    let buy_ask = c1["outbox"][0]["id"].as_str().unwrap().to_string();

    // Reply to entry buy -> auto-commits mission & emits place_stop
    take(&json!({
        "kind": "connection",
        "id": "r-buy",
        "connection": "main",
        "body": {
            "ask": buy_ask,
            "value": { "handle": "ord_entry", "trade_id": "trd_1", "state": "filled", "price": 100.0, "qty": 2.5, "trigger_price": null, "slippage": 0.0, "fee_usd": 0.1, "at": 1000 }
        }
    }).to_string());
    let c2: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(c2["save"]["missions"]["1"]["committed"], json!(true));
    assert_eq!(c2["outbox"][0]["block"], json!("place_stop"));
    let stop_ask = c2["outbox"][0]["id"].as_str().unwrap().to_string();

    // Reply to place_stop with resting OrderHandle
    take(&json!({
        "kind": "connection",
        "id": "r-stop",
        "connection": "main",
        "body": {
            "ask": stop_ask,
            "value": { "handle": "ord_stop", "trade_id": "trd_1", "state": "resting", "price": null, "qty": 0.0, "trigger_price": 95.0, "slippage": null, "fee_usd": null, "at": 1001 }
        }
    }).to_string());
    let c3: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(c3["outbox"].as_array().unwrap().len(), 0);

    // Push higher bar -> watch fires set(high_water = 110.0) + main.amend(trigger_price = 105.0)
    take(&json!({ "kind": "data", "id": "b1", "room": "bars", "time": 2000, "body": [{ "open": 105.0, "high": 111.0, "low": 104.0, "close": 110.0, "volume": 10.0 }] }).to_string());
    let c4: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(c4["outbox"][0]["body"]["tool"], json!("main.amend"));
    assert_eq!(c4["outbox"][0]["body"]["input"]["handle"], json!("ord_stop"));
    assert_eq!(c4["outbox"][0]["body"]["input"]["trigger_price"], json!(105.0));
    let amend_ask = c4["outbox"][0]["id"].as_str().unwrap().to_string();

    // Reply to amend
    take(&json!({
        "kind": "connection",
        "id": "r-amend",
        "connection": "main",
        "body": { "ask": amend_ask, "value": { "handle": "ord_stop", "state": "resting", "trigger_price": 105.0, "price": null, "at": 2001 } }
    }).to_string());
    next();

    // Live OrderUpdate marks ord_stop filled -> stop_filled wins race and cancels watch!
    take(&json!({
        "kind": "order_update",
        "id": "u-fill",
        "mission": 1,
        "handle": "ord_stop",
        "time": 3000,
        "order": { "handle": "ord_stop", "state": "filled", "price": 105.0, "qty": 2.5, "at": 3000 }
    }).to_string());
    let c5: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(c5["save"]["missions"]["1"]["node_states"]["stop_filled"], json!("passed"));
    assert_eq!(c5["save"]["missions"]["1"]["node_states"]["exits"], json!("passed"));
    assert_eq!(c5["save"]["missions"]["1"]["node_states"]["trail"], json!("idle"));
    assert_eq!(c5["save"]["missions"]["1"]["node_states"]["root"], json!("passed"));
}

#[test]
fn threshold_works_for_policy_checks() {
    let ok: Value = serde_json::from_str(&threshold("drawdown_pct > 5.0", r#"{"drawdown_pct": 6.5}"#)).unwrap();
    assert_eq!(ok["result"], json!(true));
    let nope: Value = serde_json::from_str(&threshold("drawdown_pct > 5.0", r#"{"drawdown_pct": 2.0}"#)).unwrap();
    assert_eq!(nope["result"], json!(false));
}

/// The system (docs/reference/composer/system.mdx): `sys.*` values from the run's context, the Scout reached as
/// `sys.scout.ask` with no `uses` entry, and a journal note that writes and goes on.
#[test]
fn sys_values_scout_and_journal_note() {
    let strat = json!({
        "agentix": 2,
        "name": "sys",
        "uses": { "main": { "orb": "paper-net" } },
        "tree": {
            "id": "root",
            "kind": "line",
            "children": [
                { "id": "facts", "kind": "let", "values": { "mode": "sys.mode", "mid": "sys.mission.id", "t": "sys.now" } },
                { "id": "note", "kind": "call", "tool": "sys.journal.note", "input": { "text": "started", "fields": { "mode": { "cel": "mode" } } }, "as": "noted" },
                { "id": "ask", "kind": "call", "tool": "sys.scout.ask", "try": true, "input": { "prompt": "go?", "output_schema": { "type": "object", "properties": { "go": { "type": "boolean" } }, "required": ["go"] } }, "as": "res" }
            ]
        }
    });
    load_with_context(&strat.to_string(), "", &surface(), &json!({ "sys": { "mode": "paper", "deployment": 7 } }).to_string());
    take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string());
    let c1: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(c1["answer"], json!("commit"), "{c1}");
    let outbox = c1["outbox"].as_array().unwrap();
    assert_eq!(outbox.len(), 2, "the note and the ask go out in one cycle: {c1}");
    assert_eq!(outbox[0]["to"], json!("journal"));
    assert_eq!(outbox[0]["body"], json!({ "type": "note", "content": { "block": "note", "id": "note", "text": "started", "fields": { "mode": "paper" } } }));
    assert_eq!(outbox[1]["to"], json!("scout"));
    assert_eq!(outbox[1]["body"]["tool"], json!("sys.scout.ask"));
    assert_eq!(outbox[1]["body"]["scope"], json!("scout"));
}

#[test]
fn rooms_round_trip_key_and_from_and_keyed_delivery() {
    let strat = json!({
        "agentix": 2,
        "name": "dual-handle-rooms",
        "uses": {
            "main": { "orb": "hsk-chain" },
            "hedge": { "orb": "hsk-chain" }
        },
        "rooms": {
            "acct_main": { "from": "main", "room": "statement.{thread}", "last": 1 },
            "acct_hedge": { "from": "hedge", "room": "statement.{thread}", "last": 1 }
        },
        "tree": {
            "id": "root",
            "kind": "wait",
            "if": "acct_main.body[0].equity > 100.0 && acct_hedge.body[0].equity > 50.0"
        }
    });

    let loaded: Value =
        serde_json::from_str(&load_with_context(&strat.to_string(), "", &surface(), "{}")).unwrap();
    let rooms = loaded["rooms"].as_array().unwrap();
    assert_eq!(rooms.len(), 2, "expected 2 resolved rooms: {loaded}");
    let main_room = rooms.iter().find(|r| r["key"] == "acct_main").unwrap();
    let hedge_room = rooms.iter().find(|r| r["key"] == "acct_hedge").unwrap();
    assert_eq!(
        *main_room,
        json!({ "key": "acct_main", "from": "main", "room": "statement.{thread}", "last": 1 })
    );
    assert_eq!(
        *hedge_room,
        json!({ "key": "acct_hedge", "from": "hedge", "room": "statement.{thread}", "last": 1 })
    );

    assert_eq!(
        take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string()),
        ""
    );
    let _ = next();

    // Keyed delivery to acct_main updates ONLY acct_main.
    assert_eq!(
        take(&json!({
            "kind": "data",
            "id": "ev-1",
            "room": "statement.hsk-chain",
            "key": "acct_main",
            "time": 1_700_000_000_000i64,
            "body": [{ "equity": 200.0 }]
        }).to_string()),
        ""
    );
    let c1: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(c1["save"]["rooms"]["acct_main"]["body"], json!([{ "equity": 200.0 }]));
    assert!(c1["save"]["rooms"].get("acct_hedge").is_none(), "acct_hedge must not be updated: {c1}");
    assert_eq!(c1["save"]["missions"]["1"]["node_states"]["root"], json!("listening"));

    // Keyed delivery to acct_hedge updates ONLY acct_hedge, preserving acct_main.
    assert_eq!(
        take(&json!({
            "kind": "data",
            "id": "ev-2",
            "room": "statement.hsk-chain",
            "key": "acct_hedge",
            "time": 1_700_000_001_000i64,
            "body": [{ "equity": 75.0 }]
        }).to_string()),
        ""
    );
    let c2: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(c2["save"]["rooms"]["acct_main"]["body"], json!([{ "equity": 200.0 }]));
    assert_eq!(c2["save"]["rooms"]["acct_hedge"]["body"], json!([{ "equity": 75.0 }]));
    assert_eq!(c2["save"]["missions"]["1"]["node_states"]["root"], json!("passed"));
}

#[test]
fn fallback_unkeyed_data_event_updates_all_aliased_rooms() {
    let strat = json!({
        "agentix": 2,
        "name": "fallback-alias-rooms",
        "uses": {
            "main": { "orb": "hsk-chain" },
            "hedge": { "orb": "hsk-chain" }
        },
        "rooms": {
            "acct_main": { "from": "main", "room": "statement.{thread}", "last": 1 },
            "acct_hedge": { "from": "hedge", "room": "statement.{thread}", "last": 1 }
        },
        "tree": {
            "id": "root",
            "kind": "wait",
            "if": "acct_main.body[0].equity > 100.0 && acct_hedge.body[0].equity > 100.0"
        }
    });

    let loaded: Value =
        serde_json::from_str(&load_with_context(&strat.to_string(), "", &surface(), "{}")).unwrap();
    assert_eq!(loaded["rooms"].as_array().unwrap().len(), 2);

    assert_eq!(
        take(&json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }).to_string()),
        ""
    );
    let _ = next();

    // Unkeyed fallback event (key omitted) must update BOTH acct_main and acct_hedge.
    assert_eq!(
        take(&json!({
            "kind": "data",
            "id": "ev-fallback",
            "room": "statement.{thread}",
            "time": 1_700_000_002_000i64,
            "body": [{ "equity": 150.0 }]
        }).to_string()),
        ""
    );
    let c1: Value = serde_json::from_str(&next()).unwrap();
    assert_eq!(c1["save"]["rooms"]["acct_main"]["body"], json!([{ "equity": 150.0 }]));
    assert_eq!(c1["save"]["rooms"]["acct_hedge"]["body"], json!([{ "equity": 150.0 }]));
    assert_eq!(c1["save"]["missions"]["1"]["node_states"]["root"], json!("passed"));
}
