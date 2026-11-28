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
use std::rc::Rc;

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
    /// The "can't say" reason last journaled for it: a repeat with the same reason isn't journaled again, and an answer
    /// clears it (overview rule 11).
    #[serde(default)]
    pub said: Option<String>,
    /// The ask a door answer placed it under, when it passed on that answer (a resting stop, overview rule 13): the venue's
    /// word about that ask finds this block.
    #[serde(default)]
    pub placed: Option<String>,
    /// Evidence read when the last ask was made, kept for a later failure or missing-stop report.
    #[serde(default)]
    pub evidence: BTreeMap<String, Value>,
    /// Resolved fields of the currently resting venue order (for declarative `update` expressions reading `self.trigger_price` / `self.price` / `self.qty`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resting_order: Option<Value>,
}

impl Default for Props {
    fn default() -> Self {
        Props { state: State::Idle, active: true, runs: 0, passed_at: None, store: json!({}), out: None, tries: 0, since: None, said: None, placed: None, evidence: BTreeMap::new(), resting_order: None }
    }
}

fn de_opt_id<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    match Option::<Value>::deserialize(d)? {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => Ok(Some(format!("#{n}"))),
        Some(Value::String(s)) => Ok(Some(s)),
        Some(other) => Err(serde::de::Error::custom(format!("expected id or index, got {other}"))),
    }
}

/// A group's place: where a `line` is, which branch an `if` runs, how an `all` ends.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct GroupProps {
    pub started: bool,
    pub done: bool,
    #[serde(default)]
    pub ended: bool,
    pub failed: bool,
    /// A line's (or a branch's) child whose turn it is, by child id.
    #[serde(default, deserialize_with = "de_opt_id")]
    pub at: Option<String>,
    /// An `if`'s branch, by branch id.
    #[serde(default, deserialize_with = "de_opt_id")]
    pub branch: Option<String>,
    /// An `if`'s next branch, idle until the old branch's sells land (if rule 4), by branch id.
    #[serde(default, deserialize_with = "de_opt_id")]
    pub closing: Option<String>,
    /// The coins that switch closed, by word: the new branch waits on these alone, never on a coin outside the branch. Empty for
    /// a close with no coin (a save from before coins were recorded): it waits on the whole mission.
    #[serde(default)]
    pub closing_coins: Vec<String>,
    /// An `all` that started holding nothing ends when any child passes (all rule 2).
    pub any: bool,
}

/// One mission's blocks and groups, by number. Every mission keeps its own (state machine "Block"). A group
/// under `each` keeps one copy of its blocks and groups per coin, in `coins`: a coin's breakout never moves another
/// coin's (line rule 2).
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct Mission {
    pub id: i64,
    /// Shared: a pass's snapshot of the mission holds the same blocks, and a write copies only the block it changes.
    pub blocks: BTreeMap<String, Rc<Props>>,
    pub groups: BTreeMap<String, GroupProps>,
    #[serde(default)]
    pub coins: BTreeMap<String, Coin>,
    /// The closes an `if` asked the door for, by ask id, until the door closes them or they fail three times (overview
    /// rule 19; runtime Fields, "Open asks").
    #[serde(default)]
    pub closes: BTreeMap<String, Close>,
    /// The values the scout picked, or an open value was filled with, by connection name (fill rule 5). They hold for this
    /// mission only: a formula reads one where no connection gives it, so another mission asks again.
    #[serde(default)]
    pub picks: BTreeMap<String, Value>,
    /// Recent state moves, by block and coin copy, for the scout's read tool.
    #[serde(default)]
    pub traces: BTreeMap<String, Vec<crate::shapes::Line>>,
}

/// A close an `if` asked the door for when its branch switched while the old branch held a trade: the sell of
/// everything it holds. `tries` counts from 0; `failed` is set when its third try failed and the commit reports it.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct Close {
    pub group: String,
    pub from: String,
    /// The copy's coins when the close is in one (connections rule 10); null otherwise.
    #[serde(default)]
    pub assets: Value,
    pub tries: u32,
    pub failed: bool,
    /// When this try times out with no answer from the door: then it is tried again, as a failed try is (runtime rule 11:
    /// every open ask has a deadline). `None` once it is reported.
    #[serde(default)]
    pub deadline_at: Option<i64>,
    /// The coin it sells, as its canonical word: a branch that holds several coins sends one close per coin (if rule 4).
    #[serde(default)]
    pub coin: String,
    /// What its ask ids are hashed from: the group's key, with `#coin` when the branch closes several coins. Empty is the group.
    #[serde(default)]
    pub key: String,
    /// The trades it closes, by the ids the door gave the branch's entries (if rule 4): each retry carries the same.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub trades: Vec<String>,
}

/// One coin's copy of the blocks and groups under an `each`, by the numbers the tree gives them.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct Coin {
    pub blocks: BTreeMap<String, Rc<Props>>,
    pub groups: BTreeMap<String, GroupProps>,
    #[serde(default)]
    pub traces: BTreeMap<String, Vec<crate::shapes::Line>>,
}

/// What a pass gives one coin's copy: the coin's word (its asset list in `word_of`, which keys the copy), the names
/// the copy reads as its own (its room's four names, and its function's answer), and its assets, which its orders trade.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct CoinCopy {
    pub word: String,
    pub names: BTreeMap<String, Rc<Value>>,
    pub assets: Value,
}

impl Mission {
    /// A new mission starts every block that isn't under an `each` `idle`: a copy's blocks start when it does.
    pub fn new(id: i64, tree: &Tree<Node>) -> Self {
        let mut m = Mission { id, ..Default::default() };
        for n in crate::tree::in_order(tree) {
            if is_block(n.value()) && !n.ancestors().any(|a| a.value().each.is_some()) {
                m.blocks.insert(crate::tree::key(n.value()).to_string(), Rc::new(Props::default()));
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

/// Every ask's id: FNV-1a, 64 bits, of the mission, the block's address (with its coin's word in a copy), the event's
/// id and the try (runtime rule 8). A retry is a new try, so it is a new id.
pub fn ask_id_for(mission: i64, key: &str, event: &str, tries: u32) -> String {
    let text = format!("{mission}\u{1f}{key}\u{1f}{event}\u{1f}{tries}");
    let mut h: u64 = 0xcbf29ce484222325;
    for b in text.bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x100000001b3);
    }
    format!("ask_{h:016x}")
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

/// A deployment's state, as the host reports it each cycle (overview rule 14; the host sends it in 6.8b). While it isn't
/// `Deployed`, only exits run.
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Deployment {
    #[default]
    Deployed,
    Paused,
    WindingDown,
}

impl Deployment {
    pub fn word(self) -> &'static str {
        match self {
            Deployment::Deployed => "deployed",
            Deployment::Paused => "paused",
            Deployment::WindingDown => "winding down",
        }
    }
}

/// A resting stop the venue says is gone (overview rule 13; the host sends it in 6.8a): the ask the stop was placed under,
/// and whether Agentix cancelled it itself. One Agentix cancelled is expected, and is not placed again.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct VenueGone {
    pub ask: String,
    pub by_us: bool,
}

/// A trade an entry opened that no sell has closed yet (overview rule 6): the order block that asked, the coin its fill
/// counts toward, and the trade's id when the door gave one.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
pub struct Opened {
    pub block_id: String,
    pub coin: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trade: Option<String>,
}

/// What one pass is given: the event, its time, the snapshot of every name, and the mission's holdings.
#[derive(Clone, Debug, Default, Deserialize, Serialize)]
#[serde(default)]
pub struct Step {
    pub event: String,
    /// Milliseconds: the event's time. The composer never reads the wall clock (runtime rule 10).
    pub now: i64,
    /// Each connection's names (connections "The four names"). One that can't say is left out.
    pub names: Rc<BTreeMap<String, Value>>,
    /// This mission's own names: each trade connection's door answers to it (missions rule 8), which no other mission reads.
    #[serde(default)]
    pub own: BTreeMap<String, Value>,
    /// The same, for each copy's coin, by its word: a copy reads only its coin's answers.
    #[serde(default)]
    pub own_by: BTreeMap<String, BTreeMap<String, Value>>,
    /// The connections with new items this cycle, for `listen`'s `on`.
    pub new: BTreeSet<String>,
    pub replies: Vec<Reply>,
    /// Each `each` connection's coins, in the order of its assets: one copy of its group runs per coin. Shared by
    /// every mission of the cycle, so a pass copies no coin's record.
    #[serde(default)]
    pub coins: Rc<BTreeMap<String, Vec<Rc<CoinCopy>>>>,
    /// Which blocks run this cycle: a block listening since before it (not idle, so not started now) runs only
    /// if it is in this set. `None` runs every block, as a pass with no route does (runtime rule 4, Route).
    #[serde(default)]
    pub route: Option<BTreeSet<String>>,
    /// The mission's fills show it holds something of what it traded, on any coin: what a block outside every copy reads.
    pub holds: bool,
    /// Each copy's coin, by its word, and whether that coin holds: a copy reads its own (connections rule 10). A coin with no
    /// fills holds nothing.
    #[serde(default)]
    pub holds_by: BTreeMap<String, bool>,
    /// Why holdings are unknown; entries must not be sent, while exits can still run.
    #[serde(default)]
    pub holds_error: Option<String>,
    /// Something of the mission's is at the door, not yet settled.
    pub in_flight: bool,
    /// The same, for each copy's coin, by its word.
    #[serde(default)]
    pub in_flight_by: BTreeMap<String, bool>,
    /// The trades the mission's entries opened that still hold, by the block that asked (if rule 4).
    #[serde(default)]
    pub opened: Vec<Opened>,
    /// The coins, by word, that sat an `all` wake round out (connections rule 9): their copies don't run this cycle.
    #[serde(default)]
    pub sat_out: BTreeSet<String>,
    /// The coins, by word, with an open entry whose deadline passed unanswered: no new entry on them is sent (overview rule 9).
    #[serde(default)]
    pub unknown_opens: BTreeSet<String>,
    /// The deployment's state (overview rule 14). Deployed unless the host says otherwise.
    #[serde(default)]
    pub deployment: Deployment,
    /// The resting stops the venue says are gone this cycle (overview rule 13).
    #[serde(default)]
    pub gone: Vec<VenueGone>,
    /// The scout can't take a message this cycle: an error that climbs to the top goes to you (overview rule 18).
    #[serde(default)]
    pub scout_down: bool,
    /// Each block's store schema, typed from the surface the file was checked against (overview rule 18).
    /// Empty when the file was checked without a surface: then a write is not checked.
    #[serde(default)]
    pub stores: BTreeMap<String, Value>,
    /// Unsupplied connections in a test run and their `in_test` policy (`true` = pass, `false` = block).
    /// Empty in live runs (build plan 10.1d, F21 / D2).
    #[serde(skip)]
    pub unsupplied: Rc<BTreeMap<String, bool>>,
    /// Blocks that should arm (`Idle -> Listening`) on a newly started mission without evaluating
    /// already-posted cached room data from before the mission existed.
    #[serde(skip)]
    pub defer_blocks: BTreeSet<String>,
    /// Per-coin-copy deferred blocks for `each` groups waiting on a fresh room message for that coin.
    #[serde(skip)]
    pub defer_coin_blocks: BTreeMap<String, BTreeSet<String>>,
}

/// A block's turn: nothing yet, it passes, or it asks.
pub enum Act {
    Hold(String),
    Pass,
    Ask(To, Value),
    /// The values it would ask with are wrong: it fails, by its catch.
    Fail(String),
    /// A formula that can't give an answer: "can't say". It holds the block, and is journaled (overview rule 11).
    CantSay { formula: String, why: String },
}

/// A block's properties as the selector engine reads them (selectors "Fields").
fn snapshot_of(p: &Props) -> std::collections::HashMap<String, String> {
    let mut at = std::collections::HashMap::new();
    at.insert("state".to_string(), p.state.word().to_string());
    at.insert("active".to_string(), p.active.to_string());
    at.insert("runs".to_string(), p.runs.to_string());
    if let Some(t) = p.passed_at {
        at.insert("passed_at".to_string(), t.to_string());
    }
    at
}

/// A block a selector finds (`Run::find`): in the pass's own view (`coin` is `None`), or as a coin's published copy of it.
#[derive(Clone, Debug)]
pub struct Found {
    pub coin: Option<String>,
    pub key: String,
    pub number: String,
    pub id: NodeId,
}

/// A `set`'s effect on one block's `active`, in the views the pass holds: the pass's own view (`coin` is `None`), or a coin's
/// published copies. An `all` replays its children's effects onto the views its later children start from (`all` rule 5).
#[derive(Clone, Debug)]
pub struct Written {
    pub coin: Option<String>,
    pub number: String,
    pub active: bool,
}

/// A set crosses into a view: only `active` crosses, so the states and stores of earlier siblings stay isolated (`all` rule
/// 5). A block the view has no entry for takes only the set.
pub fn cross(blocks: &mut BTreeMap<String, Rc<Props>>, coins: &mut BTreeMap<String, BTreeMap<String, Rc<Props>>>, w: &Written) {
    let view = match &w.coin {
        Some(word) => coins.entry(word.clone()).or_default(),
        None => blocks,
    };
    match view.get_mut(&w.number) {
        Some(p) => Rc::make_mut(p).active = w.active,
        None => {
            view.insert(w.number.clone(), Rc::new(Props { active: w.active, ..Props::default() }));
        }
    }
}

/// Every block's properties as the selector engine reads them, from a view.
fn snapshot_of_view(view: &BTreeMap<String, Rc<Props>>) -> crate::select::Snapshot {
    view.iter().map(|(n, p)| (n.clone(), snapshot_of(p))).collect()
}

/// Sets `active` on a block of a mission (made if it wasn't), and in the view the pass reads it from. A view with no entry
/// for it takes the block as it now is.
fn set_active(live: &mut BTreeMap<String, Rc<Props>>, view: &mut BTreeMap<String, Rc<Props>>, number: &str, on: bool) {
    Rc::make_mut(live.entry(number.to_string()).or_insert_with(|| Rc::new(Props::default()))).active = on;
    let now = Rc::clone(&live[number]);
    match view.get_mut(number) {
        Some(p) => Rc::make_mut(p).active = on,
        None => {
            view.insert(number.to_string(), now);
        }
    }
}

/// The main pass's maps, set aside while a coin's copy runs (`Run::enter`).
struct Parked {
    blocks: BTreeMap<String, Rc<Props>>,
    groups: BTreeMap<String, GroupProps>,
    before_blocks: BTreeMap<String, Rc<Props>>,
    before_groups: BTreeMap<String, GroupProps>,
    visible_blocks: BTreeMap<String, Rc<Props>>,
}

/// A pass over the tree: what it reads (the pass's view, as the states, stores and `set`s of the blocks before it
/// have it, rules 3, 4 and 13), what it moves, and what goes out at commit.
pub struct Run<'a> {
    pub doc: &'a Value,
    pub tree: &'a Tree<Node>,
    pub step: &'a Step,
    /// Each formula compiled once: the program's (runtime Fields, "Programs").
    pub programs: &'a formula::Programs,
    /// The mission as the pass began: the trace compares against it, and a copy starts from its own pass-start states.
    pub before: Mission,
    /// Staged properties visible to later children of the current line, separate from the trace baseline.
    pub visible_blocks: BTreeMap<String, Rc<Props>>,
    /// The mission as the pass is making it. Inside a coin's copy, its blocks and groups are the live ones (`enter`).
    pub m: Mission,
    /// The coin whose copy the pass is in, if it is in one.
    pub coin: Option<Rc<CoinCopy>>,
    /// The main pass's blocks and groups, while a coin's copy is entered.
    parked: Option<Parked>,
    /// The numbers under a group that runs `each`: a copy's blocks. From outside a copy, `find` reads these from `visible_coins`.
    copies: BTreeSet<String>,
    /// Each node's place in tree order, and its id.
    at: BTreeMap<String, (usize, NodeId)>,
    /// Each coin's published copy of its blocks, by the coin's word: what the blocks outside a copy read of it. A copy is
    /// published when its `each` passes (line rule 2); until then it reads as the mission's states at the pass's start.
    pub visible_coins: BTreeMap<String, BTreeMap<String, Rc<Props>>>,
    /// The `set`s made this pass, by the block they reached: who set it, and to what (rule 14).
    set_by: BTreeMap<String, (String, bool)>,
    /// Every effect of a `set` this pass, in order: an `all` replays a child's onto the views of the children after it.
    pub set_log: Vec<Written>,
    /// Blocks with `no_return` that passed.
    pub no_return: Vec<String>,
    pub outbox: Vec<Ask>,
    pub trace: Vec<String>,
    /// Blocks an answer sent back to `listening` or `idle` this pass: they wait for their next event, so
    /// a no isn't asked again at once.
    pub rested: BTreeSet<String>,
    /// The closes whose third try failed in this pass: the commit reports each to the host (overview rule 19).
    pub close_failed: Vec<crate::shapes::CloseFailed>,
    /// The asks to the door whose deadline passed with no answer this pass: they are `unknown`, never sent again (overview rule
    /// 9; errors rule 3), and the cycle keeps them open so a late answer still counts.
    pub unknown: Vec<String>,
    /// Asks the pass replaced with a new try (a close tried again): their late fills still count.
    pub superseded: Vec<String>,
    /// Stops the venue said were gone and this pass placed again: their old asks (overview rule 13).
    pub replaced: Vec<String>,
}

impl<'a> Run<'a> {
    /// A pass over `m`: its state is taken, and given back as the pass's `m` when the pass ends.
    pub fn new(doc: &'a Value, tree: &'a Tree<Node>, programs: &'a formula::Programs, step: &'a Step, m: Mission) -> Self {
        let copies: BTreeSet<String> = crate::tree::in_order(tree).filter(|n| n.ancestors().any(|a| a.value().each.is_some())).map(|n| crate::tree::key(n.value()).to_string()).collect();
        let at: BTreeMap<String, (usize, NodeId)> = crate::tree::in_order(tree).enumerate().map(|(i, n)| (crate::tree::key(n.value()).to_string(), (i, n.id()))).collect();
        let visible_coins: BTreeMap<String, BTreeMap<String, Rc<Props>>> = m.coins.iter().map(|(word, coin)| (word.clone(), coin.blocks.clone())).collect();
        Run { doc, tree, programs, step, before: m.clone(), visible_blocks: m.blocks.clone(), visible_coins, copies, at, m, coin: None, parked: None, no_return: vec![], outbox: vec![], trace: vec![], rested: Default::default(), close_failed: vec![], unknown: vec![], superseded: vec![], replaced: vec![], set_by: Default::default(), set_log: vec![] }
    }
    /// Whether the trade this pass reads holds (overview rule 13; all rule 2; if rule 4): inside a copy, its own coin's; outside
    /// every copy, any coin's.
    pub fn holds(&self) -> bool {
        match &self.coin {
            Some(coin) => self.step.holds_by.get(&coin.word).copied().unwrap_or(false),
            None => self.step.holds,
        }
    }
    /// Whether one coin holds, by its word. A step with no per-coin holdings (a synthetic step) reads the whole mission's.
    pub fn holds_coin(&self, word: &str) -> bool {
        if self.step.holds_by.is_empty() {
            return self.holds();
        }
        self.step.holds_by.get(word).copied().unwrap_or(false)
    }
    /// Whether something of one coin is at the door, not yet settled: an order, a close or a sell.
    pub fn in_flight_coin(&self, word: &str) -> bool {
        if self.step.in_flight_by.is_empty() {
            return self.in_flight();
        }
        self.step.in_flight_by.get(word).copied().unwrap_or(false)
    }
    /// Whether something this pass reads is at the door, not yet settled: inside a copy, its own coin's.
    pub fn in_flight(&self) -> bool {
        match &self.coin {
            Some(coin) => self.step.in_flight_by.get(&coin.word).copied().unwrap_or(false),
            None => self.step.in_flight,
        }
    }
    pub fn node(&self, id: NodeId) -> &'a Node {
        self.tree.get(id).expect("the node is in the tree").value()
    }
    /// The file's JSON for a node.
    pub fn json(&self, id: NodeId) -> &'a Value {
        let tree: &'a Tree<Node> = self.tree;
        let pointer = &tree.get(id).expect("the node is in the tree").value().pointer;
        self.doc.pointer(pointer).unwrap_or(&Value::Null)
    }
    /// Switches the pass into a coin's copy: that coin's blocks and groups become the live ones, and the ones the pass
    /// reads, until `leave`. The main pass's maps are set aside, so the blocks' code reads node numbers as it always did.
    pub fn enter(&mut self, coin: Rc<CoinCopy>) {
        let live = self.m.coins.remove(&coin.word).unwrap_or_default();
        let read = self.before.coins.get(&coin.word).cloned().unwrap_or_default();
        // The copy reads the main pass as it stands (ordered visibility), and its own blocks as they stood when the pass began.
        // Another coin's copy is not in it: copies are isolated (line rule 2).
        let mut view = self.visible_blocks.clone();
        view.extend(read.blocks.iter().map(|(number, p)| (number.clone(), Rc::clone(p))));
        self.parked = Some(Parked {
            blocks: std::mem::replace(&mut self.m.blocks, live.blocks),
            groups: std::mem::replace(&mut self.m.groups, live.groups),
            before_blocks: std::mem::replace(&mut self.before.blocks, read.blocks),
            before_groups: std::mem::replace(&mut self.before.groups, read.groups),
            visible_blocks: std::mem::replace(&mut self.visible_blocks, view),
        });
        self.coin = Some(coin);
    }

    /// Ends the coin's copy `enter` began: its blocks and groups are kept under its word, and the main pass returns.
    pub fn leave(&mut self) {
        let main = self.parked.take().expect("leave follows enter");
        let coin = self.coin.take().expect("leave follows enter");
        let traces = self.m.coins.get(&coin.word).map(|c| c.traces.clone()).unwrap_or_default();
        let live = Coin { blocks: std::mem::replace(&mut self.m.blocks, main.blocks), groups: std::mem::replace(&mut self.m.groups, main.groups), traces };
        self.m.coins.insert(coin.word.clone(), live);
        self.before.blocks = main.before_blocks;
        self.before.groups = main.before_groups;
        self.visible_blocks = main.visible_blocks;
    }

    /// A block's label in the trace and its ask: its number, and its coin's word inside that coin's copy.
    pub fn block_key(&self, number: &str) -> String {
        match &self.coin {
            Some(coin) => format!("{number}@{}", coin.word),
            None => number.to_string(),
        }
    }

    pub fn props(&mut self, number: &str) -> &mut Props {
        Rc::make_mut(self.m.blocks.entry(number.to_string()).or_insert_with(|| Rc::new(Props::default())))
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
        let tree_number = crate::tree::by_key(self.tree, number)
            .map(|n| n.value().number.as_str())
            .unwrap_or(number);
        let label = self.block_key(tree_number);
        self.trace.push(format!("{label} {} → {}: {why}", from.word(), to.word()));
    }

    /// Runs a formula on the pass's view: every name, `self`, scoped `let` bindings, and the blocks each
    /// `$()` finds (`find`), as the pass has them so far. `Err` is "can't say".
    pub fn formula(&self, id: NodeId, text: &str, wants: Wants) -> Result<Value, String> {
        let mut visiting = std::collections::BTreeSet::new();
        self.formula_with_lets(id, text, wants, &mut visiting)
    }

    fn formula_with_lets(&self, id: NodeId, text: &str, wants: Wants, visiting: &mut std::collections::BTreeSet<String>) -> Result<Value, String> {
        let f = self.programs.get(text)?;
        // The names it reads, by reference: `self`, then a copy's own names (its room, its function's answer),
        // then the pass's, then lazily evaluated in-scope `let` bindings.
        let own = f.reads.contains("self").then(|| self.value_of(id));
        let lets = crate::connection::lets_at(self.doc, self.tree, &self.node(id).pointer);
        let mut computed_lets: BTreeMap<String, Value> = BTreeMap::new();
        for name in &f.reads {
            if name != "self" && self.name(name).is_none() {
                if let Some(expr) = lets.get(name) {
                    if !visiting.insert(name.clone()) {
                        return Err(format!("let binding \"{name}\" forms a cycle"));
                    }
                    let val = self.formula_with_lets(id, expr, Wants::Any, visiting);
                    visiting.remove(name);
                    computed_lets.insert(name.clone(), val?);
                }
            }
        }
        let mut names: BTreeMap<&str, &Value> = BTreeMap::new();
        for name in &f.reads {
            let found = if name == "self" {
                own.as_ref()
            } else {
                self.name(name).or_else(|| computed_lets.get(name))
            };
            if let Some(value) = found {
                names.insert(name.as_str(), value);
            }
        }
        let mut items = vec![];
        for s in &f.selectors {
            let found = self.find(s)?;
            items.push(Value::Array(found.iter().map(|f| self.value_for(f.id, f.coin.as_deref())).collect()));
        }
        f.run_refs(&names, &items, wants)
    }

    /// Whether a set of connection names is disarmed by `in_test` (build plan 10.1d, F21 / D2).
    /// Returns `Some(false)` if any unsupplied name has `in_test: "block"` (block wins on mixed),
    /// `Some(true)` if at least one name is unsupplied and all of them have `in_test: "pass"`,
    /// and `None` if none of the names are unsupplied.
    pub fn disarmed_reads<'b>(&self, names: impl IntoIterator<Item = &'b str>) -> Option<bool> {
        if self.step.unsupplied.is_empty() {
            return None;
        }
        let mut any = false;
        for name in names {
            if let Some(&pass) = self.step.unsupplied.get(name) {
                if !pass {
                    return Some(false);
                }
                any = true;
            }
        }
        if any { Some(true) } else { None }
    }

    /// Whether a formula is disarmed because it reads at least one unsupplied connection.
    pub fn disarmed_formula(&self, text: &str) -> Option<bool> {
        if self.step.unsupplied.is_empty() {
            return None;
        }
        let f = self.programs.get(text).ok()?;
        self.disarmed_reads(f.reads.iter().map(String::as_str))
    }

    /// Whether a connection name is in the test's unsupplied set.
    pub fn is_unsupplied(&self, name: &str) -> bool {
        self.step.unsupplied.contains_key(name)
    }

    /// A name as this pass reads it: inside a copy its coin's own (this mission's answers on the coin, then the coin's
    /// names), then this mission's own answers, then every mission's names, then the scout's picks.
    pub fn name(&self, name: &str) -> Option<&Value> {
        let coin = self.coin.as_ref().and_then(|coin| {
            self.step.own_by.get(&coin.word).and_then(|own| own.get(name)).or_else(|| coin.names.get(name).map(|v| &**v))
        });
        coin.or_else(|| self.step.own.get(name)).or_else(|| self.step.names.get(name)).or_else(|| self.m.picks.get(name))
    }

    /// A block as a formula reads it (formula::block_schema), as the pass's view has it.
    pub fn value_of(&self, id: NodeId) -> Value {
        self.value_for(id, None)
    }

    /// A block's value for a formula, from the view `coin` names: a coin's published copy, or (`None`) the pass's own.
    pub fn value_for(&self, id: NodeId, coin: Option<&str>) -> Value {
        let n = self.node(id);
        let p = match coin {
            Some(word) => self.visible_coins.get(word).and_then(|blocks| blocks.get(crate::tree::key(n))).cloned(),
            None => self.visible_blocks.get(crate::tree::key(n)).cloned(),
        }
        .unwrap_or_default();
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
        if let Some(Value::Object(ord)) = &p.resting_order {
            for k in ["trigger_price", "price", "qty"] {
                if let Some(val) = ord.get(k) {
                    v[k] = val.clone();
                }
            }
        }
        v
    }

    /// A line's child has passed: the states and stores its blocks wrote are visible to the blocks after it in this pass (the
    /// owner's ordered rule). Outside a copy, a group under `each` also publishes each coin's copy of its blocks, so the
    /// blocks after it read every copy (line rule 2).
    pub fn publish_line_child(&mut self, id: NodeId) {
        let tree = self.tree;
        for node in tree.get(id).unwrap().descendants() {
            let key = crate::tree::key(node.value());
            if let Some(props) = self.m.blocks.get(key) {
                self.visible_blocks.insert(key.to_string(), Rc::clone(props));
            }
            if self.coin.is_none() {
                for (word, coin) in &self.m.coins {
                    if let Some(props) = coin.blocks.get(key) {
                        self.visible_coins.entry(word.clone()).or_default().insert(key.to_string(), Rc::clone(props));
                    }
                }
            }
        }
    }

    /// What a selector finds, in tree order, from where the pass is (selectors rule 3). The pass's own view finds the blocks
    /// outside every `each`, and, inside a copy, the copy's own. Outside a copy, each published coin finds its copy of the
    /// blocks under an `each`, by that coin's states, so a selector sees every copy its `each` has published.
    pub fn find(&self, selector: &str) -> Result<Vec<Found>, String> {
        let parsed = crate::select::parse(selector)?;
        let mut found: Vec<Found> = vec![];
        for key in crate::select::find_keys(self.tree, &parsed, &snapshot_of_view(&self.visible_blocks)) {
            if self.coin.is_none() && self.copies.contains(&key) {
                continue;
            }
            let (_, id) = self.at[&key];
            let number = self.node(id).number.clone();
            found.push(Found { coin: None, key, number, id });
        }
        if self.coin.is_none() {
            for (word, blocks) in &self.visible_coins {
                for key in crate::select::find_keys(self.tree, &parsed, &snapshot_of_view(blocks)) {
                    if self.copies.contains(&key) && blocks.contains_key(&key) {
                        let (_, id) = self.at[&key];
                        let number = self.node(id).number.clone();
                        found.push(Found { coin: Some(word.clone()), key, number, id });
                    }
                }
            }
        }
        found.sort_by_key(|f| (self.at[&f.key].0, f.coin.clone()));
        Ok(found)
    }

    /// What a block read, for its message (agent-channel, "What a message carries"): each name its formulas read, with the value
    /// this pass sees for it. `self` is left out: the block's own state isn't evidence.
    pub fn evidence(&self, id: NodeId) -> Value {
        let mut out = serde_json::Map::new();
        for text in crate::cycle::formulas(self.json(id)) {
            let Ok(f) = self.programs.get(&text) else { continue };
            for name in &f.reads {
                if name == "self" || out.contains_key(name) {
                    continue;
                }
                if let Some(v) = self.name(name) {
                    out.insert(name.clone(), v.clone());
                }
            }
        }
        Value::Object(out)
    }

    /// A block's label in the trace: its number, with its coin's word where it is a copy's.
    pub fn label_of(&self, f: &Found) -> String {
        match (&f.coin, &self.coin) {
            (Some(word), _) => format!("{}@{word}", f.number),
            (None, Some(coin)) if self.copies.contains(&f.number) => format!("{}@{}", f.number, coin.word),
            (None, _) => f.number.clone(),
        }
    }

    /// Writes `active` to a block a `set` found, in the mission it lives in and in the view the pass reads it from. `false`
    /// for a group, which has no `active`.
    fn write_active(&mut self, f: &Found, on: bool) -> bool {
        if !is_block(self.node(f.id)) {
            return false;
        }
        match &f.coin {
            Some(word) => {
                let Some(coin) = self.m.coins.get_mut(word) else { return false };
                set_active(&mut coin.blocks, self.visible_coins.entry(word.clone()).or_default(), &f.key, on);
            }
            // A block outside the copy, from inside it: the main pass's blocks are parked, and the copy reads them through its view.
            None if self.coin.is_some() && !self.copies.contains(&f.key) => {
                let parked = self.parked.as_mut().expect("a copy is entered");
                set_active(&mut parked.blocks, &mut parked.visible_blocks, &f.key, on);
                if let Some(p) = parked.visible_blocks.get(&f.key) {
                    self.visible_blocks.insert(f.key.clone(), Rc::clone(p));
                }
            }
            None => set_active(&mut self.m.blocks, &mut self.visible_blocks, &f.key, on),
        }
        true
    }

    /// A `set` a block makes when it passes (blocks rule 13). It is a write: applied now, to every block its selector finds
    /// from where the pass is, so a block after it in the pass reads it. Only `active` may be set (set "Fields"). A later set
    /// of the same block in the pass wins, and both are traced (rule 14).
    pub fn set(&mut self, by: &str, selector: &str, property: &str, value: &Value) {
        if property != "active" {
            self.trace.push(format!("{by}'s set of {property} on {selector}: refused, only active may be set"));
            return;
        }
        let Ok(found) = self.find(selector) else { return };
        let on = value.as_bool().unwrap_or(true);
        for f in found {
            let label = self.label_of(&f);
            if !self.write_active(&f, on) {
                continue;
            }
            self.set_log.push(Written { coin: f.coin.clone(), number: f.key.clone(), active: on });
            let note = match self.set_by.insert(label.clone(), (by.to_string(), on)) {
                Some((who, was)) => format!(", overriding {who}'s set of {was}"),
                None => String::new(),
            };
            self.trace.push(format!("{label} active = {on}: set by {by} ({selector}){note}"));
        }
    }

    /// Every ask's id is a hash of the mission, the block's address, the event's id and the try (runtime
    /// rule 8): FNV-1a, 64 bits.
    pub fn ask_id(&self, number: &str, tries: u32) -> String {
        // A coin's copy of a block has its own ask: the coin's word is part of what is hashed.
        ask_id_for(self.m.id, &self.block_key(number), &self.step.event, tries)
    }

    /// An ask id from its parts, for a close the pass re-asks: the group's block key, the event and the try.
    pub fn close_ask_id(&self, group: &str, tries: u32) -> String {
        ask_id_for(self.m.id, group, &self.step.event, tries)
    }

    /// Starts a block: `listening` when its `bound` allows another pass, else `spent` (blocks "States";
    /// composer rule 16). A `locked` or `spent` block stays where it is.
    pub fn start_block(&mut self, id: NodeId) {
        let key = crate::tree::key(self.node(id)).to_string();
        let p = self.props(&key).clone();
        if matches!(p.state, State::Locked | State::Spent | State::Waiting | State::Listening) {
            return;
        }
        if bound_allows(self.json(id).get("bound"), &p, self.step.now) {
            self.props(&key).tries = 0;
            self.moved(&key, State::Listening, "its turn came");
        } else {
            self.moved(&key, State::Spent, "its bound is used up");
        }
    }

    pub fn turn(&mut self, id: NodeId) -> bool {
        let key = crate::tree::key(self.node(id)).to_string();
        if matches!(self.props(&key).state, State::Idle) && !self.rested.contains(&key) {
            self.start_block(id);
        }
        let p = self.props(&key).clone();
        if p.state == State::Passed {
            return true;
        }
        if p.state != State::Listening || self.rested.contains(&key) {
            return false;
        }
        let deferred = match &self.coin {
            None => self.step.defer_blocks.contains(&key),
            Some(coin) => self.step.defer_coin_blocks.get(coin.word.as_str()).is_some_and(|s| s.contains(&key)) || self.step.defer_blocks.contains(&key),
        };
        if deferred {
            return false;
        }
        let listening_before = self.before.blocks.get(&key).is_some_and(|b| b.state == State::Listening);
        if self.coin.is_none() && listening_before && self.step.route.as_ref().is_some_and(|route| !route.contains(&key)) {
            return false;
        }
        if !self.visible_blocks.get(&key).map(|b| b.active).unwrap_or(true) {
            return false;
        }
        if let (Some(cd), Some(last)) = (self.json(id).get("bound").and_then(|b| b.get("cooldown")).and_then(Value::as_str).and_then(crate::connection::ms_of), p.passed_at) {
            if (self.step.now - last) < cd as i64 {
                return false;
            }
        }
        let turned = if let Some(shell) = block_shell(self.doc, self.node(id)) {
            let connections = BTreeMap::new();
            let view = crate::shell::ShellView::for_block(self, id, &connections);
            shell.turn(&view)
        } else {
            crate::shell::Turned { act: Act::Hold("not a block".into()), notes: vec![] }
        };
        let act = self.noted(id, turned);
        self.apply(id, act)
    }

    /// A turn's notes to the journal, each after the journal's `out` modifiers; a note they can't send is the block's error,
    /// in place of what the turn gave (modifiers rule 3).
    pub fn noted(&mut self, id: NodeId, turned: crate::shell::Turned) -> Act {
        for mut note in turned.notes {
            match self.modified(id, &note.to.clone(), note.body.clone()) {
                Ok(body) => {
                    note.body = body;
                    self.outbox.push(note);
                }
                Err(why) => return Act::Fail(why),
            }
        }
        turned.act
    }

    /// What a block's turn gave (blocks "States"): nothing yet, a pass, an ask, a failure, or a formula that can't say. A
    /// can't say holds the block and is journaled, once for each reason it gives (overview rule 11). `true` when it passed.
    fn apply(&mut self, id: NodeId, act: Act) -> bool {
        let key = crate::tree::key(self.node(id)).to_string();
        let number = self.node(id).number.clone();
        match act {
            Act::Hold(why) => {
                if !why.is_empty() {
                    self.trace.push(format!("{number} holds: {why}"));
                }
                false
            }
            Act::CantSay { formula, why } => {
                self.trace.push(format!("{number} holds: can't say: {why}"));
                if self.props(&key).said.as_deref() != Some(why.as_str()) {
                    self.props(&key).said = Some(why.clone());
                    let bkey = self.block_key(&number);
                    let id_ = format!("journal.{}.block.cant_say.{}.{}", self.step.event, self.m.id, self.block_key(&key));
                    let body = json!({ "type": "block.cant_say", "content": { "block": number, "id": key, "formula": formula, "why": cant_say_reason(&why), "code": cant_say_code(&why) } });
                    self.outbox.push(Ask { id: id_, mission: self.m.id, block: bkey, block_id: Some(key), to: crate::shapes::TO_JOURNAL.into(), body });
                }
                false
            }
            Act::Pass => {
                self.pass(id);
                true
            }
            Act::Fail(why) => {
                self.props(&key).said = None;
                self.catch(id, &why);
                false
            }
            Act::Ask(to, body) => {
                self.props(&key).said = None;
                self.ask(id, to, body);
                false
            }
        }
    }

    /// An ask to the door or the scout: its outbox entry, and the block waits on it until it is answered or its deadline
    /// passes (blocks "States"). The deadline is the block's `ask.deadline`, from now.
    fn ask(&mut self, id: NodeId, to: To, mut body: Value) {
        let key = crate::tree::key(self.node(id)).to_string();
        let number = self.node(id).number.clone();
        let tries = self.props(&key).tries;
        let id_ = self.ask_id(&key, tries);
        let deadline_at = self.json(id).get("ask").and_then(|a| a.get("deadline")).and_then(Value::as_str).and_then(crate::connection::ms_of).map(|ms| self.step.now + ms as i64);
        // A question to the scout is a `block.asked` entry, which says when its answer is due (agent-channel, "What a message carries").
        if let Some(at) = deadline_at.filter(|_| body.get("type") == Some(&json!("block.asked"))) {
            body["content"]["deadline"] = json!(at);
            body["content"]["id"] = json!(key);
        }
        // What leaves passes its connection's `out` modifiers first, inside the cycle, so what is saved is what is sent. One
        // that fails, or gives what doesn't fit the receiver, is the block's error: nothing is sent, and it fails by its catch
        // (modifiers rule 3; overview rule 18).
        let asked = body.clone();
        let body = match self.modified(id, &to, body) {
            Ok(body) => body,
            Err(why) => {
                self.catch(id, &why);
                return;
            }
        };
        let evidence = self.evidence(id).as_object().cloned().unwrap_or_default().into_iter().collect();
        self.props(&key).evidence = evidence;
        self.outbox.push(Ask { id: id_.clone(), mission: self.m.id, block: self.block_key(&number), block_id: Some(key.clone()), to: to.clone(), body: body.clone() });
        // An order a modifier changed is journaled as asked → sent (modifiers rule 6).
        // Keyed by the ask's own deterministic id (never an unrelated event id from a later mission).
        if crate::shapes::is_door_to(&to) && body.get("order") != asked.get("order") {
            let entry = json!({ "type": "order.modified", "content": { "block": number, "id": key, "connection": to, "ask": id_, "asked": asked["order"], "sent": body["order"] } });
            self.outbox.push(Ask { id: format!("journal.order.modified.{id_}"), mission: self.m.id, block: self.block_key(&number), block_id: Some(key.clone()), to: crate::shapes::TO_JOURNAL.into(), body: entry });
        }
        let is_door = crate::shapes::is_door_to(&to);
        if is_door {
            if let Some(ord) = body.get("order") {
                self.props(&key).resting_order = Some(ord.clone());
            }
        }
        self.props(&key).out = Some(Out { id: id_, to: to.clone(), deadline_at });
        self.moved(&key, State::Waiting, if is_door { "asked the door" } else if to == crate::shapes::TO_USER { "asked you" } else { "asked the scout" });
    }

    /// Evaluate declarative `update: { on, when, fields }` rules on resting `order` blocks.
    /// When `update.on` has new data and `update.when` evaluates true against live `self.{trigger_price,price,qty}`,
    /// merges `update.fields` and emits a Door replace ask.
    pub fn check_resting_updates(&mut self) {
        if !self.holds()
            || self.m.blocks.values().any(|p| {
                p.out
                    .as_ref()
                    .is_some_and(|o| crate::shapes::is_door_to(&o.to))
            })
        {
            return;
        }
        let candidates: Vec<(NodeId, String, String, Value)> = crate::tree::in_order(self.tree)
            .filter(|n| n.value().kind.as_deref() == Some("order"))
            .filter_map(|n| {
                let block = self.doc.pointer(&n.value().pointer)?;
                let upd = block.get("update")?.as_object()?;
                let on = upd.get("on")?.as_str()?.to_string();
                let when = upd.get("when")?.as_str()?.to_string();
                let fields = upd.get("fields")?.clone();
                Some((n.id(), on, when, fields))
            })
            .collect();
        for (id, on, when, upd_fields) in candidates {
            let key = crate::tree::key(self.node(id)).to_string();
            let p = match self.m.blocks.get(&key) {
                Some(p) => Rc::clone(p),
                None => continue,
            };
            if p.state != State::Passed || !p.active || p.out.is_some() || !self.step.new.contains(&on) {
                continue;
            }
            let Some(current_order) = p.resting_order.clone() else { continue };
            // Ensure visible_blocks has the latest resting_order for `self.trigger_price` lookup.
            self.visible_blocks.insert(key.clone(), p);
            match self.formula(id, &when, Wants::Bool) {
                Ok(Value::Bool(true)) => {}
                _ => continue,
            }
            let block = self.json(id);
            let via_name = block.get("via").and_then(Value::as_str).unwrap_or("door").to_string();
            let conn_val = self.doc.pointer(&format!("/connections/{via_name}")).cloned().unwrap_or(Value::Null);
            let Some(mode) = crate::modes::for_connection(&conn_val) else { continue };
            let mut merged = current_order.clone();
            let mut ok = true;
            if let (Some(dst), Some(src)) = (merged.as_object_mut(), upd_fields.as_object()) {
                for (k, v) in src {
                    match order::resolve_value(self, id, v, k) {
                        Ok(val) => {
                            dst.insert(k.clone(), val);
                        }
                        Err(_) => {
                            ok = false;
                            break;
                        }
                    }
                }
            }
            if !ok || mode.validate_door_order(&merged).is_err() {
                continue;
            }
            self.props(&key).tries += 1;
            let mut body = json!({ "via": via_name, "order": merged, "replace": true });
            if let Some(coin) = self.coin.as_ref().map(|c| &c.assets) {
                body["coin"] = coin.clone();
            }
            self.ask(id, via_name, body);
        }
    }

    /// What a block sends to a connection, after the connection's `out` modifiers (modifiers rules 1 and 3): to a trade
    /// connection, its order; to the scout, its question; to the journal, its note. The last modifier's output must fit what
    /// the receiver reads, checked here on the value. `Err` is the block's error, coded `connection.modifier_mismatch`.
    pub fn modified(&mut self, id: NodeId, to: &str, mut body: Value) -> Result<Value, String> {
        let Some(mods) = crate::connection::read(self.doc).remove(to).map(|c| c.modifiers.out_mods).filter(|m| !m.is_empty()) else {
            return Ok(body);
        };
        let door = crate::shapes::is_door_to(to);
        let data = if door { body.get("order").cloned() } else { Some(body.clone()) };
        // Only a block's order, question or note passes: a close the runtime asks for isn't one of the author's orders.
        let Some(data) = data.filter(|_| !door || body.get("close").is_none()) else { return Ok(body) };
        let mut current = data;
        for (i, text) in mods.iter().enumerate() {
            let next = self.modifier(id, text, current.clone()).map_err(|why| format!("modifier: {to} out[{i}] failed: {why}"))?;
            self.trace.push(format!("{to} out[{i}]: {current} → {next}"));
            current = next;
        }
        let misfit = if door {
            crate::block::order::validate_composer_order(&current).and_then(|_| crate::block::order::validate_resolved(&current)).err()
        } else {
            crate::connection::channel_out(to).and_then(|schema| crate::connection::fits(&schema, &current))
        };
        if let Some(why) = misfit {
            return Err(format!("modifier: what {to}'s out modifiers give doesn't fit what it takes: {why}"));
        }
        if door {
            body["order"] = current;
        } else {
            body = current;
        }
        Ok(body)
    }

    /// One modifier run on the pass's view, with `data` the value crossing (modifiers rule 2).
    fn modifier(&self, id: NodeId, text: &str, data: Value) -> Result<Value, String> {
        let f = self.programs.get(text)?;
        let own = f.reads.contains("self").then(|| self.value_of(id));
        let mut names: BTreeMap<&str, &Value> = BTreeMap::new();
        for name in &f.reads {
            let found = match name.as_str() {
                "data" => Some(&data),
                "self" => own.as_ref(),
                other => self.name(other),
            };
            if let Some(value) = found {
                names.insert(name.as_str(), value);
            }
        }
        let mut items = vec![];
        for s in &f.selectors {
            let found = self.find(s)?;
            items.push(Value::Array(found.iter().map(|f| self.value_for(f.id, f.coin.as_deref())).collect()));
        }
        f.run_refs(&names, &items, Wants::Any)
    }

    /// It passes: its runs, the event, its store, its sets (writes, applied now: rule 13) and `no_return`.
    pub fn pass(&mut self, id: NodeId) {
        let key = crate::tree::key(self.node(id)).to_string();
        let number = self.node(id).number.clone();
        let now = self.step.now;
        let p = self.props(&key);
        p.runs += 1;
        p.passed_at = Some(now);
        // A door answer that stood the order placed it: its ask is kept, so the venue's word about it finds this block (rule 13).
        if let Some(out) = p.out.take().filter(|o| crate::shapes::is_door_to(&o.to)) {
            p.placed = Some(out.id);
        }
        p.said = None;
        self.moved(&key, State::Passed, "it passed");
        // Only its own block writes its store, when it passes (blocks rule 5). A write that doesn't fit
        // the store's traced type is the block's error (overview rule 18).
        if let Some(why) = crate::instance::keep(self, id) {
            self.catch(id, &why);
            return;
        }
        let block = self.json(id);
        let by = self.block_key(&number);
        for set in block.get("on_pass").and_then(Value::as_array).into_iter().flatten() {
            let (s, prop) = (set.get(0).and_then(Value::as_str).unwrap_or(""), set.get(1).and_then(Value::as_str).unwrap_or(""));
            self.set(&by, s, prop, &set.get(2).cloned().unwrap_or(Value::Null));
        }
        if block.get("no_return") == Some(&Value::Bool(true)) {
            self.no_return.push(key);
        }
    }

    /// A failed ask, by its catch (blocks "States", `failed`; composer rule 17). `retry` listens again with
    /// a new try; `back` sends its line to the named block; `end_group` ends its group; `up`, and a retry
    /// with none left, fail its group and every group above it, up to the scout.
    pub fn catch(&mut self, id: NodeId, why: &str) {
        self.catch_as(id, why, true)
    }

    /// A failed ask, by its catch; `retry: false` skips a `retry` catch, as for an order whose deadline passed: it is unknown, and
    /// no second order is sent (overview rule 9; errors rule 3). Its catch's `back`, `end_group` or `up` still runs.
    pub fn catch_as(&mut self, id: NodeId, why: &str, retry: bool) {
        let key = crate::tree::key(self.node(id)).to_string();
        let number = self.node(id).number.clone();
        let evidence = if self.props(&key).out.is_some() { json!(self.props(&key).evidence) } else { self.evidence(id) };
        self.props(&key).out = None;
        self.moved(&key, State::Failed, why);
        let catch = self.json(id).get("ask").and_then(|a| a.get("catch")).cloned().unwrap_or(json!("up"));
        let tries = self.props(&key).tries;
        if let Some(n) = catch.get("retry").and_then(Value::as_u64).filter(|_| retry) {
            if (tries as u64) < n {
                self.props(&key).tries = tries + 1;
                self.moved(&key, State::Listening, &format!("retry {} of {n}", tries + 1));
                return;
            }
        }
        let parent = self.tree.get(id).and_then(|n| n.parent()).map(|p| p.id());
        if let Some(title) = catch.get("back").and_then(Value::as_str) {
            if let Some(parent) = parent {
                let kids: Vec<NodeId> = self.tree.get(parent).unwrap().children().map(|c| c.id()).collect();
                if let Some(at) = kids.iter().position(|k| self.node(*k).title.as_deref().map(crate::tree::id_of) == Some(crate::tree::id_of(title))) {
                    let group_key = crate::tree::key(self.node(parent)).to_string();
                    let back_key = crate::tree::key(self.node(kids[at])).to_string();
                    let back = self.node(kids[at]).number.clone();
                    self.moved(&key, State::Idle, &format!("back to {back}"));
                    self.group(&group_key).at = Some(back_key.clone());
                    self.start_block(kids[at]);
                    self.rested.insert(back_key);
                    return;
                }
            }
        }
        self.moved(&key, State::Idle, "its catch handed it on");
        let Some(parent) = parent else { return };
        if catch == json!("end_group") {
            let group_key = crate::tree::key(self.node(parent)).to_string();
            let group = self.node(parent).number.clone();
            {
                let g = self.group(&group_key);
                g.done = true;
                g.ended = true;
            }
            crate::group::stop(self, parent, &format!("{group} ended: {number} failed with end_group"));
            self.trace.push(format!("{group} ends: {number} failed with end_group"));
            return;
        }
        // Up: every group above it fails, and the error goes to the scout, or, when the scout can't take it, to you (rule 18).
        let above_keys: Vec<String> = self.tree.get(id).unwrap().ancestors().map(|a| crate::tree::key(a.value()).to_string()).collect();
        let above_nums: Vec<String> = self.tree.get(id).unwrap().ancestors().map(|a| a.value().number.clone()).collect();
        for g in &above_keys {
            self.group(g).failed = true;
        }
        // The error's entry (room.journal, `block.failed`): to the scout, or to you when the scout can't take it.
        let to = if self.step.scout_down { "user" } else { "scout" };
        let mut body = json!({ "type": "block.failed", "content": { "block": number, "id": key, "error": error_of(why), "to": to, "values": evidence } });
        if let Some(title) = &self.node(id).title {
            body["content"]["title"] = json!(title);
        }
        if let Some(directions) = self.json(id).get("directions") {
            body["content"]["directions"] = directions.clone();
        }
        if self.step.scout_down {
            let bkey = self.block_key(&number);
            let id_ = format!("journal.{}.block.failed.{}.{}", self.step.event, self.m.id, self.block_key(&key));
            self.outbox.push(Ask { id: id_, mission: self.m.id, block: bkey, block_id: Some(key), to: crate::shapes::TO_JOURNAL.into(), body });
            self.trace.push(format!("{} failed: {number} failed up to you: the scout can't take it", above_nums.join(", ")));
        } else {
            let id_ = self.ask_id(&key, tries + 1000);
            self.outbox.push(Ask { id: id_, mission: self.m.id, block: self.block_key(&number), block_id: Some(key), to: crate::shapes::TO_SCOUT.into(), body });
            self.trace.push(format!("{} failed: {number} failed up", above_nums.join(", ")));
        }
    }
}

/// The journal's reason for a "can't say" (room.journal, `block.cant_say`): `missing` when a name the formula reads has no
/// value, else `error`. `deadline` and `gap` have no source in the composer yet; the detail stays in the trace.
pub fn cant_say_reason(why: &str) -> &'static str {
    if why.contains("unknown identifier") {
        "missing"
    } else {
        "error"
    }
}

/// The stable code for a `block.cant_say` entry, shared with save-time refusals where the cause is the same.
pub fn cant_say_code(why: &str) -> &'static str {
    if why.contains("unknown identifier") {
        "cel.unknown_name"
    } else {
        "cel.eval"
    }
}

/// The error of a `block.failed` (room.journal): its kind, its stable code, and the message.
fn error_of(why: &str) -> Value {
    let (kind, code) = if why.starts_with("timeout") {
        ("timeout", "ask.timeout")
    } else if why.starts_with("modifier") {
        ("modifier", if why.contains("doesn't fit") { "connection.modifier_mismatch" } else { "connection.modifier_failed" })
    } else if why.starts_with("the door") {
        ("door", "order.door_refused")
    } else {
        ("error", "order.invalid")
    };
    json!({ "kind": kind, "code": code, "message": why })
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

/// Construct a `BlockShell` for one tree node, if it is a block (`logic`, `listen`, `order`).
pub fn block_shell(doc: &Value, node: &Node) -> Option<Box<dyn crate::shell::BlockShell>> {
    let block = doc.pointer(&node.pointer).unwrap_or(&Value::Null);
    let keep = block
        .get("keep")
        .and_then(Value::as_object)
        .map(|m| {
            m.iter()
                .filter_map(|(k, v)| v.as_str().map(|s| crate::shell::KeepFormula { key: k.clone(), text: s.to_string() }))
                .collect()
        })
        .unwrap_or_default();
    let header = crate::shell::ShellHeader {
        id: crate::tree::key(node).to_string(),
        programs: crate::cycle::formulas(block),
        reads: crate::cycle::Reads::default(),
        ports: crate::shell::Ports::default(),
    };
    match node.kind.as_deref() {
        Some("logic") => Some(Box::new(logic::LogicShell { header, keep })),
        Some("listen") => Some(Box::new(listen::ListenShell { header, keep })),
        Some("order") => Some(Box::new(order::OrderShell { header, keep })),
        _ => None,
    }
}

/// Build all `BlockShell`s for a strategy file, with their `ports` filled from the solved store types.
pub fn block_shells(doc: &Value, tree: &Tree<Node>, surface: &Value) -> BTreeMap<String, Box<dyn crate::shell::BlockShell>> {
    let conns = crate::connection::read(doc);
    let names = crate::connection::names(&conns, surface);
    let (stores, _) = crate::connection::stores(doc, tree, &names);
    let programs = crate::formula::Programs::default();
    let refs = crate::cycle::references(doc, tree, &programs);
    let mut out = BTreeMap::new();
    for n in crate::tree::in_order(tree) {
        let node = n.value();
        let key = crate::tree::key(node).to_string();
        let block = doc.pointer(&node.pointer).unwrap_or(&Value::Null);
        let keep = block
            .get("keep")
            .and_then(Value::as_object)
            .map(|m| {
                m.iter()
                    .filter_map(|(k, v)| v.as_str().map(|s| crate::shell::KeepFormula { key: k.clone(), text: s.to_string() }))
                    .collect()
            })
            .unwrap_or_default();
        let store_schema = stores.get(&node.number).cloned().unwrap_or(Value::Null);
        let header = crate::shell::ShellHeader {
            id: key.clone(),
            programs: crate::cycle::formulas(block),
            reads: refs.get(&key).cloned().unwrap_or_default(),
            ports: crate::shell::Ports {
                takes: Value::Null,
                gives_inside: store_schema.clone(),
                gives_outside: store_schema,
            },
        };
        let shell: Option<Box<dyn crate::shell::BlockShell>> = match node.kind.as_deref() {
            Some("logic") => Some(Box::new(logic::LogicShell { header, keep })),
            Some("listen") => Some(Box::new(listen::ListenShell { header, keep })),
            Some("order") => Some(Box::new(order::OrderShell { header, keep })),
            _ => None,
        };
        if let Some(shell) = shell {
            out.insert(key, shell);
        }
    }
    out
}

/// The venue says a resting stop is gone (overview rule 13). One Agentix cancelled itself is expected, and is left alone.
/// Otherwise, on a trade that still holds, the stop's block listens again and asks the door again, as a new placement.
fn settle_gone(run: &mut Run, ids: &BTreeMap<String, NodeId>) {
    for gone in run.step.gone.clone() {
        let Some(number) = run.m.blocks.iter().find(|(_, p)| p.placed.as_deref() == Some(gone.ask.as_str())).map(|(n, _)| n.clone()) else {
            run.trace.push(format!("the venue says {} is gone, and no block placed it: nothing is placed again", gone.ask));
            continue;
        };
        let id = ids[&number];
        let Some(shell) = block_shell(run.doc, run.node(id)) else { continue };
        let res = {
            let connections = BTreeMap::new();
            let view = crate::shell::ShellView::for_block(run, id, &connections);
            shell.settle(&view, crate::shell::SettleInput::Gone(gone))
        };
        if let crate::shell::Settle::Gone { replaced, turned, note } = res {
            if let Some(note) = note {
                run.trace.push(note);
            }
            if let Some(ask) = replaced {
                run.props(&number).placed = None;
                run.replaced.push(ask);
                run.moved(&number, State::Listening, "the venue says its stop is gone: placing it again");
            }
            if let Some(turned) = turned {
                let act = run.noted(id, turned);
                run.apply(id, act);
            }
        }
    }
}

/// Before the walk: each answer to its waiting block, each deadline past, each `ttl` run out.
pub fn settle(run: &mut Run) {
    let ids: BTreeMap<String, NodeId> = crate::tree::in_order(run.tree).filter(|n| is_block(n.value())).map(|n| (crate::tree::key(n.value()).to_string(), n.id())).collect();
    let waiting_on = |m: &Mission, ask: &str| m.blocks.iter().find(|(_, p)| p.state == State::Waiting && p.out.as_ref().is_some_and(|o| o.id == ask)).map(|(n, _)| n.clone());
    for reply in run.step.replies.clone() {
        let ask = match &reply {
            Reply::Door { ask, .. } | Reply::Scout { ask, .. } => ask.clone(),
        };
        // An answer this pass doesn't wait on belongs to another pass context (the main pass or another coin), or to
        // none: the cycle journals an answer no block waits on.
        let Some(number) = waiting_on(&run.m, &ask) else { continue };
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
        let door_status = match &reply {
            Reply::Door { status, .. } => Some(status.clone()),
            _ => None,
        };
        let Some(shell) = block_shell(run.doc, run.node(id)) else { continue };
        let settled = {
            let connections = BTreeMap::new();
            let view = crate::shell::ShellView::for_block(run, id, &connections);
            shell.settle(&view, crate::shell::SettleInput::Reply(reply))
        };
        if let Some(st) = door_status {
            use crate::shapes::DoorStatus;
            if matches!(st, DoorStatus::Done | DoorStatus::Failed | DoorStatus::Refused) {
                run.props(&number).resting_order = None;
                if matches!(st, DoorStatus::Done) {
                    let fields = run.json(id).get("fields");
                    let is_exit = fields.and_then(|f| f.get("type")).and_then(Value::as_str) == Some("close")
                        || fields.and_then(|f| f.get("qty")).and_then(Value::as_str) == Some("held")
                        || (fields.and_then(|f| f.get("side")).and_then(Value::as_str) == Some("sell")
                            && fields.and_then(|f| f.get("type")).and_then(Value::as_str) == Some("market"));
                    if is_exit {
                        for p in run.m.blocks.values_mut() {
                            Rc::make_mut(p).resting_order = None;
                        }
                    }
                }
            }
        }
        match settled {
            crate::shell::Settle::Act(act) => {
                run.apply(id, act);
            }
            crate::shell::Settle::StayWaiting { note } => {
                run.trace.push(note);
            }
            crate::shell::Settle::Rest { to, why } => {
                run.props(&number).out = None;
                run.moved(&number, to, &why);
                run.rested.insert(number);
            }
            crate::shell::Settle::Gone { .. } => {}
        }
    }
    settle_gone(run, &ids);
    let now = run.step.now;
    for (number, id) in &ids {
        let p = run.m.blocks.get(number).cloned().unwrap_or_default();
        match p.state {
            State::Waiting => {
                let Some(out) = &p.out else { continue };
                if out.deadline_at.is_some_and(|d| now >= d) {
                    if out.to == crate::shapes::TO_SCOUT || out.to == crate::shapes::TO_USER {
                        // A late answer from the scout, or your silence, is a no (logic rule 4).
                        run.props(number).out = None;
                        run.moved(number, State::Listening, if out.to == crate::shapes::TO_USER { "you didn't answer in time" } else { "the scout didn't answer in time" });
                        run.rested.insert(number.clone());
                    } else {
                        // The door's answer never came: the order is unknown, kept open for its late answer, and never sent again.
                        run.unknown.push(out.id.clone());
                        run.catch_as(*id, "timeout: the deadline passed: the order is unknown, and isn't sent again", false);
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
