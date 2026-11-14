//! `listen`: reacts to new items on `on`. When its `pass` is true it passes, and with `notify` it adds a
//! note for the scout to the outbox (listen rules 1 and 2; sending it is build plan 6.7d).
//!
//! Spec: docs/reference/composer/blocks/listen.mdx.
use super::{Act, Run};
use crate::formula::Wants;
use crate::shapes::{Ask, To};
use ego_tree::NodeId;
use serde_json::{json, Value};

pub fn turn(run: &mut Run, id: NodeId) -> Act {
    let block = run.json(id);
    let on = block.get("on").and_then(Value::as_str).unwrap_or("");
    if !run.step.new.contains(on) {
        return Act::Hold(String::new());
    }
    let pass = block.get("pass").and_then(Value::as_str);
    match pass.map(|p| run.formula(id, p, Wants::Bool)) {
        None | Some(Ok(Value::Bool(true))) => {}
        Some(Ok(_)) => return Act::Hold(String::new()),
        Some(Err(why)) => return Act::CantSay { formula: pass.unwrap_or_default().to_string(), why },
    }
    if block.get("notify") == Some(&Value::Bool(true)) {
        let number = run.node(id).number.clone();
        let tries = run.props(&number).runs as u32;
        let ask = Ask { id: run.ask_id(&number, tries), mission: run.m.id, block: run.block_key(&number), to: To::Scout, body: json!({ "notify": true, "on": on, "directions": block.get("directions").cloned().unwrap_or(Value::Null) }) };
        run.outbox.push(ask);
    }
    Act::Pass
}
