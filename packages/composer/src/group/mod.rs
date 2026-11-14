//! The three groups, and one pass over the tree: settle what came back, walk the tree once in tree order on
//! one snapshot, then commit the sets and `no_return` (runtime rules 3 and 4; blocks rules 8, 13 to 16).
//!
//! A walk gives `Flow`: the node passed, runs on, or failed. A group starts its children as its page says:
//! a `line` (and a branch, and a node with no type) its first, an `all` every one, an `if` the branch its
//! guards pick. A group starts again when its last child has passed, only at the top of the tree or when a
//! `line` above starts it again (blocks "States"); a top that starts again runs its first blocks on the next
//! event, so a pass always ends. A group under `each` runs one copy per coin (`each`, line rule 2).
//!
//! Spec: docs/reference/composer/groups/line.mdx; if.mdx; all.mdx; blocks/overview.mdx "States", rules 8,
//! 13 to 16; runtime.mdx rules 3, 4.
pub mod all;
pub mod each;
pub mod line;
#[path = "if.rs"]
pub mod when;

use crate::block::{self, Coin, Mission, Run, State, Step};
use crate::shapes::Ask;
use crate::tree::Node;
use std::rc::Rc;
use ego_tree::{NodeId, Tree};
use serde_json::Value;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Flow {
    Passed,
    Running,
    Failed,
}

/// What one pass leaves: the asks to send once the commit is saved, the trace, and the mission as the pass began,
/// which the trace compares the pass's changes against.
#[derive(Debug, Default)]
pub struct Passed {
    pub outbox: Vec<Ask>,
    pub trace: Vec<String>,
    pub before: Mission,
}

/// One pass over the tree for one mission: the mission's states are updated in place.
pub fn pass(doc: &Value, tree: &Tree<Node>, programs: &crate::formula::Programs, m: &mut Mission, step: &Step) -> Passed {
    let mut run = Run::new(doc, tree, programs, step, std::mem::take(m));
    block::settle(&mut run);
    each::settle(&mut run);
    let root = tree.root().id();
    if walk(&mut run, root) == Flow::Passed && !run.m.groups.get(&tree.root().value().number).is_some_and(|g| g.failed) {
        // The top starts again (blocks "States"); its blocks run on the next event.
        run.trace.push("1 starts again: its last child passed".into());
        start(&mut run, root);
    }
    commit(&mut run);
    let Run { m: after, outbox, trace, before, .. } = run;
    *m = after;
    Passed { outbox, trace, before }
}

/// A node's turn in the walk. A group under `each` gives its turn to each copy (`each::walk`).
pub fn walk(run: &mut Run, id: NodeId) -> Flow {
    let node = run.node(id);
    if block::is_block(node) {
        return if run.turn(id) { Flow::Passed } else { Flow::Running };
    }
    if node.each.is_some() && run.coin.is_none() {
        return each::walk(run, id);
    }
    walk_group(run, id)
}

/// A group's turn in the pass's own state, or in the coin's copy the pass is in.
pub fn walk_group(run: &mut Run, id: NodeId) -> Flow {
    let node = run.node(id);
    let number = node.number.clone();
    let g = run.group(&number).clone();
    if g.failed {
        return Flow::Failed;
    }
    if !g.started {
        start(run, id);
    }
    if run.group(&number).done {
        return Flow::Passed;
    }
    let flow = match node.kind.as_deref() {
        Some("all") => all::walk(run, id),
        Some("if") => when::walk(run, id),
        _ => line::walk(run, id),
    };
    if run.group(&number).failed {
        return Flow::Failed;
    }
    if flow == Flow::Passed || run.group(&number).done {
        run.group(&number).done = true;
        return Flow::Passed;
    }
    flow
}

/// Starts a node: a block listens if its bound allows; a group under `each` starts every copy; any other group starts
/// again from its beginning.
pub fn start(run: &mut Run, id: NodeId) {
    let node = run.node(id);
    if block::is_block(node) {
        run.start_block(id);
        return;
    }
    if node.each.is_some() && run.coin.is_none() {
        return each::start(run, id);
    }
    start_group(run, id);
}

/// A group starts again from its beginning, and so do its children that it starts first.
pub fn start_group(run: &mut Run, id: NodeId) {
    let node = run.node(id);
    let number = node.number.clone();
    *run.group(&number) = Default::default();
    run.group(&number).started = true;
    match node.kind.as_deref() {
        Some("all") => all::start(run, id),
        Some("if") => {}
        _ => {
            if let Some(first) = run.tree.get(id).unwrap().first_child().map(|c| c.id()) {
                start(run, first);
            }
        }
    }
}

/// The commit: the sets made in the pass, in tree order, the later winning and both traced (rules 13 and 14); then
/// `no_return`, locking every block before it (rule 8).
fn commit(run: &mut Run) {
    let snapshot = run.baseline_snapshot();
    let mut sets = std::mem::take(&mut run.sets);
    sets.sort_by_key(|s| s.0);
    for (_, by, selector, property, value) in sets {
        // Only `active` may be set (set "Fields"); the rest is checked at save (build plan 6.4c).
        let Ok(parsed) = crate::select::parse(&selector) else { continue };
        let found = crate::select::find(run.tree, &parsed, &snapshot);
        if property != "active" {
            run.trace.push(format!("{by}'s set of {property} on {selector}: refused, only active may be set"));
            continue;
        }
        let on = value.as_bool().unwrap_or(true);
        for number in found {
            if let Some(p) = run.m.blocks.get_mut(&number) {
                Rc::make_mut(p).active = on;
                run.trace.push(format!("{number} active = {on}: set by {by} ({selector})"));
            }
        }
    }
    lock_before(run);
}

/// `no_return` (rule 8): when a block with it passed, every block before it in tree order that is still idle,
/// listening or passed is locked. Within the pass's own state, or the coin's copy the pass is in.
pub fn lock_before(run: &mut Run) {
    for by in std::mem::take(&mut run.no_return) {
        let before: Vec<String> = crate::tree::in_order(run.tree)
            .take_while(|n| n.value().number != by)
            .filter(|n| block::is_block(n.value()))
            .map(|n| n.value().number.clone())
            .collect();
        for number in before {
            if matches!(run.m.state(&number), State::Idle | State::Listening | State::Passed) {
                run.moved(&number, State::Locked, &format!("{by} has no_return and passed"));
            }
        }
    }
}

/// Every block under a node that is still `listening` moves to `idle`: it won't be run, so it mustn't say it
/// listens (blocks "States": its `all` ends, or its `if` takes another branch).
pub fn stop(run: &mut Run, id: NodeId, why: &str) {
    let under: Vec<String> = run.tree.get(id).unwrap().descendants().filter(|n| block::is_block(n.value())).map(|n| n.value().number.clone()).collect();
    for number in under {
        if run.m.state(&number) == State::Listening {
            run.moved(&number, State::Idle, why);
        }
    }
}

/// When the mission is closed: every `locked` block goes back to `idle`, in the mission and in every coin's copy
/// (blocks "States").
pub fn close(m: &mut Mission) {
    let coins: Vec<&mut Coin> = m.coins.values_mut().collect();
    for p in m.blocks.values_mut().chain(coins.into_iter().flat_map(|c| c.blocks.values_mut())) {
        if p.state == State::Locked {
            Rc::make_mut(p).state = State::Idle;
        }
    }
}
