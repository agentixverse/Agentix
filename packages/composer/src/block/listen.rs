//! `listen`: reacts to new items on `on`. When its `pass` is true it passes, and with `notify` it adds a
//! note for the scout to the outbox (listen rules 1 and 2; sending it is build plan 6.7d).
//!
//! Spec: docs/reference/composer/blocks/listen.mdx.
use super::{Act, Run, State};
use crate::file::Refusal;
use crate::formula::Wants;
use crate::shapes::{Ask, TO_JOURNAL};
use crate::shell::{BlockShell, CheckCtx, KeepFormula, Settle, SettleInput, ShellHeader, ShellView, Turned};
use ego_tree::NodeId;
use serde_json::{json, Value};

pub struct ListenShell {
    pub header: ShellHeader,
    pub keep: Vec<KeepFormula>,
}

impl BlockShell for ListenShell {
    fn header(&self) -> &ShellHeader {
        &self.header
    }

    fn turn(&self, view: &ShellView<'_>) -> Turned {
        let block = view.block_json();
        let on = block.get("on").and_then(Value::as_str).unwrap_or("");
        let pass = block.get("pass").and_then(Value::as_str);
        match view.disarmed_listen(on, pass) {
            Some(false) => return Turned { act: Act::Hold("disarmed: in_test block".into()), notes: vec![] },
            Some(true) => {
                if !view.is_unsupplied(on) && !view.is_new(on) {
                    return Turned { act: Act::Hold(String::new()), notes: vec![] };
                }
            }
            None => {
                if !view.is_new(on) {
                    return Turned { act: Act::Hold(String::new()), notes: vec![] };
                }
                match pass.map(|p| view.formula(p, Wants::Bool)) {
                    None | Some(Ok(Value::Bool(true))) => {}
                    Some(Ok(_)) => return Turned { act: Act::Hold(String::new()), notes: vec![] },
                    Some(Err(why)) => return Turned { act: Act::CantSay { formula: pass.unwrap_or_default().to_string(), why }, notes: vec![] },
                }
            }
        }
        let mut notes = vec![];
        if block.get("notify") == Some(&Value::Bool(true)) {
            let bkey = view.block_key().to_string();
            let number = view.block_number().to_string();
            let mut content = json!({ "block": number, "id": bkey, "values": view.evidence() });
            if let Some(title) = view.node_title() {
                content["title"] = json!(title);
            }
            if let Some(directions) = block.get("directions") {
                content["directions"] = directions.clone();
            }
            let key = view.run_block_key(&number);
            let id_ = format!("journal.{}.block.notified.{}.{}", view.event_name(), view.mission_id(), view.run_block_key(&bkey));
            notes.push(Ask { id: id_, mission: view.mission_id(), block: key, block_id: Some(bkey), to: TO_JOURNAL.into(), body: json!({ "type": "block.notified", "content": content }) });
        }
        Turned { act: Act::Pass, notes }
    }

    fn settle(&self, view: &ShellView<'_>, input: SettleInput) -> Settle {
        match input {
            SettleInput::Reply(_) => Settle::Rest { to: State::Listening, why: "unexpected reply".into() },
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
    let turned = {
        let view = ShellView::for_block(run, id, &connections);
        let shell = ListenShell { header: ShellHeader::default(), keep: vec![] };
        shell.turn(&view)
    };
    run.noted(id, turned)
}
