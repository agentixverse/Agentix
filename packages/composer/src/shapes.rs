//! The composer's shapes, as Rust types. One source for each: its JSON Schema in packages/spec/schemas.
//!
//! Six are made by `build.rs` with typify. `Event` and `Answer` are written here by hand, because typify
//! 0.6.2 panics on their schemas (build plan 6.1e, spike 4). `tests/cases.rs` holds these two to
//! `composer.event.schema.json` and `composer.answer.schema.json`: every sample the schema accepts parses,
//! and every sample a wrong field, a wrong tag or a missing field breaks is refused by both.
//!
//! Spec: context/build-plan.md, "The composer's calls"; docs/reference/composer/runtime.mdx, "Events".
use serde::{Deserialize, Serialize};
use serde_json::Value;

include!(concat!(env!("OUT_DIR"), "/shapes.rs"));

/// A thread's error, in place of a list.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct EventError {
    pub kind: String,
    pub message: String,
}

/// The door's word on an action, as the door has it.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DoorStatus {
    Refused,
    Sent,
    Unknown,
    Resting,
    Done,
    Failed,
}

/// One of the four block tools.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Tool {
    Select,
    Read,
    Fill,
    Set,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct DataEvent {
    pub id: String,
    pub room: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<Vec<Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visible_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<EventError>,
}

/// An error carried on a connection envelope (threads/errors).
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ConnectionError {
    pub kind: String,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ask: Option<String>,
}

/// One message arriving on a connection (`trade`, `scout`, or `mission`).
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ConnectionEvent {
    pub id: String,
    pub connection: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub way: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<ConnectionError>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct DoorEvent {
    #[serde(default)]
    pub id: String,
    #[serde(default)]
    pub ask: String,
    pub status: DoorStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filled: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub price: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trade: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub coin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ClockEvent {
    pub id: String,
    pub room: String,
    pub time: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ScoutStateEvent {
    pub id: String,
    pub scout_down: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct DeploymentEvent {
    pub id: String,
    pub state: DeploymentState,
}

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum DeploymentState {
    Deployed,
    Paused,
    WindingDown,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct ToolEvent {
    pub id: String,
    pub mission: i64,
    pub tool: Tool,
    pub input: Value,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct VenueGoneEvent {
    pub id: String,
    pub gone: Vec<crate::block::VenueGone>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct MissionEvent {
    pub id: String,
    pub mission: i64,
}

/// What `take(event)` takes: one of the seven kinds of event.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Event {
    Data(DataEvent),
    Connection(ConnectionEvent),
    Clock(ClockEvent),
    ScoutState(ScoutStateEvent),
    Deployment(DeploymentEvent),
    Edit(ToolEvent),
    VenueGone(VenueGoneEvent),
}

/// A tool call the composer needs answered before it can go on.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Call {
    pub connection: String,
    pub tool: String,
    pub input: Value,
    pub deadline_ms: i64,
}

pub type To = String;

pub const TO_SCOUT: &str = "scout";
pub const TO_USER: &str = "user";
pub const TO_JOURNAL: &str = "journal";

/// The door is the one `to` that is neither the scout, nor you, nor the journal: it takes an order (agent-channel rule 10).
pub fn is_door_to(to: &str) -> bool {
    to != TO_SCOUT && to != TO_USER && to != TO_JOURNAL
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Ask {
    pub id: String,
    pub mission: i64,
    pub block: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub block_id: Option<String>,
    pub to: String,
    pub body: Value,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Idle {}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Gather {
    /// The id of the event this cycle is taking: the same id its asks hash, so the host journals each answer against the
    /// event a replay feeds (runtime "Gather"; tools rule 2).
    pub event: String,
    pub calls: Vec<Call>,
    /// Which loaded version asked (F1): the file text as passed to `load`, so the host keeps each version's
    /// held answers and tool answers apart. None for a single-version program, so old answers read the same.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

/// One block that moved in a cycle (composer.trace).
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Line {
    pub mission: i64,
    pub block: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub coin: Option<String>,
    pub from: crate::block::State,
    pub to: crate::block::State,
}

/// The trace of one cycle (composer.trace): the blocks that moved, and what the runtime said.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Trace {
    pub event: String,
    pub lines: Vec<Line>,
    pub notes: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Commit {
    pub save: Value,
    pub outbox: Vec<Ask>,
    pub trace: Trace,
    /// Which loaded version committed (F1): see `Gather::version`. The host saves under this version's hash.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    /// The closes whose third try failed in this pass, for the host to raise as the kill `close_failed` (overview rule
    /// 19). Left out when none failed, so a commit without one is the same as before.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub close_failed: Vec<CloseFailed>,
}

/// A close that failed three times: the mission, the group that asked, the ask's id and the reason.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct CloseFailed {
    pub mission: i64,
    pub block: String,
    pub ask: String,
    pub tries: u32,
    pub reason: String,
}

/// The answer when a commit is over the host's limit on one write (`cycle::WRITE_LIMIT`). Nothing is saved or sent,
/// and the program gives this answer until it is loaded again. The host stops the strategy with `error` named; a
/// restart resumes from the last save (runtime rule 17).
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Refused {
    pub error: RefusedError,
    pub reason: String,
    pub bytes: u64,
    pub limit: u64,
}

/// The named errors a refusal can give (composer.answer). One for now: a commit too large to save.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum RefusedError {
    CommitTooLarge,
}

/// A call's answer that came back with its output.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Returned {
    pub connection: String,
    pub answered_at: i64,
    pub output: Value,
}

/// A call's answer that came back as an error, in place of its output.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Failed {
    pub connection: String,
    pub answered_at: i64,
    pub error: EventError,
}

/// One answer to a gather's call: its output, or its error, and when it arrived (composer.answers). Each variant
/// refuses the other's field, so an answer with both is refused, as the schema refuses it.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(untagged)]
pub enum Gathered {
    Output(Returned),
    Error(Failed),
}

/// What `answer(answers)` takes (composer.answers).
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Answers {
    pub answers: Vec<Gathered>,
}

/// What `next()` and `answer()` give back.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "answer", rename_all = "snake_case")]
pub enum Answer {
    Idle(Idle),
    Gather(Gather),
    Commit(Commit),
    Refused(Refused),
}
