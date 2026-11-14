//! `if`: picks the first branch whose guard is true, read top to bottom, and ends in an `else` (rules 2 and
//! 3). A guard that can't say holds the branch it has. When the guards pick another branch and the old one
//! holds a trade, the runtime asks the door to sell what it holds, and the new branch stays idle until those
//! fills land (rule 4).
//!
//! Spec: docs/reference/composer/groups/if.mdx.
use super::{start, Flow};
use crate::block::Run;
use crate::file::Refusal;
use crate::formula::Wants;
use crate::shapes::{Ask, To};
use crate::tree::Node;
use ego_tree::{NodeId, Tree};
use serde_json::{json, Value};

pub fn walk(run: &mut Run, id: NodeId) -> Flow {
    let number = run.node(id).number.clone();
    let branches: Vec<NodeId> = run.tree.get(id).unwrap().children().map(|c| c.id()).collect();
    // The old branch's sells are out: the new one wakes when they have landed.
    if let Some(next) = run.group(&number).closing {
        if run.step.holds || run.step.in_flight {
            return Flow::Running;
        }
        let g = run.group(&number);
        g.closing = None;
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
            if run.step.in_flight {
                super::stop(run, branches[old], "its if waits for the old branch's order to settle");
                return Flow::Running;
            }
            // The old branch's blocks still listening stop: they move to `idle` (the manager's call, 6.4b).
            let from = run.node(branches[old]).number.clone();
            super::stop(run, branches[old], &format!("its if {number} took another branch than {from}"));
            if run.step.holds && holds_trade(run, branches[old]) {
                let (from, to) = (run.node(branches[old]).number.clone(), run.node(branches[picked]).number.clone());
                let ask_id = run.ask_id(&number, 0);
                run.outbox.push(Ask { id: ask_id, mission: run.m.id, block: number.clone(), to: To::Door, body: json!({ "close": from, "sell": "everything it holds" }) });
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
            _ => out.push(Refusal { block: Some(node.number.clone()), pointer: node.pointer.clone(), reason: "an if must end in an else: a last branch with no guard".into() }),
        }
        for k in kids.iter().take(kids.len().saturating_sub(1)).filter(|k| !guarded(k)) {
            out.push(Refusal { block: Some(k.value().number.clone()), pointer: k.value().pointer.clone(), reason: "only an if's last branch is its else: every other branch needs a guard".into() });
        }
    }
    out
}
