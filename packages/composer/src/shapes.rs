//! The composer's shapes, as Rust types. One source for each: its zod file in packages/spec/shapes, through
//! its JSON Schema.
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

/// One entry of a room's list.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Item {
    pub id: String,
    pub time: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visible_at: Option<i64>,
    pub body: Value,
}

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
    pub items: Option<Vec<Item>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<EventError>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct DoorEvent {
    pub id: String,
    pub ask: String,
    pub status: DoorStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filled: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trade: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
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
pub struct ToolEvent {
    pub id: String,
    pub mission: i64,
    pub tool: Tool,
    pub input: Value,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct MissionEvent {
    pub id: String,
    pub mission: i64,
}

/// What `take(event)` takes: one of the six kinds of event.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Event {
    Data(DataEvent),
    Door(DoorEvent),
    Clock(ClockEvent),
    Agent(ToolEvent),
    Edit(ToolEvent),
    Mission(MissionEvent),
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

/// Where an ask goes once its commit is saved.
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum To {
    Door,
    Scout,
    Journal,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Ask {
    pub id: String,
    pub mission: i64,
    pub block: String,
    pub to: To,
    pub body: Value,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Idle {}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Gather {
    pub calls: Vec<Call>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Commit {
    pub save: Value,
    pub outbox: Vec<Ask>,
}

/// What `next()` and `answer()` give back.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
#[serde(tag = "answer", rename_all = "snake_case")]
pub enum Answer {
    Idle(Idle),
    Gather(Gather),
    Commit(Commit),
}
