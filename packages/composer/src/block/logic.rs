//! `logic`: runs its `pass`; `true` passes, and a guard that isn't true or false is "can't say", which holds
//! the block where it is (logic rules 1 and 2). With `asks_scout` or `asks_user` it asks, and waits.
//!
//! Spec: docs/reference/composer/blocks/logic.mdx, "Fields" and rules 1, 2, 4.
use super::{Act, Reply, Run, State};
use crate::file::Refusal;
use crate::formula::Wants;
use crate::shapes::TO_SCOUT;
use crate::shell::{BlockShell, CheckCtx, KeepFormula, Settle, SettleInput, ShellHeader, ShellView, Turned};
use ego_tree::NodeId;
use serde_json::{json, Value};

pub struct LogicShell {
    pub header: ShellHeader,
    pub keep: Vec<KeepFormula>,
}

impl BlockShell for LogicShell {
    fn header(&self) -> &ShellHeader {
        &self.header
    }

    fn turn(&self, view: &ShellView<'_>) -> Turned {
        let block = view.block_json();
        if let Some(pass) = block.get("pass").and_then(Value::as_str) {
            match view.disarmed_formula(pass) {
                Some(true) => {}
                Some(false) => return Turned { act: Act::Hold("disarmed: in_test block".into()), notes: vec![] },
                None => match view.formula(pass, Wants::Bool) {
                    Ok(Value::Bool(true)) => {}
                    Ok(_) => return Turned { act: Act::Hold(String::new()), notes: vec![] },
                    Err(why) => return Turned { act: Act::CantSay { formula: pass.to_string(), why }, notes: vec![] },
                },
            }
        }
        let directions = block.get("directions").cloned().unwrap_or(Value::Null);
        if block.get("asks_scout").and_then(Value::as_str).is_some() {
            let mut content = json!({ "block": view.block_number(), "values": view.evidence(), "to": "scout" });
            if let Some(title) = view.node_title() {
                content["title"] = json!(title);
            }
            if !directions.is_null() {
                content["directions"] = directions;
            }
            return Turned { act: Act::Ask(TO_SCOUT.into(), json!({ "type": "block.asked", "content": content })), notes: vec![] };
        }
        if block.get("asks_user").is_some() {
            // A block asking you is the same `block.asked` entry the scout gets, with `to: "user"`
            // (agent-channel rule 10): the deadline is stamped on it, and the host journals it.
            let mut content = json!({ "block": view.block_number(), "values": view.evidence(), "to": "user" });
            if let Some(title) = view.node_title() {
                content["title"] = json!(title);
            }
            if !directions.is_null() {
                content["directions"] = directions;
            }
            return Turned { act: Act::Ask(crate::shapes::TO_USER.into(), json!({ "type": "block.asked", "content": content })), notes: vec![] };
        }
        Turned { act: Act::Pass, notes: vec![] }
    }

    fn settle(&self, view: &ShellView<'_>, input: SettleInput) -> Settle {
        match input {
            SettleInput::Reply(Reply::Scout { yes: true, .. }) => Settle::Act(Act::Pass),
            SettleInput::Reply(Reply::Scout { yes: false, .. }) => {
                Settle::Rest { to: State::Listening, why: "the scout said no".into() }
            }
            SettleInput::Reply(Reply::Door { .. }) => Settle::StayWaiting {
                note: format!("{} waits: unexpected door reply", view.block_number()),
            },
            SettleInput::Gone(gone) => {
                let label = view.run_block_key(view.block_number());
                Settle::Gone {
                    replaced: None,
                    turned: None,
                    note: Some(format!("{label}: the venue says its order is gone ({}), but it isn't a stop: nothing is placed again", gone.ask)),
                }
            }
        }
    }

    fn check(&self, _ctx: &CheckCtx<'_>) -> Vec<Refusal> {
        vec![]
    }

    fn keep(&self) -> &[KeepFormula] {
        &self.keep
    }
}

pub fn turn(run: &mut Run, id: NodeId) -> Act {
    let connections = std::collections::BTreeMap::new();
    let view = ShellView::for_block(run, id, &connections);
    let shell = LogicShell { header: ShellHeader::default(), keep: vec![] };
    shell.turn(&view).act
}
