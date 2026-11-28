//! `each` (line rule 2; connections rules 8, 10 and 12): a group that runs one copy of itself per coin on a
//! connection. Each copy has its own block states and groups, so one coin's breakout never moves another's. The
//! copies run in the order of the connection's assets. The group passes when every copy has passed; a copy that
//! fails fails the group.
//!
//! Spec: docs/reference/composer/groups/line.mdx rule 2; connections.mdx rules 8, 10 and 12.
use super::{start_group, walk_group, Flow};
use crate::block::{self, CoinCopy, Run};
use ego_tree::NodeId;
use std::rc::Rc;

/// The copies of a group's connection, in the order of its assets. A pass gives them; a coin the pass gave none has
/// no copy, and so nothing runs for it.
fn coins_of(run: &Run, id: NodeId) -> Vec<Rc<CoinCopy>> {
    let connection = run.node(id).each.clone().unwrap_or_default();
    run.step.coins.get(&connection).cloned().unwrap_or_default()
}

/// Starts every copy: each coin's group begins again from its first block.
pub fn start(run: &mut Run, id: NodeId) {
    for coin in coins_of(run, id) {
        run.enter(coin);
        start_group(run, id);
        run.leave();
    }
}

/// One turn for every copy. A copy's `no_return` locks its own blocks, and no other coin's.
pub fn walk(run: &mut Run, id: NodeId) -> Flow {
    let (mut failed, mut all_passed) = (false, true);
    for coin in coins_of(run, id) {
        // A coin that sat an `all` round out doesn't run this cycle (connections rule 9).
        if run.step.sat_out.contains(&coin.word) {
            all_passed = false;
            continue;
        }
        run.enter(coin);
        match walk_group(run, id) {
            Flow::Failed => failed = true,
            Flow::Running => all_passed = false,
            Flow::Passed | Flow::Ended => {}
        }
        super::lock_before(run);
        run.leave();
    }
    if failed {
        Flow::Failed
    } else if all_passed {
        Flow::Passed
    } else {
        Flow::Running
    }
}

/// The settle of every copy a pass has started: its replies, deadlines and `ttl`, as the main pass's are settled.
pub fn settle(run: &mut Run) {
    let coins: Vec<Rc<CoinCopy>> = run.step.coins.values().flatten().cloned().collect();
    for coin in coins {
        if !run.m.coins.contains_key(&coin.word) {
            continue;
        }
        run.enter(coin);
        block::settle(run);
        run.leave();
    }
}
