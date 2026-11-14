//! `line`: its children run in order. When one passes, the next runs in the same pass, on the same snapshot,
//! until one doesn't pass or must ask (line rule 1; runtime rule 4). A branch of an `if`, and a node with no
//! type, run as a line. `each` (line rule 2) is 6.3's on the connection side, and its copies 6.6a's.
//!
//! Spec: docs/reference/composer/groups/line.mdx.
use super::{start, Flow};
use crate::block::Run;
use ego_tree::NodeId;

pub fn walk(run: &mut Run, id: NodeId) -> Flow {
    let kids: Vec<NodeId> = run.tree.get(id).unwrap().children().map(|c| c.id()).collect();
    let number = run.node(id).number.clone();
    loop {
        let at = run.group(&number).at;
        let Some(&child) = kids.get(at) else { return Flow::Passed };
        match super::walk(run, child) {
            Flow::Passed => {
                run.publish_line_child(child);
                run.group(&number).at = at + 1;
                match kids.get(at + 1) {
                    Some(&next) => start(run, next),
                    None => return Flow::Passed,
                }
            }
            other => return other,
        }
        if run.group(&number).done || run.group(&number).failed {
            return Flow::Running;
        }
    }
}
