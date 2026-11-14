//! Formulas in CEL (docs/reference/composer/cel.mdx), run by the `cel` crate inside the composer.
//!
//!   compile    once, at save (rule 6): `$("…")` with a literal selector (rule 2; selectors rule 8),
//!              then the names it reads and its cost, from its parsed tree
//!   check      the three checks that stand in for a type checker: every name exists; a dry run on a
//!              sample made from each name's schema; the answer's type (cel "Our three checks")
//!   run        per event (rule 6), on what a formula sees: each connection's four names, `self`, `$()`,
//!              `event`; an answer of the wrong type is can't say (rule 7)
//!
//! `$` isn't a CEL identifier, so the crate can't parse `$("order")` (build plan 6.5, spike 3): each
//! `$("…")` is read out before compiling and becomes a name of its own, `__blocks_<n>`, whose value is
//! the blocks that selector finds. A `$` whose argument isn't one string literal is refused.
//!
//! Every number a formula reads is a decimal, however the JSON wrote it, so arithmetic on data never
//! meets the crate's refusal to mix whole numbers and decimals (spike 1).
//!
//! Spec: docs/reference/composer/cel.mdx; selectors.mdx rule 8; runtime.mdx rule 14.
use cel::common::ast::{EntryExpr, Expr, IdedExpr};
use cel::extractors::{Arguments, This};
use cel::{Context, ExecutionError, Program, Value};
use serde_json::Value as Json;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

/// The cost limit (rule 8; decision 44).
pub const COST_LIMIT: u64 = 100_000;
/// A list whose size isn't known at save counts as a room's longest: its `max` when `last` is left out (rule 8).
pub const UNKNOWN_LIST: u64 = 1_000;
/// Names every formula may read besides its connections and `$()`.
const OWN: [&str; 2] = ["self", "event"];
/// The functions added to standard CEL, and nothing else (rule 1).
pub const ADDED: [&str; 5] = ["sum", "min", "max", "sort", "flatten"];

/// The answer a formula must give where it is written.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wants {
    /// A guard or a `pass`: true or false.
    Bool,
    /// A field such as `qty` or `trigger_price`.
    Number,
    /// A function connection's input: whatever the tool takes.
    Any,
}

/// A formula, compiled.
pub struct Formula {
    pub text: String,
    program: Program,
    /// The selectors its `$("…")` name, in order: `__blocks_<n>` is the n-th.
    pub selectors: Vec<String>,
    /// The names it reads, each a connection, `self` or `event` (runtime rule 14).
    pub reads: BTreeSet<String>,
    expression: IdedExpr,
}

impl std::fmt::Debug for Formula {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Formula").field("text", &self.text).field("selectors", &self.selectors).field("reads", &self.reads).finish()
    }
}

/// Reads each `$("…")` out of the text, outside its string literals: a literal selector becomes `__blocks_<n>`.
fn take_selectors(text: &str) -> Result<(String, Vec<String>), String> {
    let chars: Vec<char> = text.chars().collect();
    let (mut out, mut found) = (String::new(), Vec::<String>::new());
    let mut i = 0;
    // A string literal from `i`: its end and its value, or None. CEL's quotes, single, double or triple.
    let literal = |i: usize| -> Option<(usize, String)> {
        let q = *chars.get(i)?;
        if q != '"' && q != '\'' {
            return None;
        }
        let triple = chars.get(i + 1) == Some(&q) && chars.get(i + 2) == Some(&q);
        let mut j = if triple { i + 3 } else { i + 1 };
        let mut value = String::new();
        while j < chars.len() {
            if chars[j] == '\\' {
                value.push(*chars.get(j + 1)?);
                j += 2;
                continue;
            }
            if triple && chars[j] == q && chars.get(j + 1) == Some(&q) && chars.get(j + 2) == Some(&q) {
                return Some((j + 3, value));
            }
            if !triple && chars[j] == q {
                return Some((j + 1, value));
            }
            value.push(chars[j]);
            j += 1;
        }
        None
    };
    while i < chars.len() {
        let c = chars[i];
        if c == '"' || c == '\'' {
            let (end, _) = literal(i).ok_or("a string is never closed")?;
            out.extend(&chars[i..end]);
            i = end;
            continue;
        }
        if c == '$' {
            let mut j = i + 1;
            while chars.get(j).is_some_and(|c| c.is_whitespace()) {
                j += 1;
            }
            if chars.get(j) != Some(&'(') {
                return Err("`$` is only ever `$(\"selector\")`".into());
            }
            j += 1;
            while chars.get(j).is_some_and(|c| c.is_whitespace()) {
                j += 1;
            }
            let Some((end, selector)) = literal(j) else {
                return Err("a selector in $() is a literal string, such as $(\"order\") (rule 2)".into());
            };
            let mut k = end;
            while chars.get(k).is_some_and(|c| c.is_whitespace()) {
                k += 1;
            }
            if chars.get(k) != Some(&')') {
                return Err("a selector in $() is one literal string, such as $(\"order\") (rule 2)".into());
            }
            let n = found.iter().position(|s| *s == selector).unwrap_or_else(|| {
                found.push(selector);
                found.len() - 1
            });
            out.push_str(&format!("__blocks_{n}"));
            i = k + 1;
            continue;
        }
        out.push(c);
        i += 1;
    }
    Ok((out, found))
}

/// Every expression a node holds directly.
fn kids(e: &IdedExpr) -> Vec<&IdedExpr> {
    match &e.expr {
        Expr::Call(c) => c.target.iter().map(|t| t.as_ref()).chain(c.args.iter()).collect(),
        Expr::Comprehension(c) => vec![&c.iter_range, &c.accu_init, &c.loop_cond, &c.loop_step, &c.result],
        Expr::List(l) => l.elements.iter().collect(),
        Expr::Map(m) => m.entries.iter().flat_map(|x| entry(&x.expr)).collect(),
        Expr::Struct(s) => s.entries.iter().flat_map(|x| entry(&x.expr)).collect(),
        Expr::Select(s) => vec![s.operand.as_ref()],
        _ => vec![],
    }
}
fn entry(e: &EntryExpr) -> Vec<&IdedExpr> {
    match e {
        EntryExpr::MapEntry(m) => vec![&m.key, &m.value],
        EntryExpr::StructField(f) => vec![&f.value],
    }
}

/// The names a formula reads that nothing in it binds: a macro's own variables, such as `b` in
/// `map(b, …)`, are bound, though `references()` lists them (spike 3).
fn free(e: &IdedExpr, bound: &mut Vec<String>, out: &mut BTreeSet<String>) {
    match &e.expr {
        Expr::Ident(name) => {
            if !bound.contains(name) {
                out.insert(name.clone());
            }
        }
        Expr::Comprehension(c) => {
            free(&c.iter_range, bound, out);
            free(&c.accu_init, bound, out);
            bound.push(c.iter_var.clone());
            bound.push(c.accu_var.clone());
            for x in [&c.loop_cond, &c.loop_step, &c.result] {
                free(x, bound, out);
            }
            bound.pop();
            bound.pop();
        }
        _ => kids(e).into_iter().for_each(|k| free(k, bound, out)),
    }
}

/// The functions a formula calls, besides CEL's operators.
fn calls(e: &IdedExpr, out: &mut BTreeSet<String>) {
    if let Expr::Call(c) = &e.expr {
        if !c.func_name.starts_with('_') && !c.func_name.starts_with('@') && !c.func_name.starts_with('!') {
            out.insert(c.func_name.clone());
        }
    }
    kids(e).into_iter().for_each(|k| calls(k, out));
}

/// 2^53: past it, a decimal can't hold every whole number, so a comparison mixing the two may be wrong.
const EXACT: u64 = 1 << 53;

/// The first whole-number literal whose magnitude is above 2^53 (rule 9).
fn too_large(e: &IdedExpr) -> Option<String> {
    use cel::common::ast::LiteralValue;
    let big = match &e.expr {
        Expr::Literal(LiteralValue::Int(i)) => i.unsigned_abs() > EXACT,
        Expr::Literal(LiteralValue::UInt(u)) => *u > EXACT.into(),
        _ => false,
    };
    if big {
        let n = match &e.expr { Expr::Literal(LiteralValue::Int(i)) => i.to_string(), Expr::Literal(LiteralValue::UInt(u)) => u.to_string(), _ => unreachable!() };
        return Some(format!("it writes the whole number {n}, too large to compare exactly: above 2^53 (rule 9)"));
    }
    kids(e).into_iter().find_map(too_large)
}

/// What one formula reads is compiled once, at save (rule 6).
pub fn compile(text: &str) -> Result<Formula, String> {
    let (rewritten, selectors) = take_selectors(text)?;
    let program = Program::compile(&rewritten).map_err(|e| e.to_string().replace("<input>", "formula"))?;
    let expression = program.expression().clone();
    if let Some(why) = too_large(&expression) { return Err(why); }
    let mut reads = BTreeSet::new();
    free(&expression, &mut vec![], &mut reads);
    reads.retain(|n| !n.starts_with("__blocks_"));
    Ok(Formula { text: text.into(), program, selectors, reads, expression })
}

/// How many items a list holds, as far as the save can know: a connection's `last`, a literal's length,
/// the blocks a selector finds, and for an unknown list the room's longest.
fn list_size(e: &IdedExpr, sizes: &BTreeMap<String, u64>, blocks: &[u64]) -> u64 {
    match &e.expr {
        Expr::Select(s) if s.field == "range" => match &s.operand.expr {
            Expr::Ident(name) => *sizes.get(name).unwrap_or(&UNKNOWN_LIST),
            _ => UNKNOWN_LIST,
        },
        Expr::Ident(name) if name.starts_with("__blocks_") => name["__blocks_".len()..].parse::<usize>().ok().and_then(|n| blocks.get(n)).copied().unwrap_or(UNKNOWN_LIST),
        Expr::List(l) => l.elements.len().max(1) as u64,
        // A map or a filter is as long as what it runs over.
        Expr::Comprehension(c) => list_size(&c.iter_range, sizes, blocks),
        Expr::Call(c) if matches!(c.func_name.as_str(), "sort" | "flatten") => {
            c.target.as_deref().or(c.args.first()).map(|x| list_size(x, sizes, blocks)).unwrap_or(UNKNOWN_LIST)
        }
        _ => UNKNOWN_LIST,
    }
}

/// The formula's size times the sizes of the lists it nests through (rule 8).
fn cost_of(e: &IdedExpr, sizes: &BTreeMap<String, u64>, blocks: &[u64]) -> u64 {
    match &e.expr {
        Expr::Comprehension(c) => {
            let n = list_size(&c.iter_range, sizes, blocks);
            let body = cost_of(&c.loop_cond, sizes, blocks).saturating_add(cost_of(&c.loop_step, sizes, blocks));
            1u64.saturating_add(cost_of(&c.iter_range, sizes, blocks)).saturating_add(cost_of(&c.accu_init, sizes, blocks)).saturating_add(n.saturating_mul(body)).saturating_add(cost_of(&c.result, sizes, blocks))
        }
        _ => kids(e).into_iter().fold(1u64, |t, k| t.saturating_add(cost_of(k, sizes, blocks))),
    }
}

impl Formula {
    /// Its cost, with each connection's list size (`last`, or the room's `max`) and how many blocks each of its selectors finds.
    pub fn cost(&self, sizes: &BTreeMap<String, u64>, blocks: &[u64]) -> u64 {
        cost_of(&self.expression, sizes, blocks)
    }

    /// The functions it calls that standard CEL and rule 1 don't have.
    pub fn unknown_functions(&self) -> Vec<String> {
        let mut called = BTreeSet::new();
        calls(&self.expression, &mut called);
        let ctx = context();
        called.into_iter().filter(|f| !ADDED.contains(&f.as_str()) && !standard(&ctx, f)).collect()
    }

    /// Runs it on what it sees: `names` holds each connection's value (its four names), `self` and `event`;
    /// `blocks` the items each of its selectors finds, in order. The answer, or why it can't say (rule 7).
    pub fn run(&self, names: &BTreeMap<String, Json>, blocks: &[Json], wants: Wants) -> Result<Json, String> {
        let mut ctx = context();
        for (name, value) in names {
            ctx.add_variable_from_value(name.clone(), to_cel(&decimal(value)));
        }
        for (n, items) in blocks.iter().enumerate() {
            ctx.add_variable_from_value(format!("__blocks_{n}"), to_cel(&decimal(items)));
        }
        let value = self.program.execute(&ctx).map_err(|e| {
            let said = e.to_string();
            // The crate won't mix a whole number with a decimal in arithmetic (spike 1). Every number from data is a
            // decimal, so only a literal written whole meets this: the owner's choice A (build plan 6.5).
            if let Some(field) = said.strip_prefix("No such key: ") {
                format!("it reads {field}, which is no field of what it reads: see the names check gives back")
            } else             if said.starts_with("Unsupported binary operator") && (said.contains("List(") || said.contains("Map(")) {
                "it reads a list where a number is expected (connections rule 3)".to_string()
            } else if said.starts_with("Unsupported binary operator") && said.contains("String(") {
                "it reads text where a number is expected (connections rule 3)".to_string()
            } else if said.starts_with("Unsupported binary operator") && said.contains("Int(") && said.contains("Float(") {
                "it mixes a whole number with a decimal in arithmetic, which CEL doesn't do: write a whole number as a decimal, such as 2.0 for 2".to_string()
            } else {
                said.replace("__blocks_", "$#")
            }
        })?;
        let ok = match wants {
            Wants::Bool => matches!(value, Value::Bool(_)),
            Wants::Number => matches!(value, Value::Int(_) | Value::UInt(_) | Value::Float(_)),
            Wants::Any => true,
        };
        if !ok {
            return Err(format!("it answered {}, and {} is wanted here", kind(&value), match wants { Wants::Bool => "true or false", Wants::Number => "a number", Wants::Any => "anything" }));
        }
        Ok(from_cel(&value))
    }
}

fn kind(v: &Value) -> &'static str {
    match v {
        Value::Bool(_) => "true or false",
        Value::Int(_) | Value::UInt(_) | Value::Float(_) => "a number",
        Value::String(_) => "text",
        Value::List(_) => "a list",
        Value::Map(_) => "a map",
        Value::Null => "null",
        _ => "something else",
    }
}

/// Whether a name is one of standard CEL's functions.
fn standard(ctx: &Context, name: &str) -> bool {
    // A function that exists is called with nothing, and refused for its arguments, never as undeclared.
    match Program::compile(&format!("{name}()")) {
        Ok(p) => !matches!(p.execute(ctx), Err(ExecutionError::UndeclaredReference(_))),
        Err(_) => false,
    }
}

/// Every number as a decimal: JSON writes `100.0` as `100`, and the crate won't add a whole number to a decimal.
pub fn decimal(v: &Json) -> Json {
    match v {
        Json::Number(n) => n.as_f64().and_then(serde_json::Number::from_f64).map(Json::Number).unwrap_or(Json::Null),
        Json::Array(a) => Json::Array(a.iter().map(decimal).collect()),
        Json::Object(o) => Json::Object(o.iter().map(|(k, v)| (k.clone(), decimal(v))).collect()),
        other => other.clone(),
    }
}

fn to_cel(v: &Json) -> Value {
    match v {
        Json::Null => Value::Null,
        Json::Bool(b) => Value::Bool(*b),
        Json::Number(n) => Value::Float(n.as_f64().unwrap_or(f64::NAN)),
        Json::String(s) => Value::String(Arc::new(s.clone())),
        Json::Array(a) => Value::List(Arc::new(a.iter().map(to_cel).collect())),
        Json::Object(o) => {
            let map: std::collections::HashMap<String, Value> = o.iter().map(|(k, v)| (k.clone(), to_cel(v))).collect();
            Value::Map(map.into())
        }
    }
}

fn from_cel(v: &Value) -> Json {
    match v {
        Value::Null => Json::Null,
        Value::Bool(b) => Json::Bool(*b),
        Value::Int(i) => Json::from(*i),
        Value::UInt(u) => Json::from(*u),
        Value::Float(f) => serde_json::Number::from_f64(*f).map(Json::Number).unwrap_or(Json::Null),
        Value::String(s) => Json::String(s.to_string()),
        Value::List(l) => Json::Array(l.iter().map(from_cel).collect()),
        Value::Map(m) => Json::Object(m.map.iter().map(|(k, v)| (format!("{k}").trim_matches('"').to_string(), from_cel(v))).collect()),
        other => Json::String(format!("{other:?}")),
    }
}

// ── The five list functions (rule 1) ──

fn list_of(this: Option<Value>, args: &[Value]) -> Result<Arc<Vec<Value>>, ExecutionError> {
    match this.or_else(|| args.first().cloned()) {
        Some(Value::List(l)) => Ok(l),
        Some(other) => Err(ExecutionError::function_error("list", format!("wants a list, and got {}", kind(&other)))),
        None => Err(ExecutionError::function_error("list", "wants a list")),
    }
}
fn number(v: &Value) -> Option<f64> {
    match v {
        Value::Int(i) => Some(*i as f64),
        Value::UInt(u) => Some(*u as f64),
        Value::Float(f) => Some(*f),
        _ => None,
    }
}
fn numbers(name: &str, l: &[Value]) -> Result<Vec<f64>, ExecutionError> {
    l.iter().map(|v| number(v).ok_or_else(|| ExecutionError::function_error(name, format!("adds numbers, and got {}", kind(v))))).collect()
}

/// A context with the five list functions, each written `xs.sum()` or `sum(xs)`.
fn context() -> Context<'static, 'static> {
    let mut ctx = Context::default();
    ctx.add_function("sum", |This(this): This<Option<Value>>, Arguments(args): Arguments| -> Result<Value, ExecutionError> {
        Ok(Value::Float(numbers("sum", &list_of(this, &args)?)?.iter().sum()))
    }).expect("an added function registers");
    for (name, pick) in [("min", f64::min as fn(f64, f64) -> f64), ("max", f64::max as fn(f64, f64) -> f64)] {
        ctx.add_function(name, move |This(this): This<Option<Value>>, Arguments(args): Arguments| -> Result<Value, ExecutionError> {
            let xs = numbers(name, &list_of(this, &args)?)?;
            let first = *xs.first().ok_or_else(|| ExecutionError::function_error(name, "of an empty list"))?;
            Ok(Value::Float(xs.into_iter().fold(first, pick)))
        }).expect("an added function registers");
    }
    ctx.add_function("sort", |This(this): This<Option<Value>>, Arguments(args): Arguments| -> Result<Value, ExecutionError> {
        let mut xs = (*list_of(this, &args)?).clone();
        if let Some(bad) = xs.iter().find(|v| number(v).is_none() && !matches!(v, Value::String(_))) {
            return Err(ExecutionError::function_error("sort", format!("sorts numbers or text, and got {}", kind(bad))));
        }
        let mut wrong = false;
        xs.sort_by(|a, b| a.partial_cmp(b).unwrap_or_else(|| {
            wrong = true;
            std::cmp::Ordering::Equal
        }));
        if wrong {
            return Err(ExecutionError::function_error("sort", "can't sort numbers and text together"));
        }
        Ok(Value::List(Arc::new(xs)))
    }).expect("an added function registers");
    ctx.add_function("flatten", |This(this): This<Option<Value>>, Arguments(args): Arguments| -> Result<Value, ExecutionError> {
        let mut out = vec![];
        for v in list_of(this, &args)?.iter() {
            match v {
                Value::List(inner) => out.extend(inner.iter().cloned()),
                other => out.push(other.clone()),
            }
        }
        Ok(Value::List(Arc::new(out)))
    }).expect("an added function registers");
    ctx
}

// ── The three checks (cel "Our three checks") ──

/// What a name is, for the checks: the JSON Schema of its value as a formula sees it, and its list size.
#[derive(Clone, Debug, Default)]
pub struct Name {
    pub schema: Json,
    /// For a room or function connection: `last`, or the room's `max`.
    pub last: Option<u64>,
}

/// One value per name, made from its JSON Schema: its first `examples` entry, else its `minimum`, `0`,
/// `""` or `false`, and each list as long as its connection's `last` (check 2).
pub fn sample(schema: &Json, last: u64) -> Json {
    if let Some(first) = schema.get("examples").and_then(Json::as_array).and_then(|e| e.first()) {
        return first.clone();
    }
    if let Some(c) = schema.get("const") {
        return c.clone();
    }
    if let Some(first) = schema.get("enum").and_then(Json::as_array).and_then(|e| e.first()) {
        return first.clone();
    }
    for key in ["anyOf", "oneOf"] {
        if let Some(first) = schema.get(key).and_then(Json::as_array).and_then(|e| e.first()) {
            return sample(first, last);
        }
    }
    let ty = schema.get("type").map(|t| t.as_str().map(str::to_string).unwrap_or_else(|| t.get(0).and_then(Json::as_str).unwrap_or("null").to_string()));
    match ty.as_deref() {
        Some("number") | Some("integer") => schema.get("minimum").cloned().unwrap_or(Json::from(0.0)),
        Some("string") => Json::from(""),
        Some("boolean") => Json::from(false),
        Some("array") => Json::Array((0..last.min(1_000)).map(|_| sample(schema.get("items").unwrap_or(&Json::Null), last)).collect()),
        Some("object") => Json::Object(schema.get("properties").and_then(Json::as_object).into_iter().flatten().map(|(k, v)| (k.clone(), sample(v, last))).collect()),
        None if schema.get("properties").is_some() => Json::Object(
            schema["properties"].as_object().into_iter().flatten().map(|(k, v)| (k.clone(), sample(v, last))).collect(),
        ),
        _ => Json::Null,
    }
}

fn member(schema: &Json, field: &str) -> Result<Option<Json>, String> {
    if let Some(props) = schema.get("properties").and_then(Json::as_object) {
        if let Some(value) = props.get(field) { return Ok(Some(value.clone())); }
        return match schema.get("additionalProperties") {
            Some(Json::Bool(true)) => Ok(None),
            Some(Json::Object(_)) => Ok(schema.get("additionalProperties").cloned()),
            _ => Err(format!("it reads {field}, which is no field of what it reads")),
        };
    }
    Ok(None)
}

/// Check member selections throughout the AST, not just the branch the sample executes.
/// Schemas without declared properties are deliberately left open (for example, `self.store`).
fn members(e: &IdedExpr, schemas: &BTreeMap<String, Json>) -> Result<Option<Json>, String> {
    match &e.expr {
        Expr::Ident(name) => Ok(schemas.get(name).cloned()),
        Expr::Select(s) => {
            let Some(schema) = members(&s.operand, schemas)? else { return Ok(None) };
            member(&schema, &s.field)
        }
        Expr::Comprehension(c) => {
            let range = members(&c.iter_range, schemas)?;
            members(&c.accu_init, schemas)?;
            let mut nested = schemas.clone();
            nested.remove(&c.iter_var);
            nested.remove(&c.accu_var);
            if let Some(item) = range.as_ref().and_then(|s| s.get("items")) {
                nested.insert(c.iter_var.clone(), item.clone());
            }
            if let Some(var) = &c.iter_var2 { nested.remove(var); }
            for child in [&c.loop_cond, &c.loop_step, &c.result] {
                members(child, &nested)?;
            }
            Ok(None)
        }
        Expr::Call(c) if c.func_name == "_[_]" && c.args.len() == 2 => {
            let container = members(&c.args[0], schemas)?;
            members(&c.args[1], schemas)?;
            if let (Some(schema), Expr::Literal(cel::common::ast::LiteralValue::String(key))) = (&container, &c.args[1].expr) {
                return member(schema, key.inner());
            }
            Ok(container.and_then(|s| s.get("items").cloned()))
        }
        _ => {
            for child in kids(e) { members(child, schemas)?; }
            Ok(None)
        }
    }
}

/// Why a formula is refused at save, or nothing: a selector that isn't a literal (it doesn't compile), a
/// function nothing has, a name that isn't there, a dry run whose answer is the wrong type, or its cost.
pub fn refused(text: &str, names: &BTreeMap<String, Name>, blocks: &dyn Fn(&str) -> (u64, Json), wants: Wants) -> Option<String> {
    let f = match compile(text) {
        Ok(f) => f,
        Err(why) => return Some(why),
    };
    // Check 1: every name exists.
    let missing: Vec<&String> = f.reads.iter().filter(|n| !names.contains_key(*n) && !OWN.contains(&n.as_str())).collect();
    if !missing.is_empty() {
        return Some(format!("it reads {}, which {} no connection here", missing.iter().map(|n| n.as_str()).collect::<Vec<_>>().join(", "), if missing.len() == 1 { "is" } else { "are" }));
    }
    let unknown = f.unknown_functions();
    if !unknown.is_empty() {
        return Some(format!("it calls {}, which CEL doesn't have: only standard CEL, $() and {} (rule 1)", unknown.join(", "), ADDED.join(", ")));
    }
    let mut schemas: BTreeMap<String, Json> = names.iter().map(|(k, v)| (k.clone(), v.schema.clone())).collect();
    schemas.entry("self".into()).or_insert_with(|| serde_json::json!({ "type": "object", "properties": {
        "number": { "type": "string" }, "title": { "type": "string" }, "type": { "type": "string" },
        "tags": { "type": "array", "items": { "type": "string" } },
        "state": { "type": "string", "enum": ["idle", "listening", "waiting", "passed", "spent", "locked", "failed"] },
        "active": { "type": "boolean" }, "runs": { "type": "number" }, "passed_at": { "type": "number" },
        "store": { "type": "object" }
    }}));
    schemas.entry("event".into()).or_insert_with(|| serde_json::json!({ "type": "object", "properties": {
        "kind": { "type": "string" }, "room": { "type": "string" }, "id": { "type": "string" }, "time": { "type": "number" }
    }}));
    if let Err(why) = members(&f.expression, &schemas) { return Some(why); }
    // The cost, at save (rule 8).
    let sizes: BTreeMap<String, u64> = names.iter().filter_map(|(k, v)| v.last.map(|l| (k.clone(), l))).collect();
    let found: Vec<(u64, Json)> = f.selectors.iter().map(|s| blocks(s)).collect();
    let cost = f.cost(&sizes, &found.iter().map(|(n, _)| *n).collect::<Vec<_>>());
    if cost > COST_LIMIT {
        return Some(format!("its cost is {cost}, over the limit of {COST_LIMIT} (rule 8)"));
    }
    // Check 2: a dry run on a sample of each name.
    let mut values: BTreeMap<String, Json> = names.iter().map(|(k, v)| (k.clone(), sample(&v.schema, v.last.unwrap_or(1)))).collect();
    values.entry("self".into()).or_insert_with(|| sample(&schemas["self"], 1));
    values.entry("event".into()).or_insert(serde_json::json!({ "kind": "room", "room": "", "id": "", "time": 0.0 }));
    let items: Vec<Json> = found.into_iter().map(|(_, j)| j).collect();
    f.run(&values, &items, wants).err().map(|why| format!("on a sample of what it reads, {why}"))
}

// ── At save, over a whole file ──

/// Every formula a file holds, with its JSON Pointer and the answer it must give: a block's `pass` and a
/// branch's `guard` true or false, a field's `{ "cel": … }` and a store's `keep` anything, a function
/// connection's `input` anything.
pub fn in_file(doc: &Json) -> Vec<(String, String, Wants)> {
    fn walk(v: &Json, at: &str, out: &mut Vec<(String, String, Wants)>) {
        match v {
            Json::Object(o) => {
                for (k, x) in o {
                    let here = format!("{at}/{}", k.replace('~', "~0").replace('/', "~1"));
                    match (k.as_str(), x) {
                        ("pass" | "guard", Json::String(s)) => out.push((here, s.clone(), Wants::Bool)),
                        ("cel", Json::String(s)) => out.push((here, s.clone(), Wants::Any)),
                        ("keep", Json::Object(keep)) => {
                            for (name, f) in keep {
                                if let Json::String(s) = f {
                                    out.push((format!("{here}/{name}"), s.clone(), Wants::Any));
                                }
                            }
                        }
                        _ => walk(x, &here, out),
                    }
                }
            }
            Json::Array(a) => a.iter().enumerate().for_each(|(i, x)| walk(x, &format!("{at}/{i}"), out)),
            _ => {}
        }
    }
    let mut out = vec![];
    if let Some(tree) = doc.get("tree") {
        walk(tree, "/tree", &mut out);
    }
    for (name, c) in doc.get("connections").and_then(Json::as_object).into_iter().flatten() {
        if let Some(Json::String(input)) = c.get("input") {
            out.push((format!("/connections/{name}/input"), input.clone(), Wants::Any));
        }
    }
    out
}

/// The checks a file can make by itself: each formula compiles, with its selectors literal and found, and
/// reads only its connections, `self` and `event`; calls only CEL's functions and rule 1's; and is under
/// its cost. The dry run and the answer's type need each connection's schema, which the surface brings
/// (build plan 6.3); `refused` makes them where the schemas are given.
pub fn check(doc: &Json, tree: &ego_tree::Tree<crate::tree::Node>) -> Vec<crate::file::Refusal> {
    use crate::file::Refusal;
    let connections = doc.get("connections").and_then(Json::as_object).cloned().unwrap_or_default();
    let last = |name: &str| -> Option<u64> {
        let c = connections.get(name)?;
        // A function's `range` is `[latest]` (connections "The four names").
        c.get("last").and_then(Json::as_u64).or_else(|| c.get("function").map(|_| 1))
    };
    let sizes: BTreeMap<String, u64> = connections.keys().filter_map(|k| last(k).map(|l| (k.clone(), l))).collect();
    let mut out = vec![];
    for (pointer, text, _wants) in in_file(doc) {
        let block = crate::tree::number_at(doc, &pointer);
        let mut no = |reason: String| out.push(Refusal { block: block.clone(), pointer: pointer.clone(), reason: format!("the formula \"{text}\": {reason}") });
        let f = match compile(&text) {
            Ok(f) => f,
            Err(why) => {
                no(why);
                continue;
            }
        };
        let missing: Vec<&str> = f.reads.iter().map(String::as_str).filter(|n| !connections.contains_key(*n) && !OWN.contains(n)).collect();
        if !missing.is_empty() {
            no(format!("it reads {}, which {} no connection here", missing.join(", "), if missing.len() == 1 { "is" } else { "are" }));
            continue;
        }
        let unknown = f.unknown_functions();
        if !unknown.is_empty() {
            no(format!("it calls {}, which CEL doesn't have: only standard CEL, $() and {} (rule 1)", unknown.join(", "), ADDED.join(", ")));
            continue;
        }
        let mut counts = vec![];
        let mut bad = None;
        for s in &f.selectors {
            if let Some(why) = crate::select::refused(tree, s) {
                bad = Some(why);
                break;
            }
            counts.push(crate::select::find(tree, &crate::select::parse(s).expect("it parsed"), &Default::default()).len().max(1) as u64);
        }
        if let Some(why) = bad {
            no(why);
            continue;
        }
        let cost = f.cost(&sizes, &counts);
        if cost > COST_LIMIT {
            no(format!("its cost is {cost}, over the limit of {COST_LIMIT} (rule 8)"));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn checks_members_in_untaken_branches_and_macros() {
        let names = BTreeMap::from([("feed".into(), Name { schema: json!({"type":"object", "properties": {
            "latest": {"type":"object", "properties": {"body": {"type":"object", "properties": {"price": {"type":"number"}}}}},
            "range": {"type":"array", "items": {"type":"object", "properties": {"price": {"type":"number"}}}}
        }}), last: Some(1) })]);
        let blocks = |_: &str| (0, json!([]));
        for text in ["true ? 1.0 : feed.latest.body.missing", "true ? 1.0 : feed.range[0].missing", "true || feed.range.exists(x, x.missing > 0.0)"] {
            assert!(refused(text, &names, &blocks, Wants::Any).is_some(), "{text}");
        }
        assert!(refused("true ? feed.latest.body.price : 1.0", &names, &blocks, Wants::Number).is_none());
    }

    #[test]
    fn self_has_a_block_sample() {
        let names = BTreeMap::new();
        let blocks = |_: &str| (0, json!([]));
        for text in ["self.active", "self.state == 'idle'", "self.runs >= 0.0", "size(self.store) == 0"] {
            assert_eq!(refused(text, &names, &blocks, Wants::Bool), None, "{text}");
        }
        assert!(refused("true || self.missing", &names, &blocks, Wants::Bool).is_some());
    }
}
