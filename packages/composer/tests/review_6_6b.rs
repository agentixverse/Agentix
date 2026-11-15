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
        "tree": { "type": "line", "title": "top", "children": [
            { "type": "if", "title": "pick", "children": [
                { "guard": "bars.latest.body.close > 0.0", "children": [
                    { "type": "order", "title": "buy", "via": "venue", "bound": "once",
                      "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" } },
                      "ask": { "deadline": "5s", "catch": catch } },
                    { "type": "order", "title": "stop", "via": "venue", "bound": "once",
                      "fields": { "side": "sell", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "1.0" } },
                      "ask": { "deadline": "5s", "catch": stop_catch } },
                    { "type": "logic", "title": "hold", "pass": "bars.latest.body.close > 1000.0" }
                ] },
                { "children": [ { "type": "logic", "title": "flat", "pass": "true" } ] }
            ] }
        ] }
    })
}
fn bar(id: &str, time: i64, close: f64) -> Value {
    json!({ "kind": "data", "id": id, "room": "market.x.bar", "items": [{ "id": id, "time": time, "body": { "close": close } }] })
}
fn coin_bar(id: &str, coin: &str, time: i64, close: f64) -> Value {
    json!({ "kind": "data", "id": id, "room": format!("market.binance.binance:{coin}-binance:USDT.bar.1h"), "items": [{ "id": id, "time": time, "body": { "close": close } }] })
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
    let mut d = json!({ "kind": "door", "id": id, "ask": ask, "status": status });
    if let Some(f) = filled {
        d["filled"] = json!(f);
    }
    d
}
fn door_asks(v: &Value) -> Vec<Value> {
    v["outbox"].as_array().cloned().unwrap_or_default().into_iter().filter(|a| a["to"] == "door").collect()
}
fn fills(v: &Value) -> Value {
    v["save"]["missions"]["1"]["fills"].clone()
}
/// The mission's net holding of one coin (its word, "" outside a copy), from the save's fills.
fn net(v: &Value, coin: &str) -> i64 {
    fills(v).as_object().unwrap().values().filter(|f| f["coin"].as_str().unwrap_or("") == coin).map(|f| {
        let q: i64 = f["filled"].as_str().unwrap().parse().unwrap();
        if f["side"] == "buy" { q } else { -q }
    }).sum()
}
fn start(file: &Value) {
    let l = load(&file.to_string(), "");
    assert!(!l.contains("refused"), "load: {l}");
    send(json!({ "kind": "mission", "id": "m1", "mission": 1 }));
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
        "tree": { "type": "line", "title": "t", "children": [
            { "type": "order", "title": "buy", "via": "venue", "bound": "once", "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" } }, "ask": { "deadline": "5s", "catch": "up" } },
            { "type": "order", "title": "buystop", "via": "venue", "bound": "once", "fields": { "side": "buy", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "1.0" } }, "ask": { "deadline": "5s", "catch": "up" } }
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
        "tree": { "type": "line", "title": "t", "children": [
            { "type": "order", "title": "buy", "via": "venue", "bound": "once", "fields": { "side": "buy", "type": "market", "qty": { "cel": "1.0" } }, "ask": { "deadline": "5s", "catch": "up" },
              "on_pass": [["order[title=stop]", "active", false]] },
            { "type": "order", "title": "stop", "via": "venue", "bound": "once", "fields": { "side": "sell", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "1.0" } }, "ask": { "deadline": "5s", "catch": "up" } }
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
    let tree = json!({ "type": "line", "title": "top", "each": "bars", "children": [ { "type": "logic", "title": "x", "pass": "bars.latest.body.close > 0.0", "bound": { "max": 100 } } ] });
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
        assert_eq!(both["save"]["missions"]["1"]["mission"]["coins"][coin]["blocks"]["1.1"]["runs"], 1, "{coin} ran in the round: {both}");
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
        json!({ "type": "order", "title": title, "via": "venue", "bound": "once", "fields": f, "ask": { "deadline": "5s", "catch": "up" } })
    };
    let tree = json!({ "type": "line", "title": "top", "children": [ { "type": "line", "title": "per", "each": "bars", "children": [
        { "type": "logic", "title": "gate", "pass": "bars.latest.body.close > 0.0" },
        order("buy", "buy", "market"), order("stop", "sell", "stop_loss"),
        { "type": "all", "title": "exits", "children": [ { "type": "logic", "title": "never", "pass": "bars.latest.body.close > 1000.0" } ] },
        { "type": "logic", "title": "after", "pass": "true" }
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
    let lines = out["trace"]["lines"].to_string();
    assert!(lines.contains("1.1.5@binance:ETH"), "ETH's copy goes on past its all: {lines}");
    assert!(!lines.contains("SOL"), "SOL's all still holds: {lines}");
}

/// Finding 7b: a gone stop on a coin that is out is not placed again while another coin holds (overview.13).
#[test]
fn a_gone_stop_on_a_coin_that_is_out_is_not_placed_again() {
    // proves: composer/overview.13
    use agentix_composer::block::{Mission, Step};
    use agentix_composer::{connection::word_of, formula::Programs, group, tree};
    let doc = two_coins(json!("each"), json!({ "type": "line", "title": "per", "each": "bars", "children": [
        { "type": "order", "title": "stop", "via": "venue", "bound": "once", "fields": { "side": "sell", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "1.0" } }, "ask": { "deadline": "5s", "catch": "up" } }
    ] }));
    let t = tree::read(&doc).unwrap();
    let (sol, eth) = (json!(["binance:SOL", "binance:USDT"]), json!(["binance:ETH", "binance:USDT"]));
    let (ws, we) = (word_of(&sol), word_of(&eth));
    let placed = |ask: &str| json!({ "blocks": { "1.1": { "state": "passed", "active": true, "runs": 1, "passed_at": 1, "store": {}, "out": null, "tries": 0, "since": 1, "placed": ask } }, "groups": { "1": { "started": true, "done": false, "failed": false, "at": 0, "branch": null, "closing": null, "any": false } } });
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
    let mut inst = Instance { mission: Default::default(), fills: Default::default(), asks: Default::default(), no_stop: Default::default() };
    inst.fills.insert("buy".into(), Fill { side: "buy".into(), filled: "1".into(), coin: String::new(), block: String::new() });
    let stop = |status| OpenAsk { side: "sell".into(), coin: String::new(), status, stop: true, block: "1.2".into() };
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
        "tree": { "type": "line", "title": "top", "children": [
            entry,
            { "type": "logic", "title": "gate", "pass": "bars.latest.body.close > 100.0" },
            { "type": "order", "title": "stop", "via": "venue", "bound": "once",
              "fields": { "side": "sell", "type": "stop_loss", "qty": { "cel": "1.0" }, "trigger_price": { "cel": "1.0" } },
              "ask": { "deadline": "5s", "catch": "up" } }
        ] } })
}
fn entry(attached: bool) -> Value {
    let mut f = json!({ "side": "buy", "type": "market", "qty": { "cel": "bars.latest.body.close > 0.0 ? 1.0 : 0.0" } });
    if attached { f["stop_loss"] = json!({ "trigger_price": { "cel": "1.0" } }); }
    json!({ "type": "order", "title": "buy", "via": "venue", "bound": "once", "fields": f, "ask": { "deadline": "5s", "catch": "up" } })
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
