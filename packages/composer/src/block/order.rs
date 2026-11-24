//! `order`: asks the door for the mode's order, and never acts itself (order rule 7). Its fields are a value
//! or `{ cel }`, each formula run when it asks and the values checked then (order rule 2; spot rule 9). A
//! quantity or a price is passed as the number its formula gives, for the host to put on the lot step and
//! the tick (order rules 9 and 11, build plan 6.8a). It passes on the door's first answer that the order
//! stands (order rule 10).
//!
//! A sell's `qty` may be `"held"`, everything the trade holds, passed to the door as written: the door works it out
//! at placing time and puts it on the lot step (spot rule 8). It is never a number here, so it is refused on a buy.
//!
//! At save: only the order types its thread declares (order rule 1), an attachment only with `brackets`
//! (order rule 6; spot rule 7), and `"held"` only on a sell. That `via` names a trade connection is connections rule 14's check.
//!
//! Spec: docs/reference/composer/blocks/order.mdx; docs/reference/modes/spot/overview.mdx rules 3, 7, 8, 9.
use super::{Act, Deployment, Reply, Run};
use crate::connection::{self, Kind};
use crate::file::Refusal;
use crate::formula::{self, Wants};
use crate::shapes::DoorStatus;
use crate::shell::{BlockShell, CheckCtx, KeepFormula, Settle, SettleInput, ShellHeader, ShellView, StopGap, Turned};
use crate::tree::Node;
use crate::types::Types;
use ego_tree::{NodeId, Tree};
use serde_json::{json, Map, Value};
use std::collections::BTreeMap;
use std::sync::{Arc, OnceLock};

/// The fields whose formulas give a number: a quantity or a price.
const NUMBERS: [&str; 4] = ["qty", "quote_qty", "price", "trigger_price"];
const ATTACHMENTS: [&str; 2] = ["stop_loss", "take_profit"];

/// Whether an order of this type rests at the venue: every type but `market`.
pub fn rests(order_type: &str) -> bool {
    order_type != "market"
}

pub struct OrderShell {
    pub header: ShellHeader,
    pub keep: Vec<KeepFormula>,
}

impl BlockShell for OrderShell {
    fn header(&self) -> &ShellHeader {
        &self.header
    }

    fn turn(&self, view: &ShellView<'_>) -> Turned {
        let block = view.block_json();
        let fields = block.get("fields").cloned().unwrap_or(json!({}));
        let order = match resolve_view(view, &fields, "") {
            Ok(v) => v,
            Err(Problem::CantSay(formula, why)) => return Turned { act: Act::CantSay { formula, why }, notes: vec![] },
            Err(Problem::Bad(why)) => return Turned { act: Act::Fail(why), notes: vec![] },
        };
        if order.get("side").and_then(Value::as_str) == Some("buy") {
            if view.deployment() != Deployment::Deployed {
                return Turned { act: Act::Hold(format!("the deployment is {}: only exits run", view.deployment().word())), notes: vec![] };
            }
            if let Some(why) = view.holds_error() {
                return Turned { act: Act::Hold(format!("can't say: {why}")), notes: vec![] };
            }
            let coin = view.coin_word();
            if view.is_unknown_open(&coin) {
                return Turned { act: Act::Hold(format!("an open on {} is unknown", crate::connection::label_of_word(&coin))), notes: vec![] };
            }
            let entry_id = if self.header.id.is_empty() { view.block_key() } else { self.header.id.as_str() };
            match view.stop_price(entry_id) {
                Ok(_) => {}
                Err(StopGap::Hold(why)) => return Turned { act: Act::Hold(why), notes: vec![] },
                Err(StopGap::CantSay { formula, why }) => return Turned { act: Act::CantSay { formula, why }, notes: vec![] },
                Err(StopGap::Fail(why)) => return Turned { act: Act::Fail(why), notes: vec![] },
            }
        }
        // Expectation ranges survive the strict spot-venue schema by riding OUTSIDE the validated
        // `order` shape (blocks/order.12: an expectation never refuses an order). Rule 9 checks
        // already ran at save; at order time the door never refuses on them.
        if let Err(why) = validate_resolved(&order) {
            return Turned { act: Act::Fail(why), notes: vec![] };
        }
        let via_name = block.get("via").and_then(Value::as_str).unwrap_or("door").to_string();
        let mut body = json!({ "via": block.get("via").cloned().unwrap_or(Value::Null), "order": order });
        // Build plan 8.2a (composer/expectations, blocks/order.12): the block's own expectations
        // ride with the ask so the door can measure this order against them.
        if let Some(expect) = block.get("expect") {
            body["expect"] = expect.clone();
        }
        if let Some(coin) = view.coin_assets() {
            body["coin"] = coin.clone();
        }
        Turned { act: Act::Ask(via_name, body), notes: vec![] }
    }

    fn settle(&self, view: &ShellView<'_>, input: SettleInput) -> Settle {
        match input {
            SettleInput::Reply(Reply::Door { status, filled, reason, .. }) => {
                match stands(view.block_json(), status, filled.as_deref()) {
                    Some(true) => Settle::Act(Act::Pass),
                    Some(false) => Settle::Act(Act::Fail(format!(
                        "the door: {}",
                        reason.unwrap_or_else(|| format!("{status:?}").to_lowercase())
                    ))),
                    None => Settle::StayWaiting {
                        note: format!(
                            "{} waits: the door says {}",
                            view.run_block_key(view.block_number()),
                            format!("{status:?}").to_lowercase()
                        ),
                    },
                }
            }
            SettleInput::Reply(Reply::Scout { .. }) => Settle::StayWaiting {
                note: format!("{} waits: unexpected scout reply", view.run_block_key(view.block_number())),
            },
            SettleInput::Gone(gone) => {
                let label = view.run_block_key(view.block_number());
                let order_type = view.block_json().pointer("/fields/type").and_then(Value::as_str);
                if !matches!(order_type, Some("stop_loss" | "oco")) {
                    return Settle::Gone {
                        replaced: None,
                        turned: None,
                        note: Some(format!("{label}: the venue says its order is gone, but it isn't a stop: nothing is placed again")),
                    };
                }
                if gone.by_us {
                    return Settle::Gone {
                        replaced: None,
                        turned: None,
                        note: Some(format!("{label}: its stop is gone, and Agentix cancelled it: not placed again")),
                    };
                }
                let coin = view.coin_word();
                if !view.holds_coin(&coin) || view.holds_error().is_some() {
                    return Settle::Gone {
                        replaced: None,
                        turned: None,
                        note: Some(format!("{label}: its stop is gone, but the trade doesn't hold: not placed again")),
                    };
                }
                if !view.block_active() {
                    return Settle::Gone {
                        replaced: None,
                        turned: None,
                        note: Some(format!("{label}: its stop is gone, but it is switched off: not placed again")),
                    };
                }
                let mut turned = self.turn(view);
                // Overview rule 13 (9.4f): a lost oco is always re-placed sized "held" so any partial fill is covered.
                if order_type == Some("oco") {
                    if let Act::Ask(_, ref mut body) = turned.act {
                        if let Some(order) = body.get_mut("order").and_then(Value::as_object_mut) {
                            order.insert("qty".into(), json!("held"));
                        }
                    }
                }
                Settle::Gone {
                    replaced: Some(gone.ask),
                    turned: Some(turned),
                    note: None,
                }
            }
        }
    }

    fn check(&self, ctx: &CheckCtx<'_>) -> Vec<Refusal> {
        let Some(n) = crate::tree::by_key(ctx.tree, &self.header.id) else {
            return vec![];
        };
        check_one(ctx.file, ctx.tree, ctx.surface, n.id())
    }

    fn keep(&self) -> &[KeepFormula] {
        &self.keep
    }
}

pub fn turn(run: &mut Run, id: NodeId) -> Act {
    let connections = BTreeMap::new();
    let view = ShellView::for_block(run, id, &connections);
    let shell = OrderShell { header: ShellHeader::default(), keep: vec![] };
    shell.turn(&view).act
}

/// Validate a temporary door-shaped copy against the canonical spot order schema. Numeric quantities and
/// prices are already checked positive by `resolve`; the host converts them to Amounts and tick decimals
/// later, so use shape-only placeholders here and never send those placeholders to the door.
pub fn validate_resolved(v: &Value) -> Result<(), String> {
    use std::sync::OnceLock;
    static VALIDATOR: OnceLock<(boon::Schemas, boon::SchemaIndex)> = OnceLock::new();
    let (schemas, index) = VALIDATOR.get_or_init(|| {
        let schema: Value = serde_json::from_str(include_str!("../../../spec/schemas/spot.order.schema.json"))
            .expect("spot order schema is JSON");
        let (mut schemas, mut compiler) = (boon::Schemas::new(), boon::Compiler::new());
        let url = "https://agentix.invalid/schemas/spot.order.schema.json";
        compiler.add_resource(url, schema).expect("one spot schema");
        let index = compiler.compile(url, &mut schemas).expect("spot schema compiles");
        (schemas, index)
    });
    fn normalized(v: &mut Value) -> Result<(), String> {
        if let Some(o) = v.as_object_mut() {
            for (key, value) in o.iter_mut() {
                if value.is_number() && matches!(key.as_str(), "qty" | "quote_qty" | "price" | "trigger_price") && !value.as_f64().is_some_and(|n| n.is_finite() && n > 0.0) {
                    return Err(format!("{key} must be above 0, got {value}"));
                }
                if (value.is_number() && matches!(key.as_str(), "qty" | "quote_qty")) || (key == "qty" && value == "held") {
                    *value = json!({"amount": "1", "asset": "validation", "decimals": 0});
                } else if value.is_number() && matches!(key.as_str(), "price" | "trigger_price") {
                    *value = json!("1");
                } else {
                    normalized(value)?;
                }
            }
        }
        Ok(())
    }
    if v.get("qty") == Some(&json!("held")) && v.get("side") == Some(&json!("buy")) {
        return Err("a buy can't be sized \"held\": it sells what is held, and a buy holds nothing yet".into());
    }
    let mut order = v.clone();
    normalized(&mut order)?;
    if let Some(o) = order.as_object_mut() {
        // Assets come from `via` and are not part of the block's fields.
        o.insert("assets".into(), json!(["validation:base", "validation:quote"]));
    }
    schemas.validate(&json!({"spot": order}), *index)
        .map_err(|e| format!("resolved order {v} does not match the spot schema: {e}"))
}

enum Problem {
    /// A formula that can't give an answer: its text, and why.
    CantSay(String, String),
    Bad(String),
}

pub(crate) fn resolve_value(run: &Run, id: NodeId, v: &Value, key: &str) -> Result<Value, (bool, String, String)> {
    resolve(run, id, v, key).map_err(|e| match e {
        Problem::CantSay(formula, why) => (true, formula, why),
        Problem::Bad(why) => (false, String::new(), why),
    })
}

fn resolve_view(view: &ShellView<'_>, v: &Value, key: &str) -> Result<Value, Problem> {
    match v {
        Value::Object(o) if o.len() == 1 && o.get("cel").is_some_and(Value::is_string) => {
            let text = o["cel"].as_str().unwrap();
            let wants = if NUMBERS.contains(&key) { Wants::Number } else { Wants::Any };
            let got = view.formula(text, wants).map_err(|why| Problem::CantSay(text.to_string(), why))?;
            if NUMBERS.contains(&key) && !got.as_f64().is_some_and(|n| n.is_finite() && n > 0.0) {
                return Err(Problem::Bad(format!("{key} is {got}: a quantity or a price must be a number above 0")));
            }
            Ok(got)
        }
        Value::Object(o) => {
            let mut out = Map::new();
            for (k, x) in o {
                out.insert(k.clone(), resolve_view(view, x, k)?);
            }
            Ok(Value::Object(out))
        }
        Value::Number(n) if NUMBERS.contains(&key) && n.as_f64().is_none_or(|n| n <= 0.0) => {
            Err(Problem::Bad(format!("{key} is {n}: a quantity must be above 0")))
        }
        other => Ok(other.clone()),
    }
}

/// Each field's value: a formula run, a value as written. A quantity or a price must be a number above 0.
fn resolve(run: &Run, id: NodeId, v: &Value, key: &str) -> Result<Value, Problem> {
    match v {
        Value::Object(o) if o.len() == 1 && o.get("cel").is_some_and(Value::is_string) => {
            let text = o["cel"].as_str().unwrap();
            let wants = if NUMBERS.contains(&key) { Wants::Number } else { Wants::Any };
            let got = run.formula(id, text, wants).map_err(|why| Problem::CantSay(text.to_string(), why))?;
            if NUMBERS.contains(&key) && !got.as_f64().is_some_and(|n| n.is_finite() && n > 0.0) {
                return Err(Problem::Bad(format!("{key} is {got}: a quantity or a price must be a number above 0")));
            }
            Ok(got)
        }
        Value::Object(o) => {
            let mut out = Map::new();
            for (k, x) in o {
                out.insert(k.clone(), resolve(run, id, x, k)?);
            }
            Ok(Value::Object(out))
        }
        Value::Number(n) if NUMBERS.contains(&key) && n.as_f64().is_none_or(|n| n <= 0.0) => Err(Problem::Bad(format!("{key} is {n}: a quantity must be above 0"))),
        other => Ok(other.clone()),
    }
}

/// The door's answer: `Some(true)` the order stands (filled, in whole or in part, for a type that doesn't
/// rest; resting, or filled, for one that does), `Some(false)` it failed, `None` not yet (order rule 10).
pub fn stands(block: &Value, status: DoorStatus, filled: Option<&str>) -> Option<bool> {
    let resting_type = block.get("fields").and_then(|f| f.get("type")).and_then(Value::as_str).is_some_and(rests);
    let some_filled = filled.and_then(|f| f.parse::<f64>().ok()).is_some_and(|f| f > 0.0);
    match status {
        DoorStatus::Done => Some(true),
        DoorStatus::Resting if resting_type || some_filled => Some(true),
        DoorStatus::Sent | DoorStatus::Resting if some_filled => Some(true),
        DoorStatus::Refused | DoorStatus::Failed => Some(false),
        _ => None,
    }
}

/// Validate a resolved order (literals + traced CEL types) against `composer.order.schema.json`.
pub fn validate_composer_order(v: &Value) -> Result<(), String> {
    static VALIDATOR: OnceLock<(boon::Schemas, boon::SchemaIndex)> = OnceLock::new();
    let (schemas, index) = VALIDATOR.get_or_init(|| {
        let schema: Value = serde_json::from_str(include_str!("../../../spec/schemas/composer.order.schema.json"))
            .expect("composer order schema is JSON");
        let (mut schemas, mut compiler) = (boon::Schemas::new(), boon::Compiler::new());
        let url = "https://agentix.invalid/schemas/composer.order.schema.json";
        compiler.add_resource(url, schema).expect("one composer order schema");
        let index = compiler.compile(url, &mut schemas).expect("composer order schema compiles");
        (schemas, index)
    });
    schemas
        .validate(v, *index)
        .map_err(|e| format!("order fields do not match the composer order schema: {e}"))
}

/// Validate a door answer connection value (`{ body, as_of, age }`) against `composer.door-answer.schema.json`.
pub fn validate_door_answer(v: &Value) -> Result<(), String> {
    static VALIDATOR: OnceLock<(boon::Schemas, boon::SchemaIndex)> = OnceLock::new();
    let (schemas, index) = VALIDATOR.get_or_init(|| {
        let schema: Value = serde_json::from_str(include_str!("../../../spec/schemas/composer.door-answer.schema.json"))
            .expect("composer door-answer schema is JSON");
        let (mut schemas, mut compiler) = (boon::Schemas::new(), boon::Compiler::new());
        let url = "https://agentix.invalid/schemas/composer.door-answer.schema.json";
        compiler.add_resource(url, schema).expect("one composer door-answer schema");
        let index = compiler.compile(url, &mut schemas).expect("composer door-answer schema compiles");
        (schemas, index)
    });
    schemas
        .validate(v, *index)
        .map_err(|e| format!("door answer does not match the composer door-answer schema: {e}"))
}

/// A value of a formula's traced type, for the order's schema check at save: each type its own sample, a record with its
/// required fields, a choice its first branch. A type it can't sample is said, never guessed as a number.
fn sample_for_schema(schema: &Value) -> Result<Value, String> {
    if let Some(first) = schema.get("anyOf").or_else(|| schema.get("oneOf")).and_then(Value::as_array).and_then(|b| b.first()) {
        return sample_for_schema(first);
    }
    if let Some(v) = schema.get("const").or_else(|| schema.get("enum").and_then(Value::as_array).and_then(|e| e.first())) {
        return Ok(v.clone());
    }
    let kind = match schema.get("type") {
        Some(Value::Array(kinds)) => kinds.iter().filter_map(Value::as_str).find(|k| *k != "null"),
        Some(Value::String(kind)) => Some(kind.as_str()),
        _ => None,
    };
    Ok(match kind {
        Some("number" | "integer") => json!(1.0),
        Some("boolean") => json!(true),
        Some("string") => json!("x"),
        Some("array") => json!([]),
        Some("object") => {
            let required: Vec<&str> = schema.get("required").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
            let mut out = Map::new();
            for (k, field) in schema.get("properties").and_then(Value::as_object).into_iter().flatten() {
                if required.contains(&k.as_str()) {
                    out.insert(k.clone(), sample_for_schema(field)?);
                }
            }
            Value::Object(out)
        }
        Some("null") => Value::Null,
        _ => return Err(format!("its type {schema} gives no value to check")),
    })
}

/// The order's fields with each formula replaced by a value of its traced type. `Ok(None)` for a formula refused by the
/// formula checks, which refuse it once; `Err` for a type no value can be made of.
fn trace_fields(
    v: &Value,
    key: &str,
    names: &BTreeMap<String, formula::Name>,
    blocks: &dyn Fn(&str) -> (u64, Value),
    types: &Arc<Types>,
) -> Result<Option<Value>, String> {
    match v {
        Value::Object(o) if o.len() == 1 && o.get("cel").is_some_and(Value::is_string) => {
            let text = o["cel"].as_str().unwrap_or_default();
            let wants = if NUMBERS.contains(&key) { Wants::Number } else { Wants::Any };
            let Ok(compiled) = formula::compile(text) else { return Ok(None) };
            let Ok(schema) = compiled.output_schema(names, blocks, wants, types) else { return Ok(None) };
            sample_for_schema(&schema).map(Some).map_err(|why| format!("{key}'s formula \"{text}\": {why}"))
        }
        Value::Object(o) => {
            let mut out = Map::new();
            for (k, x) in o {
                match trace_fields(x, k, names, blocks, types)? {
                    Some(v) => out.insert(k.clone(), v),
                    None => return Ok(None),
                };
            }
            Ok(Some(Value::Object(out)))
        }
        Value::String(s) if NUMBERS.contains(&key) => {
            if let Ok(n) = s.parse::<f64>() {
                if n.is_finite() && n > 0.0 {
                    return Ok(Some(json!(n)));
                }
            }
            Ok(Some(Value::String(s.clone())))
        }
        other => Ok(Some(other.clone())),
    }
}

fn check_one(doc: &Value, tree: &Tree<Node>, surface: &Value, id: NodeId) -> Vec<Refusal> {
    let mut out = vec![];
    let Some(n) = tree.get(id) else { return out };
    let node = n.value();
    if node.kind.as_deref() != Some("order") {
        return out;
    }
    let connections = connection::read(doc);
    let block = doc.pointer(&node.pointer).unwrap_or(&Value::Null);
    let refuse = |field: &str, code: &str, reason: String| Refusal {
        block: Some(node.number.clone()),
        pointer: format!("{}/{field}", node.pointer),
        code: code.into(),
        reason,
    };
    let via = block.get("via").and_then(Value::as_str).unwrap_or("");
    let Some(Kind::Trade { trade, mode, .. }) = connections.get(via).map(|c| &c.kind) else {
        return out;
    };
    if connection::has_surface(surface) {
        let declared = &surface["trading"][trade][mode];
        let order_type = block.pointer("/fields/type").and_then(Value::as_str).unwrap_or("");
        let types: Vec<&str> = declared.get("order_types").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
        if !types.contains(&order_type) {
            out.push(refuse("fields/type", "order.unsupported_type", format!("{trade} doesn't declare the order type {order_type} for {mode}: it serves {}", types.join(", "))));
        }
        // An oco's own stop_loss and take_profit legs are checked against the thread's oco declaration (above), not brackets (order rule 6).
        if order_type != "oco" && declared.get("brackets") != Some(&Value::Bool(true)) {
            for a in ATTACHMENTS.iter().filter(|a| block.pointer(&format!("/fields/{a}")).is_some()) {
                out.push(refuse(&format!("fields/{a}"), "order.no_brackets", format!("an attached {a} needs a thread that declares brackets, and {trade} doesn't: make it its own order block")));
            }
        }
    }
    if block.pointer("/fields/qty") == Some(&json!("held")) && block.pointer("/fields/side") == Some(&json!("buy")) {
        out.push(refuse("fields/qty", "order.held_buy", "a buy can't be sized \"held\": it sells what is held, and a buy holds nothing yet; give the buy its qty".into()));
    }
    if let Some(fields) = block.get("fields") {
        let in_copy = n.ancestors().any(|a| a.value().each.is_some());
        let mut names = if in_copy {
            connection::names(&connections, surface)
        } else {
            connection::names_outside(&connections, surface, &connection::coin_sets_run_each(tree))
        };
        // What its formulas read of the blocks: `self`, with what it keeps, and each `$()`'s blocks with theirs (6.3c).
        let (kept, _) = connection::stores(doc, tree, &connection::names(&connections, surface));
        if let Some(store) = kept.get(&node.number) {
            names.insert("self".into(), formula::Name { schema: formula::block_schema(store), last: None });
        }
        let blocks = |s: &str| {
            let at = connection::found(tree, s);
            let each: Vec<Value> = at.iter().map(|b| kept.get(b).cloned().unwrap_or(json!({}))).collect();
            (at.len().max(1) as u64, formula::found_schema(s, &each))
        };
        let types = Arc::new(Types::default());
        match trace_fields(fields, "", &names, &blocks, &types) {
            Ok(Some(traced)) => {
                if let Err(why) = validate_composer_order(&traced) {
                    out.push(refuse("fields", "order.invalid", why));
                }
            }
            Ok(None) => {}
            Err(why) => out.push(refuse("fields", "order.invalid", format!("the order can't be checked against its schema: {why}"))),
        }
    }
    out
}

/// The checks at save that need the surface (order "Refused when").
pub fn check(doc: &Value, tree: &Tree<Node>, surface: &Value) -> Vec<Refusal> {
    let mut out = vec![];
    for n in crate::tree::in_order(tree) {
        out.extend(check_one(doc, tree, surface, n.id()));
    }
    out
}
