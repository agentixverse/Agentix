//! Composer runtime protocol shapes for `agentix: 2`:
//! `Event`, `Answer` (`Idle`, `Gather` with Cap'n Web `plan`, `Commit`, `Refused`), `Ask`, `Answers`.
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

/// A thread's error, in place of a list or answer.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct EventError {
    pub kind: String,
    pub message: String,
}

/// Execution state of one node in a mission.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum NodeState {
    Idle,
    Listening,
    Waiting,
    Passed,
    Spent,
    Locked,
    Failed,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct DataEvent {
    pub id: String,
    pub room: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    /// Source handle the host resolved this key from (`uses` capability). Lets a broadcast reach only
    /// the versions whose key declares the same source: `v1.prices` from `main` never lands in `v2.prices` from `hedge`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<Vec<Value>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visible_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<EventError>,
}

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
pub struct VenueGone {
    pub ask: String,
    pub cancelled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handle: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct VenueGoneEvent {
    pub id: String,
    pub gone: Vec<VenueGone>,
}

/// Live Door order-handle update event (e.g. resting stop filled or amended).
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct OrderUpdateEvent {
    pub id: String,
    pub mission: i64,
    pub handle: String,
    pub order: Value,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time: Option<i64>,
}

/// What `take(event)` accepts.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Event {
    Data(DataEvent),
    Connection(ConnectionEvent),
    Clock(ClockEvent),
    ScoutState(ScoutStateEvent),
    Deployment(DeploymentEvent),
    VenueGone(VenueGoneEvent),
    OrderUpdate(OrderUpdateEvent),
}

/// Legacy single-call item (kept optional on `Gather` for schema compatibility).
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Call {
    pub connection: String,
    pub tool: String,
    pub input: Value,
    pub deadline_ms: i64,
}

/// One node in a Cap'n Web Phase 1 pure-gather DAG plan (`composer.gather-plan.schema.json`).
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(untagged)]
pub enum PlanNode {
    Map {
        #[serde(rename = "$map")]
        map: PlanMapNode,
    },
    Call {
        scope: String,
        tool: String,
        input: Value,
    },
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct PlanMapNode {
    pub items: Value,
    pub scope: String,
    pub tool: String,
    pub template: Value,
}

/// An outbox ask emitted in Phase 2 (`Commit.outbox`).
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Ask {
    pub id: String,
    pub mission: i64,
    pub block: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub block_id: Option<String>,
    /// Target capability handle in `uses` (e.g. `"main"`, `"scout"`, `"tg"`, or `"journal"`).
    pub to: String,
    /// Structured payload: `{ tool, scope, input, deadline_ms, retries, try, as, node_id, money, commit }`.
    pub body: Value,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Idle {}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Gather {
    pub event: String,
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub plan: BTreeMap<String, PlanNode>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub calls: Vec<Call>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Line {
    pub mission: i64,
    pub block: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub coin: Option<String>,
    pub from: NodeState,
    pub to: NodeState,
}

#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Trace {
    pub event: String,
    pub lines: Vec<Line>,
    pub notes: Vec<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct CloseFailed {
    pub mission: i64,
    pub block: String,
    pub ask: String,
    pub tries: u32,
    pub reason: String,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Commit {
    pub save: Value,
    pub outbox: Vec<Ask>,
    pub trace: Trace,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub close_failed: Vec<CloseFailed>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum RefusedError {
    CommitTooLarge,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Refused {
    pub error: RefusedError,
    pub reason: String,
    pub bytes: u64,
    pub limit: u64,
}

/// Resolved answers passed to `answer(json)`:
/// - `plan`: map of `"p0"` -> `Value` (or `{ "error": { "kind", "message" } }`)
/// - `answers`: either a map (`{ "p0": ... }`) or a list of `{ connection, answered_at, output | error }`.
#[derive(Clone, Debug, Default)]
pub struct Answers {
    pub plan: BTreeMap<String, Result<Value, EventError>>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "answer", rename_all = "snake_case")]
pub enum Answer {
    Idle(Idle),
    Gather(Gather),
    Commit(Commit),
    Refused(Refused),
}
