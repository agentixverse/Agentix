//! Tests for modular ModeSpec registry, progressive `order_schema`, universal `type: "close"`,
//! capability-aware `refusals` + `warnings`, scoped `let`, `race` groups, and resting order `update`.
use agentix_composer::{check, order_schema};
use serde_json::{json, Value};

fn surface_with_venues() -> Value {
    json!({
        "rooms": {
            "market.paper-dex.{assets}.bar.1m": {
                "body": {
                    "type": "object",
                    "properties": {
                        "close": { "type": "number" },
                        "high": { "type": "number" },
                        "low": { "type": "number" },
                        "time": { "type": "number" }
                    },
                    "required": ["close", "high", "low", "time"],
                    "additionalProperties": false
                }
            },
            "market.uniswap.{assets}.bar.1m": {
                "body": {
                    "type": "object",
                    "properties": {
                        "close": { "type": "number" },
                        "high": { "type": "number" },
                        "low": { "type": "number" },
                        "time": { "type": "number" }
                    },
                    "required": ["close", "high", "low", "time"],
                    "additionalProperties": false
                }
            }
        },
        "tools": {},
        "trading": {
            "paper-dex": {
                "spot": { "order_types": ["market", "stop_loss"], "brackets": false }
            },
            "binance": {
                "spot": { "order_types": ["market", "limit", "stop_loss", "take_profit", "oco"], "brackets": true }
            },
            "uniswap": {
                "spot": { "order_types": ["market"], "brackets": false }
            }
        }
    })
}

fn check_json(doc: &Value, surface: &Value) -> Value {
    let raw = check(&doc.to_string(), &surface.to_string());
    serde_json::from_str(&raw).expect("check returns JSON")
}

#[test]
fn order_schema_is_progressive_and_mode_dispatched() {
    let surf = surface_with_venues().to_string();

    // 1. Uniswap swap-only: only market + universal close; no brackets or stop_loss.
    let uni: Value = serde_json::from_str(&order_schema(&surf, "uniswap", "spot", "market")).unwrap();
    assert_eq!(uni["built"], true);
    assert_eq!(uni["brackets"], false);
    assert_eq!(uni["venue_supports_stops"], false);
    assert_eq!(uni["order_types"], json!(["market", "close"]));
    assert!(uni["subtypes"].as_array().unwrap().iter().all(|s| s["category"] == "execution"), "{uni}");
    let uni_fields: Vec<&str> = uni["fields"].as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap()).collect();
    assert_eq!(uni_fields, vec!["side", "qty", "quote_qty"]);

    // 2. Uniswap close subtype: only qty, allows_held, no side.
    let uni_close: Value = serde_json::from_str(&order_schema(&surf, "uniswap", "spot", "close")).unwrap();
    assert_eq!(uni_close["rests"], false);
    let close_fields: Vec<&str> = uni_close["fields"].as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap()).collect();
    assert_eq!(close_fields, vec!["qty"]);

    // 3. Binance spot limit with brackets: exposes full optional field set including stop_loss & take_profit.
    let bin: Value = serde_json::from_str(&order_schema(&surf, "binance", "spot", "limit")).unwrap();
    assert_eq!(bin["brackets"], true);
    assert_eq!(bin["supports_venue_stop"], true);
    let bin_fields: Vec<&str> = bin["fields"].as_array().unwrap().iter().map(|f| f["name"].as_str().unwrap()).collect();
    assert_eq!(bin_fields, vec!["side", "qty", "price", "time_in_force", "post_only", "stop_loss", "take_profit"]);

    // 4. Unbuilt future mode (`perp::isolated`): cleanly reported as known but not built (mode-spec rule 2).
    let perp: Value = serde_json::from_str(&order_schema(&surf, "binance", "perp::isolated", "market")).unwrap();
    assert_eq!(perp["built"], false);
    assert_eq!(perp["known"], true);
}

#[test]
fn uniswap_swap_only_checks_and_warnings() {
    let surf = surface_with_venues();

    // (a) stop_loss on Uniswap is refused (`order.unsupported_type`).
    let with_stop = json!({
        "agentix": 1,
        "name": "uni-bad-stop",
        "explore": "once",
        "connections": {
            "bars": { "room": "market.uniswap.{assets}.bar.1m", "assets": [["eth:WETH", "eth:USDC"]], "last": 5 },
            "venue": { "trade": "uniswap", "mode": "spot", "assets": ["eth:WETH", "eth:USDC"] }
        },
        "tree": {
            "id": "r1", "type": "line", "children": [
                { "id": "b1", "type": "order", "title": "buy", "via": "venue", "bound": "once",
                  "fields": { "side": "buy", "type": "market", "qty": 1.0 },
                  "ask": { "deadline": "30s", "catch": { "retry": 2 } } },
                { "id": "b2", "type": "order", "title": "stop", "via": "venue", "bound": "once",
                  "fields": { "side": "sell", "type": "stop_loss", "qty": "held", "trigger_price": { "cel": "bars.body[0].close * 0.95" } },
                  "ask": { "deadline": "30s", "catch": { "retry": 2 } } }
            ]
        }
    });
    let res = check_json(&with_stop, &surf);
    assert_eq!(res["passed"], false);
    assert!(res["refusals"].as_array().unwrap().iter().any(|r| r["code"] == "order.unsupported_type"), "{res}");

    // (b) logic -> order { type: "close", qty: "held" } on Uniswap passes with `info` warning `entry.app_side_exit_only`.
    let with_close = json!({
        "agentix": 1,
        "name": "uni-close",
        "explore": "once",
        "let": { "stop_px": "bars.body[0].close * 0.95" },
        "connections": {
            "bars": { "room": "market.uniswap.{assets}.bar.1m", "assets": [["eth:WETH", "eth:USDC"]], "last": 5 },
            "venue": { "trade": "uniswap", "mode": "spot", "assets": ["eth:WETH", "eth:USDC"] }
        },
        "tree": {
            "id": "r1", "type": "line", "children": [
                { "id": "b1", "type": "order", "title": "buy", "via": "venue", "bound": "once",
                  "fields": { "side": "buy", "type": "market", "qty": 1.0 },
                  "ask": { "deadline": "30s", "catch": { "retry": 2 } } },
                { "id": "b2", "type": "logic", "title": "stop hit", "pass": "bars.body[0].close <= stop_px" },
                { "id": "b3", "type": "order", "title": "close", "via": "venue", "bound": "once",
                  "fields": { "type": "close", "qty": "held" },
                  "ask": { "deadline": "30s", "catch": { "retry": 2 } } }
            ]
        }
    });
    let res = check_json(&with_close, &surf);
    assert_eq!(res["passed"], true, "{res}");
    let warns = res["warnings"].as_array().unwrap();
    assert!(warns.iter().any(|w| w["code"] == "entry.app_side_exit_only" && w["severity"] == "info"), "{res}");
    let prot = &res["protection"][0];
    assert_eq!(prot["posture"], "harness_only");
    assert_eq!(prot["reason"], "venue_unsupported");
    assert_eq!(prot["survives_offline"], false);

    // (c) Entry with neither stop nor close is refused (`entry.no_exit`).
    let no_exit = json!({
        "agentix": 1,
        "name": "uni-no-exit",
        "explore": "once",
        "connections": {
            "bars": { "room": "market.uniswap.{assets}.bar.1m", "assets": [["eth:WETH", "eth:USDC"]], "last": 5 },
            "venue": { "trade": "uniswap", "mode": "spot", "assets": ["eth:WETH", "eth:USDC"] }
        },
        "tree": {
            "id": "r1", "type": "line", "children": [
                { "id": "b1", "type": "order", "title": "buy", "via": "venue", "bound": "once",
                  "fields": { "side": "buy", "type": "market", "qty": 1.0 },
                  "ask": { "deadline": "30s", "catch": { "retry": 2 } } }
            ]
        }
    });
    let res = check_json(&no_exit, &surf);
    assert_eq!(res["passed"], false);
    assert!(res["refusals"].as_array().unwrap().iter().any(|r| r["code"] == "entry.no_exit"), "{res}");

    // (d) App-side close on stop-capable venue (`paper-dex`) passes with `warning` severity (not `info`).
    let mut pdex_close = with_close.clone();
    pdex_close["connections"]["bars"]["room"] = json!("market.paper-dex.{assets}.bar.1m");
    pdex_close["connections"]["venue"]["trade"] = json!("paper-dex");
    let res = check_json(&pdex_close, &surf);
    assert_eq!(res["passed"], true, "{res}");
    let warns = res["warnings"].as_array().unwrap();
    assert!(warns.iter().any(|w| w["code"] == "entry.app_side_exit_only" && w["severity"] == "warning"), "{res}");
}

#[test]
fn let_race_and_update_checks() {
    let surf = surface_with_venues();

    // Valid strategy using `let`, resting `stop_loss` with `update` BEFORE `race` of app-side `type: "close"` lanes.
    let valid = json!({
        "agentix": 1,
        "name": "modern-sol",
        "explore": "once",
        "connections": {
            "mission": { "channel": "mission" },
            "bars": { "room": "market.paper-dex.{assets}.bar.1m", "assets": [["paper:sol", "paper:usdc"]], "last": 10 },
            "venue": { "trade": "paper-dex", "mode": "spot", "assets": ["paper:sol", "paper:usdc"] }
        },
        "tree": {
            "id": "g1", "type": "line",
            "let": {
                "stop_px": "bars.body[0].low * 0.98",
                "target_px": "bars.body[0].close * 1.04"
            },
            "children": [
                { "id": "b1", "type": "order", "title": "buy", "via": "venue", "bound": "once",
                  "fields": { "side": "buy", "type": "market", "qty": 1.0 },
                  "ask": { "deadline": "30s", "catch": { "retry": 2 } } },
                { "id": "b2", "type": "order", "title": "stop", "via": "venue", "bound": "once",
                  "fields": { "side": "sell", "type": "stop_loss", "qty": "held", "trigger_price": { "cel": "stop_px" } },
                  "update": {
                      "on": "bars",
                      "when": "bars.body[0].high * 0.98 > self.trigger_price",
                      "fields": { "trigger_price": { "cel": "bars.body[0].high * 0.98" } }
                  },
                  "ask": { "deadline": "30s", "catch": { "retry": 2 } } },
                { "id": "g2", "type": "race", "title": "exits", "children": [
                    { "id": "l1", "type": "line", "title": "target", "children": [
                        { "id": "t1", "type": "logic", "title": "hit", "pass": "bars.body[0].close >= target_px" },
                        { "id": "t2", "type": "order", "title": "close target", "via": "venue", "bound": "once",
                          "fields": { "type": "close", "qty": "held" },
                          "ask": { "deadline": "30s", "catch": { "retry": 2 } } }
                    ] }
                ] }
            ]
        }
    });
    let res = check_json(&valid, &surf);
    assert_eq!(res["passed"], true, "expected valid modern strategy to pass: {res}");
    assert!(res["warnings"].as_array().unwrap().is_empty(), "venue stop present, expected no warnings: {res}");
    let prot = &res["protection"][0];
    assert_eq!(prot["posture"], "venue_and_harness");
    assert_eq!(prot["venue_stop_updates_on"], "bars");
    assert_eq!(prot["survives_offline"], true);

    // Resting order directly inside `race` -> refused (`race.resting_order`).
    let mut bad_race = valid.clone();
    bad_race["tree"]["children"] = json!([
        bad_race["tree"]["children"][0].clone(),
        { "id": "g2", "type": "race", "title": "bad race", "children": [
            bad_race["tree"]["children"][1].clone()
        ] }
    ]);
    let res = check_json(&bad_race, &surf);
    assert_eq!(res["passed"], false);
    assert!(res["refusals"].as_array().unwrap().iter().any(|r| r["code"] == "race.resting_order"), "{res}");

    // `let` cycle -> refused (`let.cycle`).
    let mut bad_let = valid.clone();
    bad_let["let"] = json!({ "a": "b + 1.0", "b": "a + 1.0" });
    let res = check_json(&bad_let, &surf);
    assert_eq!(res["passed"], false);
    assert!(res["refusals"].as_array().unwrap().iter().any(|r| r["code"] == "let.cycle"), "{res}");

    // `update` on non-resting `market` order -> refused (`order.update_non_resting`).
    let mut bad_upd = valid.clone();
    bad_upd["tree"]["children"][0]["update"] = json!({
        "on": "bars",
        "when": "bars.body[0].close > 0.0",
        "fields": { "qty": 2.0 }
    });
    let res = check_json(&bad_upd, &surf);
    assert_eq!(res["passed"], false);
    assert!(res["refusals"].as_array().unwrap().iter().any(|r| r["code"] == "order.update_non_resting"), "{res}");
}

#[test]
fn let_reading_block_store_inside_order_and_fits_pattern_rejects_unfilled_interval() {
    let surf = surface_with_venues();

    // `let` reading `$('#pullback')[0].store.low` used inside `order.fields.trigger_price`.
    let doc = json!({
        "agentix": 1,
        "name": "store-let",
        "explore": "once",
        "connections": {
            "mission": { "channel": "mission" },
            "bars": { "room": "market.paper-dex.{assets}.bar.1m", "assets": [["paper:sol", "paper:usdc"]], "last": 10 },
            "venue": { "trade": "paper-dex", "mode": "spot", "assets": ["paper:sol", "paper:usdc"] }
        },
        "tree": {
            "id": "g1", "type": "line",
            "let": { "stop_px": "$('#pullback')[0].store.low * 0.98" },
            "children": [
                { "id": "p1", "type": "logic", "title": "pullback", "pass": "bars.body[0].close > 0.0",
                  "keep": { "low": "bars.body[0].low" } },
                { "id": "b1", "type": "order", "title": "buy", "via": "venue", "bound": "once",
                  "fields": { "side": "buy", "type": "market", "qty": 1.0 },
                  "ask": { "deadline": "30s", "catch": { "retry": 2 } } },
                { "id": "b2", "type": "order", "title": "stop", "via": "venue", "bound": "once",
                  "fields": { "side": "sell", "type": "stop_loss", "qty": "held", "trigger_price": { "cel": "stop_px" } },
                  "ask": { "deadline": "30s", "catch": { "retry": 2 } } }
            ]
        }
    });
    let res = check_json(&doc, &surf);
    assert_eq!(res["passed"], true, "let reading block store must type-check inside order fields: {res}");

    // `fits_pattern` rejects unfilled `{interval}` in room string while allowing `{assets}`.
    assert!(agentix_composer::connection::fits_pattern("market.paper-dex.{assets}.bar.{interval}", "market.paper-dex.{assets}.bar.1m"));
    assert!(!agentix_composer::connection::fits_pattern("market.paper-dex.{assets}.bar.{interval}", "market.paper-dex.{assets}.bar.{interval}"));
}

#[test]
fn runtime_order_update_trails_stop_only_when_guard_true() {
    use agentix_composer::cycle::Program;
    let surf = surface_with_venues();
    let doc = json!({
        "agentix": 1,
        "name": "trailing-stop",
        "explore": "once",
        "connections": {
            "mission": { "channel": "mission" },
            "bars": { "room": "market.paper-dex.{assets}.bar.1m", "assets": [["paper:sol", "paper:usdc"]], "last": 10 },
            "venue": { "trade": "paper-dex", "mode": "spot", "assets": ["paper:sol", "paper:usdc"] }
        },
        "tree": {
            "id": "g1", "type": "line",
            "let": { "stop_px": "bars.body[0].low * 0.98" },
            "children": [
                { "id": "b1", "type": "order", "title": "buy", "via": "venue", "bound": "once",
                  "fields": { "side": "buy", "type": "market", "qty": 1.0 },
                  "ask": { "deadline": "30s", "catch": { "retry": 2 } } },
                { "id": "b2", "type": "order", "title": "stop", "via": "venue", "bound": "once",
                  "fields": { "side": "sell", "type": "stop_loss", "qty": "held", "trigger_price": { "cel": "stop_px" } },
                  "update": {
                      "on": "bars",
                      "when": "bars.body[0].high * 0.98 > self.trigger_price",
                      "fields": { "trigger_price": { "cel": "bars.body[0].high * 0.98" } }
                  },
                  "ask": { "deadline": "30s", "catch": { "retry": 2 } } }
            ]
        }
    });
    let mut prog = Program::load(&doc, &Value::Null, &surf).expect("program loads");
    let room = prog.rooms().into_iter().find(|(r, _)| r.contains("bar")).expect("bars room").0;
    let step = |prog: &mut Program, ev: Value| -> Value {
        prog.take(serde_json::from_value(ev).expect("valid event"));
        let ans = prog.next();
        serde_json::to_value(ans).unwrap()
    };
    // 1. Start mission + publish bar 1 (low=100 -> initial stop_px=98, high=100 -> 98 not > 98).
    let _ = step(&mut prog, json!({ "kind": "connection", "id": "e1", "connection": "mission", "body": { "mission": 1 } }));
    let c1 = step(&mut prog, json!({ "kind": "data", "id": "e2", "time": 2000, "room": room, "body": [{ "close": 100.0, "high": 100.0, "low": 100.0, "time": 2000.0 }] }));
    let buy_ask = c1["outbox"].as_array().unwrap_or_else(|| panic!("c1={c1}")).iter().find(|a| a["to"] == "venue").unwrap_or_else(|| panic!("no buy ask in c1={c1}"))["id"].as_str().unwrap().to_string();

    // 2. Fill buy -> stop ask placed at trigger_price = 98.0.
    let c2 = step(&mut prog, json!({ "kind": "connection", "id": "e3", "connection": "venue", "body": { "ask": buy_ask, "status": "done", "filled": "1", "price": 100.0, "trade": "tr1" } }));
    let stop_ask = c2["outbox"].as_array().unwrap().iter().find(|a| a["to"] == "venue").expect("expected stop ask");
    assert_eq!(stop_ask["body"]["order"]["trigger_price"], json!(98.0));
    let stop_id = stop_ask["id"].as_str().unwrap().to_string();

    // 3. Stop rests -> block passes.
    let _ = step(&mut prog, json!({ "kind": "connection", "id": "e4", "connection": "venue", "body": { "ask": stop_id, "status": "resting" } }));

    // 4. Bar 2 with lower high (high=99 -> 97.02 <= 98.0): must NOT emit an update ask.
    let c4 = step(&mut prog, json!({ "kind": "data", "id": "e5", "time": 5000, "room": room, "body": [{ "close": 99.0, "high": 99.0, "low": 98.5, "time": 5000.0 }] }));
    assert!(c4["outbox"].as_array().map_or(true, |o| o.iter().all(|a| a["to"] != "venue")), "must not trail down: {c4}");

    // 5. Bar 3 with higher high (high=110 -> 107.8 > 98.0): MUST emit a replace ask with trigger_price=107.8!
    let c5 = step(&mut prog, json!({ "kind": "data", "id": "e6", "time": 6000, "room": room, "body": [{ "close": 109.0, "high": 110.0, "low": 105.0, "time": 6000.0 }] }));
    let upd_ask = c5["outbox"].as_array().unwrap().iter().find(|a| a["to"] == "venue").expect("expected trailing stop update ask");
    assert_eq!(upd_ask["body"]["replace"], json!(true));
    assert_eq!(upd_ask["body"]["order"]["trigger_price"], json!(107.8));
}

#[test]
fn exhausted_stop_retries_emit_no_stop_and_order_modified_id_uses_ask_id() {
    use agentix_composer::cycle::Program;
    let surf = surface_with_venues();
    let doc = json!({
        "agentix": 1,
        "name": "retry-stop",
        "explore": "once",
        "connections": {
            "mission": { "channel": "mission" },
            "bars": { "room": "market.paper-dex.{assets}.bar.1m", "assets": [["paper:sol", "paper:usdc"]], "last": 10 },
            "venue": {
                "trade": "paper-dex", "mode": "spot", "assets": ["paper:sol", "paper:usdc"],
                "modifiers": {
                    "out": ["data.type == 'stop_loss' ? {'side': data.side, 'type': data.type, 'qty': data.qty, 'trigger_price': double(int(data.trigger_price * 100.0)) / 100.0} : data"]
                }
            }
        },
        "tree": {
            "id": "g1", "type": "line",
            "children": [
                { "id": "b1", "type": "order", "title": "buy", "via": "venue", "bound": "once",
                  "fields": { "side": "buy", "type": "market", "qty": 1.0 },
                  "ask": { "deadline": "30s", "catch": { "retry": 2 } } },
                { "id": "b2", "type": "order", "title": "stop", "via": "venue", "bound": "once",
                  "fields": { "side": "sell", "type": "stop_loss", "qty": "held", "trigger_price": { "cel": "bars.body[0].low * 0.98123" } },
                  "ask": { "deadline": "30s", "catch": { "retry": 3 } } }
            ]
        }
    });
    let mut prog = Program::load(&doc, &Value::Null, &surf).expect("program loads");
    let room = prog.rooms().into_iter().find(|(r, _)| r.contains("bar")).expect("bars room").0;
    let step = |prog: &mut Program, ev: Value| -> Value {
        prog.take(serde_json::from_value(ev).expect("valid event"));
        serde_json::to_value(prog.next()).unwrap()
    };
    let _ = step(&mut prog, json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 8 } }));
    let c1 = step(&mut prog, json!({ "kind": "data", "id": "bar1", "time": 2000, "room": room, "body": [{ "close": 100.0, "high": 100.0, "low": 100.0, "time": 2000.0 }] }));
    let buy_id = c1["outbox"].as_array().unwrap().iter().find(|a| a["to"] == "venue").unwrap()["id"].as_str().unwrap().to_string();
    let c2 = step(&mut prog, json!({ "kind": "connection", "id": "d1", "connection": "venue", "body": { "ask": buy_id, "status": "done", "filled": "1", "price": 100.0, "trade": "tr8" } }));
    let mod_entry = c2["outbox"].as_array().unwrap().iter().find(|a| a["body"]["type"] == "order.modified").expect("expected order.modified");
    let mod_id = mod_entry["id"].as_str().unwrap();
    assert!(mod_id.starts_with("journal.order.modified."), "order.modified id must be keyed by ask id, not event id: {mod_id}");
    let mut stop_id = c2["outbox"].as_array().unwrap().iter().find(|a| a["to"] == "venue").unwrap()["id"].as_str().unwrap().to_string();

    // Refuse initial stop + 3 retries (4 total refusals) -> 4th refusal MUST emit `no_stop`.
    let mut saw_no_stop = false;
    for attempt in 0..4 {
        let cr = step(&mut prog, json!({ "kind": "connection", "id": format!("ref{attempt}"), "connection": "venue", "body": { "ask": stop_id, "status": "refused", "reason": "wrong side" } }));
        let outbox = cr["outbox"].as_array().cloned().unwrap_or_default();
        if outbox.iter().any(|a| a["body"]["type"] == "block.failed" && a["body"]["content"]["error"]["kind"] == "no_stop") {
            saw_no_stop = true;
        }
        if let Some(next_stop) = outbox.iter().find(|a| a["to"] == "venue") {
            stop_id = next_stop["id"].as_str().unwrap().to_string();
        }
    }
    assert!(saw_no_stop, "4 consecutive stop refusals exhausting retry: 3 must emit block.failed (no_stop)");
}

#[test]
fn room_names_reads_time_as_of_and_at_timestamps() {
    let quote_items = vec![json!({ "bid": "200.5", "ask": "200.6", "as_of": 1_700_000_000_000.0 })];
    let q = agentix_composer::connection::room_names(&quote_items, None, 1_700_000_005_000.0).unwrap();
    assert_eq!(q["as_of"].as_f64(), Some(1_700_000_000_000.0));
    assert_eq!(q["age"].as_f64(), Some(5_000.0));

    let report_items = vec![json!({ "action_id": "a1", "state": "resting", "at": 1_700_000_010_000.0 })];
    let r = agentix_composer::connection::room_names(&report_items, None, 1_700_000_012_000.0).unwrap();
    assert_eq!(r["as_of"].as_f64(), Some(1_700_000_010_000.0));
    assert_eq!(r["age"].as_f64(), Some(2_000.0));
}

#[test]
fn race_end_group_drops_only_its_lane_and_sibling_still_wins() {
    use agentix_composer::{block::{Mission, State, Step}, formula::Programs, group, tree};
    let doc = json!({
        "agentix": 1,
        "name": "race-end-group",
        "explore": "once",
        "connections": {
            "bars": { "room": "market.paper-dex.{assets}.bar.1m", "assets": [["paper:sol", "paper:usdc"]], "last": 10 },
            "venue": { "door": "venue.paper-dex.spot", "mode": "spot", "assets": [["paper:sol", "paper:usdc"]] }
        },
        "tree": {
            "id": "g_root", "type": "line",
            "children": [
                {
                    "id": "g_race", "type": "race",
                    "children": [
                        {
                            "id": "lane_fail", "type": "line",
                            "children": [
                                {
                                    "id": "o_fail", "type": "order", "title": "fail order",
                                    "door": "venue",
                                    "fields": { "assets": ["paper:sol", "paper:usdc"], "side": "sell", "type": "market", "qty": { "asset": "paper:sol", "amount": "1", "decimals": 9 } },
                                    "ask": { "deadline": "10s", "catch": "end_group" }
                                },
                                { "id": "s_after", "type": "logic", "title": "after", "pass": "true" }
                            ]
                        },
                        {
                            "id": "lane_target", "type": "line",
                            "children": [
                                { "id": "t_cond", "type": "logic", "title": "target", "pass": "bars.body[0].close >= 120.0" }
                            ]
                        }
                    ]
                },
                { "id": "after_race", "type": "logic", "title": "hold", "pass": "bars.body[0].close >= 999.0" }
            ]
        }
    });
    let t = tree::read(&doc).unwrap();
    let progs = Programs::default();
    let mut m = Mission::new(1, &t);

    // Step 1: start race; lane_fail sends order (Waiting), lane_target listens.
    let s1: Step = serde_json::from_value(json!({ "event": "e1", "now": 0, "names": { "bars": { "body": [{ "close": 100.0 }] } } })).unwrap();
    let p1 = group::pass(&doc, &t, &progs, &mut m, &s1);
    assert_eq!(m.state("o_fail"), State::Waiting, "{:?}", p1.trace);
    assert_eq!(m.state("t_cond"), State::Listening);

    // Step 2: order deadline passes -> catch: "end_group" ends lane_fail ONLY. Race must NOT be won!
    let s2: Step = serde_json::from_value(json!({ "event": "e2", "now": 10_000, "names": { "bars": { "body": [{ "close": 105.0 }] } } })).unwrap();
    let p2 = group::pass(&doc, &t, &progs, &mut m, &s2);
    assert!(!p2.trace.iter().any(|l| l.contains("race won")), "end_group must not win race: {:?}", p2.trace);
    assert!(m.groups["lane_fail"].ended, "lane_fail should be marked ended: {:?}", p2.trace);
    assert!(!m.groups["g_race"].done, "g_race must remain running while sibling lane is alive");
    assert_eq!(m.state("t_cond"), State::Listening, "sibling lane_target must remain listening");

    // Step 3: target hits -> lane_target wins the race!
    let s3: Step = serde_json::from_value(json!({ "event": "e3", "now": 20_000, "names": { "bars": { "body": [{ "close": 125.0 }] } } })).unwrap();
    let p3 = group::pass(&doc, &t, &progs, &mut m, &s3);
    assert!(p3.trace.iter().any(|l| l.contains("race won")), "sibling lane must win race: {:?}", p3.trace);
    assert!(m.groups["g_race"].done);
    assert!(!m.groups["g_race"].ended);
}

#[test]
fn race_all_lanes_end_group_completes_cleanly_with_no_winner() {
    use agentix_composer::{block::{Mission, Step}, formula::Programs, group, tree};
    let doc = json!({
        "agentix": 1,
        "name": "race-all-ended",
        "explore": "once",
        "connections": {
            "bars": { "room": "market.paper-dex.{assets}.bar.1m", "assets": [["paper:sol", "paper:usdc"]], "last": 10 },
            "venue": { "door": "venue.paper-dex.spot", "mode": "spot", "assets": [["paper:sol", "paper:usdc"]] }
        },
        "tree": {
            "id": "g_root", "type": "line",
            "children": [
                {
                    "id": "g_race", "type": "race",
                    "children": [
                        {
                            "id": "lane_a", "type": "line",
                            "children": [
                                {
                                    "id": "ask_a", "type": "order", "title": "ask a",
                                    "door": "venue",
                                    "fields": { "assets": ["paper:sol", "paper:usdc"], "side": "sell", "type": "market", "qty": { "asset": "paper:sol", "amount": "1", "decimals": 9 } },
                                    "ask": { "deadline": "10s", "catch": "end_group" }
                                }
                            ]
                        },
                        {
                            "id": "lane_b", "type": "line",
                            "children": [
                                {
                                    "id": "ask_b", "type": "order", "title": "ask b",
                                    "door": "venue",
                                    "fields": { "assets": ["paper:sol", "paper:usdc"], "side": "sell", "type": "market", "qty": { "asset": "paper:sol", "amount": "1", "decimals": 9 } },
                                    "ask": { "deadline": "20s", "catch": "end_group" }
                                }
                            ]
                        }
                    ]
                },
                { "id": "after_race", "type": "logic", "title": "hold", "pass": "bars.body[0].close >= 999.0" }
            ]
        }
    });
    let t = tree::read(&doc).unwrap();
    let progs = Programs::default();
    let mut m = Mission::new(2, &t);

    let s1: Step = serde_json::from_value(json!({ "event": "e1", "now": 0, "names": { "bars": { "body": [{ "close": 100.0 }] } } })).unwrap();
    let _ = group::pass(&doc, &t, &progs, &mut m, &s1);

    // At 10s, only lane_a ends; g_race stays open.
    let s2: Step = serde_json::from_value(json!({ "event": "e2", "now": 10_000, "names": { "bars": { "body": [{ "close": 100.0 }] } } })).unwrap();
    let p2 = group::pass(&doc, &t, &progs, &mut m, &s2);
    assert!(m.groups["lane_a"].ended, "lane_a should be ended: {:?}", p2.trace);
    assert!(!m.groups["g_race"].done);

    // At 20s, lane_b also ends -> g_race completes cleanly with no winner.
    let s3: Step = serde_json::from_value(json!({ "event": "e3", "now": 20_000, "names": { "bars": { "body": [{ "close": 100.0 }] } } })).unwrap();
    let p3 = group::pass(&doc, &t, &progs, &mut m, &s3);
    assert!(p3.trace.iter().any(|l| l.contains("all lanes ended with no winner")), "expected all-lanes-ended trace: {:?}", p3.trace);
    assert!(m.groups["g_race"].done);
    assert!(m.groups["g_race"].ended);
}

#[test]
fn race_winner_disarms_sibling_waiting_asks_user_to_idle() {
    use agentix_composer::{block::{Mission, State, Step}, formula::Programs, group, tree};
    let doc = json!({
        "agentix": 1,
        "name": "race-disarm-waiting",
        "explore": "once",
        "connections": {
            "bars": { "room": "market.paper-dex.{assets}.bar.1m", "assets": [["paper:sol", "paper:usdc"]], "last": 10 }
        },
        "tree": {
            "id": "g_root", "type": "line",
            "children": [
                {
                    "id": "g_race", "type": "race",
                    "children": [
                        {
                            "id": "lane_user", "type": "line",
                            "children": [
                                { "id": "u_ask", "type": "logic", "title": "confirm", "asks_user": "go", "ask": { "deadline": "15m", "catch": "end_group" } }
                            ]
                        },
                        {
                            "id": "lane_target", "type": "line",
                            "children": [
                                { "id": "t_cond", "type": "logic", "title": "target", "pass": "bars.body[0].close >= 120.0" }
                            ]
                        }
                    ]
                },
                { "id": "after_race", "type": "logic", "title": "hold", "pass": "bars.body[0].close >= 999.0" }
            ]
        }
    });
    let t = tree::read(&doc).unwrap();
    let progs = Programs::default();
    let mut m = Mission::new(3, &t);

    // Step 1: lane_user emits user ask and enters Waiting with out = Some(...).
    let s1: Step = serde_json::from_value(json!({ "event": "e1", "now": 0, "names": { "bars": { "body": [{ "close": 100.0 }] } } })).unwrap();
    let _ = group::pass(&doc, &t, &progs, &mut m, &s1);
    assert_eq!(m.state("u_ask"), State::Waiting);
    assert!(m.blocks["u_ask"].out.is_some());

    // Step 2: lane_target wins while u_ask is Waiting -> u_ask moves to Idle and out is cleared.
    let s2: Step = serde_json::from_value(json!({ "event": "e2", "now": 2000, "names": { "bars": { "body": [{ "close": 125.0 }] } } })).unwrap();
    let p2 = group::pass(&doc, &t, &progs, &mut m, &s2);
    assert!(p2.trace.iter().any(|l| l.contains("race won")), "{:?}", p2.trace);
    assert_eq!(m.state("u_ask"), State::Idle, "winning race must move sibling waiting asks_user to idle");
    assert!(m.blocks["u_ask"].out.is_none(), "winning race must clear sibling waiting out");
}

#[test]
fn new_mission_waits_for_fresh_bar_instead_of_firing_on_stale_cached_bar() {
    use agentix_composer::cycle::Program;
    use agentix_composer::shapes::{Answer, Event};

    let doc = json!({
        "agentix": 1,
        "name": "fresh-bar-on-new-mission",
        "explore": { "every": "1m" },
        "connections": {
            "bars": { "room": "market.paper-dex.{assets}.bar.1m", "assets": [["paper:sol", "paper:usdc"]], "last": 10 }
        },
        "tree": {
            "id": "g_root", "type": "line",
            "children": [
                { "id": "b_entry_gate", "type": "logic", "title": "entry gate", "pass": "bars.body[0].close >= 100.0" },
                { "id": "b_ask", "type": "logic", "title": "scout", "asks_scout": "go", "ask": { "deadline": "30s", "catch": "up" } }
            ]
        }
    });

    let mut prog = Program::load(&doc, &serde_json::Value::Null, &json!({})).unwrap();

    // 1. Start mission 1
    let m1: Event = serde_json::from_value(json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } })).unwrap();
    prog.take(m1);
    let _ = prog.next();

    // 2. Deliver bar B1 -> mission 1 passes b_entry_gate and emits scout ask
    let b1: Event = serde_json::from_value(json!({
        "kind": "data", "id": "b1", "room": "market.paper-dex.paper:sol-paper:usdc.bar.1m",
        "time": 60_000, "body": [{ "close": 105.0, "time": 60_000 }]
    })).unwrap();
    prog.take(b1);
    let a1 = prog.next();
    let Answer::Commit(c1) = a1 else { panic!("expected commit on b1, got {a1:?}") };
    assert!(c1.outbox.iter().any(|a| a.mission == 1), "mission 1 should fire on fresh bar b1: {:?}", c1.outbox);

    // 3. Start mission 2 while bar B1 is already posted -> mission 2 must NOT fire on stale bar B1
    let m2: Event = serde_json::from_value(json!({ "kind": "connection", "id": "m2", "connection": "mission", "body": { "mission": 2 } })).unwrap();
    prog.take(m2);
    let a2 = prog.next();
    let Answer::Commit(c2) = a2 else { panic!("expected commit on m2, got {a2:?}") };
    assert!(c2.outbox.iter().all(|a| a.mission != 2), "mission 2 must wait for a fresh bar instead of firing on stale b1: {:?}", c2.outbox);

    // 3b. Advance clock by 1s (bars.age changes from 0 -> 1000, re-routing b_entry_gate) and trigger a pass
    // via a scout reply on mission 1 -> mission 2 must STILL NOT fire on stale B1!
    let tick1: Event = serde_json::from_value(json!({ "kind": "clock", "id": "clk1", "room": "clock.1s", "time": 61_000 })).unwrap();
    prog.take(tick1);
    let m1_ask = c1.outbox.iter().find(|a| a.mission == 1).unwrap().id.clone();
    let m1_no: Event = serde_json::from_value(json!({
        "kind": "connection", "id": "s1", "connection": "scout", "time": 61_000,
        "body": { "mission": 1, "tool": "fill", "input": { "selector": "[number=\"1.2\"]", "name": "go", "value": false } }
    })).unwrap();
    let _ = m1_ask;
    prog.take(m1_no);
    let a_clk = prog.next();
    let Answer::Commit(c_clk) = a_clk else { panic!("expected commit at t=61_000, got {a_clk:?}") };
    assert!(c_clk.outbox.iter().all(|a| a.mission != 2), "mission 2 must NOT fire on clock.1s while bar b1 is still stale: {:?}", c_clk.outbox);

    // 4. Deliver fresh bar B2 -> now mission 2 fires!
    let b2: Event = serde_json::from_value(json!({
        "kind": "data", "id": "b2", "room": "market.paper-dex.paper:sol-paper:usdc.bar.1m",
        "time": 120_000, "body": [{ "close": 106.0, "time": 120_000 }]
    })).unwrap();
    prog.take(b2);
    let a3 = prog.next();
    let Answer::Commit(c3) = a3 else { panic!("expected commit on b2, got {a3:?}") };
    assert!(c3.outbox.iter().any(|a| a.mission == 2), "mission 2 should fire once fresh bar b2 arrives: {:?}", c3.outbox);
}
