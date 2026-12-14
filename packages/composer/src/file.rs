//! Validates an `agentix: 2` strategy file against `packages/spec/schemas/strategy.schema.json` using `boon`.
use serde::Serialize;
use serde_json::Value;
use std::sync::OnceLock;

/// The schema every file is checked against, embedded in the WASM binary (zero imports).
const SCHEMA: &str = include_str!("../../spec/schemas/strategy.schema.json");

fn validator() -> &'static (boon::Schemas, boon::SchemaIndex) {
    static V: OnceLock<(boon::Schemas, boon::SchemaIndex)> = OnceLock::new();
    V.get_or_init(|| {
        let schema: Value = serde_json::from_str(SCHEMA).expect("strategy.schema.json is valid JSON");
        let (mut schemas, mut compiler) = (boon::Schemas::new(), boon::Compiler::new());
        compiler
            .add_resource("https://agentix.invalid/schemas/strategy.schema.json", schema)
            .expect("add strategy.schema.json resource");
        let index = compiler
            .compile("https://agentix.invalid/schemas/strategy.schema.json", &mut schemas)
            .expect("strategy.schema.json compiles");
        (schemas, index)
    })
}

/// One static refusal from `check()`.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Refusal {
    /// The node's `id` (or `None` for a fault outside `tree`).
    pub block: Option<String>,
    /// JSON Pointer to the offending field.
    pub pointer: String,
    /// Stable refusal code (see `/reference/composer/codes`).
    pub code: String,
    /// Plain-English explanation.
    pub reason: String,
}

/// One non-blocking warning or informational notice from `check()`.
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Warning {
    pub block: Option<String>,
    pub pointer: String,
    pub code: String,
    pub severity: String,
    pub reason: String,
}

/// Protection posture summary for one entry `call` node.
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

/// Checks raw strategy JSON text against `strategy.schema.json`.
pub fn check(text: &str) -> Vec<Refusal> {
    let doc: Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(e) => {
            return vec![Refusal {
                block: None,
                pointer: String::new(),
                code: "file.not_json".into(),
                reason: format!("not JSON: {e}"),
            }]
        }
    };
    let (schemas, index) = validator();
    let mut flat = vec![];
    if let Err(e) = schemas.validate(&doc, *index) {
        flatten(&e, &mut flat);
    }
    let mut out: Vec<Refusal> = flat
        .into_iter()
        .map(|(pointer, reason)| Refusal {
            block: number_at(&doc, &pointer),
            pointer,
            code: "file.schema".into(),
            reason,
        })
        .collect();
    out.sort_by(|a, b| a.pointer.cmp(&b.pointer).then(a.reason.cmp(&b.reason)));
    out.dedup();
    out
}

fn other_capability_kind(e: &boon::ValidationError, at: &str) -> bool {
    let reason = e.kind.to_string();
    let here = e.instance_location.to_string();
    if here == at
        && (reason.starts_with("missing properties") || reason.starts_with("additionalProperties"))
        && (reason.contains("'orb'") || reason.contains("'thread'"))
    {
        return true;
    }
    e.causes.iter().any(|c| other_capability_kind(c, at))
}

fn flatten(e: &boon::ValidationError, out: &mut Vec<(String, String)>) {
    use boon::ErrorKind as K;
    let pointer = e.instance_location.to_string();
    match &e.kind {
        K::AnyOf | K::OneOf(None) if pointer.split('/').count() == 3 && pointer.starts_with("/uses/") => {
            let mine: Vec<_> = e.causes.iter().filter(|b| !other_capability_kind(b, &pointer)).collect();
            if mine.is_empty() {
                out.push((pointer, "capability must declare either `orb` or `thread`".into()));
            } else {
                mine.into_iter().for_each(|b| flatten(b, out));
            }
        }
        K::AnyOf | K::OneOf(None) => {
            let tag = format!("{pointer}/kind");
            let matched: Vec<_> = e.causes.iter().filter(|b| !wrong_kind(b, &tag)).collect();
            if matched.is_empty() {
                out.push((pointer, e.kind.to_string()));
            } else {
                matched.into_iter().for_each(|b| flatten(b, out));
            }
        }
        _ if !e.causes.is_empty() => e.causes.iter().for_each(|c| flatten(c, out)),
        kind => out.push((pointer, kind.to_string())),
    }
}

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

/// The `id` of the deepest node in `tree` reached by `pointer`.
pub fn number_at(doc: &Value, pointer: &str) -> Option<String> {
    crate::tree::number_at(doc, pointer)
}
