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
    let key = crate::tree::key(run.node(id)).to_string();
    loop {
        let Some(at_id) = run.group(&key).at.clone() else { return Flow::Passed };
        let Some(pos) = kids.iter().position(|&c| crate::tree::key(run.node(c)) == at_id) else {
            return Flow::Passed;
        };
        let child = kids[pos];
        match super::walk(run, child) {
            Flow::Passed | Flow::Ended => {
                run.publish_line_child(child);
                let next_id = kids.get(pos + 1).map(|&n| crate::tree::key(run.node(n)).to_string());
                run.group(&key).at = next_id;
                match kids.get(pos + 1) {
                    Some(&next) => start(run, next),
                    None => return Flow::Passed,
                }
            }
            other => return other,
        }
        if run.group(&key).done || run.group(&key).failed {
            return if run.group(&key).ended { Flow::Ended } else { Flow::Running };
        }
    }
}
