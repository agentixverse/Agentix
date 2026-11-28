//! `race`: every child starts listening at the same time; the first child to pass completes
//! the group and disarms all remaining sibling children (moving them to `idle`).
//!
//! Spec: `docs/reference/composer/groups/race.mdx`.
use super::{start as start_node, walk as walk_node, Flow};
use crate::block::{cross, Run};
use ego_tree::NodeId;

pub fn start(run: &mut Run, id: NodeId) {
    let kids: Vec<NodeId> = run.tree.get(id).unwrap().children().map(|c| c.id()).collect();
    for k in kids {
        start_node(run, k);
    }
}

pub fn walk(run: &mut Run, id: NodeId) -> Flow {
    let number = run.node(id).number.clone();
    let kids: Vec<NodeId> = run.tree.get(id).unwrap().children().map(|c| c.id()).collect();
    let total = kids.len();
    let mut ended_count = 0usize;
    let mut baseline = (run.visible_blocks.clone(), run.visible_coins.clone());
    for k in kids {
        (run.visible_blocks, run.visible_coins) = baseline.clone();
        let mark = run.set_log.len();
        let flow = walk_node(run, k);
        for w in &run.set_log[mark..] {
            cross(&mut baseline.0, &mut baseline.1, w);
        }
        match flow {
            Flow::Failed => {
                (run.visible_blocks, run.visible_coins) = baseline;
                return Flow::Failed;
            }
            Flow::Passed => {
                let winner = run.node(k).number.clone();
                (run.visible_blocks, run.visible_coins) = baseline;
                run.trace.push(format!("{number} race won by {winner}"));
                super::stop(run, id, &format!("its race {number} was won by {winner}"));
                return Flow::Passed;
            }
            Flow::Ended => {
                ended_count += 1;
            }
            Flow::Running => {}
        }
    }
    (run.visible_blocks, run.visible_coins) = baseline;
    if total > 0 && ended_count == total {
        run.trace.push(format!("{number} race ended: all lanes ended with no winner"));
        return Flow::Ended;
    }
    Flow::Running
}
