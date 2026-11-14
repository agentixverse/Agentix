//! `all`: every child starts listening when it starts (rule 1). It ends when the trade it guards is out: the
//! mission holds nothing of what it traded and nothing is in flight; one that starts holding nothing passes
//! when any child passes (rule 2). When it ends it passes, and the block after it in its line runs (rule 4).
//! A sell for what is already gone is the door's to refuse (rule 3). Its children still listening when it
//! ends move to `idle`.
//!
//! Spec: docs/reference/composer/groups/all.mdx.
use super::{start as start_node, walk as walk_node, Flow};
use crate::block::Run;
use ego_tree::NodeId;

pub fn start(run: &mut Run, id: NodeId) {
    let number = run.node(id).number.clone();
    run.group(&number).any = !run.step.holds && !run.step.in_flight;
    let kids: Vec<NodeId> = run.tree.get(id).unwrap().children().map(|c| c.id()).collect();
    for k in kids {
        start_node(run, k);
    }
}

pub fn walk(run: &mut Run, id: NodeId) -> Flow {
    let number = run.node(id).number.clone();
    let kids: Vec<NodeId> = run.tree.get(id).unwrap().children().map(|c| c.id()).collect();
    let mut any_passed = false;
    // Each sibling begins from the same staged view; nested lines retain their own ordered visibility.
    let baseline = run.visible_blocks.clone();
    for k in kids {
        run.visible_blocks = baseline.clone();
        match walk_node(run, k) {
            Flow::Failed => { run.visible_blocks = baseline; return Flow::Failed; },
            Flow::Passed => any_passed = true,
            Flow::Running => {}
        }
    }
    run.visible_blocks = baseline;
    let any = run.group(&number).any;
    let out = !run.step.holds && !run.step.in_flight;
    if (any && any_passed) || (!any && out) {
        run.trace.push(format!("{number} ends: {}", if any { "a child passed, and it started holding nothing" } else { "the trade it guards is out" }));
        // Its children still listening stop, and say so: they move to `idle` (the manager's call, 6.4b).
        super::stop(run, id, &format!("its all {number} ended"));
        return Flow::Passed;
    }
    Flow::Running
}
