//! `order`: asks the door for the mode's order, and never acts itself (order rule 7). Its fields are a value
//! or `{ cel }`, each formula run when it asks and the values checked then (order rule 2; spot rule 9). A
//! quantity or a price is passed as the number its formula gives, for the host to put on the lot step and
//! the tick (order rules 9 and 11, build plan 6.8a). It passes on the door's first answer that the order
//! stands (order rule 10).
//!
//! At save: only the order types its thread declares (order rule 1), and an attachment only with `brackets`
//! (order rule 6; spot rule 7). That `via` names a trade connection is connections rule 14's check.
//!
//! Spec: docs/reference/composer/blocks/order.mdx; docs/reference/modes/spot/overview.mdx rules 3, 7, 8, 9.
use super::{Act, Deployment, Run};
use crate::connection::{self, Kind};
use crate::file::Refusal;
use crate::formula::Wants;
use crate::shapes::{DoorStatus, To};
use crate::tree::Node;
use ego_tree::{NodeId, Tree};
use serde_json::{json, Map, Value};

/// The fields whose formulas give a number: a quantity or a price.
const NUMBERS: [&str; 4] = ["qty", "quote_qty", "price", "trigger_price"];
const ATTACHMENTS: [&str; 2] = ["stop_loss", "take_profit"];

/// Whether an order of this type rests at the venue: every type but `market`.
pub fn rests(order_type: &str) -> bool {
    order_type != "market"
}

pub fn turn(run: &mut Run, id: NodeId) -> Act {
    let block = run.json(id);
    let fields = block.get("fields").cloned().unwrap_or(json!({}));
    let order = match resolve(run, id, &fields, "") {
        Ok(v) => v,
        // A formula that can't say holds the order: no entry goes out (logic rule 1).
        Err(Problem::CantSay(formula, why)) => return Act::CantSay { formula, why },
        Err(Problem::Bad(why)) => return Act::Fail(why),
    };
    if order.get("side").and_then(Value::as_str) == Some("buy") {
        // While the deployment is paused or winding down, only exits run (overview rule 14).
        if run.step.deployment != Deployment::Deployed {
            return Act::Hold(format!("the deployment is {}: only exits run", run.step.deployment.word()));
        }
        if let Some(why) = &run.step.holds_error {
            return Act::Hold(format!("can't say: {why}"));
        }
        // While an open on its coin is unknown, no new entry on that coin goes out, whatever sent the block here (overview rule 9).
        let coin = match &run.coin {
            Some(copy) => copy.word.clone(),
            None => crate::check::pair_word(run.doc, run.node(id)),
        };
        if run.step.unknown_opens.contains(&coin) {
            return Act::Hold(format!("an open on {} is unknown", crate::connection::label_of_word(&coin)));
        }
        // An entry needs a stop whose price can be worked out, checked before it is sent (overview rule 12), for the coin it trades:
        // its copy's coin from the run's coins, or else its own pair. Its stop is its `stop_loss` attachment, already resolved above,
        // or else the first `stop_loss` order after it that covers that coin (check::find_stop).
        if fields.get("stop_loss").is_none() {
            let Some(entry) = run.tree.get(id) else { return Act::Fail("the entry is not in the tree".into()) };
            let coin = match &run.coin {
                Some(copy) => Some(copy.assets.clone()),
                None => crate::check::coins(run.doc, entry).into_iter().next(),
            };
            let stop = match crate::check::find_stop(run.doc, run.tree, id, coin.as_ref()) {
                crate::check::Found::Stop(stop) => stop.id(),
                found => return Act::Hold(crate::check::gap(&found, coin.as_ref()).unwrap_or_default()),
            };
            let price = run.json(stop).get("fields").and_then(|f| f.get("trigger_price")).cloned().unwrap_or(Value::Null);
            match resolve(run, stop, &price, "trigger_price") {
                Ok(_) => {}
                Err(Problem::CantSay(formula, why)) => return Act::CantSay { formula, why: format!("the entry's stop price can't be worked out: {why}") },
                Err(Problem::Bad(why)) => return Act::Fail(why),
            }
        }
    }
    if let Err(why) = validate_resolved(&order) {
        return Act::Fail(why);
    }
    let mut body = json!({ "via": block.get("via").cloned().unwrap_or(Value::Null), "order": order });
    // Inside a coin's copy, the order trades that coin's assets: its copy's list (connections rule 10).
    if let Some(coin) = &run.coin {
        body["coin"] = coin.assets.clone();
    }
    Act::Ask(To::Door, body)
}

/// Validate a temporary door-shaped copy against the canonical spot order schema. Numeric quantities and
/// prices are already checked positive by `resolve`; the host converts them to Amounts and tick decimals
/// later, so use shape-only placeholders here and never send those placeholders to the door.
fn validate_resolved(v: &Value) -> Result<(), String> {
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
                if value.is_number() && matches!(key.as_str(), "qty" | "quote_qty") {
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

/// The checks at save that need the surface (order "Refused when").
pub fn check(doc: &Value, tree: &Tree<Node>, surface: &Value) -> Vec<Refusal> {
    let connections = connection::read(doc);
    let mut out = vec![];
    for n in crate::tree::in_order(tree) {
        let node = n.value();
        if node.kind.as_deref() != Some("order") {
            continue;
        }
        let block = doc.pointer(&node.pointer).unwrap_or(&Value::Null);
        let refuse = |field: &str, code: &str, reason: String| Refusal { block: Some(node.number.clone()), pointer: format!("{}/{field}", node.pointer), code: code.into(), reason };
        let via = block.get("via").and_then(Value::as_str).unwrap_or("");
        // A `via` that names no trade connection is refused by connections rule 14 (connection.rs, `named`).
        let Some(Kind::Trade { trade, mode, .. }) = connections.get(via).map(|c| &c.kind) else { continue };
        if !connection::has_surface(surface) {
            continue;
        }
        let declared = &surface["trading"][trade][mode];
        let order_type = block.pointer("/fields/type").and_then(Value::as_str).unwrap_or("");
        let types: Vec<&str> = declared.get("order_types").and_then(Value::as_array).into_iter().flatten().filter_map(Value::as_str).collect();
        if !types.contains(&order_type) {
            out.push(refuse("fields/type", "order.unsupported_type", format!("{trade} doesn't declare the order type {order_type} for {mode}: it serves {}", types.join(", "))));
        }
        if declared.get("brackets") != Some(&Value::Bool(true)) {
            for a in ATTACHMENTS.iter().filter(|a| block.pointer(&format!("/fields/{a}")).is_some()) {
                out.push(refuse(&format!("fields/{a}"), "order.no_brackets", format!("an attached {a} needs a thread that declares brackets, and {trade} doesn't: make it its own order block")));
            }
        }
    }
    out
}
