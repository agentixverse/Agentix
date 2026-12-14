//! `agentix: 2` strategy AST: `uses`, `inputs`, `rooms`, and the 9 fractal tree primitives
//! (5 combinators: `line`, `if`, `all`, `race`, `watch`; 4 leaves: `wait`, `let`, `set`, `call`).
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

use crate::file::Refusal;

pub const MAX_NODES: usize = 500;
pub const MAX_DEPTH: usize = 16;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Strategy {
    pub agentix: u32,
    pub name: String,
    #[serde(default)]
    pub directions: Option<String>,
    #[serde(default)]
    pub explore: Option<Explore>,
    pub uses: BTreeMap<String, Capability>,
    #[serde(default)]
    pub inputs: BTreeMap<String, InputSpec>,
    #[serde(default)]
    pub rooms: BTreeMap<String, RoomSpec>,
    pub tree: Node,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(untagged)]
pub enum Explore {
    Once(String),
    Every { every: String },
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(untagged)]
pub enum Capability {
    Orb {
        orb: String,
        #[serde(default)]
        in_test: Option<String>,
    },
    Thread {
        thread: String,
        #[serde(default)]
        in_test: Option<String>,
    },
}

impl Capability {
    pub fn target(&self) -> &str {
        match self {
            Capability::Orb { orb, .. } => orb,
            Capability::Thread { thread, .. } => thread,
        }
    }

    pub fn is_orb(&self) -> bool {
        matches!(self, Capability::Orb { .. })
    }

    pub fn in_test(&self) -> &str {
        match self {
            Capability::Orb { in_test, .. } | Capability::Thread { in_test, .. } => {
                in_test.as_deref().unwrap_or("pass")
            }
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct InputSpec {
    pub schema: Value,
    pub by: String,
    #[serde(default)]
    pub default: Option<Value>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(untagged)]
pub enum WakeSpec {
    Each(String),
    Every { every: String },
    All { all: String },
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct RoomSpec {
    pub from: String,
    pub room: String,
    #[serde(default)]
    pub assets: Option<Vec<Value>>,
    pub last: u64,
    #[serde(default)]
    pub wake: Option<WakeSpec>,
    #[serde(default)]
    pub in_test: Option<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
pub struct Node {
    pub id: String,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(flatten)]
    pub kind: NodeKind,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum NodeKind {
    Line {
        #[serde(default)]
        each: Option<String>,
        #[serde(default)]
        state: BTreeMap<String, String>,
        children: Vec<Node>,
    },
    If {
        #[serde(default)]
        each: Option<String>,
        #[serde(default)]
        state: BTreeMap<String, String>,
        #[serde(rename = "if")]
        cond: String,
        then: Vec<Node>,
        #[serde(rename = "else", default)]
        else_branch: Option<Vec<Node>>,
    },
    All {
        #[serde(default)]
        each: Option<String>,
        #[serde(default)]
        state: BTreeMap<String, String>,
        children: Vec<Node>,
    },
    Race {
        #[serde(default)]
        each: Option<String>,
        #[serde(default)]
        state: BTreeMap<String, String>,
        children: Vec<Node>,
    },
    Watch {
        #[serde(default)]
        each: Option<String>,
        #[serde(default)]
        state: BTreeMap<String, String>,
        on: String,
        #[serde(rename = "if", default)]
        cond: Option<String>,
        children: Vec<Node>,
    },
    Wait {
        #[serde(rename = "if")]
        cond: String,
        #[serde(default)]
        commit: Option<bool>,
    },
    Let {
        values: BTreeMap<String, String>,
    },
    Set {
        values: BTreeMap<String, String>,
    },
    Call {
        tool: String,
        input: Value,
        #[serde(rename = "try", default)]
        try_call: bool,
        #[serde(default)]
        deadline: Option<String>,
        #[serde(default)]
        retries: Option<u32>,
        #[serde(rename = "as", default)]
        bind_as: Option<String>,
        #[serde(default)]
        commit: Option<bool>,
    },
}

impl Node {
    pub fn kind_name(&self) -> &'static str {
        match &self.kind {
            NodeKind::Line { .. } => "line",
            NodeKind::If { .. } => "if",
            NodeKind::All { .. } => "all",
            NodeKind::Race { .. } => "race",
            NodeKind::Watch { .. } => "watch",
            NodeKind::Wait { .. } => "wait",
            NodeKind::Let { .. } => "let",
            NodeKind::Set { .. } => "set",
            NodeKind::Call { .. } => "call",
        }
    }
}

/// Parse an `agentix: 2` strategy from a JSON value.
pub fn parse(doc: &Value) -> Result<Strategy, String> {
    serde_json::from_value(doc.clone()).map_err(|e| format!("invalid agentix: 2 strategy: {e}"))
}

/// Parse a positive duration string (`100ms`, `30s`, `5m`, `4h`, `1d`, `1w`) into milliseconds.
pub fn parse_duration_ms(s: &str) -> Option<i64> {
    let (num, mult) = if let Some(n) = s.strip_suffix("ms") {
        (n, 1i64)
    } else if let Some(n) = s.strip_suffix('s') {
        (n, 1_000)
    } else if let Some(n) = s.strip_suffix('m') {
        (n, 60_000)
    } else if let Some(n) = s.strip_suffix('h') {
        (n, 3_600_000)
    } else if let Some(n) = s.strip_suffix('d') {
        (n, 86_400_000)
    } else if let Some(n) = s.strip_suffix('w') {
        (n, 604_800_000)
    } else {
        return None;
    };
    let n: i64 = num.parse().ok()?;
    if n <= 0 {
        return None;
    }
    n.checked_mul(mult)
}

/// Resolve the deepest node `id` reached by a JSON Pointer under `/tree`.
pub fn number_at(doc: &Value, pointer: &str) -> Option<String> {
    let rest = pointer.strip_prefix("/tree")?;
    let mut cur = doc.get("tree")?;
    let mut last_id = cur.get("id").and_then(Value::as_str).map(String::from);
    if rest.is_empty() {
        return last_id;
    }
    let parts: Vec<&str> = rest.trim_start_matches('/').split('/').collect();
    let mut i = 0;
    while i < parts.len() {
        let seg = parts[i];
        if matches!(seg, "children" | "then" | "else") {
            if let Some(idx_s) = parts.get(i + 1) {
                if let Ok(idx) = idx_s.parse::<usize>() {
                    if let Some(child) = cur.get(seg).and_then(Value::as_array).and_then(|a| a.get(idx)) {
                        cur = child;
                        if let Some(id) = cur.get("id").and_then(Value::as_str) {
                            last_id = Some(id.to_string());
                        }
                        i += 2;
                        continue;
                    }
                }
            }
        }
        break;
    }
    last_id
}

/// Structural tree checks: unique node IDs, max node count (500), and max depth (16).
pub fn check_structure(root: &Node) -> Vec<Refusal> {
    let mut refusals = vec![];
    let mut seen_ids = BTreeSet::new();
    let mut count = 0usize;

    fn walk(
        node: &Node,
        pointer: &str,
        depth: usize,
        seen_ids: &mut BTreeSet<String>,
        count: &mut usize,
        refusals: &mut Vec<Refusal>,
    ) {
        *count += 1;
        if !seen_ids.insert(node.id.clone()) {
            refusals.push(Refusal {
                block: Some(node.id.clone()),
                pointer: format!("{pointer}/id"),
                code: "tree.duplicate_id".into(),
                reason: format!("duplicate node id `{}`", node.id),
            });
        }
        if depth > MAX_DEPTH {
            refusals.push(Refusal {
                block: Some(node.id.clone()),
                pointer: pointer.into(),
                code: "tree.too_deep".into(),
                reason: format!("tree depth exceeds maximum of {MAX_DEPTH}"),
            });
        }
        match &node.kind {
            NodeKind::Line { children, .. }
            | NodeKind::All { children, .. }
            | NodeKind::Race { children, .. }
            | NodeKind::Watch { children, .. } => {
                for (i, child) in children.iter().enumerate() {
                    walk(child, &format!("{pointer}/children/{i}"), depth + 1, seen_ids, count, refusals);
                }
            }
            NodeKind::If { then, else_branch, .. } => {
                for (i, child) in then.iter().enumerate() {
                    walk(child, &format!("{pointer}/then/{i}"), depth + 1, seen_ids, count, refusals);
                }
                if let Some(els) = else_branch {
                    for (i, child) in els.iter().enumerate() {
                        walk(child, &format!("{pointer}/else/{i}"), depth + 1, seen_ids, count, refusals);
                    }
                }
            }
            NodeKind::Wait { .. } | NodeKind::Let { .. } | NodeKind::Set { .. } | NodeKind::Call { .. } => {}
        }
    }

    walk(root, "/tree", 1, &mut seen_ids, &mut count, &mut refusals);
    if count > MAX_NODES {
        refusals.push(Refusal {
            block: None,
            pointer: "/tree".into(),
            code: "tree.too_large".into(),
            reason: format!("tree has {count} nodes; maximum is {MAX_NODES}"),
        });
    }
    refusals
}
