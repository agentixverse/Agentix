//! `logic`: runs its `pass`; `true` passes, and a guard that isn't true or false is "can't say", which holds
//! the block where it is (logic rules 1 and 2). With `asks_scout` or `asks_user` it asks, and waits.
//!
//! Spec: docs/reference/composer/blocks/logic.mdx, "Fields" and rules 1, 2, 4.
use super::{Act, Run};
use crate::formula::Wants;
use crate::shapes::To;
use ego_tree::NodeId;
use serde_json::{json, Value};

pub fn turn(run: &mut Run, id: NodeId) -> Act {
    let block = run.json(id);
    if let Some(pass) = block.get("pass").and_then(Value::as_str) {
        match run.formula(id, pass, Wants::Bool) {
            Ok(Value::Bool(true)) => {}
            Ok(_) => return Act::Hold(String::new()),
            Err(why) => return Act::CantSay { formula: pass.to_string(), why },
        }
    }
    let directions = block.get("directions").cloned().unwrap_or(Value::Null);
    if block.get("asks_scout").and_then(Value::as_str).is_some() {
        // The question the scout reads: the block's number and title, its directions, the values it read, and its deadline
        // (agent-channel, "What a message carries"; the deadline is set when the ask is made). The scout reads the block's
        // fields for the name it fills.
        let node = run.node(id);
        let mut content = json!({ "block": node.number, "values": run.evidence(id), "to": "scout" });
        if let Some(title) = &node.title {
            content["title"] = json!(title);
        }
        if !directions.is_null() {
            content["directions"] = directions;
        }
        return Act::Ask(To::Scout, json!({ "type": "block.asked", "content": content }));
    }
    if block.get("asks_user").is_some() {
        return Act::Ask(To::Scout, json!({ "asks": "go", "of": "user", "directions": directions }));
    }
    Act::Pass
}
