//! The checks at save that keep a strategy from a dead end, and its own limits (runtime rule 15; composer
//! rules 7, 12, 16, 17; blocks rules 6, 12, 17; decision 43). Each refusal names the block and the reason.
//!
//!   - every entry (a buy) has a stop for each coin it trades: its `stop_loss`, which covers them all, or else a `stop_loss`
//!     order after it that covers the coin, on the same trade and mode, in the same branch as the entry of every `if` or `all`
//!     they share, and in no `if` the entry isn't in, with a
//!     `trigger_price` (overview rule 12; a sell after it isn't enough). A refusal names the test that failed: `no stop`,
//!     `stop on another coin (<coin>)`, or `stop in another branch`;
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
use crate::file::{ProtectionSummary, Refusal, Warning};
use crate::modes::{self, ModeSpec};
use crate::tree::{in_order, Node};
use ego_tree::{NodeId, NodeRef, Tree};
use serde_json::Value;

pub const MAX_NODES: usize = 500;
pub const MAX_DEPTH: usize = 16;

/// The coins a block trades (overview rule 12), as the file spells them: under a group with `each`, each item of that group's
/// connection's lists, one per copy; otherwise its trade connection's own pair. Empty when the file names none.
pub fn coins(doc: &Value, node: NodeRef<'_, Node>) -> Vec<Value> {
    match node.ancestors().find_map(|a| a.value().each.clone()) {
        Some(each) => doc.get("connections").and_then(|c| c.get(&each)).and_then(|c| c.get("assets")).and_then(Value::as_array).cloned().unwrap_or_default(),
        None => connection(doc, node.value()).get("assets").cloned().into_iter().collect(),
    }
}

/// The coin a block trades outside every copy, as one canonical word (`connection::word_of` of its trade connection's pair, the
/// same word a copy's coin has): empty when its connection names no pair.
pub fn pair_word(doc: &Value, node: &Node) -> String {
    connection(doc, node).get("assets").map(crate::connection::word_of).unwrap_or_default()
}

/// A coin as a message names it: its pair, as the file writes it, joined by `/`.
pub fn label(coin: &Value) -> String {
    coin.as_array().map(|pair| pair.iter().filter_map(Value::as_str).collect::<Vec<_>>().join("/")).unwrap_or_else(|| coin.to_string())
}

/// The trade connection a block names, as the file has it: `Null` for a block that names none.
fn connection(doc: &Value, node: &Node) -> Value {
    node.via.as_ref().and_then(|name| doc.get("connections")?.get(name)).cloned().unwrap_or(Value::Null)
}

/// Whether `stop` is on the same trade and mode as `entry`: a stop on another trade or mode isn't a stop of this entry.
fn same_trade(doc: &Value, entry: NodeRef<'_, Node>, stop: NodeRef<'_, Node>) -> bool {
    let (mine, theirs) = (connection(doc, entry.value()), connection(doc, stop.value()));
    ["trade", "mode"].iter().all(|key| mine.get(key) == theirs.get(key))
}

/// The child of `group` that holds `node`, or is `node`: `None` when `node` is not under `group`.
fn branch_of(group: NodeRef<'_, Node>, node: NodeRef<'_, Node>) -> Option<NodeId> {
    group.children().find(|child| child.id() == node.id() || node.ancestors().any(|a| a.id() == child.id())).map(|child| child.id())
}

/// Whether `stop` runs with `entry` (overview rule 12): where an `if` or an `all` holds both, they are in the same branch of it, and
/// the stop is in no `if` the entry isn't in. An `if` runs one of its branches; an `all` is kept apart the same way. A stop after
/// an `all` the entry isn't in is fine: the `all` runs all its children.
fn in_same_branch(entry: NodeRef<'_, Node>, stop: NodeRef<'_, Node>) -> bool {
    for group in entry.ancestors().filter(|g| matches!(g.value().kind.as_deref(), Some("if" | "all" | "race"))) {
        if let (Some(a), Some(b)) = (branch_of(group, entry), branch_of(group, stop)) {
            if a != b {
                return false;
            }
        }
    }
    stop.ancestors().filter(|g| g.value().kind.as_deref() == Some("if")).all(|g| branch_of(g, entry).is_some())
}

/// Whether `stop` covers `coin` (overview rule 12): it trades that coin, or names none. With no coin (the entry names none), any
/// stop covers it.
fn covers(doc: &Value, stop: NodeRef<'_, Node>, coin: Option<&Value>) -> bool {
    let theirs = coins(doc, stop);
    match coin {
        None => true,
        Some(coin) => theirs.is_empty() || theirs.contains(coin),
    }
}

/// Whether `stop` can protect `entry` on some coin: the same trade and mode, and in its branch. `cycle.rs` reads the price of
/// every such stop, so a wake never misses the one a run picks.
pub fn may_protect(doc: &Value, entry: NodeRef<'_, Node>, stop: NodeRef<'_, Node>) -> bool {
    same_trade(doc, entry, stop) && in_same_branch(entry, stop)
}

/// The stop of an entry for one of its coins, or the test that leaves it none (overview rule 12).
pub enum Found<'t> {
    /// The first `stop_loss` after the entry in tree order that covers the coin, on its trade and mode, in its branch.
    Stop(NodeRef<'t, Node>),
    /// No `stop_loss` after the entry on its own trade and mode.
    NoStop,
    /// The stops after it on its trade and mode cover other coins, and none covers this one.
    OtherCoin,
    /// A stop that covers this coin sits in another branch of an `if` or an `all` the entry isn't in the same branch of.
    OtherBranch(NodeRef<'t, Node>),
}

/// Whether an order's fields qualify as an entry's venue-resting stop, delegated to `modes::spot`
/// when called without a connection context.
pub fn is_qualifying_stop_fields(fields: &Value) -> bool {
    modes::spot::SPOT.is_venue_stop(fields)
}

/// The trigger_price field of a qualifying stop order, delegated to `modes::spot`.
pub fn stop_trigger_field(fields: &Value) -> Option<&Value> {
    modes::spot::SPOT.stop_trigger_field(fields)
}

/// Find the first downstream close order (`type: "close"` or mode-specific closing order) covering `coin`
/// in the same trade, mode, and branch as `entry`.
pub fn find_close<'t>(doc: &Value, tree: &'t Tree<Node>, entry: NodeId, coin: Option<&Value>) -> Option<NodeRef<'t, Node>> {
    let entry_node = tree.get(entry)?;
    let entry_conn = connection(doc, entry_node.value());
    let mode = modes::for_connection(&entry_conn)?;
    for cand in in_order(tree).skip_while(|n| n.id() != entry_node.id()).skip(1) {
        if cand.value().kind.as_deref() != Some("order") {
            continue;
        }
        let Some(fields) = doc.pointer(&format!("{}/fields", cand.value().pointer)) else {
            continue;
        };
        if !mode.is_close(fields) || !same_trade(doc, entry_node, cand) {
            continue;
        }
        if covers(doc, cand, coin) && in_same_branch(entry_node, cand) {
            return Some(cand);
        }
    }
    None
}

/// The stop of `entry` for `coin` (`None`: any coin), or why there is none. The first qualifying stop
/// (`stop_loss` or qualifying `oco`) after the entry, in tree order, that covers the coin and is in its
/// branch is the stop. Otherwise the failure, ranked: a stop that covers the coin in another branch,
/// then a stop on another coin, then none.
pub fn find_stop<'t>(doc: &Value, tree: &'t Tree<Node>, entry: NodeId, coin: Option<&Value>) -> Found<'t> {
    let Some(entry) = tree.get(entry) else { return Found::NoStop };
    let mut other_coin = false;
    let mut other_branch = None;
    for stop in in_order(tree).skip_while(|n| n.id() != entry.id()).skip(1) {
        let fields = doc.pointer(&format!("{}/fields", stop.value().pointer));
        let is_stop = stop.value().kind.as_deref() == Some("order") && fields.is_some_and(is_qualifying_stop_fields);
        // An entry's stop closes it, so it is on the other side: a sell stop under a buy. A buy stop_loss after a buy is no stop.
        let side = |n: NodeRef<'_, Node>| doc.pointer(&format!("{}/fields/side", n.value().pointer)).and_then(Value::as_str).map(str::to_string);
        if !is_stop || !same_trade(doc, entry, stop) || side(stop) == side(entry) {
            continue;
        }
        match (covers(doc, stop, coin), in_same_branch(entry, stop)) {
            (true, true) => return Found::Stop(stop),
            (true, false) => {
                other_branch.get_or_insert(stop);
            }
            (false, _) => other_coin = true,
        }
    }
    match other_branch {
        Some(stop) => Found::OtherBranch(stop),
        None if other_coin => Found::OtherCoin,
        None => Found::NoStop,
    }
}

/// Why a stop is missing for `coin`, in the words the save check and the run both use, naming the test that failed (overview rule
/// 12). `None` when the stop is found.
pub fn gap(found: &Found<'_>, coin: Option<&Value>) -> Option<String> {
    let named = coin.map(label);
    Some(match found {
        Found::Stop(_) => return None,
        Found::NoStop => match &named {
            Some(coin) => format!("no stop for {coin}: it needs a stop_loss attached, or a stop_loss order after it on its own trade and mode, on a path that always runs with it"),
            None => "no stop: it needs a stop_loss attached, or a stop_loss order after it on its own trade and mode, on a path that always runs with it".to_string(),
        },
        Found::OtherCoin => format!("stop on another coin ({}): no stop after it covers that coin", named.unwrap_or_default()),
        Found::OtherBranch(stop) => format!(
            "stop in another branch for {}: the stop_loss at {} covers it, but sits in a branch of an if or all the entry isn't in the same branch of",
            named.unwrap_or_default(),
            stop.value().number
        ),
    })
}

/// Find all downstream non-stop close orders (`type: "close"` or mode-closing `market` order)
/// covering `coin` in the same trade, mode, and branch as `entry`.
pub fn find_all_harness_exits(doc: &Value, tree: &Tree<Node>, entry: NodeId, coin: Option<&Value>) -> Vec<String> {
    let Some(entry_node) = tree.get(entry) else { return vec![] };
    let entry_conn = connection(doc, entry_node.value());
    let Some(mode) = modes::for_connection(&entry_conn) else { return vec![] };
    let mut out = vec![];
    for cand in in_order(tree).skip_while(|n| n.id() != entry_node.id()).skip(1) {
        if cand.value().kind.as_deref() != Some("order") {
            continue;
        }
        let Some(fields) = doc.pointer(&format!("{}/fields", cand.value().pointer)) else {
            continue;
        };
        if !mode.is_close(fields) || mode.is_venue_stop(fields) || !same_trade(doc, entry_node, cand) {
            continue;
        }
        if covers(doc, cand, coin) && in_same_branch(entry_node, cand) {
            out.push(cand.value().number.clone());
        }
    }
    out
}

pub fn check(doc: &Value, tree: &Tree<Node>) -> Vec<Refusal> {
    check_with_warnings(doc, tree, &Value::Null).0
}

pub fn check_with_warnings(doc: &Value, tree: &Tree<Node>, surface: &Value) -> (Vec<Refusal>, Vec<Warning>, Vec<ProtectionSummary>) {
    let mut out = vec![];
    let mut warnings = vec![];
    let mut protection = vec![];
    let field = |n: &Node, k: &str| doc.pointer(&format!("{}/{k}", n.pointer)).cloned();
    let refuse = |n: &Node, at: &str, code: &str, reason: String| Refusal { block: Some(n.number.clone()), pointer: if at.is_empty() { n.pointer.clone() } else { format!("{}/{at}", n.pointer) }, code: code.into(), reason };
    let warn = |n: &Node, at: &str, code: &str, severity: &str, reason: String| Warning { block: Some(n.number.clone()), pointer: if at.is_empty() { n.pointer.clone() } else { format!("{}/{at}", n.pointer) }, code: code.into(), severity: severity.into(), reason };

    // Validate scoped `let` maps at strategy root and on every group.
    check_let_map(doc, None, "/let", doc.get("let"), &mut out);
    for n in in_order(tree) {
        if let Some(let_map) = doc.pointer(&format!("{}/let", n.value().pointer)) {
            check_let_map(doc, Some(n.value().number.clone()), &format!("{}/let", n.value().pointer), Some(let_map), &mut out);
        }
    }

    // The strategy's own limits (blocks rule 12; decision 43).
    let count = in_order(tree).count();
    if count > MAX_NODES {
        out.push(Refusal { block: None, pointer: "/tree".into(), code: "tree.too_many_nodes".into(), reason: format!("the tree has {count} blocks and groups, over {MAX_NODES}") });
    }
    if let Some(deep) = in_order(tree).find(|n| n.ancestors().count() + 1 > MAX_DEPTH) {
        out.push(refuse(deep.value(), "", "tree.too_deep", format!("{} is {} deep, over {MAX_DEPTH}", deep.value().number, deep.ancestors().count() + 1)));
    }
    // 1,000 lists on one connection and 64 values in a store are the file's schema's (strategy.schema.json).

    out.extend(no_first_value(doc, tree));
    for n in in_order(tree) {
        let node = n.value();
        let kind = node.kind.as_deref();
        // Expectations rule 9: every normal range must fit within its limit, and the measure
        // must apply to the block's order type (blocks/order.12). bar_late is never an order's;
        // stop_resting only to stop kinds; the market-order measures only to non-resting kinds.
        if let Some(expectations) = field(node, "expect").and_then(|v| v.as_object().cloned()) {
            let order_type = field(node, "fields/type")
                .and_then(|v| v.as_str().map(String::from))
                .unwrap_or_default();
            let resting = ["stop_loss", "stop", "stop_loss_limit", "limit", "take_profit", "take_profit_limit", "oco"].contains(&order_type.as_str());
            let stop = ["stop_loss", "stop", "stop_loss_limit"].contains(&order_type.as_str())
                || field(node, "fields/stop_loss").is_some(); // an entry with an attached stop also stops.
            for (measure, range) in expectations {
                if !["slippage_bps", "fill_seconds", "unfilled_pct", "stop_resting_seconds", "bar_late_seconds"].contains(&measure.as_str()) {
                    out.push(refuse(node, &format!("expect/{measure}"), "expect.unknown_measure", format!("expectation names no measure {measure}")));
                } else {
                    let applies = match measure.as_str() {
                        "stop_resting_seconds" => stop,
                        "bar_late_seconds" => false,
                        _ => !resting,
                    };
                    if !applies {
                        out.push(refuse(node, &format!("expect/{measure}"), "expect.inapplicable_measure", format!("expectation {measure} does not apply to this order")));
                    }
                }
                if let (Some(normal), Some(limit)) = (range.get("normal"), range.get("limit")) {
                    // Compare integer limits exactly; converting two large integers to f64 can collapse their difference.
                    let exceeds = match (normal.as_u64(), limit.as_u64()) {
                        (Some(a), Some(b)) => a > b,
                        _ => matches!((normal.as_f64(), limit.as_f64()), (Some(a), Some(b)) if a > b),
                    };
                    if exceeds {
                        out.push(refuse(node, &format!("expect/{measure}/normal"), "expect.normal_over_limit", format!("{measure}: normal {normal} exceeds limit {limit}")));
                    }
                }
            }
        }
        // `on_pass` sets only `active`, to true or false (set "Fields"; blocks rule 6).
        for (j, set) in field(node, "on_pass").and_then(|v| v.as_array().cloned()).unwrap_or_default().iter().enumerate() {
            let property = set.get(1).and_then(Value::as_str).unwrap_or("");
            if property != "active" {
                out.push(refuse(node, &format!("on_pass/{j}/1"), "on_pass.unknown_property", format!("on_pass sets {property}, and only active may be set: every other property belongs to the tree, the strategy or the runtime")));
            } else if !set.get(2).is_some_and(Value::is_boolean) {
                out.push(refuse(node, &format!("on_pass/{j}/2"), "on_pass.bad_value", "on_pass sets active to true or false".into()));
            }
        }
        // Every block that asks has an ask, and only one that asks carries one (composer rule 17; blocks rule 17).
        let asks = kind == Some("order") || (kind == Some("logic") && (field(node, "asks_scout").is_some() || field(node, "asks_user").is_some()));
        let ask = field(node, "ask");
        if crate::block::is_block(node) {
            match (asks, &ask) {
                (true, None) => out.push(refuse(node, "", "ask.missing", format!("{} asks the {}, and gives no ask: a deadline and a catch, so it is never stuck waiting", node.number, if kind == Some("order") { "door" } else { "scout" }))),
                (false, Some(_)) => out.push(refuse(node, "ask", "ask.unexpected", format!("{} carries an ask, and asks neither the door nor the scout", node.number))),
                _ => {}
            }
        }
        // A `back` catch names a block earlier in the same line.
        if let Some(title) = ask.as_ref().and_then(|a| a.pointer("/catch/back")).and_then(Value::as_str) {
            let earlier = n.prev_siblings().any(|s| crate::block::is_block(s.value()) && s.value().title.as_deref().map(crate::tree::id_of) == Some(crate::tree::id_of(title)));
            let in_line = n.parent().is_some_and(|p| !matches!(p.value().kind.as_deref(), Some("all") | Some("if")));
            if !earlier || !in_line {
                out.push(refuse(node, "ask/catch/back", "ask.bad_back_catch", format!("its catch goes back to \"{title}\", which isn't a block earlier in its line")));
            }
        }
        // A resting order directly inside a `race` group passes on placement and would immediately kill sibling lanes.
        if kind == Some("order") && n.parent().is_some_and(|p| p.value().kind.as_deref() == Some("race")) {
            let conn = connection(doc, node);
            let order_type = field(node, "fields/type").and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
            if let Some(mode) = modes::for_connection(&conn) {
                if mode.rests(&order_type) {
                    out.push(refuse(node, "", "race.resting_order", format!("{} is a resting {} order directly inside a race group: it passes on placement and would disarm its siblings; place it before the race or in a sibling all branch", node.number, order_type)));
                }
            }
        }
        // Declarative `update: { on, when, fields }` on resting orders.
        if kind == Some("order") {
            if let Some(upd) = field(node, "update").and_then(|v| v.as_object().cloned()) {
                let conn = connection(doc, node);
                let order_type = field(node, "fields/type").and_then(|v| v.as_str().map(str::to_string)).unwrap_or_default();
                if let Some(mode) = modes::for_connection(&conn) {
                    if !mode.rests(&order_type) {
                        out.push(refuse(node, "update", "order.update_non_resting", format!("{} has update on non-resting order type {}", node.number, order_type)));
                    }
                    if let Some(on_name) = upd.get("on").and_then(Value::as_str) {
                        if doc.get("connections").and_then(|c| c.get(on_name)).is_none() {
                            out.push(refuse(node, "update/on", "order.update_bad_on", format!("update.on names \"{on_name}\", which is not a declared connection")));
                        }
                    }
                    if let Some(upd_fields) = upd.get("fields").and_then(Value::as_object) {
                        for k in upd_fields.keys() {
                            if !mode.allows_update_field(&order_type, k) {
                                out.push(refuse(node, &format!("update/fields/{k}"), "order.update_bad_field", format!("update.fields.{k} is not a valid updatable field for {} {} orders", mode.id(), order_type)));
                            }
                        }
                    }
                }
            }
        }
        // Capability-aware exit check (mode-dispatched): every entry must have either a venue-resting stop
        // or a downstream close order (`type: "close"` or mode-closing side). App-side-only protection
        // passes with a warning (`info` on swap-only venues, `warning` on venues that declare stops/brackets).
        if kind == Some("order") {
            let conn = connection(doc, node);
            let fields_val = field(node, "fields").unwrap_or(Value::Null);
            if let Some(mode) = modes::for_connection(&conn) {
                if mode.is_entry(&fields_val) {
                    let via_name = node.via.clone().unwrap_or_default();
                    let trade_name = conn.get("trade").and_then(Value::as_str).unwrap_or("");
                    let mode_name = conn.get("mode").and_then(Value::as_str).unwrap_or(mode.id());
                    let venue_cap = surface.pointer(&format!("/trading/{trade_name}/{mode_name}"));
                    let swap_only = venue_cap.is_some_and(|cap| !mode.supports_venue_stop(cap));
                    let harness_exits = find_all_harness_exits(doc, tree, n.id(), coins(doc, n).first());
                    if field(node, "fields/stop_loss").is_some() {
                        if field(node, "fields/stop_loss/trigger_price").is_none() {
                            out.push(refuse(node, "", "stop.no_trigger_price", format!("the stop of {} has no trigger_price, so its price can't be worked out", node.number)));
                        }
                        let posture = if harness_exits.is_empty() { "venue" } else { "venue_and_harness" };
                        protection.push(ProtectionSummary {
                            entry_block: node.number.clone(),
                            via: via_name,
                            posture: posture.into(),
                            reason: None,
                            venue_stop_block: Some(node.number.clone()),
                            venue_stop_updates_on: None,
                            harness_exit_blocks: harness_exits,
                            survives_offline: true,
                        });
                    } else {
                        let held = coins(doc, n);
                        let per_coin: Vec<Option<&Value>> = if held.is_empty() { vec![None] } else { held.iter().map(Some).collect() };
                        let mut priceless = false;
                        let mut switched_off = false;
                        let mut warned_app_only = false;
                        let mut found_venue_stop: Option<(String, Option<String>)> = None;
                        let mut any_missing = false;
                        for coin in per_coin {
                            match find_stop(doc, tree, n.id(), coin) {
                                Found::Stop(stop) => {
                                    if found_venue_stop.is_none() {
                                        let upd_on = doc.pointer(&format!("{}/update/on", stop.value().pointer)).and_then(Value::as_str).map(str::to_string);
                                        found_venue_stop = Some((stop.value().number.clone(), upd_on));
                                    }
                                    for (j, set) in field(node, "on_pass").and_then(|v| v.as_array().cloned()).unwrap_or_default().iter().enumerate() {
                                        let (selector, off) = (set.get(0).and_then(Value::as_str).unwrap_or(""), set.get(2) == Some(&Value::Bool(false)));
                                        let finds = crate::select::parse(selector).map(|p| crate::select::find(tree, &p, &Default::default())).unwrap_or_default();
                                        if off && finds.contains(&stop.value().number) && !std::mem::replace(&mut switched_off, true) {
                                            out.push(refuse(node, &format!("on_pass/{j}"), "stop.switched_off_by_entry", format!("{} switches off its own stop {} when it passes, so the trade it opens has no stop", node.number, stop.value().number)));
                                        }
                                    }
                                    let stop_fields = field(stop.value(), "fields");
                                    if stop_fields.as_ref().and_then(|f| mode.stop_trigger_field(f)).is_none() && !std::mem::replace(&mut priceless, true) {
                                        out.push(refuse(node, "", "stop.no_trigger_price", format!("the stop of {} has no trigger_price, so its price can't be worked out", node.number)));
                                    }
                                }
                                found => {
                                    if let Some(close_node) = find_close(doc, tree, n.id(), coin) {
                                        if !std::mem::replace(&mut warned_app_only, true) {
                                            let severity = if swap_only { "info" } else { "warning" };
                                            let reason = if swap_only {
                                                format!("{} relies on app-side close {} (venue {} has no native stop orders; protection runs only while Agentix is online)", node.number, close_node.value().number, trade_name)
                                            } else {
                                                format!("{} has no venue-resting stop and relies on app-side close {} (only runs while Agentix is online)", node.number, close_node.value().number)
                                            };
                                            warnings.push(warn(node, "", "entry.app_side_exit_only", severity, reason));
                                        }
                                    } else {
                                        any_missing = true;
                                        out.push(refuse(node, "", "entry.no_exit", format!("{} opens a trade, and {} (add a venue stop or a downstream close order)", node.number, gap(&found, coin).unwrap_or_default())));
                                    }
                                }
                            }
                        }
                        let (posture, reason, venue_stop_block, venue_stop_updates_on, survives_offline) = if let Some((sb, upd)) = found_venue_stop {
                            let p = if harness_exits.is_empty() { "venue" } else { "venue_and_harness" };
                            (p, None, Some(sb), upd, true)
                        } else if !any_missing && !harness_exits.is_empty() {
                            let r = if swap_only { "venue_unsupported" } else { "strategy_choice" };
                            ("harness_only", Some(r.to_string()), None, None, false)
                        } else {
                            ("none", None, None, None, false)
                        };
                        protection.push(ProtectionSummary {
                            entry_block: node.number.clone(),
                            via: via_name,
                            posture: posture.into(),
                            reason,
                            venue_stop_block,
                            venue_stop_updates_on,
                            harness_exit_blocks: harness_exits,
                            survives_offline,
                        });
                    }
                }
            }
        }
    }
    (out, warnings, protection)
}

/// Validate a scoped `let` expression map for shadowed connection names and dependency cycles.
fn check_let_map(doc: &Value, block: Option<String>, base_pointer: &str, map: Option<&Value>, out: &mut Vec<Refusal>) {
    let Some(obj) = map.and_then(Value::as_object) else { return };
    let conns = doc.get("connections").and_then(Value::as_object);
    let mut keys: Vec<String> = obj.keys().cloned().collect();
    keys.sort();
    for k in &keys {
        if matches!(k.as_str(), "self" | "event") || conns.is_some_and(|c| c.contains_key(k)) {
            out.push(Refusal {
                block: block.clone(),
                pointer: format!("{base_pointer}/{k}"),
                code: "let.shadow".into(),
                reason: format!("let binding \"{k}\" shadows a declared connection or reserved name"),
            });
        }
    }
    let idx: std::collections::HashMap<&str, usize> = keys.iter().enumerate().map(|(i, k)| (k.as_str(), i)).collect();
    let edges: Vec<Vec<usize>> = keys
        .iter()
        .map(|k| {
            let expr = obj.get(k).and_then(Value::as_str).unwrap_or("");
            let Ok(compiled) = crate::formula::compile(expr) else { return vec![] };
            let mut deps: Vec<usize> = compiled.reads.iter().filter_map(|r| idx.get(r.as_str()).copied()).collect();
            deps.sort();
            deps.dedup();
            deps
        })
        .collect();
    for group in crate::connection::strongly_connected(&edges) {
        if group.len() == 1 && !edges[group[0]].contains(&group[0]) {
            continue;
        }
        let first = &keys[group[0]];
        let names: Vec<&str> = group.iter().map(|i| keys[*i].as_str()).collect();
        out.push(Refusal {
            block: block.clone(),
            pointer: format!("{base_pointer}/{first}"),
            code: "let.cycle".into(),
            reason: format!("let bindings form a dependency cycle: {}", names.join(", ")),
        });
    }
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
            out.push(Refusal { block: Some(first.0.clone()), pointer: format!("{}/keep/{}", first.1, first.2), code: "store.no_first_value".into(), reason: format!("{} need values that are still missing, so {why}", names.join(", ")) });
        }
    }
    out
}
