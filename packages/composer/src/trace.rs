//! The trace of a cycle: one line per block that moved in it, for the side pane and the tests (runtime Fields,
//! "Trace"). A block in a coin's copy is labelled with its coin's word. What the runtime said that isn't a move (a
//! block that held and why, a late answer) goes in the notes, from the pass.
//!
//! Spec: docs/reference/composer/runtime.mdx, Fields ("Trace"); composer.trace.
use crate::block::{Mission, Props, State};
use crate::shapes::Line;
use crate::tree::{self, Node};
use ego_tree::Tree;
use std::collections::BTreeMap;
use std::rc::Rc;

/// Adds a line for each block of `after` whose state differs from `before`: from the state the cycle began in, to
/// the state it ends in. A block that moved twice in one cycle gets one line. `block` is the tree number, `id`
/// the stable id, and `coin` is set when the block is in a copy.
pub fn lines(tree: &Tree<Node>, before: &Mission, after: &Mission, out: &mut Vec<Line>) {
    moved(tree, &before.blocks, &after.blocks, after.id, None, out);
    let none = BTreeMap::new();
    for (word, coin) in &after.coins {
        let was = before.coins.get(word).map(|c| &c.blocks).unwrap_or(&none);
        moved(tree, was, &coin.blocks, after.id, Some(word.as_str()), out);
    }
}

fn moved(tree: &Tree<Node>, before: &BTreeMap<String, Rc<Props>>, after: &BTreeMap<String, Rc<Props>>, mission: i64, coin: Option<&str>, out: &mut Vec<Line>) {
    for (id, props) in after {
        let from = before.get(id).map(|p| p.state).unwrap_or(State::Idle);
        if from != props.state {
            let block = tree::by_key(tree, id).map(|n| n.value().number.clone()).unwrap_or_else(|| id.clone());
            out.push(Line {
                mission,
                block,
                id: Some(id.clone()),
                coin: coin.map(str::to_string),
                from,
                to: props.state,
            });
        }
    }
}
