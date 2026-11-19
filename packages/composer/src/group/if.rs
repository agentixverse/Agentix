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
use crate::shapes::{Ask, CloseFailed, DoorStatus, To};
use crate::tree::Node;
use ego_tree::{NodeId, Tree};
use serde_json::{json, Value};

pub fn walk(run: &mut Run, id: NodeId) -> Flow {
    let number = run.node(id).number.clone();
    let branches: Vec<NodeId> = run.tree.get(id).unwrap().children().map(|c| c.id()).collect();
    // The old branch's sells are out: the new one wakes when they have landed.
    if let Some(next) = run.group(&number).closing {
        // It waits on the coins its switch closed, each holding nothing with nothing in flight; a coin outside the branch never
        // holds it idle (rule 4).
        let coins = run.group(&number).closing_coins.clone();
        let waiting = if coins.is_empty() { run.holds() || run.in_flight() } else { coins.iter().any(|c| run.holds_coin(c) || run.in_flight_coin(c)) };
        if waiting {
            return Flow::Running;
        }
        let g = run.group(&number);
        g.closing = None;
        g.closing_coins.clear();
        g.branch = Some(next);
        run.trace.push(format!("{number} wakes {}: the old branch's sells landed", run.node(branches[next]).number));
        start(run, branches[next]);
    }
    let mut picked = None;
    for (i, b) in branches.iter().enumerate() {
        let Some(guard) = run.json(*b).get("guard").and_then(Value::as_str) else {
            picked = Some(i);
            break;
        };
        match run.formula(*b, guard, Wants::Bool) {
            Ok(Value::Bool(true)) => {
                picked = Some(i);
                break;
            }
            Ok(_) => {}
            Err(why) => {
                run.trace.push(format!("{} can't say: {why}", run.node(*b).number));
                picked = run.group(&number).branch;
                break;
            }
        }
    }
    let Some(picked) = picked else { return Flow::Running };
    match run.group(&number).branch {
        None => {
            run.group(&number).branch = Some(picked);
            start(run, branches[picked]);
        }
        Some(old) if old != picked => {
            // Unknown holdings cannot establish that switching is safe. Keep walking the old branch so its exits run.
            if let Some(why) = &run.step.holds_error {
                run.trace.push(format!("{number} holds its branch: can't say holdings: {why}"));
                return super::walk(run, branches[old]);
            }
            // An entry may still fill. Keep the old branch selected until the door settles it,
            // then close any resulting holding before starting the new branch.
            if run.in_flight() {
                super::stop(run, branches[old], "its if waits for the old branch's order to settle");
                return Flow::Running;
            }
            // The old branch's blocks still listening stop: they move to `idle` (the manager's call, 6.4b).
            let from = run.node(branches[old]).number.clone();
            super::stop(run, branches[old], &format!("its if {number} took another branch than {from}"));
            if run.holds() && holds_trade(run, branches[old]) {
                let (from, to) = (run.node(branches[old]).number.clone(), run.node(branches[picked]).number.clone());
                let group = run.block_key(&number);
                // One close per coin the branch holds (rule 4): a copy's own coin, or each pair the branch's orders trade that holds.
                let coins = held_coins(run, branches[old]);
                let several = coins.len() > 1;
                run.group(&number).closing_coins = coins.iter().map(|(c, _)| c.clone()).filter(|c| !c.is_empty()).collect();
                for (coin, assets) in coins {
                    let key = if several { format!("{group}#{coin}") } else { String::new() };
                    let ask_id = if several { run.close_ask_id(&key, 0) } else { run.ask_id(&number, 0) };
                    run.outbox.push(Ask { id: ask_id.clone(), mission: run.m.id, block: group.clone(), to: To::Door, body: close_body(&from, &assets) });
                    let deadline_at = Some(run.step.now + CLOSE_DEADLINE_MS);
                    run.m.closes.insert(ask_id, Close { group: group.clone(), from: from.clone(), assets, tries: 0, failed: false, deadline_at, coin, key });
                }
                run.group(&number).closing = Some(picked);
                run.trace.push(format!("{number} picks {to}: {from} holds a trade, so it is sold first and {to} stays idle"));
                return Flow::Running;
            }
            run.group(&number).branch = Some(picked);
            run.trace.push(format!("{number} picks {}", run.node(branches[picked]).number));
            start(run, branches[picked]);
        }
        _ => {}
    }
    let at = branches[run.group(&number).branch.unwrap()];
    super::walk(run, at)
}

/// How many tries a close gets before it is reported: the first, and two more (overview rule 19).
const CLOSE_TRIES: u32 = 3;

/// The door's body for a close: the branch's sell of everything it holds, and the copy's coins when it is in one.
fn close_body(from: &str, assets: &Value) -> Value {
    let mut body = json!({ "close": from, "sell": "everything it holds" });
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
        match status {
            DoorStatus::Done => {
                run.m.closes.remove(&ask);
                run.trace.push(format!("{} closed {}: the door sold what it held", close.group, close.from));
            }
            DoorStatus::Refused | DoorStatus::Failed => {
                let why = reason.unwrap_or_else(|| format!("{status:?}").to_lowercase());
                let tries = close.tries + 1;
                if tries < CLOSE_TRIES {
                    let id = run.close_ask_id(if close.key.is_empty() { &close.group } else { &close.key }, tries);
                    run.outbox.push(Ask { id: id.clone(), mission: run.m.id, block: close.group.clone(), to: To::Door, body: close_body(&close.from, &close.assets) });
                    run.trace.push(format!("{} close of {} was {why}: try {} of {CLOSE_TRIES}", close.group, close.from, tries + 1));
                    run.m.closes.remove(&ask);
                    run.superseded.push(ask);
                    run.m.closes.insert(id, Close { tries, deadline_at: Some(now + CLOSE_DEADLINE_MS), ..close });
                } else {
                    run.trace.push(format!("{} close of {} failed {CLOSE_TRIES} times: reported, and it stays open", close.group, close.from));
                    // It names its coin, so a branch that closes several says which one stays open.
                    let reason = if close.coin.is_empty() { why } else { format!("{}: {why}", crate::connection::label_of_word(&close.coin)) };
                    run.close_failed.push(CloseFailed { mission: run.m.id, block: close.group.clone(), ask: ask.clone(), tries, reason });
                    run.m.closes.insert(ask, Close { failed: true, deadline_at: None, ..close });
                }
            }
            DoorStatus::Sent | DoorStatus::Resting | DoorStatus::Unknown => {}
        }
    }
}

/// The coins a branch holds, each with the asset list its close carries (rule 4). In a copy, the copy's coin. Outside every copy,
/// each pair the branch's orders trade that the mission holds, in tree order; when none can be named (a save from before the
/// coins were recorded), one close with no coin, as before.
fn held_coins(run: &Run, branch: NodeId) -> Vec<(String, Value)> {
    if let Some(copy) = &run.coin {
        return vec![(copy.word.clone(), copy.assets.clone())];
    }
    let mut out: Vec<(String, Value)> = vec![];
    for n in run.tree.get(branch).unwrap().descendants().filter(|n| n.value().kind.as_deref() == Some("order")) {
        let word = crate::check::pair_word(run.doc, n.value());
        if word.is_empty() || out.iter().any(|(w, _)| *w == word) || !run.step.holds_by.get(&word).copied().unwrap_or(false) {
            continue;
        }
        let assets = n.value().via.as_ref().and_then(|v| run.doc.pointer(&format!("/connections/{v}/assets"))).cloned().unwrap_or(Value::Null);
        out.push((word, assets));
    }
    if out.is_empty() {
        out.push((String::new(), Value::Null));
    }
    out
}

/// Whether a branch holds a trade: an order block of it has passed in this mission.
fn holds_trade(run: &Run, branch: NodeId) -> bool {
    run.tree.get(branch).unwrap().descendants().any(|n| n.value().kind.as_deref() == Some("order") && run.m.blocks.get(&n.value().number).is_some_and(|p| p.runs > 0))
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
