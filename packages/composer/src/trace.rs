//! The trace of a cycle: one line per block that moved in it, for the side pane and the tests (runtime Fields,
//! "Trace"). A block in a coin's copy is labelled with its coin's word. What the runtime said that isn't a move (a
//! block that held and why, a late answer) goes in the notes, from the pass.
//!
//! Spec: docs/reference/composer/runtime.mdx, Fields ("Trace"); composer.trace.
use crate::block::{Mission, Props, State};
use crate::shapes::Line;
use std::collections::BTreeMap;
use std::rc::Rc;

/// Adds a line for each block of `after` whose state differs from `before`: from the state the cycle began in, to
/// the state it ends in. A block that moved twice in one cycle gets one line. A coin's copy of a block is labelled
/// `number@word`.
pub fn lines(before: &Mission, after: &Mission, out: &mut Vec<Line>) {
    moved(&before.blocks, &after.blocks, after.id, "", out);
    let none = BTreeMap::new();
    for (word, coin) in &after.coins {
        let was = before.coins.get(word).map(|c| &c.blocks).unwrap_or(&none);
        moved(was, &coin.blocks, after.id, &format!("@{word}"), out);
    }
}

fn moved(before: &BTreeMap<String, Rc<Props>>, after: &BTreeMap<String, Rc<Props>>, mission: i64, suffix: &str, out: &mut Vec<Line>) {
    for (number, props) in after {
        let from = before.get(number).map(|p| p.state).unwrap_or(State::Idle);
        if from != props.state {
            out.push(Line { mission, block: format!("{number}{suffix}"), from, to: props.state });
        }
    }
}
