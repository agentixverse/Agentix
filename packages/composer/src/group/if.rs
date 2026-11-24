//! `if`: picks the first branch whose guard is true, read top to bottom, and ends in an `else` (rules 2 and
//! 3). A guard that can't say holds the branch it has. When the guards pick another branch and the old one
//! holds a trade, the runtime asks the door to sell what it holds, and the new branch stays idle until those
//! fills land (rule 4).
//!
//! Spec: docs/reference/composer/groups/if.mdx.
use super::{start, Flow};
use crate::block::{Close, Reply, Run};
use crate::file::Refusal;
use crate::formula::Wants;
use crate::shapes::{Ask, CloseFailed, DoorStatus};
use crate::tree::Node;
use ego_tree::{NodeId, Tree};
use serde_json::{json, Value};

pub fn walk(run: &mut Run, id: NodeId) -> Flow {
    let group_key = crate::tree::key(run.node(id)).to_string();
    let number = run.node(id).number.clone();
    let branches: Vec<NodeId> = run.tree.get(id).unwrap().children().map(|c| c.id()).collect();
    let branch_keys: Vec<(String, NodeId)> = branches.iter().map(|&b| (crate::tree::key(run.node(b)).to_string(), b)).collect();
    let branch_node = |bkey: &str| branch_keys.iter().find(|(k, _)| k == bkey).map(|(_, b)| *b);
    // The old branch's sells are out: the new one wakes when they have landed.
    if let Some(next_key) = run.group(&group_key).closing.clone() {
        // It waits on the coins its switch closed, each holding nothing with nothing in flight; a coin outside the branch never
        // holds it idle (rule 4).
        let coins = run.group(&group_key).closing_coins.clone();
        let waiting = if coins.is_empty() { run.holds() || run.in_flight() } else { coins.iter().any(|c| run.holds_coin(c) || run.in_flight_coin(c)) };
        if waiting {
            return Flow::Running;
        }
        let g = run.group(&group_key);
        g.closing = None;
        g.closing_coins.clear();
        g.branch = Some(next_key.clone());
        if let Some(next_id) = branch_node(&next_key) {
            run.trace.push(format!("{number} wakes {}: the old branch's sells landed", run.node(next_id).number));
            start(run, next_id);
        }
    }
    let mut picked: Option<String> = None;
    for b in &branches {
        let Some(guard) = run.json(*b).get("guard").and_then(Value::as_str) else {
            picked = Some(crate::tree::key(run.node(*b)).to_string());
            break;
        };
        if let Some(outcome) = run.disarmed_formula(guard) {
            if outcome {
                picked = Some(crate::tree::key(run.node(*b)).to_string());
                break;
            }
            continue;
        }
        match run.formula(*b, guard, Wants::Bool) {
            Ok(Value::Bool(true)) => {
                picked = Some(crate::tree::key(run.node(*b)).to_string());
                break;
            }
            Ok(_) => {}
            Err(why) => {
                run.trace.push(format!("{} can't say: {why}", run.node(*b).number));
                picked = run.group(&group_key).branch.clone();
                break;
            }
        }
    }
    let Some(picked) = picked else { return Flow::Running };
    let current = run.group(&group_key).branch.clone();
    match current {
        None => {
            if let Some(picked_id) = branch_node(&picked) {
                run.group(&group_key).branch = Some(picked);
                start(run, picked_id);
            }
        }
        Some(old) if old != picked => {
            let Some(old_id) = branch_node(&old) else { return Flow::Running };
            let Some(picked_id) = branch_node(&picked) else { return Flow::Running };
            // Unknown holdings cannot establish that switching is safe. Keep walking the old branch so its exits run.
            if let Some(why) = &run.step.holds_error {
                run.trace.push(format!("{number} holds its branch: can't say holdings: {why}"));
                return super::walk(run, old_id);
            }
            // An entry may still fill. Keep the old branch selected until the door settles it,
            // then close any resulting holding before starting the new branch.
            if run.in_flight() {
                super::stop(run, old_id, "its if waits for the old branch's order to settle");
                return Flow::Running;
            }
            // The old branch's blocks still listening stop: they move to `idle` (the manager's call, 6.4b).
            let from_num = run.node(old_id).number.clone();
            super::stop(run, old_id, &format!("its if {number} took another branch than {from_num}"));
            // One close per coin the branch holds (rule 4): a copy's own coin, or each pair the branch's orders trade that holds.
            let coins = if run.holds() && holds_trade(run, old_id) { held_coins(run, old_id) } else { vec![] };
            if !coins.is_empty() {
                let to_num = run.node(picked_id).number.clone();
                let bkey = run.block_key(&number);
                let ask_base = run.block_key(&group_key);
                let several = coins.len() > 1;
                run.group(&group_key).closing_coins = coins.iter().map(|(c, _, _)| c.clone()).filter(|c| !c.is_empty()).collect();
                for (coin, assets, trades) in coins {
                    let key = if several { format!("{ask_base}#{coin}") } else { String::new() };
                    let ask_id = if several { run.close_ask_id(&key, 0) } else { run.ask_id(&group_key, 0) };
                    let to = trade_for_assets(run.doc, &assets);
                    run.outbox.push(Ask { id: ask_id.clone(), mission: run.m.id, block: bkey.clone(), block_id: Some(group_key.clone()), to, body: close_body(&from_num, &assets, &trades) });
                    let deadline_at = Some(run.step.now + CLOSE_DEADLINE_MS);
                    run.m.closes.insert(ask_id, Close { group: group_key.clone(), from: old.clone(), assets, tries: 0, failed: false, deadline_at, coin, key, trades });
                }
                run.group(&group_key).closing = Some(picked);
                run.trace.push(format!("{number} picks {to_num}: {from_num} holds a trade, so it is sold first and {to_num} stays idle"));
                return Flow::Running;
            }
            run.group(&group_key).branch = Some(picked);
            run.trace.push(format!("{number} picks {}", run.node(picked_id).number));
            start(run, picked_id);
        }
        _ => {}
    }
    let Some(active) = run.group(&group_key).branch.clone().and_then(|b| branch_node(&b)) else {
        return Flow::Running;
    };
    super::walk(run, active)
}

/// How many tries a close gets before it is reported: the first, and two more (overview rule 19).
const CLOSE_TRIES: u32 = 3;

/// The door's body for a close: the branch's sell of everything it holds, the trades it closes, and the copy's coins when it is
/// in one.
fn close_body(from: &str, assets: &Value, trades: &[String]) -> Value {
    let mut body = json!({ "close": from, "sell": "everything it holds", "trades": trades });
    if !assets.is_null() {
        body["coin"] = assets.clone();
    }
    body
}

/// How long the door has to answer one try of a close, in milliseconds (runtime rule 11; overview rule 19).
pub const CLOSE_DEADLINE_MS: i64 = 30_000;

/// Settles the closes the door answered in this pass, and those whose deadline passed (overview rule 19; runtime rule 11). A close
/// the door closed is done. A refused or failed close, or one the door didn't answer in time, is asked again as a new try, until
/// its third try fails: then it is reported to the commit and stays open, so no close is dropped. A close still waiting (sent,
/// resting or unknown) before its deadline stays where it is.
pub fn settle_closes(run: &mut Run) {
    let mut settled: Vec<(String, DoorStatus, Option<String>)> = vec![];
    for reply in run.step.replies.clone() {
        let Reply::Door { ask, status, reason, .. } = reply else { continue };
        if run.m.closes.contains_key(&ask) {
            settled.push((ask, status, reason));
        }
    }
    let now = run.step.now;
    for (ask, close) in &run.m.closes {
        if !close.failed && close.deadline_at.is_some_and(|d| now >= d) && !settled.iter().any(|(a, _, _)| a == ask) {
            settled.push((ask.clone(), DoorStatus::Failed, Some("timeout: the door didn't answer before the close's deadline".into())));
        }
    }
    for (ask, status, reason) in settled {
        let Some(close) = run.m.closes.get(&ask).cloned() else { continue };
        let group_num = crate::tree::by_key(run.tree, &close.group).map(|n| run.block_key(&n.value().number)).unwrap_or_else(|| close.group.clone());
        let from_num = crate::tree::by_key(run.tree, &close.from).map(|n| n.value().number.clone()).unwrap_or_else(|| close.from.clone());
        match status {
            DoorStatus::Done => {
                run.m.closes.remove(&ask);
                run.trace.push(format!("{group_num} closed {from_num}: the door sold what it held"));
            }
            DoorStatus::Refused | DoorStatus::Failed => {
                let why = reason.unwrap_or_else(|| format!("{status:?}").to_lowercase());
                let tries = close.tries + 1;
                if tries < CLOSE_TRIES {
                    let ask_base = run.block_key(&close.group);
                    let id = run.close_ask_id(if close.key.is_empty() { &ask_base } else { &close.key }, tries);
                    let to = trade_for_assets(run.doc, &close.assets);
                    run.outbox.push(Ask { id: id.clone(), mission: run.m.id, block: group_num.clone(), block_id: Some(close.group.clone()), to, body: close_body(&from_num, &close.assets, &close.trades) });
                    run.trace.push(format!("{group_num} close of {from_num} was {why}: try {} of {CLOSE_TRIES}", tries + 1));
                    run.m.closes.remove(&ask);
                    run.superseded.push(ask);
                    run.m.closes.insert(id, Close { tries, deadline_at: Some(now + CLOSE_DEADLINE_MS), ..close });
                } else {
                    run.trace.push(format!("{group_num} close of {from_num} failed {CLOSE_TRIES} times: reported, and it stays open"));
                    // It names its coin, so a branch that closes several says which one stays open.
                    let reason = if close.coin.is_empty() { why } else { format!("{}: {why}", crate::connection::label_of_word(&close.coin)) };
                    run.close_failed.push(CloseFailed { mission: run.m.id, block: group_num, ask: ask.clone(), tries, reason });
                    run.m.closes.insert(ask, Close { failed: true, deadline_at: None, ..close });
                }
            }
            DoorStatus::Sent | DoorStatus::Resting | DoorStatus::Unknown => {}
        }
    }
}

/// The coins a branch holds, each with the asset list its close carries and the trades it closes (rule 4). A coin counts only
/// when the branch's own order blocks opened a trade on it that still holds, so another branch's trade on the same coin is
/// never named. In a copy, the copy's coin. Outside every copy, each pair the branch's orders trade that the mission holds, in
/// tree order; when none can be named (a save from before the coins were recorded), one close with no coin, as before.
fn held_coins(run: &Run, branch: NodeId) -> Vec<(String, Value, Vec<String>)> {
    let orders: Vec<&Node> = run.tree.get(branch).unwrap().descendants().map(|n| n.value()).filter(|n| n.kind.as_deref() == Some("order")).collect();
    let keys: Vec<&str> = orders.iter().map(|n| crate::tree::key(n)).collect();
    // The branch's trades on one coin, or `None` when its blocks opened nothing there that still holds.
    let trades = |word: &str| -> Option<Vec<String>> {
        let mine: Vec<_> = run.step.opened.iter().filter(|o| o.coin == word && keys.contains(&o.block_id.as_str())).collect();
        (!mine.is_empty()).then(|| mine.iter().filter_map(|o| o.trade.clone()).collect())
    };
    if let Some(copy) = &run.coin {
        return trades(&copy.word).map(|t| vec![(copy.word.clone(), copy.assets.clone(), t)]).unwrap_or_default();
    }
    let mut out: Vec<(String, Value, Vec<String>)> = vec![];
    let mut named = false;
    for n in orders {
        let word = crate::check::pair_word(run.doc, n);
        if word.is_empty() || out.iter().any(|(w, _, _)| *w == word) || !run.step.holds_by.get(&word).copied().unwrap_or(false) {
            continue;
        }
        named = true;
        let Some(t) = trades(&word) else { continue };
        let assets = n.via.as_ref().and_then(|v| run.doc.pointer(&format!("/connections/{v}/assets"))).cloned().unwrap_or(Value::Null);
        out.push((word, assets, t));
    }
    if out.is_empty() && !named {
        out.push((String::new(), Value::Null, vec![]));
    }
    out
}

fn trade_for_assets(doc: &Value, assets: &Value) -> String {
    let conns = crate::connection::read(doc);
    let mut fallback = None;
    for (name, c) in &conns {
        if let crate::connection::Kind::Trade { assets: a, .. } = &c.kind {
            if a.as_ref() == Some(assets) {
                return name.clone();
            }
            fallback.get_or_insert_with(|| name.clone());
        }
    }
    fallback.unwrap_or_else(|| "door".to_string())
}

/// Whether a branch holds a trade: an order block of it has passed in this mission.
fn holds_trade(run: &Run, branch: NodeId) -> bool {
    run.tree.get(branch).unwrap().descendants().any(|n| n.value().kind.as_deref() == Some("order") && run.m.blocks.get(crate::tree::key(n.value())).is_some_and(|p| p.runs > 0))
}

/// Every `if` ends in an `else`, a branch with no guard, and only its last branch has none (rule 2).
pub fn check(tree: &Tree<Node>, doc: &Value) -> Vec<Refusal> {
    let mut out = vec![];
    for n in crate::tree::in_order(tree).filter(|n| n.value().kind.as_deref() == Some("if")) {
        let kids: Vec<_> = n.children().collect();
        let guarded = |k: &ego_tree::NodeRef<Node>| doc.pointer(&format!("{}/guard", k.value().pointer)).is_some();
        let node = n.value();
        match kids.last() {
            Some(last) if !guarded(last) => {}
            _ => out.push(Refusal { block: Some(node.number.clone()), pointer: node.pointer.clone(), code: "tree.if_no_else".into(), reason: "an if must end in an else: a last branch with no guard".into() }),
        }
        for k in kids.iter().take(kids.len().saturating_sub(1)).filter(|k| !guarded(k)) {
            out.push(Refusal { block: Some(k.value().number.clone()), pointer: k.value().pointer.clone(), code: "tree.if_early_else".into(), reason: "only an if's last branch is its else: every other branch needs a guard".into() });
        }
    }
    out
}
