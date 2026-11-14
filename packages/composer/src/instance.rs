//! A block's store: written only by its own block, through `keep`, when it passes; read by any block,
//! through `$()` and `self` (blocks rules 5 and 7; strategy-file `keep`). At most 64 values, each at most
//! 1 MiB of JSON (blocks "What is bounded"; decision 43).
//!
//! One mission of a program, with its block states and stores (missions.6, missions.8): `Instance`, one per
//! `mission` event, many per program. Its fills are what the door has said of its orders, so whether it holds
//! anything is worked out here, from the mission's own door events (runtime Fields, Step).
//!
//! Spec: docs/reference/composer/blocks/overview.mdx "Store and properties", "What is bounded", rules 5, 7, 12;
//! docs/reference/composer/missions.mdx rules 6, 8 and 11.
use crate::block::{Mission, Run, State};
use crate::formula::Wants;
use crate::shapes::To;
use crate::tree::Node;
use ego_tree::{NodeId, Tree};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

/// A store holds at most this many values (decision 43).
pub const STORE_VALUES: usize = 64;
/// Each value at most this many bytes of JSON: 1 MiB (decision 43).
pub const VALUE_BYTES: usize = 1024 * 1024;

/// When a block passes: each `keep` formula is run on the pass's snapshot and written to its own store. A
/// formula that can't say, or a value over 1 MiB, leaves that value as it was, and the trace says why.
pub fn keep(run: &mut Run, id: NodeId) {
    let number = run.node(id).number.clone();
    let Some(keep) = run.json(id).get("keep").and_then(Value::as_object).cloned() else { return };
    for (at, (key, f)) in keep.iter().enumerate() {
        if at >= STORE_VALUES {
            run.trace.push(format!("{number} can't keep {key}: a store holds {STORE_VALUES} values"));
            continue;
        }
        let Some(text) = f.as_str() else { continue };
        match run.formula(id, text, Wants::Any) {
            Ok(v) if v.to_string().len() > VALUE_BYTES => run.trace.push(format!("{number} can't keep {key}: {} bytes of JSON, over {VALUE_BYTES}", v.to_string().len())),
            Ok(v) => {
                let store = &mut run.props(&number).store;
                if !store.is_object() {
                    *store = Value::Object(Default::default());
                }
                store[key.as_str()] = v;
            }
            Err(why) => run.trace.push(format!("{number} can't keep {key}: {why}")),
        }
    }
}

/// What the door has filled for one of the mission's orders, by the ask's id: the order's side, and how much
/// has filled so far, in the base's smallest unit. The door says the total each time, so it replaces.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct Fill {
    pub side: String,
    pub filled: String,
}

/// One mission's blocks and stores, and its fills.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Instance {
    pub mission: Mission,
    pub fills: BTreeMap<String, Fill>,
}

/// Every mission of a program, by its id. The ids come from the host's `mission` events, so the order they
/// were started in is the order they run in.
pub type Instances = BTreeMap<i64, Instance>;

impl Instance {
    /// A mission that has started: every block idle, nothing filled.
    pub fn new(id: i64, tree: &Tree<Node>) -> Self {
        Instance { mission: Mission::new(id, tree), fills: BTreeMap::new() }
    }

    /// Whether fills show a holding; an unreadable or overflowing amount is not evidence of being flat.
    pub fn holds(&self) -> Result<bool, String> {
        let mut net = 0i128;
        for (id, fill) in &self.fills {
            let qty: i128 = fill.filled.parse().map_err(|_| format!("fill {id} has an unreadable amount"))?;
            let delta = if fill.side == "buy" { qty } else { qty.checked_neg().ok_or("fill amount overflow")? };
            net = net.checked_add(delta).ok_or("fill total overflow")?;
        }
        Ok(net > 0)
    }

    /// Whether something of the mission's is at the door and not yet settled (runtime Step, "in_flight").
    pub fn in_flight(&self) -> bool {
        let waiting = |p: &crate::block::Props| p.state == State::Waiting && p.out.as_ref().is_some_and(|o| o.to == To::Door);
        self.mission.blocks.values().chain(self.mission.coins.values().flat_map(|coin| coin.blocks.values())).any(|p| waiting(p))
    }
}
