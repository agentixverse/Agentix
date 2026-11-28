//! Reads a strategy file and checks it against `strategy.schema.json`, refusing it with each fault's block
//! number, where it has one, its JSON Pointer and the reason.
//!
//! Spec: docs/reference/composer/strategy-file.mdx, rules 3, 4 and 5; docs/reference/composer/blocks/overview.mdx,
//! "Numbers"; context/build-plan.md, "The composer's calls" (`check`).
use serde::Serialize;
use serde_json::Value;
use std::sync::OnceLock;

/// The schema every file is checked against, built into the module: no file or network is read.
const SCHEMA: &str = include_str!("../../spec/schemas/strategy.schema.json");

fn validator() -> &'static (boon::Schemas, boon::SchemaIndex) {
    static V: OnceLock<(boon::Schemas, boon::SchemaIndex)> = OnceLock::new();
    V.get_or_init(|| {
        let schema: Value = serde_json::from_str(SCHEMA).expect("strategy.schema.json is JSON");
        let (mut schemas, mut compiler) = (boon::Schemas::new(), boon::Compiler::new());
        // An absolute name: boon reads a relative one as a path, and WebAssembly has no current folder. The
        // schema's own `$id` resolves to it. `.invalid` is never fetched: no loader is given.
        compiler.add_resource("https://agentix.invalid/schemas/strategy.schema.json", schema).expect("one resource");
        let index = compiler.compile("https://agentix.invalid/schemas/strategy.schema.json", &mut schemas).expect("strategy.schema.json compiles");
        (schemas, index)
    })
}

/// One reason a file is refused.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Refusal {
    /// The block's or group's number, such as `1.3a`, or `None` for a fault outside the tree.
    pub block: Option<String>,
    /// A JSON Pointer to the part refused.
    pub pointer: String,
    /// A stable code for the cause, listed on `/reference/composer/codes`.
    pub code: String,
    /// Why, in plain words.
    pub reason: String,
}

/// One non-blocking warning or informational notice from `check`.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Warning {
    /// The block's or group's number, or `None` for a notice outside the tree.
    pub block: Option<String>,
    /// A JSON Pointer to the part warned on.
    pub pointer: String,
    /// A stable code for the notice, listed on `/reference/composer/codes`.
    pub code: String,
    /// Severity: `"info"` or `"warning"`.
    pub severity: String,
    /// Why, in plain words.
    pub reason: String,
}

/// First-class protection posture for one entry block, distinguishing venue-held stops (survive offline)
/// from harness-managed exits (require Agentix online).
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct ProtectionSummary {
    pub entry_block: String,
    pub via: String,
    /// `"venue" | "venue_and_harness" | "harness_only" | "none"`
    pub posture: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    pub venue_stop_block: Option<String>,
    pub venue_stop_updates_on: Option<String>,
    pub harness_exit_blocks: Vec<String>,
    pub survives_offline: bool,
}

/// Checks a strategy file's text against its schema. Empty when it passes.
pub fn check(text: &str) -> Vec<Refusal> {
    let doc: Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(e) => return vec![Refusal { block: None, pointer: String::new(), code: "file.not_json".into(), reason: format!("not JSON: {e}") }],
    };
    let (schemas, index) = validator();
    let mut flat = vec![];
    if let Err(e) = schemas.validate(&doc, *index) {
        flatten(&e, &mut flat);
    }
    let mut out: Vec<Refusal> = flat
        .into_iter()
        .map(|(pointer, reason)| {
            // A connection's own fault names its kind (build plan 6.3).
            let reason = match connection_kind(&doc, &pointer) {
                Some(kind) => format!("a {kind} connection: {reason}"),
                None => reason,
            };
            Refusal { block: number_at(&doc, &pointer), pointer, code: "file.schema".into(), reason }
        })
        .collect();
    out.sort_by(|a, b| a.pointer.cmp(&b.pointer).then(a.reason.cmp(&b.reason)));
    out.dedup();
    out
}

/// The kinds a connection is told apart by: the key it has, and for a value its `set_by`.
const CONNECTION_KINDS: [&str; 5] = ["value", "room", "function", "trade", "channel"];

/// The kind of the connection a pointer is at or in: `room`, `function`, `trade`, `channel`, or `value` with its `set_by`.
fn connection_kind(doc: &Value, pointer: &str) -> Option<String> {
    let name = pointer.strip_prefix("/connections/")?.split('/').next()?;
    let c = doc.get("connections")?.get(name)?;
    let kind = CONNECTION_KINDS.iter().find(|k| c.get(**k).is_some())?;
    Some(match (*kind, c.get("set_by").and_then(Value::as_str)) {
        ("value", Some(by)) => format!("value ({by})"),
        (k, _) => k.to_string(),
    })
}

/// A connection is one of six kinds with no `type` to tell them apart, so a fault under its union holds one
/// per kind. A kind it isn't says so at the connection: its key is missing, the connection's own key is not
/// allowed, or its `set_by` is another (build plan 6.3; 6.1e's review). Only the kind it is speaks.
fn other_connection_kind(e: &boon::ValidationError, at: &str) -> bool {
    let reason = e.kind.to_string();
    let here = e.instance_location.to_string();
    let names_kind = CONNECTION_KINDS.iter().any(|k| reason.contains(&format!("'{k}'")));
    if here == at && (reason.starts_with("missing properties") || reason.starts_with("additionalProperties")) && names_kind {
        return true;
    }
    if (here == format!("{at}/set_by") || here == format!("{at}/channel")) && reason.starts_with("value must be") {
        return true;
    }
    e.causes.iter().any(|c| other_connection_kind(c, at))
}

/// boon gives one fault holding the others. Its leaves are the reasons. A fault under `anyOf` or `oneOf`
/// holds one fault per kind of the union: a block is one of a union of kinds, so this goes into the kinds
/// whose `type` matched and reports their faults, the unknown field at its block, not "the tree is wrong".
/// Where no kind matched, the union's own fault stands.
fn flatten(e: &boon::ValidationError, out: &mut Vec<(String, String)>) {
    use boon::ErrorKind as K;
    let pointer = e.instance_location.to_string();
    match &e.kind {
        K::AnyOf | K::OneOf(None) if pointer.split('/').count() == 3 && pointer.starts_with("/connections/") => {
            let mine: Vec<_> = e.causes.iter().filter(|b| !other_connection_kind(b, &pointer)).collect();
            if mine.is_empty() {
                out.push((pointer, "it is none of the kinds: give exactly one of value, room, function, trade or channel".into()));
            }
            mine.into_iter().for_each(|b| flatten(b, out));
        }
        K::AnyOf | K::OneOf(None) => {
            let tag = format!("{pointer}/type");
            let matched: Vec<_> = e.causes.iter().filter(|b| !wrong_kind(b, &tag)).collect();
            if matched.is_empty() {
                out.push((pointer, e.kind.to_string()));
            }
            matched.into_iter().for_each(|b| flatten(b, out));
        }
        _ if !e.causes.is_empty() => e.causes.iter().for_each(|c| flatten(c, out)),
        kind => out.push((pointer, kind.to_string())),
    }
}

/// The fault says the node's `type` is another kind: at `type` itself, or in every branch of a union
/// nested inside (a node is a block or a group, and each of those a union of kinds).
fn wrong_kind(e: &boon::ValidationError, tag: &str) -> bool {
    use boon::ErrorKind as K;
    if e.instance_location.to_string() == tag {
        return true;
    }
    match &e.kind {
        K::AnyOf | K::OneOf(None) => !e.causes.is_empty() && e.causes.iter().all(|c| wrong_kind(c, tag)),
        _ => e.causes.iter().any(|c| wrong_kind(c, tag)),
    }
}

/// The number of the deepest block, group or branch a pointer reaches: the tree's own numbering (tree.rs).
pub fn number_at(doc: &Value, pointer: &str) -> Option<String> {
    crate::tree::number_at(doc, pointer)
}
