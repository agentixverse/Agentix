//! A block's store: written only by its own block, through `keep`, when it passes; read by any block,
//! through `$()` and `self` (blocks rules 5 and 7; strategy-file `keep`). At most 16 values, each at most
//! 1 KB of JSON (blocks "What is bounded"; decision 43).
//!
//! The mission's block states live in `block::Mission` (6.4b); 6.6a gives one per mission, here.
//!
//! Spec: docs/reference/composer/blocks/overview.mdx "Store and properties", "What is bounded", rules 5, 7, 12.
use crate::block::Run;
use crate::formula::Wants;
use ego_tree::NodeId;
use serde_json::Value;

/// A store holds at most this many values.
pub const STORE_VALUES: usize = 16;
/// Each value at most this many bytes of JSON.
pub const VALUE_BYTES: usize = 1024;

/// When a block passes: each `keep` formula is run on the pass's snapshot and written to its own store. A
/// formula that can't say, or a value over 1 KB, leaves that value as it was, and the trace says why.
pub fn keep(run: &mut Run, id: NodeId) {
    let number = run.node(id).number.clone();
    let Some(keep) = run.json(id).get("keep").and_then(Value::as_object).cloned() else { return };
    for (key, f) in keep.iter().take(STORE_VALUES) {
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
