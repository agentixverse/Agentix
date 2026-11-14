//! A block's properties and its seven states, and what moves them (blocks "Properties", "States", rules 8,
//! 13 to 16; the state machine's "Block"). The three kinds are one file each: `logic`, `listen`, `order`.
//!
//! The groups (`crate::group`) walk the tree once per pass and hand each block its turn here. A block's turn
//! gives an `Act`: nothing yet, it passes, or it asks the door or the scout. Answers, deadlines and `ttl` are
//! settled before the walk, in `settle`.
//!
//! Spec: docs/reference/composer/blocks/overview.mdx; logic.mdx; listen.mdx; order.mdx;
//! docs/reference/laws/state-machine.mdx "Block"; docs/reference/composer/runtime.mdx rules 3, 4, 8, 9;
//! docs/reference/composer/overview.mdx rules 16, 17.
pub mod listen;
pub mod logic;
pub mod order;

use crate::formula::{self, Wants};
use crate::shapes::{Ask, DoorStatus, To};
use crate::tree::Node;
use ego_tree::{NodeId, Tree};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

/// Where a block is in its life (blocks "States").
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum State {
    #[default]
    Idle,
    Listening,
    Waiting,
    Passed,
    Spent,
    Locked,
    Failed,
}

impl State {
    pub fn word(self) -> &'static str {
        match self {
            State::Idle => "idle",
            State::Listening => "listening",
            State::Waiting => "waiting",
            State::Passed => "passed",
            State::Spent => "spent",
            State::Locked => "locked",
            State::Failed => "failed",
        }
    }
}

/// An ask that is out, while its block is `waiting`.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Out {
    pub id: String,
    pub to: To,
    /// `None` for a block that gives no `ask`: rule 17 refuses it at save (6.4c), so it never times out here.
    pub deadline_at: Option<i64>,
}

/// What a block shows while it runs, and what the runtime keeps to move it.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Props {
    pub state: State,
    pub active: bool,
    pub runs: u64,
    /// The time of the event that last passed it.
    pub passed_at: Option<i64>,
    /// What it keeps (`keep` is build plan 6.4c).
    pub store: Value,
    pub out: Option<Out>,
    /// The try its ask is on, from 0: a retry is a new try, so a new id (runtime rule 8).
    pub tries: u32,
    /// When it first listened, for `ttl`.
    pub since: Option<i64>,
}

impl Default for Props {
    fn default() -> Self {
        Props { state: State::Idle, active: true, runs: 0, passed_at: None, store: json!({}), out: None, tries: 0, since: None }
    }
}

/// A group's place: where a `line` is, which branch an `if` runs, how an `all` ends.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct GroupProps {
    pub started: bool,
    pub done: bool,
    pub failed: bool,
    /// A line's (or a branch's) child whose turn it is.
    pub at: usize,
    /// An `if`'s branch.
    pub branch: Option<usize>,
    /// An `if`'s next branch, idle until the old branch's sells land (if rule 4).
    pub closing: Option<usize>,
    /// An `all` that started holding nothing ends when any child passes (all rule 2).
    pub any: bool,
}

/// One mission's blocks and groups, by number. Every mission keeps its own (state machine "Block").
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct Mission {
    pub id: i64,
    pub blocks: BTreeMap<String, Props>,
    pub groups: BTreeMap<String, GroupProps>,
}

impl Mission {
    /// A new mission starts every block `idle`.
    pub fn new(id: i64, tree: &Tree<Node>) -> Self {
        let mut m = Mission { id, ..Default::default() };
        for n in crate::tree::in_order(tree) {
            if is_block(n.value()) {
                m.blocks.insert(n.value().number.clone(), Props::default());
            }
        }
        m
    }
    pub fn state(&self, number: &str) -> State {
        self.blocks.get(number).map(|p| p.state).unwrap_or_default()
    }
}

pub fn is_block(n: &Node) -> bool {
    matches!(n.kind.as_deref(), Some("logic" | "listen" | "order"))
}

/// An answer to an ask, as its event brings it.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "from", rename_all = "snake_case")]
pub enum Reply {
    /// The door's word (shapes `DoorEvent`): `filled` is how much has filled so far.
    Door { ask: String, status: DoorStatus, #[serde(default)] filled: Option<String>, #[serde(default)] reason: Option<String> },
    /// The scout's (or your) yes or no, and the value it picked.
    Scout { ask: String, yes: bool, #[serde(default)] value: Option<Value> },
}

/// What one pass is given: the event, its time, the snapshot of every name, and the mission's holdings.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Step {
    pub event: String,
    /// Milliseconds: the event's time. The composer never reads the wall clock (runtime rule 10).
    pub now: i64,
    /// Each connection's names (connections "The four names"). One that can't say is left out.
    pub names: BTreeMap<String, Value>,
    /// The connections with new items this cycle, for `listen`'s `on`.
    pub new: BTreeSet<String>,
    pub replies: Vec<Reply>,
    /// The mission's fills show it holds something of what it traded.
    pub holds: bool,
    /// Something of the mission's is at the door, not yet settled.
    pub in_flight: bool,
}

/// A block's turn: nothing yet, it passes, or it asks.
pub enum Act {
    Hold(String),
    Pass,
    Ask(To, Value),
    /// The values it would ask with are wrong: it fails, by its catch.
    Fail(String),
}

/// A pass over the tree: what it reads (as it stood when the pass began, rule 13), what it moves, and what
/// goes out at commit.
pub struct Run<'a> {
    pub doc: &'a Value,
    pub tree: &'a Tree<Node>,
    pub step: &'a Step,
    /// The mission as the pass began: every block reads the properties as they stood then (rule 13).
    pub before: Mission,
    pub m: &'a mut Mission,
    /// The sets made in this pass, applied at commit: (tree index, by, selector, property, value).
    pub sets: Vec<(usize, String, String, String, Value)>,
    /// Blocks with `no_return` that passed.
    pub no_return: Vec<String>,
    pub outbox: Vec<Ask>,
    pub trace: Vec<String>,
    /// Blocks an answer sent back to `listening` or `idle` this pass: they wait for their next event, so
    /// a no isn't asked again at once.
    pub rested: BTreeSet<String>,
}

impl<'a> Run<'a> {
    pub fn node(&self, id: NodeId) -> &'a Node {
        self.tree.get(id).expect("the node is in the tree").value()
    }
    /// The file's JSON for a node.
    pub fn json(&self, id: NodeId) -> &'a Value {
        let tree: &'a Tree<Node> = self.tree;
        let pointer = &tree.get(id).expect("the node is in the tree").value().pointer;
        self.doc.pointer(pointer).unwrap_or(&Value::Null)
    }
    pub fn props(&mut self, number: &str) -> &mut Props {
        self.m.blocks.entry(number.to_string()).or_default()
    }
    pub fn group(&mut self, number: &str) -> &mut GroupProps {
        self.m.groups.entry(number.to_string()).or_default()
    }
    pub fn moved(&mut self, number: &str, to: State, why: &str) {
        let now = self.step.now;
        let p = self.props(number);
        let from = p.state;
        p.state = to;
        if to == State::Listening && p.since.is_none() {
            p.since = Some(now);
        }
        self.trace.push(format!("{number} {} → {}: {why}", from.word(), to.word()));
    }

    /// Runs a formula on the pass's snapshot: every name, `self`, and the blocks each `$()` finds, as they
    /// stood when the pass began. `Err` is "can't say".
    pub fn formula(&self, id: NodeId, text: &str, wants: Wants) -> Result<Value, String> {
        let f = formula::compile(text)?;
        let mut names = self.step.names.clone();
        if f.reads.contains("self") {
            names.insert("self".into(), self.value_of(id));
        }
        let mut items = vec![];
        for s in &f.selectors {
            let found = crate::select::find(self.tree, &crate::select::parse(s)?, &self.snapshot());
            let at: BTreeMap<&str, NodeId> = crate::tree::in_order(self.tree).map(|n| (n.value().number.as_str(), n.id())).collect();
            items.push(Value::Array(found.iter().filter_map(|n| at.get(n.as_str())).map(|i| self.value_of(*i)).collect()));
        }
        f.run(&names, &items, wants)
    }

    /// A block as a formula reads it (formula::block_schema).
    pub fn value_of(&self, id: NodeId) -> Value {
        let n = self.node(id);
        let p = self.before.blocks.get(&n.number).cloned().unwrap_or_default();
        let mut v = json!({
            "number": n.number, "type": n.kind, "tags": n.tags, "state": p.state.word(),
            "active": p.active, "runs": p.runs, "store": p.store,
        });
        if let Some(t) = &n.title {
            v["title"] = json!(t);
        }
        if let Some(at) = p.passed_at {
            v["passed_at"] = json!(at);
        }
        v
    }

    /// The selector engine's view, as the pass began (rule 13).
    pub fn snapshot(&self) -> crate::select::Snapshot {
        self.before
            .blocks
            .iter()
            .map(|(n, p)| {
                let mut at = std::collections::HashMap::new();
                at.insert("state".to_string(), p.state.word().to_string());
                at.insert("active".to_string(), p.active.to_string());
                at.insert("runs".to_string(), p.runs.to_string());
                if let Some(t) = p.passed_at {
                    at.insert("passed_at".to_string(), t.to_string());
                }
                (n.clone(), at)
            })
            .collect()
    }

    /// Every ask's id is a hash of the mission, the block's address, the event's id and the try (runtime
    /// rule 8): FNV-1a, 64 bits.
    pub fn ask_id(&self, number: &str, tries: u32) -> String {
        let text = format!("{}\u{1f}{number}\u{1f}{}\u{1f}{tries}", self.m.id, self.step.event);
        let mut h: u64 = 0xcbf29ce484222325;
        for b in text.bytes() {
            h ^= b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
        format!("ask_{h:016x}")
    }

    /// Starts a block: `listening` when its `bound` allows another pass, else `spent` (blocks "States";
    /// composer rule 16). A `locked` or `spent` block stays where it is.
    pub fn start_block(&mut self, id: NodeId) {
        let number = self.node(id).number.clone();
        let p = self.props(&number).clone();
        if matches!(p.state, State::Locked | State::Spent | State::Waiting | State::Listening) {
            return;
        }
        if bound_allows(self.json(id).get("bound"), &p, self.step.now) {
            self.props(&number).tries = 0;
            self.moved(&number, State::Listening, "its turn came");
        } else {
            self.moved(&number, State::Spent, "its bound is used up");
        }
    }

    /// A block's turn in the walk. `true` when it has passed.
    pub fn turn(&mut self, id: NodeId) -> bool {
        let number = self.node(id).number.clone();
        if matches!(self.props(&number).state, State::Idle) && !self.rested.contains(&number) {
            self.start_block(id);
        }
        let p = self.props(&number).clone();
        if p.state == State::Passed {
            return true;
        }
        if p.state != State::Listening || self.rested.contains(&number) {
            return false;
        }
        // A block switched off doesn't run (rule 6); it reads `active` as the pass began (rule 13).
        if !self.before.blocks.get(&number).map(|b| b.active).unwrap_or(true) || !p.active {
            return false;
        }
        // `cooldown`: no pass again until it has run out since the last.
        if let (Some(cd), Some(last)) = (self.json(id).get("bound").and_then(|b| b.get("cooldown")).and_then(Value::as_str).and_then(crate::connection::ms_of), p.passed_at) {
            if (self.step.now - last) < cd as i64 {
                return false;
            }
        }
        let act = match self.node(id).kind.as_deref() {
            Some("logic") => logic::turn(self, id),
            Some("listen") => listen::turn(self, id),
            Some("order") => order::turn(self, id),
            _ => Act::Hold("not a block".into()),
        };
        match act {
            Act::Hold(why) => {
                if !why.is_empty() {
                    self.trace.push(format!("{number} holds: {why}"));
                }
                false
            }
            Act::Pass => {
                self.pass(id);
                true
            }
            Act::Fail(why) => {
                self.catch(id, &why);
                false
            }
            Act::Ask(to, body) => {
                let tries = self.props(&number).tries;
                let id_ = self.ask_id(&number, tries);
                let deadline_at = self.json(id).get("ask").and_then(|a| a.get("deadline")).and_then(Value::as_str).and_then(crate::connection::ms_of).map(|ms| self.step.now + ms as i64);
                self.outbox.push(Ask { id: id_.clone(), mission: self.m.id, block: number.clone(), to, body });
                self.props(&number).out = Some(Out { id: id_, to, deadline_at });
                self.moved(&number, State::Waiting, if to == To::Door { "asked the door" } else { "asked the scout" });
                false
            }
        }
    }

    /// It passes: its runs, the event, its sets for commit, and `no_return`.
    pub fn pass(&mut self, id: NodeId) {
        let number = self.node(id).number.clone();
        let (now, index) = (self.step.now, crate::tree::in_order(self.tree).position(|n| n.id() == id).unwrap_or(0));
        let p = self.props(&number);
        p.runs += 1;
        p.passed_at = Some(now);
        p.out = None;
        self.moved(&number, State::Passed, "it passed");
        // Only its own block writes its store, when it passes (blocks rule 5).
        crate::instance::keep(self, id);
        let block = self.json(id);
        for set in block.get("on_pass").and_then(Value::as_array).into_iter().flatten() {
            let (s, prop) = (set.get(0).and_then(Value::as_str).unwrap_or(""), set.get(1).and_then(Value::as_str).unwrap_or(""));
            self.sets.push((index, number.clone(), s.into(), prop.into(), set.get(2).cloned().unwrap_or(Value::Null)));
        }
        if block.get("no_return") == Some(&Value::Bool(true)) {
            self.no_return.push(number);
        }
    }

    /// A failed ask, by its catch (blocks "States", `failed`; composer rule 17). `retry` listens again with
    /// a new try; `back` sends its line to the named block; `end_group` ends its group; `up`, and a retry
    /// with none left, fail its group and every group above it, up to the scout.
    pub fn catch(&mut self, id: NodeId, why: &str) {
        let number = self.node(id).number.clone();
        self.props(&number).out = None;
        self.moved(&number, State::Failed, why);
        let catch = self.json(id).get("ask").and_then(|a| a.get("catch")).cloned().unwrap_or(json!("up"));
        let tries = self.props(&number).tries;
        if let Some(n) = catch.get("retry").and_then(Value::as_u64) {
            if (tries as u64) < n {
                self.props(&number).tries = tries + 1;
                self.moved(&number, State::Listening, &format!("retry {} of {n}", tries + 1));
                return;
            }
        }
        let parent = self.tree.get(id).and_then(|n| n.parent()).map(|p| p.id());
        if let Some(title) = catch.get("back").and_then(Value::as_str) {
            if let Some(parent) = parent {
                let kids: Vec<NodeId> = self.tree.get(parent).unwrap().children().map(|c| c.id()).collect();
                if let Some(at) = kids.iter().position(|k| self.node(*k).title.as_deref().map(crate::tree::id_of) == Some(crate::tree::id_of(title))) {
                    let (group, back) = (self.node(parent).number.clone(), self.node(kids[at]).number.clone());
                    self.moved(&number, State::Idle, &format!("back to {back}"));
                    self.group(&group).at = at;
                    self.start_block(kids[at]);
                    self.rested.insert(back);
                    return;
                }
            }
        }
        self.moved(&number, State::Idle, "its catch handed it on");
        let Some(parent) = parent else { return };
        if catch == json!("end_group") {
            let group = self.node(parent).number.clone();
            self.group(&group).done = true;
            self.trace.push(format!("{group} ends: {number} failed with end_group"));
            return;
        }
        // Up: every group above it fails, and the error reaches the scout (composer rule 18).
        let above: Vec<String> = self.tree.get(id).unwrap().ancestors().map(|a| a.value().number.clone()).collect();
        for g in &above {
            self.group(g).failed = true;
        }
        let id_ = self.ask_id(&number, tries + 1000);
        self.outbox.push(Ask { id: id_, mission: self.m.id, block: number.clone(), to: To::Scout, body: json!({ "failed": number, "why": why }) });
        self.trace.push(format!("{} failed: {number} failed up", above.join(", ")));
    }
}

/// Whether a block's `bound` allows another pass: none or `once` one pass, `max n` n, `ttl` as often as
/// its group starts it until the time runs out, `cooldown` as often as the time between allows.
pub fn bound_allows(bound: Option<&Value>, p: &Props, now: i64) -> bool {
    match bound {
        None => p.runs < 1,
        Some(Value::String(s)) if s == "once" => p.runs < 1,
        Some(b) => {
            if let Some(n) = b.get("max").and_then(Value::as_u64) {
                p.runs < n
            } else if let Some(ttl) = b.get("ttl").and_then(Value::as_str).and_then(crate::connection::ms_of) {
                p.since.is_none_or(|s| now - s < ttl as i64)
            } else {
                b.get("cooldown").is_some()
            }
        }
    }
}

/// Before the walk: each answer to its waiting block, each deadline past, each `ttl` run out.
pub fn settle(run: &mut Run) {
    let ids: BTreeMap<String, NodeId> = crate::tree::in_order(run.tree).filter(|n| is_block(n.value())).map(|n| (n.value().number.clone(), n.id())).collect();
    let waiting_on = |m: &Mission, ask: &str| m.blocks.iter().find(|(_, p)| p.state == State::Waiting && p.out.as_ref().is_some_and(|o| o.id == ask)).map(|(n, _)| n.clone());
    for reply in run.step.replies.clone() {
        let ask = match &reply {
            Reply::Door { ask, .. } | Reply::Scout { ask, .. } => ask.clone(),
        };
        let Some(number) = waiting_on(run.m, &ask) else {
            run.trace.push(format!("an answer to {ask}, which no block waits on: recorded"));
            continue;
        };
        let id = ids[&number];
        // Rule 16: switched off while waiting, it keeps its ask; the answer is recorded, it moves to idle,
        // and its `on_pass` and `keep` don't run.
        if !run.m.blocks[&number].active {
            run.props(&number).out = None;
            run.moved(&number, State::Idle, "answered while switched off: recorded");
            run.rested.insert(number);
            continue;
        }
        if matches!(reply, Reply::Scout { .. }) && run.m.blocks[&number].out.as_ref().and_then(|o| o.deadline_at).is_some_and(|d| run.step.now >= d) {
            run.props(&number).out = None;
            run.moved(&number, State::Listening, "the scout didn't answer in time");
            run.rested.insert(number);
            continue;
        }
        match reply {
            // The scout's pick fills its value connection and is journaled by the host (6.7d), never the store:
            // only a block writes its own store (blocks rule 5).
            Reply::Scout { yes: true, .. } => run.pass(id),
            // A no is an answer, not a failure: the catch doesn't run (logic rule 4).
            Reply::Scout { yes: false, .. } => {
                run.props(&number).out = None;
                run.moved(&number, State::Listening, "the scout said no");
                run.rested.insert(number);
            }
            Reply::Door { status, filled, reason, .. } => match order::stands(run.json(id), status, filled.as_deref()) {
                Some(true) => run.pass(id),
                Some(false) => run.catch(id, &format!("the door: {}", reason.unwrap_or_else(|| format!("{status:?}").to_lowercase()))),
                None => run.trace.push(format!("{number} waits: the door says {}", format!("{status:?}").to_lowercase())),
            },
        }
    }
    let now = run.step.now;
    for (number, id) in &ids {
        let p = run.m.blocks.get(number).cloned().unwrap_or_default();
        match p.state {
            State::Waiting => {
                let Some(out) = &p.out else { continue };
                if out.deadline_at.is_some_and(|d| now >= d) {
                    if out.to == To::Scout {
                        // A late answer from the scout is a no (logic rule 4).
                        run.props(number).out = None;
                        run.moved(number, State::Listening, "the scout didn't answer in time");
                        run.rested.insert(number.clone());
                    } else {
                        run.catch(*id, "timeout: the deadline passed");
                    }
                }
            }
            State::Listening => {
                let ttl = run.json(*id).get("bound").and_then(|b| b.get("ttl")).and_then(Value::as_str).and_then(crate::connection::ms_of);
                if let (Some(ttl), Some(since)) = (ttl, p.since) {
                    if now - since >= ttl as i64 {
                        run.moved(number, State::Spent, "its ttl ran out");
                    }
                }
            }
            _ => {}
        }
    }
}
