//! The checks at save that keep a strategy from a dead end, and its own limits (runtime rule 15; composer
//! rules 7, 12, 16, 17; blocks rules 6, 12, 17; decision 43). Each refusal names the block and the reason.
//!
//!   - every entry (a buy) has a stop whose price can be worked out: its `stop_loss`, or else the first
//!     `stop_loss` order after it in the tree, with a `trigger_price` (overview rule 12; a sell after it isn't enough);
//!   - every block that asks has an `ask`, and a block that asks nothing carries none;
//!   - a `back` catch names a block earlier in the same `line`;
//!   - `on_pass` sets only `active`, to true or false (set "Fields");
//!   - a cycle of stores, including stores on different blocks, must have a formula that can give a first
//!     value before the other stores in the cycle hold one;
//!   - at most 500 blocks and groups, and 16 deep. 1,000 lists on one connection and 64 values in a store
//!     are the file's schema's (decision 43).
//!
//! A block that can pass more than once says its bound (composer rule 16): a block with none passes once
//! (6.4b), so no block lives forever, and there is nothing to refuse.
//!
//! Spec: docs/reference/composer/runtime.mdx rule 15; overview.mdx rules 7, 12, 16, 17;
//! blocks/overview.mdx "What is bounded", rules 6, 12, 17; scout-tools/set.mdx.
use crate::file::Refusal;
use crate::tree::{in_order, Node};
use ego_tree::{NodeRef, Tree};
use serde_json::Value;

pub const MAX_NODES: usize = 500;
pub const MAX_DEPTH: usize = 16;

/// Whether the stop `stop` protects the entry `entry` (overview rule 12): the same trade and mode, the same assets (the nearest
/// `each`'s coin, else the connection's own), and not in a different branch of an `if` or an `all` the entry is in. This is the
/// matching rule 7 made for an exit, reused for a stop: one rule for both, read by the save check and by the runtime. A connection
/// a block doesn't name counts as none; the save refuses such a block, so only a run without connections sees it.
pub fn protects(doc: &Value, entry: NodeRef<'_, Node>, stop: NodeRef<'_, Node>) -> bool {
    let connection = |node: &Node| -> Value { node.via.as_ref().and_then(|name| doc.get("connections")?.get(name)).cloned().unwrap_or(Value::Null) };
    let (entry_trade, stop_trade) = (connection(entry.value()), connection(stop.value()));
    if ["trade", "mode"].iter().any(|key| entry_trade.get(key) != stop_trade.get(key)) {
        return false;
    }
    let assets = |node: NodeRef<'_, Node>, own: &Value| {
        node.ancestors()
            .find_map(|a| a.value().each.as_ref().and_then(|e| doc.get("connections")?.get(e)?.get("assets").cloned()))
            .or_else(|| own.get("assets").cloned())
    };
    if assets(entry, &entry_trade) != assets(stop, &stop_trade) {
        return false;
    }
    // Separate branches of an `if` or an `all` that hold the entry: the stop sits in one the entry isn't in.
    let branch = |parent: NodeRef<'_, Node>, node: NodeRef<'_, Node>| {
        parent.children().find(|child| child.id() == node.id() || node.ancestors().any(|a| a.id() == child.id())).map(|child| child.id())
    };
    for parent in entry.ancestors().filter(|a| matches!(a.value().kind.as_deref(), Some("if" | "all"))) {
        if let (Some(a), Some(b)) = (branch(parent, entry), branch(parent, stop)) {
            if a != b {
                return false;
            }
        }
    }
    true
}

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
    // 1,000 lists on one connection and 64 values in a store are the file's schema's (strategy.schema.json).

    let nodes: Vec<_> = in_order(tree).collect();
    out.extend(no_first_value(doc, tree));
    for (i, n) in nodes.iter().enumerate() {
        let node = n.value();
        let kind = node.kind.as_deref();
        // Expectations rule 9: every normal range must fit within its limit.
        if let Some(expectations) = field(node, "expect").and_then(|v| v.as_object().cloned()) {
            for (measure, range) in expectations {
                if let (Some(normal), Some(limit)) = (range.get("normal"), range.get("limit")) {
                    // Compare integer limits exactly; converting two large integers to f64 can collapse their difference.
                    let exceeds = match (normal.as_u64(), limit.as_u64()) {
                        (Some(a), Some(b)) => a > b,
                        _ => matches!((normal.as_f64(), limit.as_f64()), (Some(a), Some(b)) if a > b),
                    };
                    if exceeds {
                        out.push(refuse(node, &format!("expect/{measure}/normal"), format!("{measure}: normal {normal} exceeds limit {limit}")));
                    }
                }
            }
        }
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
            let earlier = n.prev_siblings().any(|s| crate::block::is_block(s.value()) && s.value().title.as_deref().map(crate::tree::id_of) == Some(crate::tree::id_of(title)));
            let in_line = n.parent().is_some_and(|p| !matches!(p.value().kind.as_deref(), Some("all") | Some("if")));
            if !earlier || !in_line {
                out.push(refuse(node, "ask/catch/back", format!("its catch goes back to \"{title}\", which isn't a block earlier in its line")));
            }
        }
        // Every entry (a buy) has a stop whose price can be worked out (overview rule 12): its own `stop_loss`, or else the
        // first `stop_loss` order after it in the tree. A sell after it doesn't count for an entry: its way out is the stop.
        if kind == Some("order") && field(node, "fields/side").and_then(|v| v.as_str().map(str::to_string)).as_deref() == Some("buy") {
            let is_stop = |m: &Node| m.kind.as_deref() == Some("order") && field(m, "fields/type").and_then(|v| v.as_str().map(str::to_string)).as_deref() == Some("stop_loss");
            let stop_price = if field(node, "fields/stop_loss").is_some() {
                Some(field(node, "fields/stop_loss/trigger_price"))
            } else {
                // The first stop after it that protects it: the same trade and assets, and not in another branch (`protects`).
                nodes[i + 1..].iter().find(|m| is_stop(m.value()) && protects(doc, *n, **m)).map(|stop| field(stop.value(), "fields/trigger_price"))
            };
            match stop_price {
                None => out.push(refuse(node, "", format!("{} opens a trade with no stop: an entry needs a stop_loss attached, or a stop_loss order after it that protects it (the same trade and assets, not in another branch)", node.number))),
                Some(None) => out.push(refuse(node, "", format!("the stop of {} has no trigger_price, so its price can't be worked out", node.number))),
                Some(Some(_)) => {}
            }
        }
    }
    out
}

/// Find store cycles across blocks and check whether a formula can start while its cycle is absent.
fn no_first_value(doc: &Value, tree: &Tree<Node>) -> Vec<Refusal> {
    let mut kept = vec![];
    for n in in_order(tree) {
        let node = n.value();
        if let Some(keep) = doc.pointer(&format!("{}/keep", node.pointer)).and_then(Value::as_object) {
            for (key, value) in keep {
                if let Some(formula) = value.as_str().and_then(|s| crate::formula::compile(s).ok()) {
                    kept.push((node.number.clone(), node.pointer.clone(), key.clone(), formula));
                }
            }
        }
    }
    let found = |selector: &str| crate::select::parse(selector).map(|p| crate::select::find(tree, &p, &Default::default())).unwrap_or_default();
    let edges: Vec<Vec<usize>> = kept.iter().map(|(block, _, _, formula)| {
        let mut on = vec![];
        for key in formula.own_store_reads() {
            on.extend(kept.iter().enumerate().filter(|(_, (b, _, k, _))| b == block && *k == key).map(|(i, _)| i));
        }
        for ((selector, item), keys) in formula.selected_store_reads() {
            let blocks = found(&formula.selectors[selector]);
            let targets: Vec<_> = match item { Some(i) => blocks.get(i).into_iter().cloned().collect(), None => blocks };
            on.extend(kept.iter().enumerate().filter(|(_, (b, _, k, _))| targets.contains(b) && keys.contains(k)).map(|(i, _)| i));
        }
        on.sort(); on.dedup(); on
    }).collect();
    let mut out = vec![];
    for group in crate::connection::strongly_connected(&edges) {
        if group.len() == 1 && !edges[group[0]].contains(&group[0]) { continue; }
        let anchored = group.iter().any(|i| kept[*i].3.anchored() || edges[*i].iter().any(|j| !group.contains(j)));
        if !anchored { continue; } // The connection type check already refuses unanchored cycles.
        let mut missing = group.clone();
        loop {
            let ready: Vec<usize> = missing.iter().copied().filter(|i| {
                let (block, _, _, formula) = &kept[*i];
                let own = missing.iter().filter(|j| kept[**j].0 == *block).map(|j| kept[*j].2.clone()).collect();
                let mut selected = std::collections::BTreeMap::new();
                for ((n, item), _) in formula.selected_store_reads() {
                    let blocks = found(&formula.selectors[n]);
                    let targets: Vec<_> = match item { Some(i) => blocks.get(i).into_iter().cloned().collect(), None => blocks };
                    let keys = missing.iter().filter(|j| targets.contains(&kept[**j].0)).map(|j| kept[*j].2.clone()).collect();
                    selected.insert((n, item), keys);
                }
                formula.starts_without_stores(&own, &selected)
            }).collect();
            if ready.is_empty() { break; }
            missing.retain(|i| !ready.contains(i));
        }
        if !missing.is_empty() {
            let first = &kept[missing[0]];
            let names: Vec<_> = missing.iter().map(|i| format!("{} {}", kept[*i].0, kept[*i].2)).collect();
            let why = if missing.len() == group.len() { "none ever gets a first value" } else { "they cannot get a first value" };
            out.push(Refusal { block: Some(first.0.clone()), pointer: format!("{}/keep/{}", first.1, first.2), reason: format!("{} need values that are still missing, so {why}", names.join(", ")) });
        }
    }
    out
}
