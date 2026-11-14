//! The checks at save that keep a strategy from a dead end, and its own limits (runtime rule 15; composer
//! rules 7, 12, 16, 17; blocks rules 6, 12, 17; decision 43). Each refusal names the block and the reason.
//!
//!   - every order that opens a trade (a buy) can reach an order that gets out (a sell after it in the
//!     tree) or carries a stop;
//!   - every block that asks has an `ask`, and a block that asks nothing carries none;
//!   - a `back` catch names a block earlier in the same `line`;
//!   - `on_pass` sets only `active`, to true or false (set "Fields");
//!   - a cycle of a block's stores, anchored from outside, where no formula can answer before the others
//!     hold a value: none tests one with `has()`, so none ever gets a first value (the master's review 3);
//!   - at most 500 blocks and groups, and 16 deep. 1,000 lists on one connection and 16 values in a store
//!     are the file's schema's.
//!
//! A block that can pass more than once says its bound (composer rule 16): a block with none passes once
//! (6.4b), so no block lives forever, and there is nothing to refuse.
//!
//! Spec: docs/reference/composer/runtime.mdx rule 15; overview.mdx rules 7, 12, 16, 17;
//! blocks/overview.mdx "What is bounded", rules 6, 12, 17; scout-tools/set.mdx.
use crate::file::Refusal;
use crate::tree::{in_order, Node};
use ego_tree::Tree;
use serde_json::Value;

pub const MAX_NODES: usize = 500;
pub const MAX_DEPTH: usize = 16;

pub fn check(doc: &Value, tree: &Tree<Node>) -> Vec<Refusal> {
    let mut out = vec![];
    let field = |n: &Node, k: &str| doc.pointer(&format!("{}/{k}", n.pointer)).cloned();
    let refuse = |n: &Node, at: &str, reason: String| Refusal { block: Some(n.number.clone()), pointer: if at.is_empty() { n.pointer.clone() } else { format!("{}/{at}", n.pointer) }, reason };

    // The strategy's own limits (blocks rule 12; decision 43).
    let count = in_order(tree).count();
    if count > MAX_NODES {
        out.push(Refusal { block: None, pointer: "/tree".into(), reason: format!("the tree has {count} blocks and groups, over {MAX_NODES}") });
    }
    if let Some(deep) = in_order(tree).find(|n| n.ancestors().count() + 1 > MAX_DEPTH) {
        out.push(refuse(deep.value(), "", format!("{} is {} deep, over {MAX_DEPTH}", deep.value().number, deep.ancestors().count() + 1)));
    }
    // 1,000 lists on one connection and 16 values in a store are the file's schema's (strategy.schema.json).

    let nodes: Vec<_> = in_order(tree).collect();
    out.extend(no_first_value(doc, tree));
    for (i, n) in nodes.iter().enumerate() {
        let node = n.value();
        let kind = node.kind.as_deref();
        // `on_pass` sets only `active`, to true or false (set "Fields"; blocks rule 6).
        for (j, set) in field(node, "on_pass").and_then(|v| v.as_array().cloned()).unwrap_or_default().iter().enumerate() {
            let property = set.get(1).and_then(Value::as_str).unwrap_or("");
            if property != "active" {
                out.push(refuse(node, &format!("on_pass/{j}/1"), format!("on_pass sets {property}, and only active may be set: every other property belongs to the tree, the strategy or the runtime")));
            } else if !set.get(2).is_some_and(Value::is_boolean) {
                out.push(refuse(node, &format!("on_pass/{j}/2"), "on_pass sets active to true or false".into()));
            }
        }
        // Every block that asks has an ask, and only one that asks carries one (composer rule 17; blocks rule 17).
        let asks = kind == Some("order") || (kind == Some("logic") && (field(node, "asks_scout").is_some() || field(node, "asks_user").is_some()));
        let ask = field(node, "ask");
        if crate::block::is_block(node) {
            match (asks, &ask) {
                (true, None) => out.push(refuse(node, "", format!("{} asks the {}, and gives no ask: a deadline and a catch, so it is never stuck waiting", node.number, if kind == Some("order") { "door" } else { "scout" }))),
                (false, Some(_)) => out.push(refuse(node, "ask", format!("{} carries an ask, and asks neither the door nor the scout", node.number))),
                _ => {}
            }
        }
        // A `back` catch names a block earlier in the same line.
        if let Some(title) = ask.as_ref().and_then(|a| a.pointer("/catch/back")).and_then(Value::as_str) {
            let earlier = n.prev_siblings().any(|s| s.value().title.as_deref().map(crate::tree::id_of) == Some(crate::tree::id_of(title)));
            let in_line = n.parent().is_some_and(|p| !matches!(p.value().kind.as_deref(), Some("all") | Some("if")));
            if !earlier || !in_line {
                out.push(refuse(node, "ask/catch/back", format!("its catch goes back to \"{title}\", which isn't a block earlier in its line")));
            }
        }
        // Every order that opens a trade can reach one that gets out, or carries a stop (composer rule 7).
        if kind == Some("order") && field(node, "fields/side").and_then(|v| v.as_str().map(str::to_string)).as_deref() == Some("buy") {
            let stop = field(node, "fields/stop_loss").is_some();
            let out_later = nodes[i + 1..].iter().any(|m| m.value().kind.as_deref() == Some("order") && doc.pointer(&format!("{}/fields/side", m.value().pointer)).and_then(Value::as_str) == Some("sell"));
            if !stop && !out_later {
                out.push(refuse(node, "", format!("{} opens a trade with no way out: no sell after it, and no stop attached", node.number)));
            }
        }
    }
    out
}

/// A block's stores that read each other through `self.store`, and are anchored from outside (an unanchored
/// cycle is refused by the connection checks), where no formula tests a store with `has()`: each needs the
/// other's value before it has one, so none ever gets a first value.
fn no_first_value(doc: &Value, tree: &Tree<Node>) -> Vec<Refusal> {
    let mut out = vec![];
    for n in in_order(tree) {
        let node = n.value();
        let Some(keep) = doc.pointer(&format!("{}/keep", node.pointer)).and_then(Value::as_object) else { continue };
        let keys: Vec<&String> = keep.keys().collect();
        let formulas: Vec<Option<crate::formula::Formula>> = keep.values().map(|v| v.as_str().and_then(|t| crate::formula::compile(t).ok())).collect();
        let edges: Vec<Vec<usize>> = formulas.iter().map(|f| f.as_ref().map(|f| f.own_store_reads().iter().filter_map(|k| keys.iter().position(|x| *x == k)).collect()).unwrap_or_default()).collect();
        for group in crate::connection::strongly_connected(&edges) {
            let cycle = group.len() > 1 || edges[group[0]].contains(&group[0]);
            let anchored = group.iter().any(|i| formulas[*i].as_ref().is_some_and(|f| f.anchored()));
            let starts = group.iter().any(|i| formulas[*i].as_ref().is_some_and(|f| f.tests_presence()));
            if cycle && anchored && !starts {
                let named: Vec<String> = group.iter().map(|i| format!("{} {}", node.number, keys[*i])).collect();
                out.push(Refusal {
                    block: Some(node.number.clone()),
                    pointer: format!("{}/keep/{}", node.pointer, keys[group[0]]),
                    reason: format!("{} need each other's value before they have one, so none ever gets a first value: test one with has(), such as has(self.store.{}) ? … : 0.0", named.join(", "), keys[group[0]]),
                });
            }
        }
    }
    out
}
