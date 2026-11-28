//! The composer's shells: one shared header, `BlockShell`, `ConnectionShell`, and `ModifierShell` (6.7f).
//!
//! Each block (`logic`, `listen`, `order`) and connection (`value`, `room`, `function`, `trade`) implements
//! its role's shell trait. Groups (`line`, `if`, `all`, `each`) remain runtime walkers. The runtime owns
//! the store, `ShellView`, correlation, and commit-before-send.
//!
//! Spec: context/reports/6.7j.md, context/reports/6.7ij-master-review.md.
use crate::block::{Act, Deployment, Reply, Run, State, VenueGone};
use crate::connection::Connection;
use crate::cycle::{CoinOf, Held, Posted, Reads, Rounds, Snapshot};
use crate::file::Refusal;
use crate::formula::{Programs, Wants};
use crate::instance::Instance;
use crate::shapes::{Ask, DoorEvent};
use crate::tree::Node;
use ego_tree::{NodeId, Tree};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

/// Solved port types for a shell, filled by the runtime after the fixed-point solve.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Ports {
    pub takes: Value,
    pub gives_inside: Value,
    pub gives_outside: Value,
}

/// Shared metadata carried by every shell: its stable id, compiled CEL programs, reads, and solved ports.
#[derive(Clone, Debug, Default)]
pub struct ShellHeader {
    pub id: String,
    pub programs: Vec<String>,
    pub reads: Reads,
    pub ports: Ports,
}

impl ShellHeader {
    /// The type this shell gives inside its copy (or its own store for a block).
    pub fn gives(&self) -> &Value {
        &self.ports.gives_inside
    }
}

/// Context passed to a shell's save-time `check`.
pub struct CheckCtx<'a> {
    pub file: &'a Value,
    pub tree: &'a Tree<Node>,
    pub surface: &'a Value,
}

/// One `keep` entry as written: the store key and its CEL formula text.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct KeepFormula {
    pub key: String,
    pub text: String,
}

/// What a block's `turn` returns: its action and any side-channel journal notes.
pub struct Turned {
    pub act: Act,
    pub notes: Vec<Ask>,
}

/// Input to `BlockShell::settle`.
#[derive(Clone, Debug)]
pub enum SettleInput {
    Reply(Reply),
    /// The venue says a resting stop is gone (`overview rule 13`).
    Gone(VenueGone),
}

/// What `BlockShell::settle` returns to the runtime.
pub enum Settle {
    /// Scout said yes, or the door says the order stands or failed: pass, fail, or hold.
    Act(Act),
    /// A gone stop was replaced or noted; if `replaced` is `Some(ask)`, the runtime clears `placed`
    /// and pushes `ask` to `replaced` before applying `turned`.
    Gone { replaced: Option<String>, turned: Option<Turned>, note: Option<String> },
    /// The door has not yet said the order stands or failed. The block stays `waiting`.
    StayWaiting { note: String },
    /// Recorded, and not run again this pass (`Run.rested`).
    Rest { to: State, why: String },
}

/// Why an entry's covering stop price could not be resolved.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum StopGap {
    Hold(String),
    CantSay { formula: String, why: String },
    Fail(String),
}

/// A block (`logic`, `listen`, `order`) as a shell.
pub trait BlockShell {
    fn header(&self) -> &ShellHeader;
    fn turn(&self, view: &ShellView<'_>) -> Turned;
    fn settle(&self, view: &ShellView<'_>, input: SettleInput) -> Settle;
    fn check(&self, ctx: &CheckCtx<'_>) -> Vec<Refusal>;
    fn keep(&self) -> &[KeepFormula];
}

/// An external tool call requested by `ConnectionShell::gather`.
#[derive(Clone, Debug, PartialEq)]
pub struct Call {
    pub connection: String,
    pub tool: String,
    pub deadline_ms: i64,
    pub input: Value,
    pub job_words: Vec<String>,
}

/// Update to `Rounds` for one `wake: all` connection.
#[derive(Clone, Debug, Default)]
pub struct RoundsUpdate {
    pub open: Option<crate::connection::AllRound>,
    pub closed: Option<f64>,
}

/// Effects returned by `ConnectionShell::wake` for the runtime to apply.
#[derive(Clone, Debug, Default)]
pub struct WakeEffect {
    pub hold: Vec<(String, Value)>,
    pub missed: Vec<Value>,
    pub notes: Vec<String>,
    pub fresh: Vec<String>,
    pub sat_out: BTreeSet<String>,
    pub event: Option<String>,
    pub woke: bool,
    pub rounds_update: Option<RoundsUpdate>,
}

/// Effects returned by `ConnectionShell::answer` for the runtime to hold.
#[derive(Clone, Debug, Default)]
pub struct AnswerEffect {
    pub hold: Vec<(String, Value, i64)>,
}

/// Outcome of `ConnectionShell::receive` for a `DoorEvent`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Receive {
    /// No mission has this ask id. The runtime notes it and does not invent a block.
    Unknown,
    Recorded { mission: i64, note: Option<String> },
}

/// A connection (`value`, `room`, `function`, `trade`) as a shell.
pub trait ConnectionShell {
    fn header(&self) -> &ShellHeader;
    fn subscribe(&self) -> Vec<(String, u64)>;
    fn wake(&self, view: &ShellView<'_>) -> WakeEffect;
    fn gather(&self, view: &ShellView<'_>) -> Vec<Call>;
    fn answer(&self, view: &ShellView<'_>, value: Value, at: i64) -> AnswerEffect;
    fn send(&self, view: &ShellView<'_>, body: Value) -> Option<Ask>;
    fn receive(&self, view: &ShellView<'_>, event: &DoorEvent) -> Receive;
    fn value(&self, view: &ShellView<'_>, coin: Option<&str>) -> Option<Value>;
    fn check(&self, ctx: &CheckCtx<'_>) -> Vec<Refusal>;
    fn coins(&self) -> Option<&[Value]> { None }
    fn coin_rooms(&self) -> Vec<(String, Value)> { vec![] }
    fn copy_over(&self) -> Option<&str> { None }
    fn would_gather(&self, _woke: &BTreeSet<String>) -> bool { false }
}

/// 6.7f only. Nothing in 6.7j implements it. A modifier is the shell that takes a JSON input.
pub trait ModifierShell {
    fn header(&self) -> &ShellHeader;
    fn turn(&self, view: &ShellView<'_>, input: Value) -> Result<Value, String>;
}

/// Shared, read-only view handed to a shell for its turn, settle, or connection verb.
pub struct ShellView<'a> {
    pub run: Option<&'a Run<'a>>,
    pub node_id: Option<NodeId>,
    pub file: &'a Value,
    pub tree: &'a Tree<Node>,
    pub programs: &'a Programs,
    pub connections: &'a BTreeMap<String, Connection>,
    pub now: i64,
    pub rows: Option<&'a Snapshot>,
    pub posted: Option<&'a BTreeMap<String, Posted>>,
    pub ticks: Option<&'a BTreeMap<String, String>>,
    pub rounds: Option<&'a Rounds>,
    pub closed: Option<&'a BTreeMap<String, i64>>,
    pub answers: Option<&'a BTreeMap<String, Held>>,
    pub trade_answers: Option<&'a BTreeMap<String, (Vec<Value>, i64)>>,
    pub woke: Option<&'a BTreeSet<String>>,
    pub fresh: Option<&'a BTreeSet<String>>,
    pub missed: Option<&'a BTreeSet<String>>,
    pub each_over: Option<&'a BTreeSet<String>>,
    pub outside_reads: Option<&'a BTreeSet<String>>,
    pub snapshot: Option<&'a Snapshot>,
    pub coins: Option<&'a BTreeMap<String, Vec<CoinOf>>>,
    pub names: Option<&'a BTreeMap<String, Value>>,
    pub missions: Option<&'a BTreeMap<i64, Instance>>,
}

impl<'a> ShellView<'a> {
    /// Construct a view for a block inside a `Run` pass.
    pub fn for_block(
        run: &'a Run<'a>,
        node_id: NodeId,
        connections: &'a BTreeMap<String, Connection>,
    ) -> Self {
        Self {
            run: Some(run),
            node_id: Some(node_id),
            file: run.doc,
            tree: run.tree,
            programs: run.programs,
            connections,
            now: run.step.now,
            rows: None,
            posted: None,
            ticks: None,
            rounds: None,
            closed: None,
            answers: None,
            trade_answers: None,
            woke: None,
            fresh: None,
            missed: None,
            each_over: None,
            outside_reads: None,
            snapshot: None,
            coins: None,
            names: None,
            missions: None,
        }
    }

    /// Construct a view for a connection verb outside or across a cycle.
    pub fn for_connection(
        file: &'a Value,
        tree: &'a Tree<Node>,
        programs: &'a Programs,
        connections: &'a BTreeMap<String, Connection>,
        now: i64,
    ) -> Self {
        Self {
            run: None,
            node_id: None,
            file,
            tree,
            programs,
            connections,
            now,
            rows: None,
            posted: None,
            ticks: None,
            rounds: None,
            closed: None,
            answers: None,
            trade_answers: None,
            woke: None,
            fresh: None,
            missed: None,
            each_over: None,
            outside_reads: None,
            snapshot: None,
            coins: None,
            names: None,
            missions: None,
        }
    }

    /// Evaluate a CEL formula in this block's view.
    pub fn formula(&self, text: &str, wants: Wants) -> Result<Value, String> {
        let run = self.run.expect("block formula requires a Run view");
        let id = self.node_id.expect("block formula requires a node_id");
        run.formula(id, text, wants)
    }

    /// Whether a formula is disarmed by `in_test` (`Some(true)` = pass, `Some(false)` = block, `None` = evaluate).
    pub fn disarmed_formula(&self, text: &str) -> Option<bool> {
        self.run.and_then(|r| r.disarmed_formula(text))
    }

    /// Whether a `listen` block (its `on` connection plus optional `pass` formula) is disarmed by `in_test`.
    pub fn disarmed_listen(&self, on: &str, pass: Option<&str>) -> Option<bool> {
        let run = self.run?;
        if run.step.unsupplied.is_empty() {
            return None;
        }
        let mut reads: Vec<&str> = Vec::new();
        if !on.is_empty() {
            reads.push(on);
        }
        let compiled = pass.and_then(|p| run.programs.get(p).ok());
        if let Some(f) = compiled.as_ref() {
            reads.extend(f.reads.iter().map(String::as_str));
        }
        run.disarmed_reads(reads)
    }

    /// Whether a connection name is in the test's unsupplied set.
    pub fn is_unsupplied(&self, name: &str) -> bool {
        self.run.is_some_and(|r| r.is_unsupplied(name))
    }

    /// This block's JSON in the strategy file.
    pub fn block_json(&self) -> &'a Value {
        let run = self.run.expect("block_json requires a Run view");
        let id = self.node_id.expect("block_json requires a node_id");
        run.json(id)
    }

    /// This block's tree number.
    pub fn block_number(&self) -> &'a str {
        let run = self.run.expect("block_number requires a Run view");
        let id = self.node_id.expect("block_number requires a node_id");
        &run.node(id).number
    }

    /// This block's stable id.
    pub fn block_key(&self) -> &'a str {
        let run = self.run.expect("block_key requires a Run view");
        let id = self.node_id.expect("block_key requires a node_id");
        crate::tree::key(run.node(id))
    }

    /// This block's `Props` in the current pass.
    pub fn block_active(&self) -> bool {
        let run = self.run.expect("block_active requires a Run view");
        let key = self.block_key();
        run.m.blocks.get(key).is_none_or(|p| p.active)
    }

    pub fn deployment(&self) -> Deployment {
        self.run.map_or(Deployment::Deployed, |r| r.step.deployment)
    }

    pub fn holds_error(&self) -> Option<&'a str> {
        self.run.and_then(|r| r.step.holds_error.as_deref())
    }

    pub fn holds_coin(&self, word: &str) -> bool {
        self.run.is_some_and(|r| r.holds_coin(word))
    }

    pub fn coin_word(&self) -> String {
        let run = self.run.expect("coin_word requires a Run view");
        let id = self.node_id.expect("coin_word requires a node_id");
        match &run.coin {
            Some(copy) => copy.word.clone(),
            None => crate::check::pair_word(run.doc, run.node(id)),
        }
    }

    pub fn coin_assets(&self) -> Option<&'a Value> {
        self.run.and_then(|r| r.coin.as_ref().map(|c| &c.assets))
    }

    pub fn is_unknown_open(&self, coin: &str) -> bool {
        self.run.is_some_and(|r| r.step.unknown_opens.contains(coin))
    }

    pub fn is_new(&self, conn: &str) -> bool {
        self.run.is_some_and(|r| r.step.new.contains(conn))
    }

    pub fn event_name(&self) -> &'a str {
        self.run.map_or("", |r| r.step.event.as_str())
    }

    pub fn mission_id(&self) -> i64 {
        self.run.map_or(0, |r| r.m.id)
    }

    pub fn node_title(&self) -> Option<&'a str> {
        let run = self.run?;
        let id = self.node_id?;
        run.node(id).title.as_deref()
    }

    pub fn evidence(&self) -> Value {
        let run = self.run.expect("evidence requires a Run view");
        let id = self.node_id.expect("evidence requires a node_id");
        run.evidence(id)
    }

    pub fn run_block_key(&self, s: &str) -> String {
        let run = self.run.expect("run_block_key requires a Run view");
        run.block_key(s)
    }

    pub fn pair_word(&self) -> String {
        let run = self.run.expect("pair_word requires a Run view");
        let id = self.node_id.expect("pair_word requires a node_id");
        crate::check::pair_word(run.doc, run.node(id))
    }

    /// The covering stop's trigger price for `entry` (by stable id), or why it can't be worked out
    /// (overview rule 12). `Ok(None)` when this entry carries its own `stop_loss`.
    pub fn stop_price(&self, entry_id: &str) -> Result<Option<Value>, StopGap> {
        let run = self.run.expect("stop_price requires a Run view");
        let Some(entry_ref) = crate::tree::by_key(self.tree, entry_id) else {
            return Err(StopGap::Fail("the entry is not in the tree".into()));
        };
        let id = entry_ref.id();
        let fields = run.json(id).get("fields");
        if fields.and_then(|f| f.get("stop_loss")).is_some() {
            return Ok(None);
        }
        let coin = match &run.coin {
            Some(copy) => Some(copy.assets.clone()),
            None => crate::check::coins(run.doc, entry_ref).into_iter().next(),
        };
        let stop = match crate::check::find_stop(run.doc, run.tree, id, coin.as_ref()) {
            crate::check::Found::Stop(stop) => stop.id(),
            found => {
                // App-side exit only (e.g. swap-only DEX with `logic` -> `order { type: "close" }`):
                // no venue stop trigger price is required before sending the entry.
                if crate::check::find_close(run.doc, run.tree, id, coin.as_ref()).is_some() {
                    return Ok(None);
                }
                return Err(StopGap::Hold(
                    crate::check::gap(&found, coin.as_ref()).unwrap_or_default(),
                ));
            }
        };
        let price = run
            .json(stop)
            .get("fields")
            .and_then(crate::check::stop_trigger_field)
            .cloned()
            .unwrap_or(Value::Null);
        match crate::block::order::resolve_value(run, stop, &price, "trigger_price") {
            Ok(v) => Ok(Some(v)),
            Err((true, formula, why)) => Err(StopGap::CantSay {
                formula,
                why: format!("the entry's stop price can't be worked out: {why}"),
            }),
            Err((false, _, why)) => Err(StopGap::Fail(why)),
        }
    }
}
