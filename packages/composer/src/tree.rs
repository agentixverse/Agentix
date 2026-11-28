//! A strategy's tree, read from its file into an `ego-tree`: every block, group and branch a node, numbered
//! from its place, never from the file (blocks "Numbers", rule 1; strategy-file rule 5).
//!
//!   The tree is `1`. A child of a `line`, of a branch, or of a node with no `type` is `.n`, from where it
//!   sits; a branch of an `if` is a letter, `a` first; a child of an `all` is `·n`.
//!
//! A branch has no `type`: it is a node, so `#its-title` finds it, but no type selector names it.
//!
//! Spec: docs/reference/composer/blocks/overview.mdx "Numbers", "Properties"; strategy-file.mdx rules 5, 8, 10.
use crate::file::Refusal;
use ego_tree::{NodeId, NodeRef, Tree};
use serde_json::Value;
use std::collections::HashMap;

/// One block, group or branch, as the selector engine and the save checks read it.
#[derive(Clone, Debug)]
pub struct Node {
    /// Stable id from the file, unique across the tree.
    pub id: Option<String>,
    /// `logic`, `listen`, `order`, `line`, `if` or `all`; `None` for a branch, or a node the file left untyped.
    pub kind: Option<String>,
    /// From its place: `1.2`, `1.3a`, `1.4·1`.
    pub number: String,
    pub title: Option<String>,
    pub tags: Vec<String>,
    /// The properties the strategy writes (blocks "Properties"): `bound` and `directions`, as text.
    pub written: HashMap<String, String>,
    /// Its JSON Pointer in the file.
    pub pointer: String,
    /// The selectors in its `on_pass`, each `[selector, property, value]`.
    pub on_pass: Vec<String>,
    /// An order's trade connection.
    pub via: Option<String>,
    /// A group's `each`: the room connection it runs one copy of itself over, per list.
    pub each: Option<String>,
}

/// A title as a selector's `id`: lowercased, with `-` for spaces (selectors "How a block looks to the engine").
pub fn id_of(title: &str) -> String {
    title.to_lowercase().replace(' ', "-")
}

/// The file's tree, or `None` when it has none.
pub fn read(doc: &Value) -> Option<Tree<Node>> {
    let root = doc.get("tree")?;
    let mut tree = Tree::new(node(root, "1".into(), "/tree".into(), false));
    let id = tree.root().id();
    children(&mut tree, id, root);
    Some(tree)
}

fn node(v: &Value, number: String, pointer: String, branch: bool) -> Node {
    let text = |k: &str| v.get(k).map(|x| x.as_str().map(str::to_string).unwrap_or_else(|| x.to_string()));
    let mut written = HashMap::new();
    for k in ["bound", "directions"] {
        if let Some(x) = text(k) {
            written.insert(k.to_string(), x);
        }
    }
    Node {
        id: v.get("id").and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string),
        kind: if branch { None } else { v.get("type").and_then(Value::as_str).map(str::to_string) },
        number,
        title: v.get("title").and_then(Value::as_str).map(str::to_string),
        tags: v.get("tags").and_then(Value::as_array).map(|a| a.iter().filter_map(Value::as_str).map(str::to_string).collect()).unwrap_or_default(),
        written,
        pointer,
        on_pass: v
            .get("on_pass")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(|s| s.get(0).and_then(Value::as_str)).map(str::to_string).collect())
            .unwrap_or_default(),
        via: v.get("via").and_then(Value::as_str).map(str::to_string),
        each: if branch { None } else { v.get("each").and_then(Value::as_str).map(str::to_string) },
    }
}

fn children(tree: &mut Tree<Node>, at: NodeId, v: &Value) {
    let Some(list) = v.get("children").and_then(Value::as_array) else { return };
    let (number, pointer, kind) = {
        let n = tree.get(at).expect("the node is in the tree").value();
        (n.number.clone(), n.pointer.clone(), n.kind.clone())
    };
    for (i, child) in list.iter().enumerate() {
        let branch = kind.as_deref() == Some("if");
        let n = match kind.as_deref() {
            Some("if") => format!("{number}{}", (b'a' + i as u8) as char),
            Some("all" | "race") => format!("{number}·{}", i + 1),
            // A line, a branch, or a node with no type: by where it sits.
            _ => format!("{number}.{}", i + 1),
        };
        let id = tree.get_mut(at).expect("the node is in the tree").append(node(child, n, format!("{pointer}/children/{i}"), branch)).id();
        children(tree, id, child);
    }
}

/// The stable key for a node in runtime state: its `id`, falling back to its place number when no id is present.
pub fn key(n: &Node) -> &str {
    n.id.as_deref().unwrap_or(&n.number)
}

/// Every node in tree order, the order of their numbers (selectors rule 2).
pub fn in_order(tree: &Tree<Node>) -> impl Iterator<Item = NodeRef<'_, Node>> {
    tree.root().descendants()
}

/// Find a node by its stable key (`id`, or place number if absent).
pub fn by_key<'a>(tree: &'a Tree<Node>, id: &str) -> Option<NodeRef<'a, Node>> {
    in_order(tree).find(|n| key(n.value()) == id)
}

/// Missing or duplicate node ids are refused at save, naming the nodes' numbers.
pub fn ids(tree: &Tree<Node>) -> Vec<Refusal> {
    let mut seen: HashMap<String, String> = HashMap::new();
    let mut out = vec![];
    for n in in_order(tree) {
        let node = n.value();
        let Some(id) = &node.id else {
            out.push(Refusal {
                block: Some(node.number.clone()),
                pointer: node.pointer.clone(),
                code: "tree.missing_id".into(),
                reason: format!("{} has no id: every block, group and branch needs a stable id", node.number),
            });
            continue;
        };
        match seen.get(id) {
            Some(first) => out.push(Refusal {
                block: Some(node.number.clone()),
                pointer: format!("{}/id", node.pointer),
                code: "tree.duplicate_id".into(),
                reason: format!("the id \"{id}\" is already {first}'s ({}): every node's id is unique across the tree", node.number),
            }),
            None => {
                seen.insert(id.clone(), node.number.clone());
            }
        }
    }
    out
}

/// The number of the deepest node a JSON Pointer reaches, or `None` for one outside the tree.
pub fn number_at(doc: &Value, pointer: &str) -> Option<String> {
    let tree = read(doc)?;
    in_order(&tree)
        .filter(|n| pointer == n.value().pointer || pointer.starts_with(&format!("{}/", n.value().pointer)))
        .max_by_key(|n| n.value().pointer.len())
        .map(|n| n.value().number.clone())
}

/// Two titles alike, as selectors find them, are refused at the second (strategy-file rule 8). A title that
/// doesn't start with a letter is the schema's refusal (rule 10), so `#title` always parses.
pub fn titles(tree: &Tree<Node>) -> Vec<Refusal> {
    let mut seen: HashMap<String, String> = HashMap::new();
    let mut out = vec![];
    for n in in_order(tree) {
        let Some(title) = &n.value().title else { continue };
        match seen.get(&id_of(title)) {
            Some(first) => out.push(Refusal {
                block: Some(n.value().number.clone()),
                pointer: format!("{}/title", n.value().pointer),
                code: "tree.duplicate_title".into(),
                reason: format!("the title \"{title}\" is already {first}'s: a title is unique across the tree, so #{} finds one", id_of(title)),
            }),
            None => {
                seen.insert(id_of(title), n.value().number.clone());
            }
        }
    }
    out
}
