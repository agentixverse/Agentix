//! One cycle, end to end (runtime rules 1 to 8): a cycle starts from a queued event (door, agent, edit or
//! mission) or from what the connections hold (room data, clock ticks). It gathers the tool answers that the new
//! items need, routes and passes every mission once on one snapshot of the table, and commits. Only then does
//! the host send. A program is one per deployment, made by `load`. What survives a restart is what the last
//! commit saved; the rooms are joined again and hand over their newest messages.
//!
//! Hold: each room holds the newest message its room delivered, and a clock room holds its newest tick. A message
//! replaces the one held (runtime rules 12 and 13).
//!
//! Coins: a connection over several coins (its room has `{assets}`) holds one room per coin. A group under `each`
//! on it runs one copy per coin, each with the coin's own names; a function over such a connection is called once,
//! as `{ jobs }`, with one job per coin that has a new message (connections rules 8 and 12).
//!
//! Route: a block listening since before the cycle runs only if it reads a name that changed since the last pass,
//! or it always runs (it selects blocks, reads `self`, or has a `cooldown`). Such a block held last time on the
//! same names, so skipping it can't change its answer. A block that starts in this cycle always runs.
//!
//! Spec: docs/reference/composer/runtime.mdx rules 1 to 8, 11, 12, 14 and 16; missions.mdx rules 6, 8 and 11;
//! connections.mdx rules 8, 10 and 12; context/build-plan.md, 6.6a "Finished shape".
use crate::block::{self, CoinCopy, Mission, Reply, Step};
use crate::connection::{self, Connection};
use crate::file::Refusal;
use crate::formula::{self};
use crate::group;
use crate::instance::{AskStatus, Fill, Instance, Instances, OpenAsk};
use crate::mailbox::{Mailbox, Queued};
use crate::shapes::{Answer, Answers, Ask, Call, ClockEvent, CloseFailed, Commit, ConnectionEvent, DataEvent, DoorEvent, DoorStatus, Event, Gather, Gathered, Idle, MissionEvent, Refused, RefusedError, ToolEvent, Trace, TO_JOURNAL, TO_SCOUT, is_door_to};
use crate::trace;
use crate::tree::{self, Node};
use ego_tree::Tree;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value as Json};
use std::collections::{BTreeMap, BTreeSet};
use std::rc::Rc;

/// The deadline a function gets when its connection gives none: 2 seconds (decision 13, owner, 2026-11-14).
pub(crate) const DEFAULT_DEADLINE_MS: i64 = 2_000;

/// What one block reads, from its formulas (runtime rule 14): the names, and whether it must run every cycle.
/// A block that selects other blocks, reads `self`, or has a `cooldown` depends on more than its names.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Reads {
    pub names: BTreeSet<String>,
    pub always: bool,
}

/// The formulas a block holds: its `pass`, its `keep` values, and each `{ "cel": … }` in its fields.
pub(crate) fn formulas(block: &Json) -> Vec<String> {
    fn cels(v: &Json, out: &mut Vec<String>) {
        match v {
            Json::Object(o) => {
                if let Some(cel) = o.get("cel").and_then(Json::as_str) {
                    out.push(cel.to_string());
                }
                o.values().for_each(|x| cels(x, out));
            }
            Json::Array(a) => a.iter().for_each(|x| cels(x, out)),
            _ => {}
        }
    }
    let mut out: Vec<String> = block.get("pass").and_then(Json::as_str).map(str::to_string).into_iter().collect();
    out.extend(block.get("keep").and_then(Json::as_object).into_iter().flat_map(|keep| keep.values().filter_map(Json::as_str).map(str::to_string)));
    if let Some(fields) = block.get("fields") {
        cels(fields, &mut out);
    }
    out
}

/// What every block of the tree reads, by its number, from the formulas the file holds (runtime rule 14).
pub fn references(file: &Json, tree: &Tree<Node>, programs: &formula::Programs) -> BTreeMap<String, Reads> {
    let mut out = BTreeMap::new();
    for n in tree::in_order(tree) {
        let node = n.value();
        if !block::is_block(node) {
            continue;
        }
        let block = file.pointer(&node.pointer).cloned().unwrap_or(Json::Null);
        let mut reads = Reads { names: BTreeSet::new(), always: block.get("bound").and_then(|b| b.get("cooldown")).is_some() };
        if let Some(on) = block.get("on").and_then(Json::as_str) {
            reads.names.insert(on.to_string());
        }
        if let Some(upd_on) = block.pointer("/update/on").and_then(Json::as_str) {
            reads.names.insert(upd_on.to_string());
        }
        // An entry is guarded by its stop's price (overview rule 12): it depends on the names that price reads, so it is
        // woken when they change, as the stop itself is.
        let mut texts = formulas(&block);
        let fields = block.get("fields");
        let via_conn = node.via.as_deref().and_then(|v| file.pointer(&format!("/connections/{v}"))).cloned().unwrap_or(Json::Null);
        let entry = fields.is_some_and(|f| crate::modes::for_connection(&via_conn).is_some_and(|m| m.is_entry(f)) && f.get("stop_loss").is_none());
        if entry {
            // Every stop that could protect it, for any of its coins: a wake never misses the one a run picks.
            for stop in tree::in_order(tree).skip_while(|m| m.id() != n.id()).skip(1).filter(|m| {
                m.value().kind.as_deref() == Some("order")
                    && file
                        .pointer(&m.value().pointer)
                        .and_then(|o| o.get("fields"))
                        .is_some_and(crate::check::is_qualifying_stop_fields)
                    && crate::check::may_protect(file, n, *m)
            }) {
                let price = file
                    .pointer(&stop.value().pointer)
                    .and_then(|o| o.get("fields"))
                    .and_then(crate::check::stop_trigger_field)
                    .cloned()
                    .unwrap_or(Json::Null);
                texts.extend(formulas(&json!({ "fields": { "trigger_price": price } })));
            }
        }
        let lets = connection::lets_at(file, tree, &node.pointer);
        let mut expanded: BTreeSet<String> = BTreeSet::new();
        let mut queue: Vec<String> = texts;
        while let Some(text) = queue.pop() {
            match programs.get(&text) {
                Ok(f) => {
                    reads.always |= !f.selectors.is_empty() || f.reads.contains("self");
                    for name in &f.reads {
                        if let Some(expr) = lets.get(name) {
                            if expanded.insert(name.clone()) {
                                queue.push(expr.clone());
                            }
                        } else {
                            reads.names.insert(name.clone());
                        }
                    }
                }
                // A formula that doesn't compile was refused at save; if one reaches here, it runs every cycle.
                Err(_) => reads.always = true,
            }
        }
        out.insert(tree::key(node).to_string(), reads);
    }
    out
}

/// A room's held message: its list, or its error, the id of the message that brought it, and the composer's clock
/// when it arrived.
#[derive(Clone, Debug, Default)]
pub struct Row {
    body: Vec<Json>,
    time: Option<i64>,
    error: Option<String>,
    pub(crate) event: String,
    arrived: i64,
}

impl Row {
    /// What identifies the message for posting: its newest item/list content when it has a body, or its event id.
    pub(crate) fn key(&self) -> String {
        if self.body.is_empty() {
            self.event.clone()
        } else {
            serde_json::to_string(&(&self.time, &self.body)).unwrap_or_else(|_| self.event.clone())
        }
    }
}

/// A function's answer, held like a message: per job (per coin), replaced when a new answer arrives. `at` is when it
/// arrived, so its readers' `age` shows how old it is (rule 5).
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Held {
    pub value: Json,
    pub at: i64,
}

/// The message a room's last cycle read: its id and when it arrived (runtime rule 2). The commit records it, as the
/// record of what each cycle read; the composer compares a held message with it, and nothing else (rule 12).
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
pub struct Posted {
    pub id: String,
    pub arrived: i64,
}

/// What is saved at each commit, and read back by `load`: every mission, the posted messages, the clock, and the
/// outbox, which stays saved until the host has sent it (runtime "The composer dies between Commit and Send").
fn default_save_version() -> u32 {
    1
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
struct Save {
    #[serde(default = "default_save_version")]
    version: u32,
    missions: Instances,
    #[serde(default)]
    posted: BTreeMap<String, Posted>,
    #[serde(default)]
    now: i64,
    #[serde(default)]
    outbox: Vec<Ask>,
    #[serde(default)]
    answers: BTreeMap<String, Held>,
    /// Each `wake: all` connection's last closed round's `time` (connections rule 9), so a reload doesn't open it again.
    #[serde(default)]
    closed: BTreeMap<String, f64>,
}

/// `Save`, written from the state by reference: the same fields in the same order, without copying the state each cycle.
#[derive(Serialize)]
struct SaveRef<'a> {
    version: u32,
    missions: &'a Instances,
    posted: &'a BTreeMap<String, Posted>,
    now: i64,
    outbox: &'a [Ask],
    answers: &'a BTreeMap<String, Held>,
    closed: &'a BTreeMap<String, f64>,
}

/// The held messages by room. A cycle's snapshot is a shared pointer to this table: a message that arrives later
/// copies the table only if a snapshot still holds it, and the messages are shared, never copied.
pub type Snapshot = Rc<BTreeMap<String, Rc<Row>>>;

/// One coin of a connection over several coins: its word, its room, its list, and its four names as the snapshot
/// gives them (`raw`) and as its `in` modifiers give them (`names`), or why it can't say. Shared: a cycle makes each
/// coin's names once, for its gather and its copies.
#[derive(Clone)]
pub struct CoinOf {
    pub(crate) word: String,
    pub(crate) room: String,
    assets: Json,
    raw: Result<Rc<Json>, String>,
    pub(crate) names: Result<Rc<Json>, String>,
}

/// One cycle, from the event that started it to its commit. It works on `snapshot`, the table as it stood when it
/// started (rule 3): a message that arrives while it gathers is for the next cycle.
struct Cycle {
    event: String,
    now: i64,
    snapshot: Snapshot,
    /// Connections that woke and have a new message (`new`, for `listen`'s `on`), and the rooms whose new message
    /// this cycle posts (`fresh`).
    new: BTreeSet<String>,
    fresh: BTreeSet<String>,
    woke: BTreeSet<String>,
    /// Each connection over several coins, coin by coin: made by the gather, which every cycle runs.
    coins: Rc<BTreeMap<String, Vec<CoinOf>>>,
    /// The door's answers, for the blocks that wait on them, and the trade connections they came on: their readers run.
    replies: Vec<Reply>,
    answered: BTreeSet<String>,
    /// The tool calls out, each with its deadline in milliseconds. A function over a set of coins is called once with
    /// `{ jobs }`; its answers are keyed `function@word`, one for each coin.
    calls: Vec<Call>,
    due: BTreeMap<String, i64>,
    job_words: BTreeMap<String, Vec<String>>,
    /// The answers this cycle's calls didn't bring in time: their readers can't say this cycle. What they held stays held.
    missed: BTreeSet<String>,
    /// The coins, by word, that sat an `all` round out this cycle, and the `connection.missed` entries to journal for each
    /// mission: the connection and the coins' lists (connections rule 9).
    sat_out: BTreeSet<String>,
    missed_rounds: Vec<Json>,
    /// What the runtime said that isn't a block's move: a late answer, a block that can't say, a door answer no block waits on,
    /// an event this composer can't run here. The journal has no narrative type for these (room.journal), so they are notes.
    notes: Vec<String>,
    /// The scout's tool call this cycle runs, in its mission (agent-channel rule 6). Its effect is made in `finish`.
    agent: Option<ToolEvent>,
    /// Scout availability as held when this cycle started.
    scout_down: bool,
    /// The deployment's state as held when this cycle started (overview rule 14).
    deployment: block::Deployment,
    /// The resting stops the venue says are gone this cycle (overview rule 13).
    gone: Vec<block::VenueGone>,
}

impl Cycle {
    fn new(event: String, now: i64, snapshot: Snapshot) -> Self {
        Cycle {
            agent: None,
            scout_down: false,
            deployment: Default::default(),
            gone: vec![],
            event,
            now,
            snapshot,
            new: BTreeSet::new(),
            fresh: BTreeSet::new(),
            woke: BTreeSet::new(),
            coins: Rc::default(),
            replies: vec![],
            answered: BTreeSet::new(),
            calls: vec![],
            due: BTreeMap::new(),
            job_words: BTreeMap::new(),
            missed: BTreeSet::new(),
            sat_out: BTreeSet::new(),
            missed_rounds: vec![],
            notes: vec![],
        }
    }
}

/// One deployment's program: the strategy, its mailbox, the held messages, and every mission.
pub struct Program {
    file: Json,
    tree: Tree<Node>,
    connections: BTreeMap<String, Connection>,
    conn_shells: BTreeMap<String, Box<dyn crate::shell::ConnectionShell>>,
    mailbox: Mailbox,
    /// Each room's held message, replaced on arrival.
    rows: Snapshot,
    /// Each clock room's newest tick, until a cycle takes it.
    ticks: BTreeMap<String, String>,
    posted: BTreeMap<String, Posted>,
    instances: Instances,
    now: i64,
    resend: Vec<Ask>,
    gathering: Option<Cycle>,
    /// Who reads each name (the listeners map, runtime rule 14), and the blocks that run every cycle.
    listeners: BTreeMap<String, BTreeSet<String>>,
    always: BTreeSet<String>,
    /// The names as the last pass saw them: what changed since is what the route runs for (runtime rule 4).
    last_names: BTreeMap<String, Json>,
    /// Each formula compiled once (runtime Fields, "Programs").
    programs: formula::Programs,
    /// The functions' answers, held per job (rule 5): replaced when a new answer arrives, kept while nothing new comes.
    answers: BTreeMap<String, Held>,
    /// The connections in the order their `in` modifiers read each other (connections::reading_order).
    order: Vec<String>,
    /// The connections a group runs `each` over: a formula outside a copy reads each of them as every coin together.
    each_over: BTreeSet<String>,
    /// The names a block outside every copy reads: only these are built as every coin together, so a strategy with no
    /// such block copies no coin's record for its outside view.
    outside_reads: BTreeSet<String>,
    /// Set when a commit was over `WRITE_LIMIT`: the program gives this answer from then on.
    refused: Option<Refused>,
    /// Each `wake: all` connection's open round (connections "The wake rules"). Not saved: after a restart the rooms hand over
    /// their newest messages, and a new round opens on them.
    rounds: Rounds,
    /// Whether the scout can't take a message, as the host last said (overview rule 18): held newest-wins, like a clock tick,
    /// and read at the start of each cycle. Not saved: the host says it again.
    scout_down: bool,
    /// The deployment's state, as the host last said (overview rule 14): held newest-wins, like the scout's state,
    /// and read at the start of each cycle. Not saved: the host says it again.
    deployment: block::Deployment,
    /// Each block's store schema, typed from the surface the file was checked against (overview rule 18).
    /// Empty when the file was checked without a surface: then a write is not checked.
    stores: BTreeMap<String, Json>,
    /// Unsupplied connections in this test run (`true` = `in_test: "pass"`, `false` = `in_test: "block"`).
    /// Empty in live runs (build plan 10.1d, F21 / D2).
    unsupplied: Rc<BTreeMap<String, bool>>,
}

/// Optional load/run context passed to `Program::load_with_context` (build plan 10.1d, F21 / D2).
#[derive(Clone, Debug, Default, Deserialize)]
pub struct LoadContext {
    #[serde(default)]
    pub unsupplied: Vec<String>,
}

/// The `all` rounds (connections "The wake rules"): each connection's open round, and the `time` its last round closed on. An item
/// at or before that `time` opens no round (connections rule 9).
#[derive(Clone, Default)]
pub struct Rounds {
    pub(crate) open: BTreeMap<String, connection::AllRound>,
    pub(crate) closed: BTreeMap<String, f64>,
}

impl Program {
    /// Reads the file, the save of the last commit (`Json::Null` for a program that starts now), and the surface
    /// it was checked against. Each refusal names its part; the file runs nowhere it is refused.
    pub fn load(file: &Json, saved: &Json, surface: &Json) -> Result<Program, Vec<Refusal>> {
        Self::load_with_context(file, saved, surface, &LoadContext::default())
    }

    /// Reads the file with an explicit load/run context (`unsupplied` connections in a test; empty live).
    pub fn load_with_context(file: &Json, saved: &Json, surface: &Json, ctx: &LoadContext) -> Result<Program, Vec<Refusal>> {
        // Repeat check's file-only validation. The host must still check the installed surface at deployment (6.8b).
        let checked: Json = serde_json::from_str(&crate::check(&file.to_string(), "{}"))
            .expect("check returns JSON");
        if checked["passed"] != true {
            let text = |r: &Json, k: &str| r[k].as_str().unwrap_or_default().to_string();
            let mut errors: Vec<Refusal> = checked["refusals"].as_array().into_iter().flatten().map(|r| {
                Refusal { block: r["block"].as_str().map(str::to_string), pointer: text(r, "pointer"), code: text(r, "code"), reason: text(r, "reason") }
            }).collect();
            if let Some(tree) = tree::read(file) {
                errors.extend(refusals(&tree, &connection::connection_shells(file, &tree, &Json::Null)));
            }
            return Err(errors);
        }
        let tree = tree::read(file).ok_or_else(|| vec![refused("file.schema", "/tree", "the file has no tree".into())])?;
        let connections = connection::read(file);
        let conn_shells = connection::connection_shells(file, &tree, surface);
        let stores = if connection::has_surface(surface) {
            let seen = connection::names(&connections, surface);
            connection::stores(file, &tree, &seen).0
        } else {
            BTreeMap::new()
        };
        let programs = formula::Programs::default();
        let cant_run = refusals(&tree, &conn_shells);
        if !cant_run.is_empty() {
            return Err(cant_run);
        }
        for shell in conn_shells.values() {
            for text in &shell.header().programs {
                programs.preload(text);
            }
        }
        for c in connections.values() {
            for text in c.modifiers.in_mods.iter().chain(&c.modifiers.out_mods) {
                programs.preload(text);
            }
        }
        let mut save: Save = if saved.is_null() {
            Save { version: 2, ..Default::default() }
        } else {
            serde_json::from_value(saved.clone()).map_err(|e| vec![refused("save.unreadable", "", format!("the saved state isn't readable: {e}"))])?
        };
        let unknown = |errors: Vec<String>| errors.into_iter().map(|why| refused("save.unknown_part", "", why)).collect::<Vec<_>>();
        match save.version {
            1 => migrate_v1(&tree, &mut save).map_err(unknown)?,
            2 => validate_groups(&tree, &save).map_err(unknown)?,
            v => return Err(vec![refused("save.version", "", format!("unsupported save version {v}"))]),
        }
        let reads = references(file, &tree, &programs);
        let mut outside_reads = BTreeSet::new();
        for n in tree::in_order(&tree) {
            if block::is_block(n.value()) && !n.ancestors().any(|a| a.value().each.is_some()) {
                outside_reads.extend(reads.get(tree::key(n.value())).into_iter().flat_map(|r| r.names.iter().cloned()));
            }
        }
        for c in connections.values() {
            for text in c.modifiers.in_mods.iter().chain(&c.modifiers.out_mods) {
                if let Ok(f) = programs.get(text) {
                    outside_reads.extend(f.reads.iter().filter(|r| *r != "data").cloned());
                }
            }
        }
        let mut listeners: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
        let mut always = BTreeSet::new();
        for (number, reads) in reads {
            for name in reads.names {
                listeners.entry(name).or_default().insert(number.clone());
            }
            if reads.always {
                always.insert(number);
            }
        }
        let each_over = crate::connection::coin_sets_run_each(&tree);
        let order = connection::reading_order(&connections);
        // Validate `unsupplied` (build plan 10.1d, F21 / D2), failing closed at load:
        // 1) every unsupplied connection must declare `in_test` ("pass" or "block");
        // 2) no order block (including its stop / target fields) may read an unsupplied connection.
        let mut unsupplied_map = BTreeMap::new();
        if !ctx.unsupplied.is_empty() {
            let mut in_test_refusals = Vec::new();
            let unsupplied_set: BTreeSet<String> = ctx.unsupplied.iter().cloned().collect();
            for name in &unsupplied_set {
                if let Some(conn) = connections.get(name) {
                    match conn.in_test.as_deref() {
                        Some("pass") => { unsupplied_map.insert(name.clone(), true); }
                        Some("block") => { unsupplied_map.insert(name.clone(), false); }
                        _ => in_test_refusals.push(refused(
                            "in_test.missing",
                            &format!("/connections/{name}"),
                            format!("connection {name} is unsupplied in this test and does not declare in_test"),
                        )),
                    }
                }
            }
            for n in tree::in_order(&tree) {
                let node = n.value();
                if node.kind.as_deref() != Some("order") {
                    continue;
                }
                let block = file.pointer(&node.pointer).cloned().unwrap_or(Json::Null);
                let mut order_reads = BTreeSet::new();
                if let Some(via) = block.get("via").and_then(Json::as_str) {
                    order_reads.insert(via.to_string());
                }
                for text in formulas(&block) {
                    if let Ok(f) = programs.get(&text) {
                        order_reads.extend(f.reads.iter().cloned());
                    }
                }
                for name in order_reads {
                    if unsupplied_set.contains(&name) {
                        in_test_refusals.push(Refusal {
                            block: Some(node.number.clone()),
                            pointer: node.pointer.clone(),
                            code: "in_test.order".into(),
                            reason: format!("order block {} reads unsupplied connection {name}, which cannot be disarmed in a test", node.number),
                        });
                    }
                }
            }
            if !in_test_refusals.is_empty() {
                return Err(in_test_refusals);
            }
        }
        Ok(Program {
            file: file.clone(),
            tree,
            connections,
            conn_shells,
            mailbox: Mailbox::default(),
            rows: Snapshot::default(),
            ticks: BTreeMap::new(),
            posted: save.posted,
            instances: save.missions,
            now: save.now,
            resend: save.outbox,
            gathering: None,
            listeners,
            always,
            last_names: BTreeMap::new(),
            programs,
            answers: save.answers,
            order,
            each_over,
            outside_reads,
            refused: None,
            rounds: Rounds { open: BTreeMap::new(), closed: save.closed },
            scout_down: false,
            deployment: Default::default(),
            stores,
            unsupplied: Rc::new(unsupplied_map),
        })
    }

    /// Which blocks read each name (runtime rule 14): the listeners map, built at load from the formulas.
    pub fn listeners(&self) -> &BTreeMap<String, BTreeSet<String>> {
        &self.listeners
    }

    /// The rooms to join, each with the items to ask for: the longest any connection on it wants. `clock.1s`
    /// is always among them (runtime rule 11), and each clock a `wake: every` connection reads (connections).
    pub fn rooms(&self) -> Vec<(String, u64)> {
        let mut rooms: BTreeMap<String, u64> = BTreeMap::from([("clock.1s".to_string(), 1)]);
        for shell in self.conn_shells.values() {
            for (room, last) in shell.subscribe() {
                let want = rooms.entry(room).or_insert(0);
                *want = (*want).max(last);
            }
        }
        rooms.into_iter().collect()
    }

    /// Whether this program is waiting on tool answers, so the host's `answer` reaches the version that asked (F1).
    pub fn is_gathering(&self) -> bool {
        self.gathering.is_some()
    }

    /// The missions this version holds, by id (F1): for routing a door or scout event to its version.
    pub fn mission_ids(&self) -> Vec<i64> {
        self.instances.keys().copied().collect()
    }

    /// Whether this version holds an open ask or an `if` close with this id (F1): a door answer names only its
    /// ask, never its mission, so the owning version is found by scanning asks and closes.
    pub fn has_ask(&self, ask: &str) -> bool {
        self.instances.values().any(|inst| inst.asks.contains_key(ask) || inst.mission.closes.contains_key(ask))
    }

    /// Whether a block in this version placed a resting stop under this ask (overview rule 13).
    pub fn has_placed_ask(&self, ask: &str) -> bool {
        self.instances.values().any(|inst| {
            inst.mission.blocks.values().chain(inst.mission.coins.values().flat_map(|c| c.blocks.values())).any(|p| p.placed.as_deref() == Some(ask))
        })
    }

    /// `take(event)`: a queued event joins the mailbox; room data and clock ticks are held, the newest of each.
    pub fn take(&mut self, event: Event) {
        match event {
            Event::Data(d) => crate::profile::span("store", || self.hold_data(d)),
            Event::Clock(c) => self.hold_tick(c),
            Event::ScoutState(s) => self.scout_down = s.scout_down,
            Event::Deployment(d) => {
                self.deployment = match d.state {
                    crate::shapes::DeploymentState::Deployed => block::Deployment::Deployed,
                    crate::shapes::DeploymentState::Paused => block::Deployment::Paused,
                    crate::shapes::DeploymentState::WindingDown => block::Deployment::WindingDown,
                };
            }
            Event::Connection(c) => self.mailbox.push(Queued::Connection(c)),
            Event::Edit(e) => self.mailbox.push(Queued::Edit(e)),
            Event::VenueGone(g) => self.mailbox.push(Queued::VenueGone(g)),
        }
    }

    /// `next()`: the answer for the next thing to do. A saved outbox goes first. Then the queue, in order; then, when
    /// it is empty, the held messages, if they wake a cycle. Each answer is a gather, a commit, or idle.
    // `next` is the name of the composer's public call, not an iterator.
    #[allow(clippy::should_implement_trait)]
    pub fn next(&mut self) -> Answer {
        if let Some(refused) = &self.refused {
            return Answer::Refused(refused.clone());
        }
        if let Some(cycle) = &self.gathering {
            return Answer::Gather(Gather { event: cycle.event.clone(), calls: cycle.calls.clone(), version: None });
        }
        if !self.resend.is_empty() {
            return self.resend_outbox();
        }
        let mut cycle = match self.mailbox.take() {
            Some(Queued::Connection(c)) => {
                let mut cycle = self.connection_event(c);
                // Drain all queued door answers in one cycle, in arrival order, never replacing any.
                while self.mailbox.peek_is_connection(|next| next.connection != "mission" && next.connection != "scout") {
                    if let Some(Queued::Connection(more)) = self.mailbox.take() {
                        self.apply_connection_event(&mut cycle, more);
                    }
                }
                cycle
            }
            Some(event) => self.queued(event),
            None => match crate::profile::span("triggered", || self.triggered()) {
                Some(cycle) => cycle,
                None => return Answer::Idle(Idle {}),
            },
        };
        cycle.scout_down = self.scout_down;
        cycle.deployment = self.deployment;
        crate::profile::span("gather", || self.gather(cycle))
    }

    /// `answer(answers)`: the tool answers of the gather the program asked for, then the cycle goes on. An answer
    /// that came after its call's deadline is dropped, and the blocks reading it can't say (runtime rule 5).
    pub fn answer(&mut self, answers: Answers) -> Answer {
        if let Some(refused) = &self.refused {
            return Answer::Refused(refused.clone());
        }
        let Some(mut cycle) = self.gathering.take() else { return self.next() };
        let mut accepted = BTreeSet::new();
        for gathered in answers.answers {
            let (connection, at, value) = match gathered {
                Gathered::Output(returned) => (returned.connection, returned.answered_at, returned.output),
                Gathered::Error(failed) => {
                    cycle.notes.push(format!("{} answered an error: {:?}; last good answer remains held", failed.connection, failed.error));
                    continue;
                },
            };
            match cycle.due.get(&connection).copied() {
                None => cycle.notes.push(format!("an answer for {connection}, which wasn't asked for: dropped")),
                Some(due) if at > due => cycle.notes.push(format!("{connection} answered after its deadline: dropped, so its readers can't say this cycle")),
                Some(_) => accepted.extend(self.hold_answer(&mut cycle, &connection, value, at)),
            }
        }
        for call in &cycle.calls {
            let keys = answer_keys(&call.connection, &cycle.job_words);
            if keys.iter().all(|key| !accepted.contains(key)) {
                cycle.notes.push(format!("{} gave no answer in time", call.connection));
            }
            cycle.missed.extend(keys.into_iter().filter(|key| !accepted.contains(key)));
        }
        self.finish(cycle)
    }

    /// Holds a call's answer, if it came in time: for a function over a set of coins, one answer per coin's job, and
    /// an error leaves that job's previous answer held. Returns only the keys it held.
    fn hold_answer(&mut self, cycle: &mut Cycle, connection: &str, value: Json, at: i64) -> Vec<String> {
        let keys = answer_keys(connection, &cycle.job_words);
        let values = match cycle.job_words.get(connection) {
            None => vec![value],
            Some(words) => match value.get("jobs") {
                Some(Json::Array(jobs)) if jobs.len() == words.len() => jobs.clone(),
                _ if value.get("error").is_some() => vec![value.clone(); words.len()],
                _ => {
                    cycle.notes.push(format!("{connection} answered something other than one job per coin: dropped"));
                    return vec![];
                }
            },
        };
        let mut accepted = Vec::new();
        for (key, value) in keys.into_iter().zip(values) {
            if value.as_object().is_some_and(|o| o.len() == 1 && o.contains_key("error")) {
                cycle.notes.push(format!("{key} answered an error: {}; last good answer remains held", value["error"]));
                continue;
            }
            self.answers.insert(key.clone(), Held { value, at });
            accepted.push(key);
        }
        accepted
    }

    /// A message from a room. It replaces what the room held, if a connection reads the room.
    fn hold_data(&mut self, d: DataEvent) {
        let body = d.body.unwrap_or_default();
        let knows = d.visible_at.or(d.time).or_else(|| body.first().and_then(|i| i.get("time")).and_then(Json::as_i64));
        if let Some(t) = knows {
            self.now = self.now.max(t);
        }
        let time = d.time.or_else(|| body.first().and_then(|i| i.get("time")).and_then(Json::as_i64));
        let row = Row { body, time, error: d.error.map(|e| format!("{}: {}", e.kind, e.message)), event: d.id, arrived: self.now };
        if self.connections.values().any(|c| connection::rooms(c).contains(&d.room)) {
            Rc::make_mut(&mut self.rows).insert(d.room, Rc::new(row));
        }
    }

    /// A `clock` tick replaces its room's held tick, and moves the clock.
    fn hold_tick(&mut self, c: ClockEvent) {
        self.now = self.now.max(c.time);
        self.ticks.insert(c.room, c.id);
    }

    /// The cycle that the held messages wake (rule 2): a `wake: each` connection with a message its room hasn't
    /// posted, and a `wake: every` connection on a clock room that ticked. The ticks are taken whether or not anything
    /// waits on them. `None` when nothing wakes and no ask's deadline has passed: the cycle ends at Store.
    fn triggered(&mut self) -> Option<Cycle> {
        let ticks = std::mem::take(&mut self.ticks);
        let mut cycle = Cycle::new(String::new(), self.now, Rc::clone(&self.rows));
        for (name, shell) in &self.conn_shells {
            let mut view = crate::shell::ShellView::for_connection(&self.file, &self.tree, &self.programs, &self.connections, self.now);
            view.rows = Some(&self.rows);
            view.posted = Some(&self.posted);
            view.ticks = Some(&ticks);
            view.rounds = Some(&self.rounds);
            let effect = shell.wake(&view);
            if let Some(upd) = effect.rounds_update {
                if let Some(open) = upd.open {
                    self.rounds.open.insert(name.clone(), open);
                } else {
                    self.rounds.open.remove(name);
                }
                if let Some(closed) = upd.closed {
                    self.rounds.closed.insert(name.clone(), closed);
                }
            }
            if !effect.sat_out.is_empty() {
                cycle.sat_out.extend(effect.sat_out);
            }
            cycle.missed_rounds.extend(effect.missed);
            cycle.notes.extend(effect.notes);
            if effect.woke {
                cycle.woke.insert(name.clone());
                cycle.new.insert(name.clone());
                cycle.fresh.extend(effect.fresh);
                if cycle.event.is_empty() {
                    cycle.event = effect.event.unwrap_or_default();
                }
            }
        }
        let timed_out = self.instances.values().any(|i| {
            i.mission.blocks.values().chain(i.mission.coins.values().flat_map(|coin| coin.blocks.values()))
                .any(|p| p.out.as_ref().and_then(|o| o.deadline_at).is_some_and(|d| d <= self.now))
                || i.mission.closes.values().any(|c| !c.failed && c.deadline_at.is_some_and(|d| d <= self.now))
        });
        if cycle.woke.is_empty() && !timed_out {
            return None;
        }
        if cycle.event.is_empty() {
            cycle.event = format!("deadline.{}", self.now);
        }
        Some(cycle)
    }

    /// A queued event's cycle. A door answer fills its mission's order, and goes to the block that waits on it; one
    /// no block waits on is journaled. A mission starts once: an id already in use is the same mission.
    fn queued(&mut self, event: Queued) -> Cycle {
        match event {
            Queued::Connection(c) => self.connection_event(c),
            Queued::Edit(e) => self.unhandled("edit", e.id),
            Queued::VenueGone(g) => {
                let mut cycle = Cycle::new(g.id.clone(), self.now, Rc::clone(&self.rows));
                cycle.gone = g.gone.clone();
                cycle
            }
        }
    }

    fn connection_event(&mut self, c: ConnectionEvent) -> Cycle {
        if let Some(t) = c.time {
            self.now = self.now.max(t);
        }
        let mut cycle = Cycle::new(c.id.clone(), self.now, Rc::clone(&self.rows));
        self.apply_connection_event(&mut cycle, c);
        cycle
    }

    fn apply_connection_event(&mut self, cycle: &mut Cycle, c: ConnectionEvent) {
        if let Some(t) = c.time {
            self.now = self.now.max(t);
            cycle.now = self.now;
        }
        if let Some(err) = c.error {
            cycle.notes.push(format!("{} error ({}): {}", c.connection, err.kind, err.message));
            return;
        }
        // What arrives on the scout's or the mission's connection passes its `in` modifiers first (modifiers rule 1), reading
        // the names as the last pass saw them. What they give is read as that connection's event; one they can't give, or that
        // doesn't read as one, is an error on the connection, and the event isn't run (modifiers rule 3).
        let mut c = c;
        if let Some(conn) = self.connections.get(&c.connection).filter(|k| matches!(k.kind, connection::Kind::Channel { .. }) && !k.modifiers.in_mods.is_empty()) {
            let mut scope = self.last_names.clone();
            for (k, v) in &self.connections {
                if let connection::Kind::Value { is: Some(val), .. } = &v.kind {
                    scope.entry(k.clone()).or_insert_with(|| val.clone());
                }
            }
            let mut view = crate::shell::ShellView::for_connection(&self.file, &self.tree, &self.programs, &self.connections, self.now);
            view.names = Some(&scope);
            let arrived = c.body.take().unwrap_or(Json::Null);
            let given = connection::apply_modifiers(&conn.modifiers.in_mods, &view, arrived, &mut cycle.notes, &c.connection, "in")
                .map_err(|why| ("connection.modifier_failed", why))
                .and_then(|body| match connection::channel_in(&c.connection).and_then(|schema| connection::fits(&schema, &body)) {
                    Some(why) => Err(("connection.modifier_mismatch", why)),
                    None => Ok(body),
                });
            match given {
                Ok(body) => c.body = Some(body),
                Err((code, why)) => {
                    cycle.notes.push(format!("{}: {code}: what its in modifiers give can't be run, so the event {} isn't: {why}", c.connection, c.id));
                    return;
                }
            }
        }
        match c.connection.as_str() {
            "mission" => {
                let mission = c.body.as_ref().and_then(|b| b.get("mission")).and_then(whole).unwrap_or(0);
                let closed = c.body.as_ref().and_then(|b| b.get("closed")).and_then(Json::as_bool) == Some(true);
                let notes = std::mem::take(&mut cycle.notes);
                if closed {
                    self.instances.remove(&mission);
                    *cycle = Cycle::new(c.id, self.now, Rc::clone(&self.rows));
                } else {
                    *cycle = self.mission(MissionEvent { id: c.id, mission });
                }
                cycle.notes = notes;
            }
            "scout" => {
                let body = c.body.unwrap_or(Json::Null);
                match serde_json::from_value::<ToolEvent>(json!({
                    "id": c.id,
                    "mission": body.get("mission").and_then(whole).unwrap_or(0),
                    "tool": body.get("tool").cloned().unwrap_or(json!("read")),
                    "input": body.get("input").cloned().unwrap_or(json!({})),
                })) {
                    Ok(e) => {
                        let notes = std::mem::take(&mut cycle.notes);
                        *cycle = self.agent(e);
                        cycle.notes = notes;
                    }
                    Err(e) => cycle.notes.push(format!("scout event unreadable: {e}")),
                }
            }
            conn_name => {
                let Some(body) = c.body else {
                    cycle.notes.push(format!("{conn_name} event {} had no body", c.id));
                    return;
                };
                match serde_json::from_value::<DoorEvent>(body) {
                    Ok(mut d) => {
                        if d.id.is_empty() {
                            d.id = c.id.clone();
                        }
                        self.door_into(cycle, conn_name, d);
                    }
                    Err(e) => cycle.notes.push(format!("{conn_name} door body unreadable: {e}")),
                }
            }
        }
    }

    /// A door answer. It is matched by its ask id against each mission's own record of its asks, whether or not a block still
    /// waits on it, so every fill counts toward the holding of the coin it trades (order rule 10; 6.6a "holdings worked out from
    /// its own door events"). It also goes to the block, or the `if`'s close, that waits on it (overview rule 19).
    fn door_into(&mut self, cycle: &mut Cycle, conn_name: &str, d: DoorEvent) {
        // The answer as its mission's blocks read it on the trade connection (data-plane rule 3): only that mission's.
        let mut item = json!({ "ask": d.ask, "status": d.status });
        if let Some(f) = &d.filled {
            item["filled"] = json!(f);
        }
        if let Some(p) = d.price {
            item["price"] = json!(p);
        }
        if let Some(r) = &d.reason {
            item["reason"] = json!(r);
        }
        cycle.answered.insert(conn_name.to_string());

        let recorded = (!d.ask.is_empty())
            .then(|| self.instances.iter().find(|(_, inst)| inst.asks.contains_key(&d.ask)).map(|(id, _)| *id))
            .flatten();
        // A save from before the record of asks: the block that waits on it, or the `if` whose branch switch asked for this close.
        let owner = recorded.or_else(|| {
            (!d.ask.is_empty()).then(|| {
                self.instances
                    .iter()
                    .find_map(|(id, inst)| (owning_block(&inst.mission, &d.ask).is_some() || inst.mission.closes.contains_key(&d.ask)).then_some(*id))
            }).flatten()
        });
        let Some(mission) = owner else {
            // A fill no ask made (a kill's close, a sale on the venue's own site, a reconciliation): it arrives on the trade
            // connection by coin, and changes the holding of the mission that holds that coin (data-plane rule 4). With no
            // such mission, or more than one, it can't say whose it is, and it is refused by name rather than guessed.
            if let (Some(filled), Some(coin), Some(side)) = (&d.filled, &d.coin, &d.side) {
                let holders: Vec<i64> = self.instances.iter().filter(|(_, inst)| inst.holds_of(coin) == Ok(true)).map(|(id, _)| *id).collect();
                let label = connection::label_of_word(coin);
                match holders.as_slice() {
                    [m_id] => {
                        let inst = self.instances.get_mut(m_id).expect("found above");
                        let fill_id = if d.ask.is_empty() { d.id.clone() } else { d.ask.clone() };
                        inst.fills.insert(fill_id, Fill { side: side.clone(), filled: filled.clone(), coin: coin.clone(), block: String::new(), block_id: None, trade: d.trade.clone() });
                        let key = if inst.mission.coins.contains_key(coin) { format!("{conn_name}@{coin}") } else { conn_name.to_string() };
                        inst.answered(key, item, self.now);
                        cycle.notes.push(format!("a fill no ask made on {label} ({coin}: {side} {filled}): recorded in mission {m_id}, which holds it"));
                    }
                    [] => cycle.notes.push(format!("a fill no ask made on {label} ({coin}: {side} {filled}): no mission holds {coin}, so it isn't recorded")),
                    many => cycle.notes.push(format!("a fill no ask made on {label} ({coin}: {side} {filled}): missions {many:?} all hold {coin}, so it can't say whose it is, and it isn't recorded")),
                }
                return;
            }
            cycle.notes.push(format!("{} answered {:?}, and no block waits on that answer: no ask of a mission has that id", d.ask, d.status));
            return;
        };
        let side = match self.instances[&mission].asks.get(&d.ask) {
            Some(open) => open.side.clone(),
            None if self.instances[&mission].mission.closes.contains_key(&d.ask) => "sell".to_string(),
            None => owning_block(&self.instances[&mission].mission, &d.ask).map(|n| self.side_of(n.split('@').next().unwrap_or(""))).unwrap_or_default(),
        };
        let inst = self.instances.get_mut(&mission).expect("found above");
        let coin = inst.asks.get(&d.ask).map(|a| a.coin.clone()).unwrap_or_default();
        // A copy's blocks read their own coin's answers; outside every copy, the connection's (connections rule 10).
        let copy_coin = match (inst.asks.get(&d.ask), inst.mission.closes.get(&d.ask)) {
            (Some(open), _) => open.block.split_once('@').map(|(_, word)| word.to_string()),
            (None, Some(close)) => (!close.assets.is_null()).then(|| close.coin.clone()),
            (None, None) => inst.mission.coins.iter().find(|(_, c)| c.blocks.values().any(|p| p.out.as_ref().is_some_and(|o| o.id == d.ask))).map(|(word, _)| word.clone()),
        };
        let key = match copy_coin {
            Some(word) => format!("{conn_name}@{word}"),
            None => conn_name.to_string(),
        };
        inst.answered(key, item, self.now);
        // What leaves a holding without its stop, for the report (decision 50): a stop the door refused or failed, whatever its
        // catch, and a late fill on an entry whose deadline had passed, so its stop never ran.
        if let Some(open) = inst.asks.get(&d.ask) {
            let bkey = open.block_id.clone().unwrap_or_else(|| open.block.clone());
            if open.stop && matches!(d.status, DoorStatus::Refused | DoorStatus::Failed) {
                let why = format!("the door {} its stop: {}", if d.status == DoorStatus::Refused { "refused" } else { "failed" }, d.reason.clone().unwrap_or_else(|| "no reason given".into()));
                inst.no_stop.causes.insert(coin.clone(), (bkey, why));
            } else if open.status == AskStatus::Unknown && open.side == "buy" && d.filled.is_some() {
                inst.no_stop.causes.insert(coin.clone(), (bkey, "its entry filled after its deadline had passed, so its stop never ran".into()));
            }
        }
        if let Some(filled) = &d.filled {
            let open = inst.asks.get(&d.ask);
            let prev = inst.fills.get(&d.ask);
            let side = if !side.is_empty() { side } else { prev.map(|f| f.side.clone()).unwrap_or_default() };
            let coin = if !coin.is_empty() { coin } else { prev.map(|f| f.coin.clone()).unwrap_or_default() };
            let block = open.map(|a| a.block.clone()).or_else(|| prev.map(|f| f.block.clone())).unwrap_or_default();
            let block_id = open.and_then(|a| a.block_id.clone()).or_else(|| prev.and_then(|f| f.block_id.clone()));
            let trade = d.trade.clone().or_else(|| prev.and_then(|f| f.trade.clone()));
            inst.fills.insert(d.ask.clone(), Fill { side, filled: filled.clone(), coin, block, block_id, trade });
        }
        match d.status {
            // An entry with its stop attached: once it fills, its stop rests with it (decision 50, brackets).
            DoorStatus::Done if inst.asks.get(&d.ask).is_some_and(|a| a.bracket) => {
                if let Some(open) = inst.asks.get_mut(&d.ask) {
                    open.status = AskStatus::Resting;
                }
            }
            DoorStatus::Done | DoorStatus::Refused | DoorStatus::Failed => {
                inst.asks.remove(&d.ask);
            }
            DoorStatus::Sent | DoorStatus::Resting => {
                if let Some(open) = inst.asks.get_mut(&d.ask).filter(|a| a.status != AskStatus::Superseded) {
                    open.status = if d.status == DoorStatus::Sent { AskStatus::Sent } else { AskStatus::Resting };
                }
            }
            DoorStatus::Unknown => {
                if let Some(open) = inst.asks.get_mut(&d.ask).filter(|a| a.status != AskStatus::Superseded) {
                    open.status = AskStatus::Unknown;
                }
            }
        }
        let waits = replies_of(&inst.mission, &[Reply::Door { ask: d.ask.clone(), status: d.status, filled: None, reason: None }]).len() == 1;
        if !waits {
            cycle.notes.push(format!("{} answered {:?}: no block waits on it now; its fill is recorded", d.ask, d.status));
        }
        cycle.replies.push(Reply::Door { ask: d.ask, status: d.status, filled: d.filled, reason: d.reason });
    }

    fn mission(&mut self, m: MissionEvent) -> Cycle {
        let tree = &self.tree;
        if !self.instances.contains_key(&m.mission) {
            let mut inst = Instance::new(m.mission, tree);
            inst.stale_rooms = self.posted.iter().map(|(r, p)| (r.clone(), p.id.clone())).collect();
            self.instances.insert(m.mission, inst);
        }
        Cycle::new(m.id, self.now, Rc::clone(&self.rows))
    }

    /// A scout's tool call (agent-channel rule 6): it waits its turn in the mailbox, and its effect is made in `finish`, in its
    /// mission's pass.
    fn agent(&mut self, e: ToolEvent) -> Cycle {
        let mut cycle = Cycle::new(e.id.clone(), self.now, Rc::clone(&self.rows));
        cycle.agent = Some(e);
        cycle
    }

    fn unhandled(&mut self, kind: &str, id: String) -> Cycle {
        let mut cycle = Cycle::new(id.clone(), self.now, Rc::clone(&self.rows));
        cycle.notes.push(format!("{id}: a {kind} event isn't run here yet"));
        cycle
    }

    /// The gather: the calls for each function whose `when` woke, each input formula run on the snapshot's names. A
    /// function over a set of coins is called once, with one job per coin that has a new message (rule 12). A
    /// function whose input can't say makes no call, and its readers can't say. No calls: straight to the pass.
    fn gather(&mut self, mut cycle: Cycle) -> Answer {
        let mut coins = crate::profile::span("coins", || self.coins_of(&cycle.snapshot, cycle.now));
        // With no woken function there is nothing to gather; build names once in finish instead.
        if !self.conn_shells.values().any(|s| s.would_gather(&cycle.woke)) {
            cycle.coins = Rc::new(coins);
            return self.finish(cycle);
        }
        // The trace keeps the modifiers' lines of the names the pass reads, made in `finish`.
        let names = crate::profile::span("names", || self.names(&cycle.snapshot, &mut coins, cycle.now, &cycle.event, &cycle.missed, &mut Vec::new()));
        cycle.coins = Rc::new(coins);
        let coins = Rc::clone(&cycle.coins);
        for (name, shell) in &self.conn_shells {
            let mut view = crate::shell::ShellView::for_connection(&self.file, &self.tree, &self.programs, &self.connections, cycle.now);
            view.woke = Some(&cycle.woke);
            view.fresh = Some(&cycle.fresh);
            view.coins = Some(&coins);
            view.names = Some(&names);
            for mut call in shell.gather(&view) {
                // What leaves for the tool passes the connection's `out` modifiers, job by job (modifiers rule 1). A job they
                // can't give isn't sent, and its readers can't say this cycle.
                if let Some(conn) = self.connections.get(name).filter(|c| !c.modifiers.out_mods.is_empty()) {
                    let out = |input: Json, notes: &mut Vec<String>| connection::apply_modifiers(&conn.modifiers.out_mods, &view, input, notes, name, "out");
                    if call.job_words.is_empty() {
                        match out(call.input.clone(), &mut cycle.notes) {
                            Ok(input) => call.input = input,
                            Err(why) => {
                                cycle.notes.push(format!("{name}: connection.modifier_failed: its out modifiers failed, so the call isn't made: {why}"));
                                cycle.missed.insert(name.clone());
                                continue;
                            }
                        }
                    } else {
                        let (mut words, mut jobs) = (vec![], vec![]);
                        let given = call.input["jobs"].as_array().cloned().unwrap_or_default();
                        let when = match &conn.kind {
                            connection::Kind::Function { when, .. } => Some(when.as_str()),
                            _ => None,
                        };
                        for (word, job) in call.job_words.iter().zip(given) {
                            let mut coin_names = names.clone();
                            if let Some(w) = when {
                                if let Some(coin) = coins.get(w).and_then(|set| set.iter().find(|c| c.word == *word)) {
                                    if let Ok(record) = &coin.names {
                                        coin_names.insert(w.to_string(), record.as_ref().clone());
                                    }
                                }
                            }
                            let mut coin_view = crate::shell::ShellView::for_connection(&self.file, &self.tree, &self.programs, &self.connections, cycle.now);
                            coin_view.woke = Some(&cycle.woke);
                            coin_view.fresh = Some(&cycle.fresh);
                            coin_view.coins = Some(&coins);
                            coin_view.names = Some(&coin_names);
                            match connection::apply_modifiers(&conn.modifiers.out_mods, &coin_view, job, &mut cycle.notes, name, "out") {
                                Ok(job) => {
                                    words.push(word.clone());
                                    jobs.push(job);
                                }
                                Err(why) => {
                                    cycle.notes.push(format!("{name}@{word}: connection.modifier_failed: its out modifiers failed, so its job isn't sent: {why}"));
                                    cycle.missed.insert(format!("{name}@{word}"));
                                }
                            }
                        }
                        if jobs.is_empty() {
                            continue;
                        }
                        call.job_words = words;
                        call.input = json!({ "jobs": jobs });
                    }
                }
                if !call.job_words.is_empty() {
                    cycle.job_words.insert(name.clone(), call.job_words);
                }
                cycle.due.insert(name.clone(), cycle.now + call.deadline_ms);
                crate::profile::count("calls", 1);
                cycle.calls.push(Call {
                    connection: call.connection,
                    tool: call.tool,
                    input: call.input,
                    deadline_ms: call.deadline_ms,
                });
            }
        }
        if cycle.calls.is_empty() {
            return self.finish(cycle);
        }
        let (event, calls) = (cycle.event.clone(), cycle.calls.clone());
        self.gathering = Some(cycle);
        Answer::Gather(Gather { event, calls, version: None })
    }

    /// The pass and the commit. Every mission runs once, in the order they started, on the one snapshot. Then each
    /// room that had a new message posts it, the outbox is taken, and the save and the trace are made.
    fn finish(&mut self, mut cycle: Cycle) -> Answer {
        let mut coins = Rc::try_unwrap(std::mem::take(&mut cycle.coins)).unwrap_or_else(|shared| (*shared).clone());
        let names = Rc::new(crate::profile::span("names", || self.names(&cycle.snapshot, &mut coins, cycle.now, &cycle.event, &cycle.missed, &mut cycle.notes)));
        let coins = Rc::new(coins);
        cycle.coins = Rc::clone(&coins);
        let mut route = crate::profile::span("route", || self.route(&names));
        // A trade connection's answers are each mission's own, so they aren't among the names the route compares: every block
        // that reads a connection the door answered on runs.
        for name in &cycle.answered {
            if let Some(blocks) = self.listeners.get(name) {
                route.extend(blocks.iter().cloned());
            }
        }
        // A gone stop's block must run this cycle even when no room name changed (overview rule 13):
        // `settle_gone` re-arms it, and the route would otherwise skip a listening block.
        if !cycle.gone.is_empty() {
            for inst in self.instances.values() {
                for (key, p) in inst.mission.blocks.iter().chain(inst.mission.coins.values().flat_map(|c| c.blocks.iter())) {
                    if p.placed.as_deref().is_some_and(|ask| cycle.gone.iter().any(|g| g.ask == ask)) {
                        route.insert(key.clone());
                    }
                }
            }
        }
        let mut copy_notes = vec![];
        let copies = Rc::new(crate::profile::span("copies", || self.copies(&coins, &cycle, &names, &mut copy_notes)));
        cycle.notes.extend(copy_notes);
        let mut lines = vec![];
        let mut outbox = vec![];
        let mut close_failed = vec![];
        let (scout_down, deployment, agent) = (cycle.scout_down, cycle.deployment, cycle.agent.clone());
        if let Some(call) = agent.as_ref().filter(|call| !self.instances.contains_key(&call.mission)) {
            let tool = crate::channel::name_of(call.tool);
            outbox.push(Ask { id: format!("scout.{}.{tool}.{}", cycle.event, call.mission), mission: call.mission, block: "-".into(), block_id: None, to: TO_SCOUT.into(), body: crate::channel::missing_mission(call) });
        }
        let (instances, mut notes) = (std::mem::take(&mut self.instances), vec![]);
        let owns: BTreeMap<_, _> = instances.iter().map(|(id, inst)| (*id, self.own_names(inst, &names, cycle.now, &mut notes))).collect();
        self.instances = instances;
        cycle.notes.extend(notes);
        for inst in self.instances.values_mut() {
            // Prune any room from this mission's `stale_rooms` once a fresh message arrives on it.
            if !inst.stale_rooms.is_empty() {
                inst.stale_rooms.retain(|room, stale_id| {
                    !cycle.fresh.contains(room)
                        && self.posted.get(room).is_some_and(|p| p.id == *stale_id)
                        && cycle.snapshot.get(room).is_none_or(|row| row.key() == *stale_id)
                });
            }
            // Blocks listening on rooms still in `inst.stale_rooms` (or functions triggered by them)
            // stay deferred across clock ticks until a fresh message arrives on those rooms.
            let mut defer_blocks = BTreeSet::new();
            let mut defer_coin_blocks: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
            if !inst.stale_rooms.is_empty() {
                let mut stale_conns = BTreeSet::new();
                let mut stale_coin_conns: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
                for (name, conn) in &self.connections {
                    if let Some(coin_list) = coins.get(name) {
                        for c in coin_list {
                            if inst.stale_rooms.contains_key(&c.room) {
                                stale_coin_conns.entry(c.word.clone()).or_default().insert(name.clone());
                            }
                        }
                        if !coin_list.is_empty() && coin_list.iter().all(|c| inst.stale_rooms.contains_key(&c.room)) {
                            stale_conns.insert(name.clone());
                        }
                    } else if connection::rooms(conn).iter().any(|r| inst.stale_rooms.contains_key(r)) {
                        stale_conns.insert(name.clone());
                    }
                }
                for (name, conn) in &self.connections {
                    if let connection::Kind::Function { when, .. } = &conn.kind {
                        if stale_conns.contains(when) {
                            stale_conns.insert(name.clone());
                        }
                        for (word, conns_for_coin) in stale_coin_conns.iter_mut() {
                            if conns_for_coin.contains(when) {
                                conns_for_coin.insert(name.clone());
                                let _ = word;
                            }
                        }
                    }
                }
                for name in &stale_conns {
                    if let Some(blocks) = self.listeners.get(name) {
                        defer_blocks.extend(blocks.iter().cloned());
                    }
                }
                for (word, conns_for_coin) in &stale_coin_conns {
                    let entry = defer_coin_blocks.entry(word.clone()).or_default();
                    for name in conns_for_coin {
                        if let Some(blocks) = self.listeners.get(name) {
                            entry.extend(blocks.iter().cloned());
                        }
                    }
                }
            }
            let before = crate::profile::span("clone", || inst.mission.clone());
            let (own, own_by) = owns.get(&inst.mission.id).cloned().unwrap_or_default();
            let holds = inst.holds();
            let (holds_by, in_flight_by) = (inst.holds_by(), inst.in_flight_by());
            let mut step = Step {
                event: cycle.event.clone(),
                now: cycle.now,
                names: Rc::clone(&names),
                own,
                own_by,
                new: cycle.new.clone(),
                replies: replies_of(&inst.mission, &cycle.replies),
                coins: Rc::clone(&copies),
                route: Some(route.clone()),
                holds: holds.as_ref().copied().unwrap_or(true),
                holds_error: holds.err(),
                holds_by,
                in_flight: inst.in_flight(),
                in_flight_by,
                opened: inst.opened(),
                sat_out: cycle.sat_out.clone(),
                unknown_opens: inst.unknown_opens(),
                // The stops the venue says are gone this cycle (overview rule 13).
                deployment,
                gone: cycle.gone.clone(),
                scout_down,
                stores: self.stores.clone(),
                unsupplied: Rc::clone(&self.unsupplied),
                defer_blocks,
                defer_coin_blocks,
            };
            // The scout's tool call, in its mission (agent-channel rule 6): made before the pass, so the pass reads its pick or
            // its set, and a reply to a block that waits reaches it. Its answer goes to the scout, and is journaled.
            if let Some(call) = agent.as_ref().filter(|call| call.mission == inst.mission.id) {
                let mut run = block::Run::new(&self.file, &self.tree, &self.programs, &step, std::mem::take(&mut inst.mission));
                let made = crate::channel::act(&mut run, call);
                let block::Run { m, trace, .. } = run;
                inst.mission = m;
                cycle.notes.extend(trace);
                step.replies.extend(made.replies);
                for name in &made.picked {
                    if let Some(blocks) = self.listeners.get(name) {
                        step.route.get_or_insert_with(BTreeSet::new).extend(blocks.iter().cloned());
                    }
                }
                let tool = crate::channel::name_of(call.tool);
                outbox.push(Ask { id: format!("scout.{}.{tool}.{}", cycle.event, inst.mission.id), mission: inst.mission.id, block: "-".into(), block_id: None, to: TO_SCOUT.into(), body: made.body });
            }
            let passed = crate::profile::span("pass", || group::pass(&self.file, &self.tree, &self.programs, &mut inst.mission, &step));
            let line_start = lines.len();
            crate::profile::span("trace", || trace::lines(&self.tree, &before, &inst.mission, &mut lines));
            for line in &lines[line_start..] {
                let key = line.id.as_deref().unwrap_or(&line.block).to_string();
                let recent = match &line.coin {
                    Some(word) => inst.mission.coins.entry(word.clone()).or_default().traces.entry(key).or_default(),
                    None => inst.mission.traces.entry(key).or_default(),
                };
                recent.push(line.clone());
                if recent.len() > 16 {
                    recent.remove(0);
                }
            }
            record_asks(inst, &passed, &self.file, &self.tree);
            for failed in &passed.close_failed {
                let coin = inst.mission.closes.get(&failed.ask).map(|c| c.coin.clone()).filter(|c| !c.is_empty()).or_else(|| failed.block.split_once('@').map(|(_, w)| w.to_string())).unwrap_or_default();
                let group_id = inst.mission.closes.get(&failed.ask).map(|c| c.group.clone()).unwrap_or_else(|| failed.block.clone());
                inst.no_stop.causes.insert(coin, (group_id, format!("its close failed {} times: {}", failed.tries, failed.reason)));
            }
            for (coin, key_or_block, why) in inst.no_stop_reports() {
                let named = if coin.is_empty() { "its coin".to_string() } else { connection::label_of_word(&coin) };
                let message = format!("mission {} holds {named} with no stop resting: {why}", inst.mission.id);
                // The scout takes the report, or, while it is down, you do (decision 50): then only the journal holds it, addressed to you.
                let to = if scout_down { "user" } else { "scout" };
                let (key, copy) = key_or_block.split_once('@').map_or((key_or_block.as_str(), None), |(k, word)| (k, Some(word)));
                let node = tree::by_key(&self.tree, key);
                let number = node.map(|n| n.value().number.clone()).unwrap_or_else(|| key.to_string());
                let props = match copy {
                    Some(word) => inst.mission.coins.get(word).and_then(|c| c.blocks.get(key)),
                    None => inst.mission.blocks.get(key),
                };
                let values = props.map(|p| json!(p.evidence)).unwrap_or_else(|| json!({}));
                let mut body = json!({ "type": "block.failed", "content": { "block": number, "id": key, "error": { "kind": "no_stop", "code": "stop.none", "message": message }, "to": to, "values": values } });
                if let Some(node) = node {
                    if let Some(title) = &node.value().title {
                        body["content"]["title"] = json!(title);
                    }
                    if let Some(directions) = self.file.pointer(&node.value().pointer).and_then(|block| block.get("directions")) {
                        body["content"]["directions"] = directions.clone();
                    }
                }
                let out_block = copy.map_or_else(|| number.clone(), |w| format!("{number}@{w}"));
                let id = format!("{}.no_stop.{}.{coin}", cycle.event, inst.mission.id);
                outbox.push(Ask { id: format!("journal.{id}"), mission: inst.mission.id, block: out_block.clone(), block_id: Some(key.to_string()), to: TO_JOURNAL.into(), body: body.clone() });
                if !scout_down {
                    outbox.push(Ask { id: format!("scout.{id}"), mission: inst.mission.id, block: out_block, block_id: Some(key.to_string()), to: TO_SCOUT.into(), body });
                }
                cycle.notes.push(message);
            }
            for (i, body) in cycle.missed_rounds.iter().enumerate() {
                let connection = body["content"]["connection"].as_str().unwrap_or_default().to_string();
                outbox.push(Ask { id: format!("journal.{}.connection.missed.{}.{connection}.{i}", cycle.event, inst.mission.id), mission: inst.mission.id, block: connection, block_id: None, to: TO_JOURNAL.into(), body: body.clone() });
            }
            outbox.extend(passed.outbox);
            close_failed.extend(passed.close_failed);
            cycle.notes.extend(passed.trace);
        }
        for room in &cycle.fresh {
            if let Some(row) = cycle.snapshot.get(room) {
                self.posted.insert(room.clone(), Posted { id: row.key(), arrived: row.arrived });
            }
        }
        let save = crate::profile::span("save", || self.save(&outbox));
        self.commit(save, outbox, Trace { event: cycle.event, lines, notes: cycle.notes }, close_failed)
    }

    /// The outbox a restart found: sent again, in one commit whose save still holds it. The door drops a copy by
    /// its ask id (runtime rule 8).
    fn resend_outbox(&mut self) -> Answer {
        let outbox = std::mem::take(&mut self.resend);
        let save = self.save(&outbox);
        let notes = vec!["sent again: the composer restarted before its outbox was sent".to_string()];
        self.commit(save, outbox, Trace { event: String::new(), lines: vec![], notes }, vec![])
    }

    /// The blocks to run this cycle (runtime rule 4, Route): those that always run, and those that read a name that
    /// changed since the last pass. Set and remembered here, so the next cycle compares against this one.
    fn route(&mut self, names: &BTreeMap<String, Json>) -> BTreeSet<String> {
        let changed: Vec<&str> = names
            .iter()
            .filter(|(name, value)| self.last_names.get(*name) != Some(*value))
            .map(|(name, _)| name.as_str())
            .chain(self.last_names.keys().filter(|name| !names.contains_key(*name)).map(String::as_str))
            .collect();
        let mut route = self.always.clone();
        for name in changed {
            if let Some(blocks) = self.listeners.get(name) {
                route.extend(blocks.iter().cloned());
            }
        }
        self.last_names = names.clone();
        route
    }

    /// The four names of every connection over one room that can say (connections "The four names"), its function's
    /// answer, each written value, and the `event` being run. A connection that can't say has no name, so a formula
    /// reading it can't say either. A connection over several coins has no name of its own: a group under `each` gives
    /// each of its copies the coin's names (`copies`).
    ///
    /// Each connection's `in` modifiers run here, in the order they read each other, so a modifier reads the names before
    /// it as their own modifiers gave them (modifiers rules 1, 2 and 4). A coin's record is modified coin by coin, so a
    /// copy reads its coin's modified record, and a block outside every copy the list of them. The trace shows each
    /// modifier's input and output (modifiers rule 6). The trade connections' answers are each mission's (`own_names`).
    fn names(&self, snapshot: &Snapshot, coins: &mut BTreeMap<String, Vec<CoinOf>>, now: i64, event: &str, missed: &BTreeSet<String>, notes: &mut Vec<String>) -> BTreeMap<String, Json> {
        let mut out = BTreeMap::from([("event".to_string(), json!({ "id": event, "time": now }))]);
        for name in &self.order {
            let Some(shell) = self.conn_shells.get(name) else { continue };
            let mods = self.connections.get(name).map(|c| c.modifiers.in_mods.as_slice()).unwrap_or_default();
            // A room over several coins: each coin's record, through the modifiers, from what the snapshot gives.
            if let Some(of) = coins.get_mut(name) {
                for coin in of.iter_mut() {
                    coin.names = match &coin.raw {
                        Ok(raw) if !mods.is_empty() => self.modify_in(name, mods, &out, (**raw).clone(), now, notes).map(Rc::new),
                        other => other.clone(),
                    };
                }
            }
            let mut view = crate::shell::ShellView::for_connection(&self.file, &self.tree, &self.programs, &self.connections, now);
            view.snapshot = Some(snapshot);
            view.coins = Some(coins);
            view.answers = Some(&self.answers);
            view.missed = Some(missed);
            view.each_over = Some(&self.each_over);
            view.outside_reads = Some(&self.outside_reads);
            let Some(v) = shell.value(&view, None) else { continue };
            let v = if mods.is_empty() || shell.coins().is_some() {
                // A coin set's records were modified coin by coin, above.
                Ok(v)
            } else if shell.copy_over().is_some_and(|w| self.each_over.contains(w)) {
                // A function over a set a group runs `each` over: one answer per coin, each through the modifiers.
                v.as_array().cloned().unwrap_or_default().into_iter().map(|one| self.modify_in(name, mods, &out, one, now, notes)).collect::<Result<Vec<_>, _>>().map(Json::Array)
            } else {
                self.modify_in(name, mods, &out, v, now, notes)
            };
            if let Ok(v) = v {
                out.insert(name.clone(), v);
            }
        }
        out
    }

    /// A value arriving on a connection, through its `in` modifiers in order, each line in the trace. `Err` is why it can't
    /// say: arriving data has no block to fail (modifiers rule 3).
    fn modify_in(&self, name: &str, mods: &[String], names: &BTreeMap<String, Json>, value: Json, now: i64, notes: &mut Vec<String>) -> Result<Json, String> {
        let mut view = crate::shell::ShellView::for_connection(&self.file, &self.tree, &self.programs, &self.connections, now);
        view.names = Some(names);
        connection::apply_modifiers(mods, &view, value, notes, name, "in").map_err(|why| {
            notes.push(format!("{name}: connection.modifier_failed: its in modifiers failed, so it can't say: {why}"));
            why
        })
    }

    /// A mission's own names (missions rule 8): each trade connection's door answers to it, through the connection's `in`
    /// modifiers, outside every copy and for each copy's coin.
    fn own_names(&self, inst: &Instance, names: &BTreeMap<String, Json>, now: i64, notes: &mut Vec<String>) -> (BTreeMap<String, Json>, BTreeMap<String, BTreeMap<String, Json>>) {
        let (mut own, mut own_by) = (BTreeMap::new(), BTreeMap::<String, BTreeMap<String, Json>>::new());
        if inst.answers.is_empty() {
            return (own, own_by);
        }
        let mut view = crate::shell::ShellView::for_connection(&self.file, &self.tree, &self.programs, &self.connections, now);
        view.trade_answers = Some(&inst.answers);
        for name in &self.order {
            let Some(conn) = self.connections.get(name).filter(|c| matches!(c.kind, connection::Kind::Trade { .. })) else { continue };
            let Some(shell) = self.conn_shells.get(name) else { continue };
            let mods = conn.modifiers.in_mods.as_slice();
            let mut seen = names.clone();
            seen.extend(own.clone());
            let modified = |v: Json, notes: &mut Vec<String>| if mods.is_empty() { Ok(v) } else { self.modify_in(name, mods, &seen, v, now, notes) };
            let words: Vec<String> = inst.answers.keys().filter_map(|k| k.strip_prefix(&format!("{name}@")).map(str::to_string)).collect();
            for word in words {
                if let Some(Ok(v)) = shell.value(&view, Some(&word)).map(|v| modified(v, notes)) {
                    own_by.entry(word).or_default().insert(name.clone(), v);
                }
            }
            if let Some(Ok(v)) = shell.value(&view, None).map(|v| modified(v, notes)) {
                own.insert(name.clone(), v);
            }
        }
        (own, own_by)
    }

    /// Each coin of each connection over several coins: its word, room and list, and its four names.
    fn coins_of(&self, snapshot: &Snapshot, now: i64) -> BTreeMap<String, Vec<CoinOf>> {
        let mut out = BTreeMap::new();
        for (name, shell) in &self.conn_shells {
            let pairs = shell.coin_rooms();
            if pairs.is_empty() {
                continue;
            }
            let coins = pairs
                .into_iter()
                .map(|(room, list)| {
                    let raw = room_names(snapshot, &room, now).map(Rc::new);
                    CoinOf { word: connection::word_of(&list), names: raw.clone(), raw, room, assets: list }
                })
                .collect();
            out.insert(name.clone(), coins);
        }
        out
    }

    /// The copies a pass gives: for each connection over several coins, each coin's own names, which are its four
    /// names as the snapshot gives them and the answer of each function over the connection (for that coin).
    fn copies(&self, coins: &BTreeMap<String, Vec<CoinOf>>, cycle: &Cycle, shared: &BTreeMap<String, Json>, notes: &mut Vec<String>) -> BTreeMap<String, Vec<Rc<CoinCopy>>> {
        let notes = std::cell::RefCell::new(notes);
        let mut view = crate::shell::ShellView::for_connection(&self.file, &self.tree, &self.programs, &self.connections, cycle.now);
        view.answers = Some(&self.answers);
        view.missed = Some(&cycle.missed);
        coins
            .iter()
            .map(|(set, of)| {
                let copies = of
                    .iter()
                    .map(|coin| {
                        let mut names = BTreeMap::new();
                        if let Ok(record) = &coin.names {
                            names.insert(set.clone(), Rc::clone(record));
                        }
                        for name in &self.order {
                            let Some(shell) = self.conn_shells.get(name).filter(|s| s.copy_over() == Some(set.as_str())) else { continue };
                            let Some(v) = shell.value(&view, Some(&coin.word)) else { continue };
                            // The function's `in` modifiers, on this coin's answer, reading the copy's names before it.
                            let mods = self.connections.get(name).map(|c| c.modifiers.in_mods.as_slice()).unwrap_or_default();
                            let v = if mods.is_empty() {
                                Ok(v)
                            } else {
                                let mut seen: BTreeMap<String, Json> = shared.iter().map(|(k, v)| (k.clone(), v.clone())).collect();
                                seen.extend(names.iter().map(|(k, v): (&String, &Rc<Json>)| (k.clone(), (**v).clone())));
                                self.modify_in(name, mods, &seen, v, cycle.now, &mut notes.borrow_mut())
                            };
                            if let Ok(v) = v {
                                names.insert(name.clone(), Rc::new(v));
                            }
                        }
                        Rc::new(CoinCopy { word: coin.word.clone(), names, assets: coin.assets.clone() })
                    })
                    .collect();
                (set.clone(), copies)
            })
            .collect()
    }

    /// The side the strategy gives the order of a block (`fields.side`).
    fn side_of(&self, number: &str) -> String {
        tree::in_order(&self.tree)
            .find(|n| n.value().number == number)
            .and_then(|n| self.file.pointer(&format!("{}/fields/side", n.value().pointer)).and_then(Json::as_str))
            .unwrap_or_default()
            .to_string()
    }

    /// The commit: the save and the outbox, if the save fits one write. Over `WRITE_LIMIT` it is refused, with its
    /// size and limit named, and nothing is sent (runtime rule 17). The size is the JSON's UTF-8 bytes, as the host
    /// counts a write (decision 43: counted in bytes).
    fn commit(&mut self, save: Json, outbox: Vec<Ask>, trace: Trace, close_failed: Vec<CloseFailed>) -> Answer {
        let bytes = serde_json::to_string(&save).map(|text| text.len()).unwrap_or(0);
        if bytes > WRITE_LIMIT {
            let refused = Refused {
                error: RefusedError::CommitTooLarge,
                reason: format!("the commit is {bytes} bytes, over the {WRITE_LIMIT} one storage write holds: nothing is saved or sent"),
                bytes: bytes as u64,
                limit: WRITE_LIMIT as u64,
            };
            self.refused = Some(refused.clone());
            return Answer::Refused(refused);
        }
        Answer::Commit(Commit { save, outbox, trace, close_failed, version: None })
    }

    fn save(&self, outbox: &[Ask]) -> Json {
        serde_json::to_value(SaveRef { version: 2, missions: &self.instances, posted: &self.posted, now: self.now, outbox, answers: &self.answers, closed: &self.rounds.closed }).expect("serializing the save must succeed; trap rather than overwrite the last good save")
    }
}

/// The most one storage write holds, in bytes of JSON: 128 MiB (decision 43, measured on the self-hosted runtime). The
/// host refuses a larger body before reading it; the composer refuses a commit over it, by name (runtime rule 17).
pub const WRITE_LIMIT: usize = 128 * 1024 * 1024;


/// A room's names from the snapshot: its newest list. There is no gap to check: a message replaced before a cycle read
/// it is never seen, and that is not a gap (rule 12).
pub(crate) fn room_names(snapshot: &Snapshot, room: &str, now: i64) -> Result<Json, String> {
    let row = snapshot.get(room).ok_or_else(|| "the room has no items yet".to_string())?;
    let mut names = connection::room_names(&row.body, row.error.as_deref(), now as f64)?;
    if let Some(t) = row.time {
        names["as_of"] = Json::from(t as f64);
        names["age"] = Json::from((now - t) as f64);
    }
    Ok(names)
}

/// A mission's id as a number arrives: a number CEL gives is a decimal, and a whole one reads as the id (modifiers rule 1).
fn whole(v: &Json) -> Option<i64> {
    v.as_i64().or_else(|| v.as_f64().filter(|f| f.fract() == 0.0).map(|f| f as i64))
}

/// The keys a call's answers are held under: `function` for one answer, `function@word` for each coin's job.
fn answer_keys(connection: &str, job_words: &BTreeMap<String, Vec<String>>) -> Vec<String> {
    match job_words.get(connection) {
        Some(words) => words.iter().map(|word| format!("{connection}@{word}")).collect(),
        None => vec![connection.to_string()],
    }
}

/// The coins that sat an `all` round out: each one's word and asset list.
type SatOut = Vec<(String, Json)>;

/// An `all` round on one connection (connections "The wake rules"; rule 9): the first coin's item for a `time` opens it; each
/// coin with an item for that `time` arrives; it wakes when every coin is in, or `wait` after it opened. Gives the rooms that
/// arrived, and the coins (word, list) that sat it out, when it wakes; `None` while it waits. A coin's item for a later `time`
/// waits for the next round.
pub(crate) fn all_round(state: &mut Rounds, rows: &Snapshot, now: i64, name: &str, targets: (&[String], Option<&[Json]>), wait: &str, fresh: &[String]) -> Option<(Vec<String>, SatOut)> {
    let (rooms, assets) = targets;
    let Rounds { open: rounds, closed } = state;
    let lists: Vec<Json> = assets.map(|a| a.to_vec()).unwrap_or_else(|| vec![Json::Null; rooms.len()]);
    let time_of_room = |room: &str| rows.get(room).and_then(|row| row.time);
    // An item for a round that already closed opens nothing: its coin sat that round out, and connection.missed named it. It
    // still replaces its room's slot, as every message does.
    let last = closed.get(name).copied();
    let newer = |room: &&String| time_of_room(room).is_some_and(|t| last.is_none_or(|l| t as f64 > l));
    if !rounds.contains_key(name) {
        let first = fresh.iter().find(newer)?;
        let time = time_of_room(first)? as f64;
        let wait_ms = connection::ms_of(wait).unwrap_or(0.0);
        rounds.insert(name.to_string(), connection::AllRound::open(time, first, now as f64, wait_ms));
    }
    let round = rounds.get_mut(name).expect("opened above");
    for room in fresh {
        if time_of_room(room).is_some_and(|t| t as f64 == round.time) {
            round.arrive(room);
        }
    }
    if !round.ready(rooms, now as f64) {
        return None;
    }
    let round = rounds.remove(name).expect("held above");
    closed.insert(name.to_string(), round.time);
    let arrived: Vec<String> = rooms.iter().filter(|r| round.arrived.contains(*r)).cloned().collect();
    let sat_out = rooms.iter().zip(lists).filter(|(r, _)| !round.arrived.contains(*r)).map(|(_, list)| (connection::word_of(&list), list)).collect();
    Some((arrived, sat_out))
}

/// The block of a mission that waits on an ask: in the mission itself, or in one of its coins' copies.
fn owning_block(mission: &Mission, ask: &str) -> Option<String> {
    let waits = |blocks: &BTreeMap<String, Rc<block::Props>>| blocks.iter().find(|(_, p)| p.out.as_ref().is_some_and(|o| o.id == ask)).map(|(number, _)| number.clone());
    waits(&mission.blocks).or_else(|| mission.coins.values().find_map(|coin| waits(&coin.blocks)))
}

/// Why a file can't run here, by its part. A group runs `each` only over a connection over several coins; a function
/// over one is called once, as `{ jobs }`, so a group must run `each` over it (connections rule 12). A block outside a copy
/// sees every coin together (connections rule 8).
fn refusals(tree: &Tree<Node>, conn_shells: &BTreeMap<String, Box<dyn crate::shell::ConnectionShell>>) -> Vec<Refusal> {
    let mut out = vec![];
    for (name, shell) in conn_shells {
        if let Some(assets) = shell.coins() {
            if assets.is_empty() {
                out.push(refused("connection.no_coins", &format!("/connections/{name}"), format!("{name} has no coins to run a copy over")));
            }
        }
    }
    let mut each_over = BTreeSet::new();
    for n in tree::in_order(tree) {
        let Some(over) = &n.value().each else { continue };
        let at = format!("{}/each", n.value().pointer);
        if n.ancestors().any(|a| a.value().each.is_some()) {
            out.push(Refusal { block: Some(n.value().number.clone()), ..refused("tree.nested_each", &at, format!("{} runs each inside another each: nested copies are built later", n.value().number)) });
        }
        match conn_shells.get(over) {
            Some(shell) if shell.coins().is_some() => {
                each_over.insert(over.clone());
            }
            _ => out.push(Refusal { block: Some(n.value().number.clone()), ..refused("connection.each_no_coins", &at, format!("{} runs each over {over}, which isn't a connection over several coins", n.value().number)) }),
        }
    }
    for (name, shell) in conn_shells {
        if let Some(assets) = shell.coins() {
            if assets.len() > 1 && !each_over.contains(name) {
                out.push(refused("connection.needs_each", &format!("/connections/{name}"), format!("{name} covers {} coins, which needs a group that runs each over it", assets.len())));
            }
        }
        if let Some(when) = shell.copy_over() {
            if conn_shells.get(when).and_then(|w| w.coins()).is_some_and(|a| a.len() > 1) && !each_over.contains(when) {
                out.push(refused("connection.needs_each", &format!("/connections/{name}"), format!("{name} is called over {when}, which covers several coins and no group runs each over")));
            }
        }
    }
    out
}

/// A refusal at load, outside the tree: its code, where, and why.
fn refused(code: &str, pointer: &str, reason: String) -> Refusal {
    Refusal { block: None, pointer: pointer.to_string(), code: code.to_string(), reason }
}

/// The mission's record of its asks to the door, from one pass: each order or close it asked for, by its id, with the side and
/// the coin it trades (its copy's word, after the `@` of the block's key); the asks whose deadline passed are unknown, and the
/// closes tried again under a new id are superseded. A door answer is matched against this record (order rule 10).
fn record_asks(inst: &mut Instance, passed: &group::Passed, file: &Json, tree: &Tree<Node>) {
    for ask in passed.outbox.iter().filter(|a| is_door_to(&a.to)) {
        let side = match ask.body.pointer("/order/side").and_then(Json::as_str) {
            Some(side) => side.to_string(),
            None if ask.body.get("close").is_some() || ask.body.pointer("/order/type").and_then(Json::as_str) == Some("close") => "sell".to_string(),
            None => continue,
        };
        let coin = coin_of_ask(ask, file, tree);
        // A stop is on the other side of the long it protects: a sell stop_loss or qualifying oco.
        // An entry whose fields carry a stop_loss is a bracket: its stop is on its way with it.
        // A buy whose own type is stop_loss is an entry, never a bracket (overview rule 12).
        let order = ask.body.get("order").unwrap_or(&Json::Null);
        let attached = order.get("type").and_then(Json::as_str) != Some("oco") && order.get("stop_loss").is_some();
        let stop = (crate::check::is_qualifying_stop_fields(order) && side == "sell") || attached;
        let bracket = attached && side == "buy";
        inst.asks.insert(ask.id.clone(), OpenAsk { side, coin, status: AskStatus::Out, stop, bracket, block: ask.block.clone(), block_id: ask.block_id.clone() });
    }
    for id in &passed.unknown {
        if let Some(open) = inst.asks.get_mut(id) {
            open.status = AskStatus::Unknown;
        }
    }
    for id in &passed.replaced {
        inst.forget(id);
    }
    for id in &passed.superseded {
        if let Some(open) = inst.asks.get_mut(id) {
            open.status = AskStatus::Superseded;
        }
    }
}

/// The coin an ask trades, in the one canonical word (connections rule 10): inside a copy, the copy's word after the block key's
/// `@`; outside, its trade connection's pair (`check::pair_word`). A close outside a copy trades the pair of the first order in
/// the branch it closes.
fn coin_of_ask(ask: &Ask, file: &Json, tree: &Tree<Node>) -> String {
    if let Some((_, word)) = ask.block.split_once('@') {
        return word.to_string();
    }
    // A close carries the coin it sells (if rule 4).
    if let Some(coin) = ask.body.get("close").and(ask.body.get("coin")) {
        return connection::word_of(coin);
    }
    let node = ask.block_id.as_deref().and_then(|id| tree::by_key(tree, id)).or_else(|| {
        let number = ask.body.get("close").and_then(Json::as_str).unwrap_or(&ask.block);
        tree::in_order(tree).find(|n| n.value().number == number)
    });
    let Some(node) = node else { return String::new() };
    node.descendants().find(|n| n.value().kind.as_deref() == Some("order")).map(|n| crate::check::pair_word(file, n.value())).unwrap_or_default()
}

/// The door's answers that a mission's blocks wait on: each mission gets only its own.
fn replies_of(mission: &Mission, replies: &[Reply]) -> Vec<Reply> {
    let waits: BTreeSet<&str> = mission.blocks.values()
        .chain(mission.coins.values().flat_map(|coin| coin.blocks.values()))
        .filter_map(|p| p.out.as_ref()).map(|o| o.id.as_str())
        .chain(mission.closes.keys().map(String::as_str))
        .collect();
    replies.iter().filter(|r| waits.contains(reply_ask(r))).cloned().collect()
}

fn reply_ask(reply: &Reply) -> &str {
    match reply {
        Reply::Door { ask, .. } | Reply::Scout { ask, .. } => ask,
    }
}

/// The answer from `next()` or `answer()` as the host's text.
pub fn to_text(answer: &Answer) -> String {
    let text = crate::profile::span("serialize", || serde_json::to_string(answer).expect("serializing the answer must succeed; trap rather than lose a commit"));
    if let Answer::Commit(c) = answer {
        crate::profile::commit_bytes(&c.save, &c.trace);
    }
    crate::profile::count("bytes.answer", text.len() as u64);
    text
}

/// Parses the host's answers. Text that doesn't read as answers gives none, so every call is unanswered and its
/// readers can't say, with a note in the trace (the same as a late answer).
pub fn answers_of(text: &str) -> Answers {
    serde_json::from_str(text).unwrap_or(Answers { answers: vec![] })
}

fn migrate_v1(tree: &Tree<Node>, save: &mut Save) -> Result<(), Vec<String>> {
    use std::collections::HashMap;
    let num_to_id: HashMap<String, String> = tree::in_order(tree).map(|n| (n.value().number.clone(), tree::key(n.value()).to_string())).collect();
    let children_of: HashMap<String, Vec<String>> = tree::in_order(tree)
        .map(|n| (tree::key(n.value()).to_string(), n.children().map(|c| tree::key(c.value()).to_string()).collect()))
        .collect();
    let map_id = |num: &str| -> Result<String, String> {
        num_to_id.get(num).cloned().ok_or_else(|| format!("saved state references unknown block {num}"))
    };
    let migrate_groups = |groups: BTreeMap<String, block::GroupProps>| -> Result<BTreeMap<String, block::GroupProps>, String> {
        let mut out = BTreeMap::new();
        for (num, mut gp) in groups {
            let gid = map_id(&num)?;
            let kids = children_of.get(&gid).map(Vec::as_slice).unwrap_or(&[]);
            if let Some(at) = gp.at.as_deref().and_then(|s| s.strip_prefix('#')) {
                let idx: usize = at.parse().map_err(|_| format!("invalid saved group index {at}"))?;
                gp.at = kids.get(idx).cloned();
            }
            if let Some(br) = gp.branch.as_deref().and_then(|s| s.strip_prefix('#')) {
                let idx: usize = br.parse().map_err(|_| format!("invalid saved branch index {br}"))?;
                gp.branch = Some(kids.get(idx).cloned().ok_or_else(|| format!("saved branch index {idx} out of range for {num}"))?);
            }
            if let Some(cl) = gp.closing.as_deref().and_then(|s| s.strip_prefix('#')) {
                let idx: usize = cl.parse().map_err(|_| format!("invalid saved closing index {cl}"))?;
                gp.closing = Some(kids.get(idx).cloned().ok_or_else(|| format!("saved closing index {idx} out of range for {num}"))?);
            }
            out.insert(gid, gp);
        }
        Ok(out)
    };
    let migrate_blocks = |blocks: BTreeMap<String, Rc<block::Props>>| -> Result<BTreeMap<String, Rc<block::Props>>, String> {
        let mut out = BTreeMap::new();
        for (num, props) in blocks {
            out.insert(map_id(&num)?, props);
        }
        Ok(out)
    };
    let mut errors = vec![];
    for inst in save.missions.values_mut() {
        match migrate_blocks(std::mem::take(&mut inst.mission.blocks)) {
            Ok(b) => inst.mission.blocks = b,
            Err(e) => errors.push(e),
        }
        match migrate_groups(std::mem::take(&mut inst.mission.groups)) {
            Ok(g) => inst.mission.groups = g,
            Err(e) => errors.push(e),
        }
        for coin in inst.mission.coins.values_mut() {
            match migrate_blocks(std::mem::take(&mut coin.blocks)) {
                Ok(b) => coin.blocks = b,
                Err(e) => errors.push(e),
            }
            match migrate_groups(std::mem::take(&mut coin.groups)) {
                Ok(g) => coin.groups = g,
                Err(e) => errors.push(e),
            }
        }
        for close in inst.mission.closes.values_mut() {
            let gnum = close.group.split('@').next().unwrap_or(&close.group);
            match map_id(gnum) {
                Ok(gid) => close.group = gid,
                Err(e) => errors.push(e),
            }
            match map_id(&close.from) {
                Ok(fid) => close.from = fid,
                Err(e) => errors.push(e),
            }
        }
        let old_traces = std::mem::take(&mut inst.mission.traces);
        for (k, lines) in old_traces {
            let (num, coin) = k.split_once('@').map_or((k.as_str(), None), |(n, c)| (n, Some(c)));
            match map_id(num) {
                Ok(id) => match coin {
                    Some(word) => {
                        inst.mission.coins.entry(word.to_string()).or_default().traces.insert(id, lines);
                    }
                    None => {
                        inst.mission.traces.insert(id, lines);
                    }
                },
                Err(e) => errors.push(e),
            }
        }
        for fill in inst.fills.values_mut() {
            if !fill.block.is_empty() && fill.block_id.is_none() {
                let num = fill.block.split('@').next().unwrap_or(&fill.block);
                match map_id(num) {
                    Ok(id) => fill.block_id = Some(id),
                    Err(e) => errors.push(e),
                }
            }
        }
        for open in inst.asks.values_mut() {
            if !open.block.is_empty() && open.block != "-" && open.block_id.is_none() {
                let num = open.block.split('@').next().unwrap_or(&open.block);
                match map_id(num) {
                    Ok(id) => open.block_id = Some(id),
                    Err(e) => errors.push(e),
                }
            }
        }
        for (b, _) in inst.no_stop.causes.values_mut() {
            let num = b.split('@').next().unwrap_or(b);
            if let Ok(id) = map_id(num) {
                *b = id;
            }
        }
    }
    for ask in &mut save.outbox {
        if ask.block != "-" && ask.block_id.is_none() {
            let is_missed = ask.body.get("type").and_then(Json::as_str) == Some("connection.missed");
            if !is_missed {
                let num = ask.block.split('@').next().unwrap_or(&ask.block);
                match map_id(num) {
                    Ok(id) => ask.block_id = Some(id),
                    Err(e) => errors.push(e),
                }
            }
        }
    }
    if !errors.is_empty() {
        return Err(errors);
    }
    save.version = 2;
    validate_groups(tree, save)
}

fn validate_groups(tree: &Tree<Node>, save: &Save) -> Result<(), Vec<String>> {
    use std::collections::HashMap;
    let children_of: HashMap<String, Vec<String>> = tree::in_order(tree)
        .map(|n| (tree::key(n.value()).to_string(), n.children().map(|c| tree::key(c.value()).to_string()).collect()))
        .collect();
    let check_groups = |groups: &BTreeMap<String, block::GroupProps>| -> Result<(), String> {
        for (gid, gp) in groups {
            let Some(kids) = children_of.get(gid) else {
                return Err(format!("saved state references unknown group {gid}"));
            };
            for child in [&gp.at, &gp.branch, &gp.closing].into_iter().flatten() {
                if !kids.contains(child) {
                    return Err(format!("saved group {gid} references unknown child {child}"));
                }
            }
        }
        Ok(())
    };
    for inst in save.missions.values() {
        check_groups(&inst.mission.groups).map_err(|e| vec![e])?;
        for coin in inst.mission.coins.values() {
            check_groups(&coin.groups).map_err(|e| vec![e])?;
        }
    }
    Ok(())
}
