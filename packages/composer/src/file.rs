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
    /// Why, in plain words.
    pub reason: String,
}

/// Checks a strategy file's text against its schema. Empty when it passes.
pub fn check(text: &str) -> Vec<Refusal> {
    let doc: Value = match serde_json::from_str(text) {
        Ok(v) => v,
        Err(e) => return vec![Refusal { block: None, pointer: String::new(), reason: format!("not JSON: {e}") }],
    };
    let (schemas, index) = validator();
    let mut flat = vec![];
    if let Err(e) = schemas.validate(&doc, *index) {
        flatten(&e, &mut flat);
    }
    let mut out: Vec<Refusal> = flat
        .into_iter()
        .map(|(pointer, reason)| Refusal { block: number_at(&doc, &pointer), pointer, reason })
        .collect();
    out.sort_by(|a, b| a.pointer.cmp(&b.pointer).then(a.reason.cmp(&b.reason)));
    out.dedup();
    out
}

/// boon gives one fault holding the others. Its leaves are the reasons. A fault under `anyOf` or `oneOf`
/// holds one fault per kind of the union: a block is one of a union of kinds, so this goes into the kinds
/// whose `type` matched and reports their faults, the unknown field at its block, not "the tree is wrong".
/// Where no kind matched, the union's own fault stands.
fn flatten(e: &boon::ValidationError, out: &mut Vec<(String, String)>) {
    use boon::ErrorKind as K;
    let pointer = e.instance_location.to_string();
    match &e.kind {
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

/// The number of the deepest block or group a pointer reaches, from its place in the tree: the tree is `1`;
/// a child of a `line` is `.n`; a branch of an `if` is a letter, `a` first; a child of an `all` is `·n`.
pub fn number_at(doc: &Value, pointer: &str) -> Option<String> {
    let parts: Vec<String> = pointer.split('/').skip(1).map(|p| p.replace("~1", "/").replace("~0", "~")).collect();
    if parts.first().map(String::as_str) != Some("tree") {
        return None;
    }
    let mut node = doc.get("tree")?;
    let mut number = String::from("1");
    let mut i = 1;
    while i + 1 < parts.len() && parts[i] == "children" {
        let Ok(at) = parts[i + 1].parse::<usize>() else { break };
        let Some(child) = node.get("children").and_then(|c| c.get(at)) else { break };
        match node.get("type").and_then(Value::as_str) {
            Some("if") => {
                // A branch: its letter, then its own children, numbered as a line's.
                number.push((b'a' + at as u8) as char);
                if i + 3 < parts.len() && parts[i + 2] == "children" {
                    if let Ok(k) = parts[i + 3].parse::<usize>() {
                        if let Some(inner) = child.get("children").and_then(|c| c.get(k)) {
                            number.push_str(&format!(".{}", k + 1));
                            node = inner;
                            i += 4;
                            continue;
                        }
                    }
                }
                break;
            }
            Some("all") => number.push_str(&format!("·{}", at + 1)),
            _ => number.push_str(&format!(".{}", at + 1)),
        }
        node = child;
        i += 2;
    }
    Some(number)
}
