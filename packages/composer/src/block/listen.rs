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
        // A note is a `block.notified` entry in the journal. It never wakes the scout, and nothing merges or drops it (agent-channel
        // rules 3 to 5, decision 27): the scout reads its notes when it wants.
        let node = run.node(id);
        let bkey = crate::tree::key(node).to_string();
        let number = node.number.clone();
        let mut content = json!({ "block": number, "id": bkey, "values": run.evidence(id) });
        if let Some(title) = &node.title {
            content["title"] = json!(title);
        }
        if let Some(directions) = block.get("directions") {
            content["directions"] = directions.clone();
        }
        let key = run.block_key(&number);
        let id_ = format!("journal.{}.block.notified.{}.{}", run.step.event, run.m.id, run.block_key(&bkey));
        let entry = Ask { id: id_, mission: run.m.id, block: key, block_id: Some(bkey), to: To::Journal, body: json!({ "type": "block.notified", "content": content }) };
        run.outbox.push(entry);
    }
    Act::Pass
}
