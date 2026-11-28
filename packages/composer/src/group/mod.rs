//! The three groups, and one pass over the tree: settle what came back, walk the tree once in tree order on
//! one snapshot, then commit `no_return` (runtime rules 3 and 4; blocks rules 8, 13 to 16).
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
pub mod race;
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
    Ended,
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
    /// Closes whose third try failed in this pass, for the commit to report (overview rule 19).
    pub close_failed: Vec<crate::shapes::CloseFailed>,
    /// Asks to the door whose deadline passed unanswered: unknown, kept open (overview rule 9).
    pub unknown: Vec<String>,
    /// Asks replaced by a new try (a close tried again).
    pub superseded: Vec<String>,
    /// Stops the venue said were gone and the pass placed again: their old asks no longer stand (overview rule 13).
    pub replaced: Vec<String>,
}

/// One pass over the tree for one mission: the mission's states are updated in place.
pub fn pass(doc: &Value, tree: &Tree<Node>, programs: &crate::formula::Programs, m: &mut Mission, step: &Step) -> Passed {
    let mut run = Run::new(doc, tree, programs, step, std::mem::take(m));
    block::settle(&mut run);
    each::settle(&mut run);
    when::settle_closes(&mut run);
    let root = tree.root().id();
    if matches!(walk(&mut run, root), Flow::Passed | Flow::Ended) && !run.m.groups.get(crate::tree::key(tree.root().value())).is_some_and(|g| g.failed) {
        // The top starts again (blocks "States"); its blocks run on the next event.
        run.trace.push("1 starts again: its last child passed".into());
        start(&mut run, root);
    }
    run.check_resting_updates();
    commit(&mut run);
    let Run { m: after, outbox, trace, before, close_failed, unknown, superseded, replaced, .. } = run;
    *m = after;
    Passed { outbox, trace, before, close_failed, unknown, superseded, replaced }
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
    let key = crate::tree::key(node).to_string();
    let g = run.group(&key).clone();
    if g.failed {
        return Flow::Failed;
    }
    if !g.started {
        start(run, id);
    }
    if run.group(&key).done {
        return if run.group(&key).ended { Flow::Ended } else { Flow::Passed };
    }
    let flow = match node.kind.as_deref() {
        Some("all") => all::walk(run, id),
        Some("race") => race::walk(run, id),
        Some("if") => when::walk(run, id),
        _ => line::walk(run, id),
    };
    if run.group(&key).failed {
        return Flow::Failed;
    }
    if run.group(&key).ended || flow == Flow::Ended {
        let g = run.group(&key);
        g.done = true;
        g.ended = true;
        return Flow::Ended;
    }
    if flow == Flow::Passed || run.group(&key).done {
        run.group(&key).done = true;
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
    let key = crate::tree::key(node).to_string();
    *run.group(&key) = Default::default();
    run.group(&key).started = true;
    match node.kind.as_deref() {
        Some("all") => all::start(run, id),
        Some("race") => race::start(run, id),
        Some("if") => {}
        _ => {
            if let Some(first) = run.tree.get(id).unwrap().first_child().map(|c| c.id()) {
                run.group(&key).at = Some(crate::tree::key(run.node(first)).to_string());
                start(run, first);
            }
        }
    }
}

/// The commit: `no_return`, locking every block before it (rule 8). The pass's sets were writes, made as their blocks passed
/// (rule 13).
fn commit(run: &mut Run) {
    lock_before(run);
}

/// `no_return` (rule 8): when a block with it passed, every block before it in tree order that is still idle,
/// listening or passed is locked. Within the pass's own state, or the coin's copy the pass is in.
pub fn lock_before(run: &mut Run) {
    for by in std::mem::take(&mut run.no_return) {
        let by_num = crate::tree::by_key(run.tree, &by).map(|n| n.value().number.clone()).unwrap_or_else(|| by.clone());
        let before: Vec<String> = crate::tree::in_order(run.tree)
            .take_while(|n| crate::tree::key(n.value()) != by)
            .filter(|n| block::is_block(n.value()))
            .map(|n| crate::tree::key(n.value()).to_string())
            .collect();
        for key in before {
            if matches!(run.m.state(&key), State::Idle | State::Listening | State::Passed) {
                run.moved(&key, State::Locked, &format!("{by_num} has no_return and passed"));
            }
        }
    }
}

/// Every block under a node that is still `listening` (or a non-order block `waiting` on a user/scout ask)
/// moves to `idle`: it won't be run, so it mustn't say it listens or hold a pending ask (blocks "States":
/// its `all`/`race` ends, its `if` takes another branch, or its group ends on `end_group`).
pub fn stop(run: &mut Run, id: NodeId, why: &str) {
    let under: Vec<(String, bool)> = run
        .tree
        .get(id)
        .unwrap()
        .descendants()
        .filter(|n| block::is_block(n.value()))
        .map(|n| (crate::tree::key(n.value()).to_string(), n.value().kind.as_deref() == Some("order")))
        .collect();
    for (key, is_order) in under {
        match run.m.state(&key) {
            State::Listening => run.moved(&key, State::Idle, why),
            State::Waiting if !is_order => {
                run.props(&key).out = None;
                run.moved(&key, State::Idle, why);
            }
            _ => {}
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
