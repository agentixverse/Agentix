//! The master's review 1 of the 6.6 bundle: each finding's probe (the master's probe-6.6-review1.rs), made a test.
//! Spec: docs/reference/composer/blocks/order.mdx rule 10; runtime.mdx rules 11 and 15; overview.mdx rules 9, 12, 19;
//! docs/reference/threads/errors.mdx rule 3; connections.mdx "The wake rules" and rule 9.
use agentix_composer::{check, load, next, take};
use serde_json::{json, Value};

fn strategy(catch: Value, stop_catch: Value) -> Value {
    json!({
        "agentix": 1, "name": "p", "directions": "d", "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": "market.x.bar", "last": 1, "wake": "each" },
            "venue": { "trade": "binance", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] }
        },
        "tree": { "id": "t_78", "type": "line", "title": "top", "children": [
            { "id": "t_79", "type": "if", "title": "pick", "children": [
                { "id": "t_130", "guard": "bars.body[0].close > 0.0", "children": [
                    { "id": "t_80", "type": "order", "title": "buy", "via": "venue", "bound": "once",
                      "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" } },
                      "ask": { "deadline": "5s", "catch": catch } },
                    { "id": "t_81", "type": "order", "title": "stop", "via": "venue", "bound": "once",
                      "fields": { "side": "sell", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "1.0" } },
                      "ask": { "deadline": "5s", "catch": stop_catch } },
                    { "id": "t_82", "type": "logic", "title": "hold", "pass": "bars.body[0].close > 1000.0" }
                ] },
                { "id": "t_133", "children": [ { "id": "t_83", "type": "logic", "title": "flat", "pass": "true" } ] }
            ] }
        ] }
    })
}
fn bar(id: &str, time: i64, close: f64) -> Value {
    json!({ "kind": "data", "id": id, "room": "market.x.bar", "time": time, "body": [{ "close": close }] })
}
fn coin_bar(id: &str, coin: &str, time: i64, close: f64) -> Value {
    json!({ "kind": "data", "id": id, "room": format!("market.binance.binance:{coin}-binance:USDT.bar.1h"), "time": time, "body": [{ "close": close }] })
}
fn tick(t: i64) -> Value {
    json!({ "kind": "clock", "id": format!("c{t}"), "room": "clock.1s", "time": t })
}
fn send(event: Value) {
    let r = take(&event.to_string());
    assert!(r.is_empty(), "{event}: {r}");
}
fn nx() -> Value {
    serde_json::from_str(&next()).unwrap()
}
fn door(id: &str, ask: &str, status: &str, filled: Option<&str>) -> Value {
    let mut body = json!({ "ask": ask, "status": status });
    if let Some(f) = filled {
        body["filled"] = json!(f);
    }
    json!({ "kind": "connection", "id": id, "connection": "venue", "body": body })
}
fn door_asks(v: &Value) -> Vec<Value> {
    v["outbox"].as_array().cloned().unwrap_or_default().into_iter().filter(|a| a["to"] != "scout" && a["to"] != "journal").collect()
}
fn fills(v: &Value) -> Value {
    v["save"]["missions"]["1"]["fills"].clone()
}
/// The mission's net holding of one coin (its pair's word, as `binance:SOL-binance:USDT`), from the save's fills; "" sums every
/// coin, for a strategy that trades one pair.
fn net(v: &Value, coin: &str) -> i64 {
    fills(v).as_object().unwrap().values().filter(|f| coin.is_empty() || f["coin"].as_str().unwrap_or("") == coin).map(|f| {
        let q: i64 = f["filled"].as_str().unwrap().parse().unwrap();
        if f["side"] == "buy" { q } else { -q }
    }).sum()
}
fn ensure_unique_ids(v: &mut Value, seen: &mut std::collections::HashSet<String>, n: &mut usize) {
    if let Some(obj) = v.as_object_mut() {
        if let Some(id) = obj.get("id").and_then(|x| x.as_str()).map(str::to_string) {
            if !seen.insert(id.clone()) {
                *n += 1;
                let fresh = format!("{id}_{n}");
                seen.insert(fresh.clone());
                obj.insert("id".to_string(), json!(fresh));
            }
        }
        for key in ["children", "then", "else"] {
            if let Some(child) = obj.get_mut(key) {
                if let Some(arr) = child.as_array_mut() {
                    for item in arr { ensure_unique_ids(item, seen, n); }
                } else {
                    ensure_unique_ids(child, seen, n);
                }
            }
        }
    }
}
fn start(file: &Value) {
    let mut file = file.clone();
    let mut seen = std::collections::HashSet::new();
    let mut n = 0;
    ensure_unique_ids(&mut file["tree"], &mut seen, &mut n);
    let l = load(&file.to_string(), "", "");
    assert!(!l.contains("refused"), "load: {l}");
    send(json!({ "kind": "connection", "id": "m1", "connection": "mission", "body": { "mission": 1 } }));
    nx();
}

/// Finding 1 (order.10; 6.6a "holdings worked out from its own door events"): every door answer is matched by its ask id against
/// the mission's own record of its asks, whether or not a block still waits on it.
#[test]
fn every_door_answer_updates_the_holding_by_its_ask_id() {
    // proves: composer/blocks/order.10
    start(&strategy(json!("up"), json!("up")));
    send(bar("b1", 60_000, 1.0));
    let buy = nx()["outbox"][0]["id"].as_str().unwrap().to_string();
    send(door("d1", &buy, "sent", Some("5")));
    let s = nx();
    assert_eq!(net(&s, ""), 5, "{}", fills(&s));
    let stop = door_asks(&s)[0]["id"].as_str().unwrap().to_string();
    // The buy's block has passed on its first answer; the rest of the fill still counts.
    send(door("d1b", &buy, "done", Some("10")));
    let s2 = nx();
    assert_eq!(net(&s2, ""), 10, "sent 5 then done 10 holds 10: {}", fills(&s2));
    send(door("d2", &stop, "resting", None));
    nx();
    // The stop triggers at the venue and sells everything: the holding goes to 0.
    send(door("d3", &stop, "done", Some("10")));
    let s3 = nx();
    assert_eq!(net(&s3, ""), 0, "the stop's fill takes the holding to 0: {}", fills(&s3));
    assert!(s3["trace"]["notes"].to_string().contains("its fill is recorded"), "{}", s3["trace"]["notes"]);
}

/// Finding 2 (runtime.11 "every open ask has a deadline"; overview.19): a close the door never answers is tried again after its
/// deadline, up to 3 tries, then reported close_failed, and stays open.
#[test]
fn a_close_the_door_never_answers_is_retried_then_reported() {
    // proves: composer/overview.19
    start(&strategy(json!("up"), json!("up")));
    send(bar("b1", 60_000, 1.0));
    let buy = nx()["outbox"][0]["id"].as_str().unwrap().to_string();
    send(door("d1", &buy, "done", Some("1")));
    let stop = nx()["outbox"][0]["id"].as_str().unwrap().to_string();
    send(door("d2", &stop, "resting", None));
    nx();
    send(bar("b2", 120_000, -1.0));
    let sw = nx();
    let closes: Vec<Value> = door_asks(&sw).into_iter().filter(|a| a["body"]["close"].is_string()).collect();
    assert_eq!(closes.len(), 1, "the switch asks for one close: {sw}");
    let mut ids = vec![closes[0]["id"].as_str().unwrap().to_string()];
    let mut failed = vec![];
    let mut t = 120_000;
    for _ in 0..10 {
        t += 31_000;
        send(tick(t));
        let a = nx();
        for c in door_asks(&a).into_iter().filter(|a| a["body"]["close"].is_string()) {
            ids.push(c["id"].as_str().unwrap().to_string());
        }
        failed.extend(a["close_failed"].as_array().cloned().unwrap_or_default());
    }
    ids.dedup();
    assert_eq!(ids.len(), 3, "3 tries, each a new id: {ids:?}");
    assert_eq!(failed.len(), 1, "reported once: {failed:?}");
    assert_eq!(failed[0]["tries"], 3);
}

/// Finding 2: a first try that times out, then a second that fills: holdings end at 0, with one sell fill recorded (overview.19).
#[test]
fn a_close_retried_after_a_timeout_sells_once() {
    // proves: composer/overview.19
    start(&strategy(json!("up"), json!("up")));
    send(bar("b1", 60_000, 1.0));
    let buy = nx()["outbox"][0]["id"].as_str().unwrap().to_string();
    send(door("d1", &buy, "done", Some("1")));
    let stop = nx()["outbox"][0]["id"].as_str().unwrap().to_string();
    send(door("d2", &stop, "resting", None));
    nx();
    send(bar("b2", 120_000, -1.0));
    let first = door_asks(&nx()).into_iter().find(|a| a["body"]["close"].is_string()).unwrap();
    send(tick(151_000));
    let retry = door_asks(&nx()).into_iter().find(|a| a["body"]["close"].is_string()).expect("a second try after the deadline");
    assert_ne!(first["id"], retry["id"]);
    send(door("d3", retry["id"].as_str().unwrap(), "done", Some("1")));
    let s = nx();
    assert_eq!(net(&s, ""), 0, "{}", fills(&s));
    let sells = fills(&s).as_object().unwrap().values().filter(|f| f["side"] == "sell").count();
    assert_eq!(sells, 1, "exactly one sell fill: {}", fills(&s));
}

/// Finding 3 (overview.9; errors.3): a timed-out open is never sent again; it stays unknown, and its late fill counts.
#[test]
fn a_timed_out_entry_is_never_sent_again() {
    // proves: composer/overview.9
    start(&strategy(json!({ "retry": 2 }), json!("up")));
    send(bar("b1", 60_000, 1.0));
    let first = nx();
    let buy = door_asks(&first)[0]["id"].as_str().unwrap().to_string();
    for t in [66_000, 67_000, 80_000] {
        send(tick(t));
        let a = nx();
        assert!(door_asks(&a).is_empty(), "no second buy after the deadline at {t}: {a}");
    }
    send(door("d1", &buy, "done", Some("1")));
    let late = nx();
    assert_eq!(net(&late, ""), 1, "the late fill is recorded: {}", fills(&late));
}

/// Finding 4 (overview.12): a stop for an entry is on the other side. A buy stop_loss after a buy is no stop.
#[test]
fn a_buy_side_stop_is_not_the_entrys_stop() {
    // proves: composer/overview.12
    let s = json!({ "agentix": 1, "name": "p", "directions": "d", "explore": { "every": "1h" },
        "connections": { "venue": { "trade": "binance", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] } },
        "tree": { "id": "t_84", "type": "line", "title": "t", "children": [
            { "id": "t_85", "type": "order", "title": "buy", "via": "venue", "bound": "once", "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" } }, "ask": { "deadline": "5s", "catch": "up" } },
            { "id": "t_86", "type": "order", "title": "buystop", "via": "venue", "bound": "once", "fields": { "side": "buy", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "1.0" } }, "ask": { "deadline": "5s", "catch": "up" } }
        ] } });
    let v: Value = serde_json::from_str(&check(&s.to_string(), "{}")).unwrap();
    assert_eq!(v["passed"], false, "{v}");
    assert!(v["refusals"].as_array().unwrap().iter().any(|r| r["block"] == "1.1" && r["reason"].as_str().unwrap().contains("no stop for")), "{v}");
}

/// Finding 6: an entry whose on_pass switches off its own stop is refused at check, naming the entry and the stop.
#[test]
fn an_entry_cant_switch_off_its_own_stop() {
    // proves: composer/overview.12
    let s = json!({ "agentix": 1, "name": "p", "directions": "d", "explore": { "every": "1h" },
        "connections": { "venue": { "trade": "binance", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] } },
        "tree": { "id": "t_87", "type": "line", "title": "t", "children": [
            { "id": "t_88", "type": "order", "title": "buy", "via": "venue", "bound": "once", "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" } }, "ask": { "deadline": "5s", "catch": "up" },
              "on_pass": [["order[title=stop]", "active", false]] },
            { "id": "t_89", "type": "order", "title": "stop", "via": "venue", "bound": "once", "fields": { "side": "sell", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "1.0" } }, "ask": { "deadline": "5s", "catch": "up" } }
        ] } });
    let v: Value = serde_json::from_str(&check(&s.to_string(), "{}")).unwrap();
    assert_eq!(v["passed"], false, "{v}");
    assert!(v["refusals"].as_array().unwrap().iter().any(|r| r["block"] == "1.1" && r["reason"].as_str().unwrap().contains("1.2")), "{v}");
}

fn two_coins(wake: Value, tree: Value) -> Value {
    json!({ "agentix": 1, "name": "p", "directions": "d", "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": "market.binance.{assets}.bar.1h", "assets": [["binance:SOL","binance:USDT"],["binance:ETH","binance:USDT"]], "last": 1, "wake": wake },
            "venue": { "trade": "binance", "mode": "spot" }
        },
        "tree": tree })
}

/// Finding 5 (runtime.15; connections "The wake rules", rule 9): `all` waits for every coin's item of one time, or its deadline,
/// and a coin that missed it sits the round out, journaled as connection.missed.
#[test]
fn the_all_wake_round_waits_for_every_coin_or_its_deadline() {
    // proves: composer/connections.9
    let tree = json!({ "id": "t_90", "type": "line", "title": "top", "each": "bars", "children": [ { "id": "t_91", "type": "logic", "title": "x", "pass": "bars.body[0].close > 0.0", "bound": { "max": 100 } } ] });
    let s = two_coins(json!({ "all": "5s" }), tree);
    let v: Value = serde_json::from_str(&check(&s.to_string(), "{}")).unwrap();
    assert_eq!(v["passed"], true, "{v}");
    start(&s);
    send(coin_bar("s1", "SOL", 60_000, 1.0));
    assert_eq!(nx()["answer"], "idle", "SOL alone doesn't wake the round");
    send(coin_bar("e1", "ETH", 60_000, 1.0));
    let both = nx();
    assert_eq!(both["answer"], "commit", "{both}");
    for coin in ["binance:SOL-binance:USDT", "binance:ETH-binance:USDT"] {
        assert_eq!(both["save"]["missions"]["1"]["mission"]["coins"][coin]["blocks"]["t_91"]["runs"], 1, "{coin} ran in the round: {both}");
    }
    // The next round: only SOL comes; 5 seconds later it wakes, and ETH sits it out.
    send(coin_bar("s2", "SOL", 120_000, 1.0));
    assert_eq!(nx()["answer"], "idle");
    send(tick(124_000));
    assert_eq!(nx()["answer"], "idle", "before the deadline");
    send(tick(125_000));
    let late = nx();
    assert_eq!(late["answer"], "commit", "{late}");
    let missed: Vec<Value> = late["outbox"].as_array().unwrap().iter().filter(|a| a["body"]["type"] == "connection.missed").cloned().collect();
    assert_eq!(missed.len(), 1, "{late}");
    assert_eq!(missed[0]["body"]["content"]["coins"], json!([["binance:ETH", "binance:USDT"]]));
    let lines = late["trace"]["lines"].to_string();
    assert!(lines.contains("SOL") && !lines.contains("ETH"), "only SOL's copy runs: {lines}");
}

/// Finding 7a: holdings are per coin. ETH's `all` ends when ETH is out, while SOL still holds.
#[test]
fn an_all_in_one_coins_copy_ends_when_that_coin_is_out() {
    // proves: composer/groups/all.2
    let order = |title: &str, side: &str, ty: &str| {
        let mut f = json!({ "side": side, "type": ty, "qty": { "cel": "1.0" } });
        if ty == "stop_loss" { f["trigger_price"] = json!({ "cel": "1.0" }); }
        json!({ "id": "t_92", "type": "order", "title": title, "via": "venue", "bound": "once", "fields": f, "ask": { "deadline": "5s", "catch": "up" } })
    };
    let tree = json!({ "id": "t_93", "type": "line", "title": "top", "children": [ { "id": "t_94", "type": "line", "title": "per", "each": "bars", "children": [
        { "id": "t_95", "type": "logic", "title": "gate", "pass": "bars.body[0].close > 0.0" },
        order("buy", "buy", "market"), order("stop", "sell", "stop_loss"),
        { "id": "t_96", "type": "all", "title": "exits", "children": [ { "id": "t_97", "type": "logic", "title": "never", "pass": "bars.body[0].close > 1000.0" } ] },
        { "id": "t_98", "type": "logic", "title": "after", "pass": "true" }
    ] } ] });
    start(&two_coins(json!("each"), tree));
    send(coin_bar("s1", "SOL", 60_000, 1.0));
    send(coin_bar("e1", "ETH", 60_000, 1.0));
    let a = nx();
    let buys = door_asks(&a);
    assert_eq!(buys.len(), 2, "{a}");
    let (mut sol_stop, mut eth_stop) = (String::new(), String::new());
    for (i, b) in buys.iter().enumerate() {
        send(door(&format!("d{i}"), b["id"].as_str().unwrap(), "done", Some("1")));
        let s = nx();
        for st in door_asks(&s) {
            if st["block"].as_str().unwrap().contains("ETH") { eth_stop = st["id"].as_str().unwrap().into() } else { sol_stop = st["id"].as_str().unwrap().into() }
        }
    }
    send(door("r1", &sol_stop, "resting", None));
    nx();
    send(door("r2", &eth_stop, "resting", None));
    nx();
    // ETH's stop fills at the venue: ETH is out, SOL still holds.
    send(door("f2", &eth_stop, "done", Some("1")));
    let out = nx();
    let lines = out["trace"]["lines"].as_array().unwrap();
    assert!(lines.iter().any(|l| l["block"] == "1.1.5" && l["coin"] == "binance:ETH-binance:USDT"), "ETH's copy goes on past its all: {lines:?}");
    assert!(!lines.iter().any(|l| l["coin"].as_str().is_some_and(|c| c.contains("SOL"))), "SOL's all still holds: {lines:?}");
}

/// Finding 7b: a gone stop on a coin that is out is not placed again while another coin holds (overview.13).
#[test]
fn a_gone_stop_on_a_coin_that_is_out_is_not_placed_again() {
    // proves: composer/overview.13
    use agentix_composer::block::{Mission, Step};
    use agentix_composer::{connection::word_of, formula::Programs, group, tree};
    let doc = two_coins(json!("each"), json!({ "id": "t_99", "type": "line", "title": "per", "each": "bars", "children": [
        { "id": "t_100", "type": "order", "title": "stop", "via": "venue", "bound": "once", "fields": { "side": "sell", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "1.0" } }, "ask": { "deadline": "5s", "catch": "up" } }
    ] }));
    let t = tree::read(&doc).unwrap();
    let (sol, eth) = (json!(["binance:SOL", "binance:USDT"]), json!(["binance:ETH", "binance:USDT"]));
    let (ws, we) = (word_of(&sol), word_of(&eth));
    let placed = |ask: &str| json!({ "blocks": { "t_100": { "state": "passed", "active": true, "runs": 1, "passed_at": 1, "store": {}, "out": null, "tries": 0, "since": 1, "placed": ask } }, "groups": { "t_99": { "started": true, "done": false, "failed": false, "at": "t_100", "branch": null, "closing": null, "any": false } } });
    let mut m: Mission = serde_json::from_value(json!({ "id": 1, "blocks": {}, "groups": {}, "coins": { ws.clone(): placed("ask_sol"), we.clone(): placed("ask_eth") } })).unwrap();
    let names = json!({ "bars": { "latest": { "body": { "close": 1.0 } } } });
    let step: Step = serde_json::from_value(json!({
        "event": "e", "now": 2, "holds": true, "holds_by": { ws.clone(): true, we.clone(): false },
        "coins": { "bars": [ { "word": ws, "names": names, "assets": sol }, { "word": we, "names": names, "assets": eth } ] },
        "gone": [ { "ask": "ask_eth", "by_us": false } ]
    })).unwrap();
    let r = group::pass(&doc, &t, &Programs::default(), &mut m, &step);
    assert!(r.outbox.iter().all(|a| !a.block.contains("ETH")), "ETH is out: its stop isn't placed again: {:?} {:?}", r.outbox, r.trace);
    assert!(r.trace.iter().any(|l| l.contains("doesn't hold")), "{:?}", r.trace);
}

/// Fix 9 (decision 50): every `no_stop` report in a commit's outbox, to the scout and to the journal.
fn no_stop(v: &Value) -> Vec<Value> {
    v["outbox"].as_array().cloned().unwrap_or_default().into_iter().filter(|a| a["body"]["content"]["error"]["kind"] == "no_stop").collect()
}

/// Buys 1 and leaves its stop's ask out: the stop's ask id.
fn bought(stop_catch: Value) -> String {
    start(&strategy(json!("up"), stop_catch));
    send(bar("b1", 60_000, 1.0));
    let buy = nx()["outbox"][0]["id"].as_str().unwrap().to_string();
    send(door("d1", &buy, "done", Some("1")));
    let s = nx();
    assert!(no_stop(&s).is_empty(), "the stop is out, not missing: {s}");
    door_asks(&s)[0]["id"].as_str().unwrap().to_string()
}

#[test]
fn a_refused_stop_on_a_held_trade_is_reported_once_whatever_its_catch() {
    // proves: composer/overview.12
    let stop = bought(json!("end_group"));
    send(door("d2", &stop, "refused", None));
    let r = nx();
    let reports = no_stop(&r);
    assert_eq!(reports.iter().filter(|a| a["to"] == "scout").count(), 1, "{r}");
    assert_eq!(reports.iter().filter(|a| a["to"] == "journal").count(), 1, "{r}");
    assert!(reports[0]["body"]["content"]["error"]["message"].as_str().unwrap().contains("binance:SOL"), "names the coin: {r}");
    send(bar("b3", 180_000, 2.0));
    assert!(no_stop(&nx()).is_empty(), "not again every cycle");
}

#[test]
fn a_late_fill_after_a_timed_out_entry_is_reported() {
    // proves: composer/overview.12
    start(&strategy(json!({ "retry": 2 }), json!("up")));
    send(bar("b1", 60_000, 1.0));
    let buy = door_asks(&nx())[0]["id"].as_str().unwrap().to_string();
    send(tick(66_000));
    nx();
    send(door("d1", &buy, "done", Some("1")));
    let late = nx();
    assert_eq!(no_stop(&late).iter().filter(|a| a["to"] == "scout").count(), 1, "{late}");
}

#[test]
fn a_stop_whose_retries_are_spent_is_reported() {
    // proves: composer/overview.12
    let stop = bought(json!({ "retry": 1 }));
    send(door("d2", &stop, "refused", None));
    let again = nx();
    assert!(no_stop(&again).is_empty(), "its retry is out: {again}");
    let second = door_asks(&again)[0]["id"].as_str().unwrap().to_string();
    send(door("d3", &second, "refused", None));
    let spent = nx();
    assert_eq!(no_stop(&spent).iter().filter(|a| a["to"] == "scout").count(), 1, "{spent}");
}

#[test]
fn no_report_while_a_stop_rests() {
    // proves: composer/overview.12
    let stop = bought(json!("up"));
    send(door("d2", &stop, "resting", None));
    assert!(no_stop(&nx()).is_empty());
    send(bar("b3", 180_000, 2.0));
    assert!(no_stop(&nx()).is_empty());
}

#[test]
fn a_stop_that_rested_and_is_lost_again_is_reported_again() {
    // proves: composer/overview.12
    use agentix_composer::instance::{AskStatus, Fill, Instance, OpenAsk};
    let mut inst = Instance { mission: Default::default(), fills: Default::default(), asks: Default::default(), no_stop: Default::default(), answers: Default::default(), stale_rooms: Default::default() };
    inst.fills.insert("buy".into(), Fill { side: "buy".into(), filled: "1".into(), coin: String::new(), block: String::new(), block_id: None, trade: None });
    let stop = |status| OpenAsk { side: "sell".into(), coin: String::new(), status, stop: true, bracket: false, block: "1.2".into(), block_id: None };
    inst.no_stop.causes.insert(String::new(), ("1.2".into(), "the door refused its stop".into()));
    assert_eq!(inst.no_stop_reports().len(), 1, "first loss");
    assert!(inst.no_stop_reports().is_empty(), "once");
    inst.asks.insert("s2".into(), stop(AskStatus::Resting));
    assert!(inst.no_stop_reports().is_empty(), "a stop rests");
    inst.asks.remove("s2");
    inst.no_stop.causes.insert(String::new(), ("1.2".into(), "the door refused its stop".into()));
    assert_eq!(inst.no_stop_reports().len(), 1, "lost again after it rested: reported again");
}

fn gated(entry: Value) -> Value {
    json!({ "agentix": 1, "name": "p", "directions": "d", "explore": { "every": "1h" },
        "connections": {
            "bars": { "room": "market.x.bar", "last": 1, "wake": "each" },
            "venue": { "trade": "binance", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] }
        },
        "tree": { "id": "t_101", "type": "line", "title": "top", "children": [
            entry,
            { "id": "t_102", "type": "logic", "title": "gate", "pass": "bars.body[0].close > 100.0" },
            { "id": "t_103", "type": "order", "title": "stop", "via": "venue", "bound": "once",
              "fields": { "side": "sell", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "1.0" } },
              "ask": { "deadline": "5s", "catch": "up" } }
        ] } })
}
fn entry(attached: bool) -> Value {
    let mut f = json!({ "side": "buy", "type": "market", "qty": { "cel": "bars.body[0].close > 0.0 ? 1.0 : 0.0" } });
    if attached { f["stop_loss"] = json!({ "trigger_price": { "cel": "1.0" } }); }
    json!({ "id": "t_104", "type": "order", "title": "buy", "via": "venue", "bound": "once", "fields": f, "ask": { "deadline": "5s", "catch": "up" } })
}

#[test]
fn a_stop_behind_a_shut_gate_is_reported_once_and_not_after_it_is_sent() {
    // proves: composer/overview.12
    start(&gated(entry(false)));
    send(bar("b1", 60_000, 1.0));
    let buy = door_asks(&nx())[0]["id"].as_str().unwrap().to_string();
    send(door("d1", &buy, "done", Some("1")));
    let filled = nx();
    let reports: Vec<Value> = no_stop(&filled).into_iter().filter(|a| a["to"] == "scout").collect();
    assert_eq!(reports.len(), 1, "{filled}");
    assert!(reports[0]["body"]["content"]["error"]["message"].as_str().unwrap().contains("stop not reached"), "{filled}");
    send(bar("b2", 120_000, 2.0));
    assert!(no_stop(&nx()).is_empty(), "once, while the gate stays shut");
    // The gate opens: the stop goes out, and nothing is reported again.
    send(bar("b3", 180_000, 200.0));
    let open = nx();
    assert!(no_stop(&open).is_empty(), "{open}");
    assert!(door_asks(&open).iter().any(|a| a["body"]["order"]["type"] == "stop_loss"), "the stop goes out: {open}");
    let stop = door_asks(&open).into_iter().find(|a| a["body"]["order"]["type"] == "stop_loss").unwrap()["id"].as_str().unwrap().to_string();
    send(door("d2", &stop, "resting", None));
    assert!(no_stop(&nx()).is_empty());
}

#[test]
fn a_bracket_entry_is_never_reported() {
    // proves: composer/overview.12
    start(&gated(entry(true)));
    send(bar("b1", 60_000, 1.0));
    let buy = door_asks(&nx())[0]["id"].as_str().unwrap().to_string();
    send(door("d1", &buy, "done", Some("1")));
    assert!(no_stop(&nx()).is_empty(), "its stop rests with it");
    send(bar("b2", 120_000, 2.0));
    assert!(no_stop(&nx()).is_empty());
}

#[test]
fn a_stop_the_door_never_answered_is_reported_as_unknown_until_it_rests() {
    // proves: composer/overview.12
    let stop = bought(json!("up"));
    send(tick(66_000));
    let timed = nx();
    let reports: Vec<Value> = no_stop(&timed).into_iter().filter(|a| a["to"] == "scout").collect();
    assert_eq!(reports.len(), 1, "{timed}");
    assert!(reports[0]["body"]["content"]["error"]["message"].as_str().unwrap().contains("stop unknown (no answer from the door)"), "{timed}");
    send(tick(67_000));
    assert!(no_stop(&nx()).is_empty(), "once");
    send(door("d2", &stop, "resting", None));
    let rested = nx();
    assert!(no_stop(&rested).is_empty());
    assert_eq!(rested["save"]["missions"]["1"]["no_stop"]["reported"], json!([]), "the rest clears it: {rested}");
}

// ── The master's review 2 of the 6.6 bundle (probe-6.6-review2.rs) ──

fn ord(title: &str, via: &str, side: &str, ty: &str, catch: Value) -> Value {
    let mut f = json!({ "side": side, "type": ty, "qty": { "cel": "1.0" } });
    if ty == "stop_loss" { f["trigger_price"] = json!({ "cel": "1.0" }); }
    json!({ "id": "t_105", "type": "order", "title": title, "via": via, "bound": "once", "fields": f, "ask": { "deadline": "5s", "catch": catch } })
}
fn scout_reports(v: &Value) -> Vec<String> {
    no_stop(v).into_iter().filter(|a| a["to"] == "scout").map(|a| a["body"]["content"]["error"]["message"].as_str().unwrap().to_string()).collect()
}

/// Review 2, finding 1: an entry that is itself a stop order (a buy stop) is an entry, not a bracket. Its fill, with its sell stop
/// behind a shut gate, is reported "stop not reached" (overview.12; decision 50).
#[test]
fn a_buy_stop_entry_is_an_entry_not_a_bracket() {
    // proves: composer/overview.12
    let s = json!({ "agentix": 1, "name": "p", "directions": "d", "explore": { "every": "1h" },
        "connections": { "bars": { "room": "market.x.bar", "last": 1, "wake": "each" },
            "venue": { "trade": "binance", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] } },
        "tree": { "id": "t_106", "type": "line", "title": "top", "children": [
            { "id": "t_107", "type": "logic", "title": "go", "pass": "bars.body[0].close > 0.0" },
            ord("buy", "venue", "buy", "stop_loss", json!("up")),
            { "id": "t_108", "type": "logic", "title": "gate", "pass": "bars.body[0].close > 100.0" },
            ord("stop", "venue", "sell", "stop_loss", json!("up"))
        ] } });
    start(&s);
    send(bar("b1", 60_000, 1.0));
    let buy = door_asks(&nx())[0]["id"].as_str().unwrap().to_string();
    send(door("d0", &buy, "resting", None));
    assert!(scout_reports(&nx()).is_empty(), "nothing held yet");
    send(door("d1", &buy, "done", Some("1")));
    let f = nx();
    let reports = scout_reports(&f);
    assert_eq!(reports.len(), 1, "{f}");
    assert!(reports[0].contains("stop not reached"), "{reports:?}");
}

/// Review 2, finding 2: two pairs outside every copy are two coins. ETH's stop rests and SOL's is refused: SOL is reported,
/// naming its own pair, and the holdings don't net across pairs.
#[test]
fn two_pairs_outside_a_copy_are_two_coins() {
    // proves: composer/overview.12
    let s = json!({ "agentix": 1, "name": "p", "directions": "d", "explore": { "every": "1h" },
        "connections": { "bars": { "room": "market.x.bar", "last": 1, "wake": "each" },
            "v1": { "trade": "binance", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] },
            "v2": { "trade": "binance", "mode": "spot", "assets": ["binance:ETH", "binance:USDT"] } },
        "tree": { "id": "t_109", "type": "line", "title": "top", "children": [
            { "id": "t_110", "type": "logic", "title": "gate", "pass": "bars.body[0].close > 0.0" },
            ord("buyeth", "v2", "buy", "market", json!("up")),
            ord("stopeth", "v2", "sell", "stop_loss", json!("up")),
            ord("buysol", "v1", "buy", "market", json!("up")),
            ord("stopsol", "v1", "sell", "stop_loss", json!("end_group")),
            { "id": "t_111", "type": "logic", "title": "hold", "pass": "bars.body[0].close > 1000.0" }
        ] } });
    start(&s);
    send(bar("b1", 60_000, 1.0));
    let mut last = nx();
    let mut reports = vec![];
    for (n, (status, filled)) in [("done", Some("1")), ("resting", None), ("done", Some("1")), ("refused", None)].into_iter().enumerate() {
        let id = door_asks(&last)[0]["id"].as_str().unwrap().to_string();
        send(door(&format!("d{n}"), &id, status, filled));
        last = nx();
        reports.extend(scout_reports(&last));
    }
    assert_eq!(reports.len(), 1, "{reports:?}");
    assert!(reports[0].contains("binance:SOL/binance:USDT") && !reports[0].contains("ETH"), "{reports:?}");
    assert_eq!(net(&last, "binance:SOL-binance:USDT"), 1, "{}", fills(&last));
    assert_eq!(net(&last, "binance:ETH-binance:USDT"), 1, "{}", fills(&last));
}

/// Review 2, finding 3: while an open on a coin is unknown, no new entry on that coin is sent, whatever the catch: here `back`
/// (overview.9).
#[test]
fn an_unknown_open_holds_every_entry_on_its_coin() {
    // proves: composer/overview.9
    let s = json!({ "agentix": 1, "name": "p", "directions": "d", "explore": { "every": "1h" },
        "connections": { "bars": { "room": "market.x.bar", "last": 1, "wake": "each" },
            "venue": { "trade": "binance", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] } },
        "tree": { "id": "t_112", "type": "line", "title": "top", "children": [
            { "id": "t_113", "type": "logic", "title": "gate", "pass": "bars.body[0].close > 0.0", "bound": { "max": 5 } },
            { "id": "t_114", "type": "order", "title": "buy", "via": "venue", "bound": { "max": 5 }, "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" } }, "ask": { "deadline": "5s", "catch": { "back": "gate" } } },
            ord("stop", "venue", "sell", "stop_loss", json!("up"))
        ] } });
    start(&s);
    send(bar("b1", 60_000, 1.0));
    let mut buys: Vec<String> = door_asks(&nx()).iter().map(|a| a["id"].as_str().unwrap().to_string()).collect();
    send(tick(66_000));
    buys.extend(door_asks(&nx()).iter().filter(|a| a["body"]["order"]["side"] == "buy").map(|a| a["id"].as_str().unwrap().to_string()));
    send(bar("b2", 120_000, 1.0));
    let held = nx();
    buys.extend(door_asks(&held).iter().filter(|a| a["body"]["order"]["side"] == "buy").map(|a| a["id"].as_str().unwrap().to_string()));
    assert_eq!(buys.len(), 1, "one buy, never two: {buys:?}");
    assert!(held["trace"]["notes"].to_string().contains("an open on binance:SOL/binance:USDT is unknown"), "{}", held["trace"]["notes"]);
    send(door("f0", &buys[0], "done", Some("1")));
    assert_eq!(net(&nx(), ""), 1);
}

/// Review 2, finding 4: an item for a round that already closed opens no second round: its coin sat that round out, and
/// connection.missed named it. The next newer item opens a round with both coins.
#[test]
fn a_late_item_opens_no_second_round() {
    // proves: composer/connections.9
    let tree = json!({ "id": "t_115", "type": "line", "title": "top", "each": "bars", "children": [ { "id": "t_116", "type": "logic", "title": "x", "pass": "bars.body[0].close > 0.0", "bound": { "max": 100 } } ] });
    start(&two_coins(json!({ "all": "5s" }), tree));
    let (mut rounds, mut missed) = (0, vec![]);
    let mut step = |event: Value| -> Value {
        send(event);
        let v = nx();
        if v["answer"] == "commit" { rounds += 1; }
        missed.extend(v["outbox"].as_array().cloned().unwrap_or_default().into_iter().filter(|a| a["body"]["type"] == "connection.missed").map(|a| a["body"]["content"]["coins"].clone()));
        json!({ "v": v, "rounds": rounds, "missed": missed.clone() })
    };
    step(coin_bar("s2", "SOL", 120_000, 1.0));
    step(tick(125_000));
    step(coin_bar("e2", "ETH", 120_000, 1.0));
    step(tick(126_000));
    let s = step(tick(131_000));
    assert_eq!(s["rounds"], 1, "one round for 120000: {s}");
    assert_eq!(s["missed"], json!([[["binance:ETH", "binance:USDT"]]]));
    step(coin_bar("s3", "SOL", 180_000, 1.0));
    let s = step(coin_bar("e3", "ETH", 180_000, 1.0));
    let both = &s["v"];
    assert_eq!(s["rounds"], 2, "the newer item opens a round: {both}");
    assert_eq!(s["missed"].as_array().unwrap().len(), 1, "both coins are in it");
    // ETH, which sat the first round out, runs in this one. SOL's copy passed in the first round, so it waits for ETH's copy (line
    // rule 2): the `each` passes now, and the copies start again.
    assert_eq!(both["save"]["missions"]["1"]["mission"]["coins"]["binance:ETH-binance:USDT"]["blocks"]["t_116"]["passed_at"], 180_000, "ETH ran in the round: {both}");
}

/// Review 2, the note on settle_gone: a gone stop placed again gives up its old ask, so the old one can't clear the coin. Its
/// replacement refused, the coin is reported (overview.13; decision 50).
#[test]
fn a_gone_stop_placed_again_gives_up_its_old_ask() {
    // proves: composer/overview.13
    use agentix_composer::block::{Mission, Step};
    use agentix_composer::instance::{AskStatus, Fill, Instance, OpenAsk};
    use agentix_composer::{formula::Programs, group, tree};
    let doc = json!({ "agentix": 1, "name": "p", "directions": "d", "explore": { "every": "1h" },
        "connections": { "venue": { "trade": "binance", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] } },
        "tree": { "id": "t_117", "type": "line", "title": "t", "children": [ ord("stop", "venue", "sell", "stop_loss", json!("up")) ] } });
    let t = tree::read(&doc).unwrap();
    let bid = doc["tree"]["children"][0]["id"].as_str().unwrap();
    let mut m: Mission = serde_json::from_value(json!({ "id": 1, "blocks": { bid: { "state": "passed", "active": true, "runs": 1, "passed_at": 1, "store": {}, "out": null, "tries": 0, "since": 1, "placed": "old" } }, "groups": { "t_117": { "started": true, "done": false, "failed": false, "at": bid, "branch": null, "closing": null, "any": false } } })).unwrap();
    let step: Step = serde_json::from_value(json!({ "event": "e", "now": 2, "holds": true, "gone": [ { "ask": "old", "by_us": false } ] })).unwrap();
    let passed = group::pass(&doc, &t, &Programs::default(), &mut m, &step);
    assert_eq!(passed.replaced, vec!["old".to_string()], "{:?}", passed.trace);
    let coin = "binance:SOL-binance:USDT".to_string();
    let mut inst = Instance { mission: m, fills: Default::default(), asks: Default::default(), no_stop: Default::default(), answers: Default::default(), stale_rooms: Default::default() };
    inst.fills.insert("buy".into(), Fill { side: "buy".into(), filled: "1".into(), coin: coin.clone(), block: "1.0".into(), block_id: None, trade: None });
    inst.asks.insert("old".into(), OpenAsk { side: "sell".into(), coin: coin.clone(), status: AskStatus::Resting, stop: true, bracket: false, block: "1.1".into(), block_id: None });
    for id in &passed.replaced { inst.forget(id); }
    // The replacement is refused: its ask is gone, with the refusal as the cause.
    inst.no_stop.causes.insert(coin.clone(), ("1.1".into(), "the door refused its stop".into()));
    assert_eq!(inst.no_stop_reports().len(), 1, "the old ask no longer clears the coin");
}

/// An `if` whose branch holds two pairs, outside every copy: the branch that holds SOL and ETH, then the else.
fn two_pair_if() -> Value {
    json!({ "agentix": 1, "name": "p", "directions": "d", "explore": { "every": "1h" },
        "connections": { "bars": { "room": "market.x.bar", "last": 1, "wake": "each" },
            "v1": { "trade": "binance", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] },
            "v2": { "trade": "binance", "mode": "spot", "assets": ["binance:ETH", "binance:USDT"] } },
        "tree": { "id": "t_118", "type": "line", "title": "top", "children": [ { "id": "t_119", "type": "if", "title": "pick", "children": [
            { "id": "t_131", "guard": "bars.body[0].close > 0.0", "children": [
                ord("buyeth", "v2", "buy", "market", json!("up")),
                ord("stopeth", "v2", "sell", "stop_loss", json!("up")),
                ord("buysol", "v1", "buy", "market", json!("up")),
                ord("stopsol", "v1", "sell", "stop_loss", json!("up")),
                { "id": "t_120", "type": "logic", "title": "hold", "pass": "bars.body[0].close > 1000.0" }
            ] },
            { "id": "t_134", "children": [ { "id": "t_121", "type": "logic", "title": "flat", "pass": "true" } ] }
        ] } ] } })
}
const SOL: &str = "binance:SOL-binance:USDT";
const ETH: &str = "binance:ETH-binance:USDT";

/// Holds SOL and ETH with both stops resting, then switches the `if`: the closes it sends, by the coin each carries.
fn switched() -> Vec<Value> {
    start(&two_pair_if());
    send(bar("b1", 60_000, 1.0));
    let mut last = nx();
    for (n, (status, filled)) in [("done", Some("1")), ("resting", None), ("done", Some("1")), ("resting", None)].into_iter().enumerate() {
        let id = door_asks(&last)[0]["id"].as_str().unwrap().to_string();
        send(door(&format!("o{n}"), &id, status, filled));
        last = nx();
    }
    send(bar("b2", 120_000, -1.0));
    door_asks(&nx()).into_iter().filter(|a| a["body"]["close"].is_string()).collect()
}

/// if rule 4: a branch that holds two pairs is closed with one close per coin, and each fill takes its own coin to 0.
#[test]
fn a_branch_that_holds_two_pairs_sends_one_close_per_coin() {
    // proves: composer/groups/if.4
    let closes = switched();
    assert_eq!(closes.len(), 2, "{closes:?}");
    let coins: Vec<Value> = closes.iter().map(|c| c["body"]["coin"].clone()).collect();
    assert!(coins.contains(&json!(["binance:SOL", "binance:USDT"])) && coins.contains(&json!(["binance:ETH", "binance:USDT"])), "{coins:?}");
    let mut last = Value::Null;
    for (i, c) in closes.iter().enumerate() {
        send(door(&format!("c{i}"), c["id"].as_str().unwrap(), "done", Some("1")));
        last = nx();
    }
    assert_eq!(net(&last, SOL), 0, "{}", fills(&last));
    assert_eq!(net(&last, ETH), 0, "{}", fills(&last));
    assert!(last["trace"]["notes"].to_string().contains("sells landed"), "the new branch wakes once both land: {}", last["trace"]["notes"]);
}

/// One coin's close fails 3 times: close_failed names that coin, the other coin's close still lands, and the new branch stays
/// idle (if rule 4; overview.19).
#[test]
fn one_coins_failed_close_keeps_the_new_branch_idle() {
    // proves: composer/overview.19
    let closes = switched();
    assert_eq!(closes.len(), 2, "{closes:?}");
    let (sol, eth): (Vec<Value>, Vec<Value>) = closes.into_iter().partition(|c| c["body"]["coin"][0] == "binance:SOL");
    send(door("ce", eth[0]["id"].as_str().unwrap(), "done", Some("1")));
    let landed = nx();
    assert_eq!(net(&landed, ETH), 0);
    let mut id = sol[0]["id"].as_str().unwrap().to_string();
    let mut failed = vec![];
    let mut notes = String::new();
    for n in 0..3 {
        send(door(&format!("cs{n}"), &id, "refused", Some("0")));
        let a = nx();
        failed.extend(a["close_failed"].as_array().cloned().unwrap_or_default());
        notes.push_str(&a["trace"]["notes"].to_string());
        if let Some(next) = door_asks(&a).into_iter().find(|x| x["body"]["close"].is_string()) {
            assert_eq!(next["body"]["coin"], json!(["binance:SOL", "binance:USDT"]), "the retry is SOL's");
            id = next["id"].as_str().unwrap().to_string();
        }
    }
    assert_eq!(failed.len(), 1, "{failed:?}");
    assert!(failed[0]["reason"].as_str().unwrap().contains("binance:SOL/binance:USDT"), "names the coin: {failed:?}");
    assert_eq!(net(&landed, SOL), 1);
    assert!(!notes.contains("sells landed"), "the new branch stays idle: {notes}");
}

// ── The master's review 3 of the 6.6 bundle (probe-6.6-review3.rs) ──

/// DOGE bought, with its stop, outside the `if`; the `if`'s first branch buys SOL with its stop. Gives the switch's closes.
fn doge_outside_the_if() -> Vec<Value> {
    let s = json!({ "agentix": 1, "name": "p", "directions": "d", "explore": { "every": "1h" },
        "connections": { "bars": { "room": "market.x.bar", "last": 1, "wake": "each" },
            "v1": { "trade": "binance", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] },
            "v3": { "trade": "binance", "mode": "spot", "assets": ["binance:DOGE", "binance:USDT"] } },
        "tree": { "id": "t_122", "type": "line", "title": "top", "children": [
            { "id": "t_123", "type": "logic", "title": "go", "pass": "bars.body[0].close != 0.0" },
            ord("buydoge", "v3", "buy", "market", json!("up")),
            ord("stopdoge", "v3", "sell", "stop_loss", json!("up")),
            { "id": "t_124", "type": "if", "title": "pick", "children": [
                { "id": "t_132", "guard": "bars.body[0].close > 0.0", "children": [
                    ord("buysol", "v1", "buy", "market", json!("up")),
                    ord("stopsol", "v1", "sell", "stop_loss", json!("up")),
                    { "id": "t_125", "type": "logic", "title": "hold", "pass": "bars.body[0].close > 1000.0" } ] },
                { "id": "t_135", "children": [ { "id": "t_126", "type": "logic", "title": "flat", "pass": "bars.body[0].close < 0.0", "bound": { "max": 9 } } ] }
            ] }
        ] } });
    start(&s);
    send(bar("b1", 60_000, 1.0));
    let mut last = nx();
    for (n, (status, filled)) in [("done", Some("1")), ("resting", None), ("done", Some("1")), ("resting", None)].into_iter().enumerate() {
        let id = door_asks(&last)[0]["id"].as_str().unwrap().to_string();
        send(door(&format!("d{n}"), &id, status, filled));
        last = nx();
    }
    send(bar("b2", 120_000, -1.0));
    door_asks(&nx()).into_iter().filter(|a| a["body"]["close"].is_string()).collect()
}
/// The `if`'s else branch ("1.4b") woke: its block "flat" ran.
fn else_woke(v: &Value) -> bool {
    v["save"]["missions"]["1"]["mission"]["groups"]["t_124"]["branch"] == "t_135"
}

/// Review 3 (if rule 4): the new branch waits only on the coins its switch closed. DOGE, held outside the `if` with its stop
/// resting, doesn't keep it idle: it wakes once SOL's close lands.
#[test]
fn a_holding_outside_the_if_doesnt_keep_the_new_branch_idle() {
    // proves: composer/groups/if.4
    let closes = doge_outside_the_if();
    assert_eq!(closes.len(), 1, "only SOL is closed: {closes:?}");
    assert_eq!(closes[0]["body"]["coin"], json!(["binance:SOL", "binance:USDT"]));
    send(door("c0", closes[0]["id"].as_str().unwrap(), "done", Some("1")));
    nx();
    send(bar("b3", 180_000, -1.0));
    let x = nx();
    assert_eq!(net(&x, "binance:DOGE-binance:USDT"), 1, "DOGE still holds");
    assert!(else_woke(&x), "the new branch starts: {}", x["trace"]["notes"]);
}

/// The same switch with SOL's close still in flight: the new branch stays idle until it lands.
#[test]
fn the_new_branch_waits_for_the_closed_coins_close_in_flight() {
    // proves: composer/groups/if.4
    let closes = doge_outside_the_if();
    send(bar("b3", 125_000, -1.0));
    assert!(!else_woke(&nx()), "SOL's close is still out");
    send(door("c0", closes[0]["id"].as_str().unwrap(), "sent", None));
    nx();
    send(bar("b4", 130_000, -1.0));
    assert!(!else_woke(&nx()), "sent, not landed");
    send(door("c1", closes[0]["id"].as_str().unwrap(), "done", Some("1")));
    nx();
    send(bar("b5", 140_000, -1.0));
    let x = nx();
    assert!(else_woke(&x), "landed: the new branch starts: {} {}", x["trace"]["notes"], x["save"]["missions"]["1"]["asks"]);
}

/// Review 3, note 2 (overview.13): outside every copy, a gone stop is placed again only if its own pair holds. SOL is out and
/// DOGE holds: SOL's gone stop is not placed again.
#[test]
fn a_gone_stop_on_a_pair_that_is_out_isnt_placed_again() {
    // proves: composer/overview.13
    use agentix_composer::block::{Mission, Step};
    use agentix_composer::{formula::Programs, group, tree};
    let doc = json!({ "agentix": 1, "name": "p", "directions": "d", "explore": { "every": "1h" },
        "connections": { "v1": { "trade": "binance", "mode": "spot", "assets": ["binance:SOL", "binance:USDT"] } },
        "tree": { "id": "t_127", "type": "line", "title": "t", "children": [ ord("stop", "v1", "sell", "stop_loss", json!("up")) ] } });
    let t = tree::read(&doc).unwrap();
    let bid = doc["tree"]["children"][0]["id"].as_str().unwrap();
    let mut m: Mission = serde_json::from_value(json!({ "id": 1, "blocks": { bid: { "state": "passed", "active": true, "runs": 1, "passed_at": 1, "store": {}, "out": null, "tries": 0, "since": 1, "placed": "old" } }, "groups": { "t_127": { "started": true, "done": false, "failed": false, "at": bid, "branch": null, "closing": null, "any": false } } })).unwrap();
    let step: Step = serde_json::from_value(json!({ "event": "e", "now": 2, "holds": true,
        "holds_by": { "binance:SOL-binance:USDT": false, "binance:DOGE-binance:USDT": true },
        "gone": [ { "ask": "old", "by_us": false } ] })).unwrap();
    let r = group::pass(&doc, &t, &Programs::default(), &mut m, &step);
    assert!(r.outbox.is_empty(), "SOL is out: {:?} {:?}", r.outbox, r.trace);
    assert!(r.trace.iter().any(|l| l.contains("doesn't hold")), "{:?}", r.trace);
}

/// Review 3, note 3 (connections rule 9): the closed round's time is saved, so after a reload a late item for it opens no round.
#[test]
fn a_reload_keeps_the_closed_rounds_time() {
    // proves: composer/connections.9
    let tree = json!({ "id": "t_128", "type": "line", "title": "top", "each": "bars", "children": [ { "id": "t_129", "type": "logic", "title": "x", "pass": "bars.body[0].close > 0.0", "bound": { "max": 100 } } ] });
    let file = two_coins(json!({ "all": "5s" }), tree);
    start(&file);
    send(coin_bar("s2", "SOL", 120_000, 1.0));
    nx();
    send(tick(125_000));
    let closed = nx();
    assert_eq!(closed["answer"], "commit");
    let l = load(&file.to_string(), &closed["save"].to_string(), "");
    assert!(!l.contains("refused"), "{l}");
    // The reload sends its saved outbox again first (runtime "The composer dies between Commit and Send").
    nx();
    send(coin_bar("e2", "ETH", 120_000, 1.0));
    let after = nx();
    assert_eq!(after["answer"], "idle", "the late item opens no round after the reload: {after} saved {}", closed["save"]);
    send(tick(131_000));
    assert_eq!(nx()["answer"], "idle");
}
