//! `agentix: 2` CEL compiler, evaluator, and Cap'n Web Phase 1 Pure Gather Planner.
//!
//! - Uses `cel-core` (vendored, zero WASM imports).
//! - Supports `sum`, `min` (list & 2-arg scalar), `max` (list & 2-arg scalar), `sort`, `flatten`,
//!   exact mixed `(double, int)` comparisons, and null comparisons (`x != null`).
//! - Phase 1 (`GatherPlanner`) extracts external `pure: true` thread calls (`scope.tool(input)`) into
//!   a content-addressed Cap'n Web DAG (`p0`, `p1`, ...) with CSE deduplication, `$ref` pipelining,
//!   and bounded multi-wave resolution (max 4 waves, max 256 calls/cycle).
use crate::shapes::{PlanMapNode, PlanNode};
use cel_core::{
    BinaryOp, CelType, Env, Expr, FunctionDecl, MapActivation, OverloadDecl, SpannedExpr, Value,
};
use serde_json::{json, Value as Json};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

pub const MAX_PURE_WAVES: usize = 4;
pub const MAX_PURE_CALLS: usize = 256;
pub const ADDED: [&str; 5] = ["sum", "min", "max", "sort", "flatten"];
const EXACT: u64 = 1 << 53;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Wants {
    Bool,
    Number,
    Any,
}

/// Outcome of evaluating a CEL formula during Phase 1 / Phase 2.
#[derive(Clone, Debug, PartialEq)]
pub enum EvalOutcome {
    Ready(Json),
    Pending,
    CantSay(String),
}

/// Parse a CEL string into a `SpannedExpr`.
pub fn parse_expr(text: &str) -> Result<SpannedExpr, String> {
    let parsed = cel_core::parse(text);
    if let Some(first) = parsed.errors.first() {
        return Err(format!("CEL syntax error: {}", first.message));
    }
    let ast = parsed.ast.ok_or_else(|| "CEL syntax error".to_string())?;
    if let Some(why) = too_large(&ast) {
        return Err(why);
    }
    Ok(ast)
}

fn kids(e: &SpannedExpr) -> Vec<&SpannedExpr> {
    match &e.node {
        Expr::List(l) => l.iter().map(|x| &x.expr).collect(),
        Expr::Map(m) => m.iter().flat_map(|x| [&x.key, &x.value]).collect(),
        Expr::Unary { expr, .. } => vec![expr],
        Expr::Binary { left, right, .. } => vec![left, right],
        Expr::Ternary { cond, then_expr, else_expr } => vec![cond, then_expr, else_expr],
        Expr::Member { expr, .. } | Expr::MemberTestOnly { expr, .. } => vec![expr],
        Expr::Index { expr, index, .. } => vec![expr, index],
        Expr::Call { expr, args } => std::iter::once(expr.as_ref()).chain(args.iter()).collect(),
        Expr::Struct { fields, .. } => fields.iter().map(|f| &f.value).collect(),
        Expr::Comprehension(c) => vec![&c.iter_range, &c.accu_init, &c.loop_condition, &c.loop_step, &c.result],
        Expr::Bind { init, body, .. } => vec![init, body],
        _ => vec![],
    }
}

fn too_large(e: &SpannedExpr) -> Option<String> {
    let n = match &e.node {
        Expr::Int(i) if i.unsigned_abs() > EXACT => Some(i.to_string()),
        Expr::UInt(u) if *u > EXACT => Some(u.to_string()),
        _ => None,
    };
    if let Some(n) = n {
        return Some(format!("integer literal {n} exceeds 2^53"));
    }
    kids(e).into_iter().find_map(too_large)
}

/// Extract all free identifier names referenced by `e` (excluding comprehension-bound variables).
pub fn free_vars(e: &SpannedExpr) -> BTreeSet<String> {
    fn walk(e: &SpannedExpr, bound: &mut Vec<String>, out: &mut BTreeSet<String>) {
        match &e.node {
            Expr::Ident(name) | Expr::RootIdent(name) => {
                if !bound.contains(name) {
                    out.insert(name.clone());
                }
            }
            Expr::Call { expr, args } => {
                if let Expr::Member { expr: target, .. } = &expr.node {
                    walk(target, bound, out);
                }
                for a in args {
                    walk(a, bound, out);
                }
            }
            Expr::Comprehension(c) => {
                walk(&c.iter_range, bound, out);
                walk(&c.accu_init, bound, out);
                let vars = [&c.iter_var, &c.iter_var2, &c.accu_var];
                let n = vars.iter().filter(|v| !v.is_empty()).count();
                bound.extend(vars.iter().filter(|v| !v.is_empty()).map(|v| v.to_string()));
                for x in [&c.loop_condition, &c.loop_step, &c.result] {
                    walk(x, bound, out);
                }
                bound.truncate(bound.len() - n);
            }
            Expr::Bind { var_name, init, body } => {
                walk(init, bound, out);
                bound.push(var_name.clone());
                walk(body, bound, out);
                bound.pop();
            }
            _ => kids(e).into_iter().for_each(|k| walk(k, bound, out)),
        }
    }
    let mut out = BTreeSet::new();
    walk(e, &mut vec![], &mut out);
    out
}

/// Extract all `scope.tool(...)` calls where `scope` is in `uses_scopes`.
pub fn tool_calls(e: &SpannedExpr, uses_scopes: &BTreeSet<String>) -> Vec<(String, String)> {
    fn walk(e: &SpannedExpr, uses_scopes: &BTreeSet<String>, out: &mut Vec<(String, String)>) {
        if let Expr::Call { expr, args } = &e.node {
            if let Expr::Member { expr: target, field, .. } = &expr.node {
                if let Expr::Ident(scope) = &target.node {
                    if uses_scopes.contains(scope) {
                        out.push((scope.clone(), field.clone()));
                    }
                }
            }
            for a in args {
                walk(a, uses_scopes, out);
            }
            return;
        }
        kids(e).into_iter().for_each(|k| walk(k, uses_scopes, out));
    }
    let mut out = vec![];
    walk(e, uses_scopes, &mut out);
    out
}

/// Extract all `state.<key>` member accesses.
pub fn state_reads(e: &SpannedExpr) -> BTreeSet<String> {
    member_reads(e, "state")
}

/// The fields read off one root name: `sys.now` and `sys.mission` give `{"now", "mission"}` for `"sys"`.
pub fn member_reads(e: &SpannedExpr, root: &str) -> BTreeSet<String> {
    fn walk(e: &SpannedExpr, root: &str, out: &mut BTreeSet<String>) {
        if let Expr::Member { expr, field, .. } | Expr::MemberTestOnly { expr, field } = &e.node {
            if matches!(&expr.node, Expr::Ident(n) if n == root) {
                out.insert(field.clone());
            }
        }
        kids(e).into_iter().for_each(|k| walk(k, root, out));
    }
    let mut out = BTreeSet::new();
    walk(e, root, &mut out);
    out
}

/// Check if expression calls forbidden `dyn()`.
pub fn calls_dyn(e: &SpannedExpr) -> bool {
    if let Expr::Call { expr, .. } = &e.node {
        if matches!(&expr.node, Expr::Ident(n) if n == "dyn") {
            return true;
        }
    }
    kids(e).into_iter().any(calls_dyn)
}

/// Canonical JSON string for CSE deduplication (sorted object keys).
pub fn canonical_json(v: &Json) -> String {
    match v {
        Json::Object(map) => {
            let sorted: BTreeMap<&String, &Json> = map.iter().collect();
            let mut s = String::from("{");
            for (i, (k, val)) in sorted.into_iter().enumerate() {
                if i > 0 {
                    s.push(',');
                }
                s.push_str(&serde_json::to_string(k).unwrap_or_default());
                s.push(':');
                s.push_str(&canonical_json(val));
            }
            s.push('}');
            s
        }
        Json::Array(arr) => {
            let mut s = String::from("[");
            for (i, item) in arr.iter().enumerate() {
                if i > 0 {
                    s.push(',');
                }
                s.push_str(&canonical_json(item));
            }
            s.push(']');
            s
        }
        other => serde_json::to_string(other).unwrap_or_default(),
    }
}

/// Phase 1 Cap'n Web Pure Gather Planner.
#[derive(Clone, Debug, Default)]
pub struct GatherPlanner {
    /// Current wave's DAG plan (`p0`, `p1`, ...).
    pub plan: BTreeMap<String, PlanNode>,
    /// Canonical key -> `"pN"` in the current wave (CSE dedup).
    pub dedup: BTreeMap<String, String>,
    /// `"pN"` -> canonical key (so `answer()` maps resolved values back into `memo`).
    pub id_to_key: BTreeMap<String, String>,
    /// Resolved pure results across waves in the current cycle: canonical key -> Result<Json, String>.
    pub memo: BTreeMap<String, Result<Json, String>>,
    /// Total pure calls planned across all waves in this cycle.
    pub total_calls: usize,
    /// Current wave number (0-indexed).
    pub wave: usize,
}

impl GatherPlanner {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn next_wave(&mut self) {
        self.plan.clear();
        self.dedup.clear();
        self.id_to_key.clear();
        self.wave += 1;
    }

    pub fn record_answers(&mut self, answers: &BTreeMap<String, Result<Json, crate::shapes::EventError>>) {
        fn resolve_refs(v: &Json, answers: &BTreeMap<String, Result<Json, crate::shapes::EventError>>) -> Option<Json> {
            match v {
                Json::Object(map) => {
                    if map.len() == 1 {
                        if let Some(Json::String(ref_id)) = map.get("$ref") {
                            return answers.get(ref_id).and_then(|r| r.as_ref().ok()).cloned();
                        }
                    }
                    let mut out = serde_json::Map::new();
                    for (k, val) in map {
                        out.insert(k.clone(), resolve_refs(val, answers)?);
                    }
                    Some(Json::Object(out))
                }
                Json::Array(arr) => {
                    let mut out = Vec::with_capacity(arr.len());
                    for item in arr {
                        out.push(resolve_refs(item, answers)?);
                    }
                    Some(Json::Array(out))
                }
                other => Some(other.clone()),
            }
        }

        for (id, res) in answers {
            let mapped = match res {
                Ok(v) => Ok(v.clone()),
                Err(e) => Err(format!("{}: {}", e.kind, e.message)),
            };
            if let Some(key) = self.id_to_key.get(id) {
                self.memo.insert(key.clone(), mapped.clone());
            }
            // Also index by resolved canonical input (substituting any `{ "$ref": "pM" }`) so
            // pipelined calls resolve in 1 round-trip without a second wave!
            if let Some(PlanNode::Call { scope, tool, input }) = self.plan.get(id) {
                if let Some(resolved_input) = resolve_refs(input, answers) {
                    let resolved_key = format!("{scope}.{tool}:{}", canonical_json(&resolved_input));
                    self.memo.insert(resolved_key, mapped);
                }
            }
        }
    }

    fn alloc_call(&mut self, scope: &str, tool: &str, input: Json) -> Result<String, String> {
        let key = format!("{scope}.{tool}:{}", canonical_json(&input));
        if let Some(existing) = self.dedup.get(&key) {
            return Ok(existing.clone());
        }
        if self.total_calls >= MAX_PURE_CALLS {
            return Err(format!("pure gather limit exceeded ({MAX_PURE_CALLS} calls/cycle)"));
        }
        let id = format!("p{}", self.plan.len());
        self.total_calls += 1;
        self.plan.insert(
            id.clone(),
            PlanNode::Call {
                scope: scope.to_string(),
                tool: tool.to_string(),
                input,
            },
        );
        self.dedup.insert(key.clone(), id.clone());
        self.id_to_key.insert(id.clone(), key);
        Ok(id)
    }

    #[allow(dead_code)]
    fn alloc_map(&mut self, items: Json, scope: &str, tool: &str, template: Json) -> Result<String, String> {
        let key = format!("$map:{scope}.{tool}:{}:{}", canonical_json(&items), canonical_json(&template));
        if let Some(existing) = self.dedup.get(&key) {
            return Ok(existing.clone());
        }
        if self.total_calls >= MAX_PURE_CALLS {
            return Err(format!("pure gather limit exceeded ({MAX_PURE_CALLS} calls/cycle)"));
        }
        let id = format!("p{}", self.plan.len());
        self.total_calls += 1;
        self.plan.insert(
            id.clone(),
            PlanNode::Map {
                map: PlanMapNode {
                    items,
                    scope: scope.to_string(),
                    tool: tool.to_string(),
                    template,
                },
            },
        );
        self.dedup.insert(key.clone(), id.clone());
        self.id_to_key.insert(id.clone(), key);
        Ok(id)
    }
}

/// Evaluate a CEL expression with Cap'n Web pure-call extraction, `$ref` pipelining, and CSE dedup.
pub fn eval_cel(
    text: &str,
    bindings: &BTreeMap<String, Json>,
    uses_scopes: &BTreeSet<String>,
    planner: &mut GatherPlanner,
    wants: Wants,
) -> EvalOutcome {
    let mut ast = match parse_expr(text) {
        Ok(a) => a,
        Err(e) => return EvalOutcome::CantSay(e),
    };
    let mut synthetic: BTreeMap<String, Json> = BTreeMap::new();
    let mut pending = false;

    if let Err(e) = rewrite_pure_calls(&mut ast, bindings, uses_scopes, planner, &mut synthetic, &mut pending) {
        return EvalOutcome::CantSay(e);
    }
    if pending {
        return EvalOutcome::Pending;
    }

    // Merge bindings + resolved synthetic pure values and evaluate via cel-core.
    let mut all_bindings = bindings.clone();
    all_bindings.extend(synthetic);
    match run_ast(&ast, text, &all_bindings, wants) {
        Ok(v) => EvalOutcome::Ready(v),
        Err(e) => EvalOutcome::CantSay(e),
    }
}

/// Walk `ast`, planning any `scope.tool(input)` calls where `scope` is in `uses_scopes`.
/// - If already in `planner.memo`: replace call with synthetic ident `__pure_N`.
/// - If input contains nested unresolved pure calls: pipeline via `{ "$ref": "pM" }`.
/// - If input contains unresolved non-direct expressions (e.g. ternary over a pure call): mark `pending` for next wave.
fn rewrite_pure_calls(
    e: &mut SpannedExpr,
    bindings: &BTreeMap<String, Json>,
    uses_scopes: &BTreeSet<String>,
    planner: &mut GatherPlanner,
    synthetic: &mut BTreeMap<String, Json>,
    pending: &mut bool,
) -> Result<(), String> {
    // Check if this node is a pure tool call: `scope.tool(arg)`
    if let Some((scope, tool)) = as_pure_call(e, uses_scopes) {
        let Expr::Call { args, .. } = &e.node else { unreachable!() };
        let arg_expr = args.first();
        let input_json = match arg_expr {
            None => Json::Object(serde_json::Map::new()),
            Some(arg) => match eval_input_with_refs(arg, bindings, uses_scopes, planner, synthetic, pending)? {
                Some(v) => v,
                None => {
                    *pending = true;
                    return Ok(());
                }
            },
        };
        let key = format!("{scope}.{tool}:{}", canonical_json(&input_json));
        if let Some(res) = planner.memo.get(&key) {
            match res {
                Ok(val) => {
                    let name = format!("__pure_{}", synthetic.len());
                    synthetic.insert(name.clone(), val.clone());
                    e.node = Expr::Ident(name);
                    return Ok(());
                }
                Err(err_msg) => return Err(err_msg.clone()),
            }
        }
        // Not yet resolved: add to Cap'n Web plan (CSE dedup happens inside alloc_call).
        planner.alloc_call(&scope, &tool, input_json)?;
        *pending = true;
        return Ok(());
    }

    // Handle `.map(x, scope.tool(...))` comprehension vectorization.
    if let Expr::Comprehension(c) = &mut e.node {
        // First rewrite any pure calls in iter_range and accu_init.
        rewrite_pure_calls(&mut c.iter_range, bindings, uses_scopes, planner, synthetic, pending)?;
        rewrite_pure_calls(&mut c.accu_init, bindings, uses_scopes, planner, synthetic, pending)?;
        // Check if loop_step contains pure calls (e.g. `majors.map(c, indicators.ema(...))`).
        if !tool_calls(&c.loop_step, uses_scopes).is_empty() {
            if *pending {
                // iter_range is pending; wait for next wave unless we can emit $map directly.
                return Ok(());
            }
            let mut merged = bindings.clone();
            merged.extend(synthetic.clone());
            if let Ok(Json::Array(items)) = run_ast(&c.iter_range, "<iter_range>", &merged, Wants::Any) {
                for item in &items {
                    let mut item_bindings = merged.clone();
                    item_bindings.insert(c.iter_var.clone(), item.clone());
                    let mut step_clone = c.loop_step.clone();
                    rewrite_pure_calls(&mut step_clone, &item_bindings, uses_scopes, planner, synthetic, pending)?;
                }
                return Ok(());
            }
        }
        return Ok(());
    }

    // Recurse into children.
    match &mut e.node {
        Expr::List(items) => {
            for item in items {
                rewrite_pure_calls(&mut item.expr, bindings, uses_scopes, planner, synthetic, pending)?;
            }
        }
        Expr::Map(entries) => {
            for entry in entries {
                rewrite_pure_calls(&mut entry.key, bindings, uses_scopes, planner, synthetic, pending)?;
                rewrite_pure_calls(&mut entry.value, bindings, uses_scopes, planner, synthetic, pending)?;
            }
        }
        Expr::Unary { expr, .. } | Expr::Member { expr, .. } | Expr::MemberTestOnly { expr, .. } => {
            rewrite_pure_calls(expr, bindings, uses_scopes, planner, synthetic, pending)?;
        }
        Expr::Binary { left, right, .. } => {
            rewrite_pure_calls(left, bindings, uses_scopes, planner, synthetic, pending)?;
            rewrite_pure_calls(right, bindings, uses_scopes, planner, synthetic, pending)?;
        }
        Expr::Ternary { cond, then_expr, else_expr } => {
            rewrite_pure_calls(cond, bindings, uses_scopes, planner, synthetic, pending)?;
            rewrite_pure_calls(then_expr, bindings, uses_scopes, planner, synthetic, pending)?;
            rewrite_pure_calls(else_expr, bindings, uses_scopes, planner, synthetic, pending)?;
        }
        Expr::Index { expr, index, .. } => {
            rewrite_pure_calls(expr, bindings, uses_scopes, planner, synthetic, pending)?;
            rewrite_pure_calls(index, bindings, uses_scopes, planner, synthetic, pending)?;
        }
        Expr::Call { expr, args } => {
            rewrite_pure_calls(expr, bindings, uses_scopes, planner, synthetic, pending)?;
            for a in args {
                rewrite_pure_calls(a, bindings, uses_scopes, planner, synthetic, pending)?;
            }
        }
        Expr::Struct { fields, .. } => {
            for f in fields {
                rewrite_pure_calls(&mut f.value, bindings, uses_scopes, planner, synthetic, pending)?;
            }
        }
        Expr::Bind { init, body, .. } => {
            rewrite_pure_calls(init, bindings, uses_scopes, planner, synthetic, pending)?;
            rewrite_pure_calls(body, bindings, uses_scopes, planner, synthetic, pending)?;
        }
        _ => {}
    }
    Ok(())
}

/// Evaluate a pure-call input expression, turning direct nested pure calls into `{ "$ref": "pM" }`
/// for 1-round-trip Cap'n Web pipelining! Returns `Ok(None)` if an intermediate CEL computation
/// requires waiting for the next wave.
fn eval_input_with_refs(
    e: &SpannedExpr,
    bindings: &BTreeMap<String, Json>,
    uses_scopes: &BTreeSet<String>,
    planner: &mut GatherPlanner,
    synthetic: &mut BTreeMap<String, Json>,
    pending: &mut bool,
) -> Result<Option<Json>, String> {
    // Direct nested pure call -> resolve from memo or pipeline via { "$ref": "pM" }!
    if let Some((scope, tool)) = as_pure_call(e, uses_scopes) {
        let Expr::Call { args, .. } = &e.node else { unreachable!() };
        let inner_input = match args.first() {
            None => Json::Object(serde_json::Map::new()),
            Some(arg) => match eval_input_with_refs(arg, bindings, uses_scopes, planner, synthetic, pending)? {
                Some(v) => v,
                None => return Ok(None),
            },
        };
        let key = format!("{scope}.{tool}:{}", canonical_json(&inner_input));
        if let Some(res) = planner.memo.get(&key) {
            return match res {
                Ok(val) => Ok(Some(val.clone())),
                Err(err) => Err(err.clone()),
            };
        }
        let pid = planner.alloc_call(&scope, &tool, inner_input)?;
        *pending = true;
        return Ok(Some(json!({ "$ref": pid })));
    }

    match &e.node {
        Expr::Map(entries) => {
            let mut obj = serde_json::Map::new();
            for entry in entries {
                let k = match eval_input_with_refs(&entry.key, bindings, uses_scopes, planner, synthetic, pending)? {
                    Some(Json::String(s)) => s,
                    Some(other) => other.to_string(),
                    None => return Ok(None),
                };
                let Some(v) = eval_input_with_refs(&entry.value, bindings, uses_scopes, planner, synthetic, pending)? else {
                    return Ok(None);
                };
                obj.insert(k, v);
            }
            Ok(Some(Json::Object(obj)))
        }
        Expr::List(items) => {
            let mut arr = Vec::with_capacity(items.len());
            for item in items {
                let Some(v) = eval_input_with_refs(&item.expr, bindings, uses_scopes, planner, synthetic, pending)? else {
                    return Ok(None);
                };
                arr.push(v);
            }
            Ok(Some(Json::Array(arr)))
        }
        _ => {
            // General CEL sub-expression (e.g. `bars.body.map(b, b.close)` or `period`).
            let mut cloned = e.clone();
            let mut sub_pending = false;
            rewrite_pure_calls(&mut cloned, bindings, uses_scopes, planner, synthetic, &mut sub_pending)?;
            if sub_pending {
                *pending = true;
                return Ok(None);
            }
            let mut merged = bindings.clone();
            merged.extend(synthetic.clone());
            let val = run_ast(&cloned, "<input>", &merged, Wants::Any)?;
            Ok(Some(val))
        }
    }
}

fn as_pure_call(e: &SpannedExpr, uses_scopes: &BTreeSet<String>) -> Option<(String, String)> {
    let Expr::Call { expr, .. } = &e.node else { return None };
    let Expr::Member { expr: target, field, .. } = &expr.node else { return None };
    let Expr::Ident(scope) = &target.node else { return None };
    if uses_scopes.contains(scope) {
        Some((scope.clone(), field.clone()))
    } else {
        None
    }
}

/// Evaluate a pure `SpannedExpr` (with zero remaining external calls) via `cel-core`.
pub fn run_ast(expr: &SpannedExpr, source: &str, bindings: &BTreeMap<String, Json>, wants: Wants) -> Result<Json, String> {
    let env = base();
    let ast = cel_core::Ast::new_unchecked(expr.clone(), source.to_string());
    let program = env.program(&ast).map_err(|e| e.to_string())?;
    let mut act = MapActivation::new();
    for (k, v) in bindings {
        act.insert(k.clone(), to_value(v));
    }
    let val = program.eval(&act);
    if let Value::Error(e) = &val {
        return Err(e.to_string());
    }
    let ok = match wants {
        Wants::Bool => matches!(val, Value::Bool(_)),
        Wants::Number => matches!(val, Value::Int(_) | Value::UInt(_) | Value::Double(_)),
        Wants::Any => true,
    };
    if !ok {
        return Err(format!("expected {:?}, got {}", wants, kind_name(&val)));
    }
    from_value(&val)
}

/// Evaluate a standalone threshold formula (for `composer_threshold`).
pub fn eval_threshold(formula: &str, facts: &BTreeMap<String, Json>) -> Result<Json, String> {
    let ast = parse_expr(formula).map_err(|e| format!("it doesn't parse: {e}"))?;
    if calls_dyn(&ast) {
        return Err("it calls dyn()".into());
    }
    let reads = free_vars(&ast);
    if let Some(missing) = reads.iter().find(|n| !facts.contains_key(*n)) {
        return Err(format!("no fact {missing}"));
    }
    run_ast(&ast, formula, facts, Wants::Bool).map_err(|e| {
        let lower = e.to_lowercase();
        if lower.contains("expected bool") {
            format!("it answered non-bool: {e}")
        } else if lower.contains("undeclared") || lower.contains("not defined") || lower.contains("no such") || lower.contains("unknown function") {
            format!("undeclared reference: {e}")
        } else {
            e
        }
    })
}

fn kind_name(v: &Value) -> &'static str {
    match v {
        Value::Bool(_) => "bool",
        Value::Int(_) | Value::UInt(_) | Value::Double(_) => "number",
        Value::String(_) => "string",
        Value::List(_) => "list",
        Value::Map(_) => "map",
        Value::Null => "null",
        _ => "other",
    }
}

fn to_value(j: &Json) -> Value {
    match j {
        Json::Null => Value::Null,
        Json::Bool(b) => Value::Bool(*b),
        Json::Number(n) => Value::Double(n.as_f64().unwrap_or(f64::NAN)),
        Json::String(s) => Value::from(s.as_str()),
        Json::Array(a) => Value::list(a.iter().map(to_value)),
        Json::Object(o) => Value::map(o.iter().map(|(k, v)| (k.as_str(), to_value(v)))),
    }
}

fn from_value(v: &Value) -> Result<Json, String> {
    Ok(match v {
        Value::Null => Json::Null,
        Value::Bool(b) => Json::Bool(*b),
        Value::Int(i) => Json::from(*i),
        Value::UInt(u) => Json::from(*u),
        Value::Double(f) => serde_json::Number::from_f64(*f)
            .map(Json::Number)
            .ok_or_else(|| "non-finite number".to_string())?,
        Value::String(s) => Json::String(s.to_string()),
        Value::List(l) => Json::Array(l.iter().map(from_value).collect::<Result<_, _>>()?),
        Value::Map(m) => Json::Object(
            m.iter()
                .map(|(k, v)| {
                    let ks = match k.to_value() {
                        Value::String(s) => s.to_string(),
                        other => format!("{other}"),
                    };
                    Ok((ks, from_value(v)?))
                })
                .collect::<Result<_, String>>()?,
        ),
        other => return Err(format!("value of kind {} has no JSON representation", kind_name(other))),
    })
}

fn fail(why: &str) -> Value {
    Value::Error(Arc::new(cel_core::EvalError::new(cel_core::EvalErrorKind::Internal, why)))
}

fn as_f64(v: &Value) -> Option<f64> {
    match v {
        Value::Double(d) => Some(*d),
        Value::Int(i) => Some(*i as f64),
        Value::UInt(u) => Some(*u as f64),
        _ => None,
    }
}

fn numbers(v: &Value) -> Option<Vec<f64>> {
    match v {
        Value::List(l) => l.iter().map(as_f64).collect(),
        _ => None,
    }
}

pub fn exact(f: f64, i: i64) -> Option<std::cmp::Ordering> {
    use std::cmp::Ordering::*;
    if !f.is_finite() {
        return if f.is_nan() {
            None
        } else if f > 0.0 {
            Some(Greater)
        } else {
            Some(Less)
        };
    }
    if f >= 9_223_372_036_854_775_808.0 {
        return Some(Greater);
    }
    if f < -9_223_372_036_854_775_808.0 {
        return Some(Less);
    }
    let whole = f.trunc() as i64;
    Some(match whole.cmp(&i) {
        Equal if f > whole as f64 => Greater,
        Equal if f < whole as f64 => Less,
        o => o,
    })
}

fn base() -> Env {
    let list = CelType::list(CelType::Double);
    let fold_fn = |name: &'static str, f: fn(f64, f64) -> f64, from: Option<f64>| {
        let imp_list = move |a: &[Value]| match numbers(&a[0]) {
            Some(xs) => match xs.into_iter().fold(from, |acc, x| Some(acc.map_or(x, |a| f(a, x)))) {
                Some(r) => Value::Double(r),
                None => fail(&format!("{name} of empty list")),
            },
            None => fail(&format!("{name} takes a list of numbers")),
        };
        let imp_pair = move |a: &[Value]| match (as_f64(&a[0]), as_f64(&a[1])) {
            (Some(x), Some(y)) => Value::Double(f(x, y)),
            _ => fail(&format!("{name} takes two numbers")),
        };
        let mut decl = FunctionDecl::new(name)
            .with_overload(OverloadDecl::function(format!("{name}_list"), vec![list.clone()], CelType::Double).with_impl(imp_list))
            .with_overload(OverloadDecl::method(format!("list_{name}"), vec![list.clone()], CelType::Double).with_impl(imp_list));
        if from.is_none() {
            decl = decl
                .with_overload(OverloadDecl::function(format!("{name}_dd"), vec![CelType::Double, CelType::Double], CelType::Double).with_impl(imp_pair))
                .with_overload(OverloadDecl::function(format!("{name}_ii"), vec![CelType::Int, CelType::Int], CelType::Double).with_impl(imp_pair))
                .with_overload(OverloadDecl::function(format!("{name}_di"), vec![CelType::Double, CelType::Int], CelType::Double).with_impl(imp_pair))
                .with_overload(OverloadDecl::function(format!("{name}_id"), vec![CelType::Int, CelType::Double], CelType::Double).with_impl(imp_pair));
        }
        decl
    };
    let sort = |a: &[Value]| match numbers(&a[0]) {
        Some(mut xs) if xs.iter().all(|x| !x.is_nan()) => {
            xs.sort_by(|a, b| a.partial_cmp(b).expect("no NaN"));
            Value::list(xs)
        }
        _ => fail("sort takes a list of numbers"),
    };
    let flatten = |a: &[Value]| match &a[0] {
        Value::List(l) => Value::list(l.iter().flat_map(|x| match x {
            Value::List(i) => i.to_vec(),
            o => vec![o.clone()],
        })),
        _ => fail("flatten takes a list"),
    };
    let lists = CelType::list(CelType::list(CelType::type_param("T")));
    let mut env = Env::with_standard_library()
        .with_function(fold_fn("sum", |a, b| a + b, Some(0.0)))
        .with_function(fold_fn("min", f64::min, None))
        .with_function(fold_fn("max", f64::max, None))
        .with_function(
            FunctionDecl::new("sort")
                .with_overload(OverloadDecl::function("sort_list", vec![list.clone()], list.clone()).with_impl(sort))
                .with_overload(OverloadDecl::method("list_sort", vec![list.clone()], list.clone()).with_impl(sort)),
        )
        .with_function(
            FunctionDecl::new("flatten")
                .with_overload(OverloadDecl::function("flatten_list", vec![lists.clone()], CelType::list(CelType::type_param("T"))).with_type_params(vec!["T".into()]).with_impl(flatten))
                .with_overload(OverloadDecl::method("list_flatten", vec![lists], CelType::list(CelType::type_param("T"))).with_type_params(vec!["T".into()]).with_impl(flatten)),
        );

    // Mixed (double, int) exact comparisons.
    for (op, keep) in [
        ("_<_", [true, false, false]),
        ("_<=_", [true, true, false]),
        ("_>_", [false, false, true]),
        ("_>=_", [false, true, true]),
        ("_==_", [false, true, false]),
        ("_!=_", [true, false, true]),
    ] {
        let pick = move |o: std::cmp::Ordering| keep[(o as i8 + 1) as usize];
        let nan = op == "_!=_";
        let di = move |a: &[Value]| match (&a[0], &a[1]) {
            (Value::Double(f), Value::Int(i)) => Value::Bool(exact(*f, *i).map_or(nan, pick)),
            _ => fail("compares double with int"),
        };
        let id = move |a: &[Value]| match (&a[0], &a[1]) {
            (Value::Int(i), Value::Double(f)) => Value::Bool(exact(*f, *i).map_or(nan, |o| pick(o.reverse()))),
            _ => fail("compares int with double"),
        };
        env = env.with_function(
            FunctionDecl::new(op)
                .with_overload(OverloadDecl::function(format!("{op}_agx_di"), vec![CelType::Double, CelType::Int], CelType::Bool).with_impl(di))
                .with_overload(OverloadDecl::function(format!("{op}_agx_id"), vec![CelType::Int, CelType::Double], CelType::Bool).with_impl(id)),
        );
    }

    // Allow `double == null` / `double != null` for nullable OrderHandle fields (`entry.slippage != null`).
    for (op, eq) in [("_==_", true), ("_!=_", false)] {
        let cmp = move |a: &[Value]| {
            let is_eq = matches!((&a[0], &a[1]), (Value::Null, Value::Null));
            Value::Bool(if eq { is_eq } else { !is_eq })
        };
        for ty in [CelType::Double, CelType::Int, CelType::String, CelType::Bool] {
            env = env.with_function(
                FunctionDecl::new(op)
                    .with_overload(OverloadDecl::function(format!("{op}_agx_{}_null", ty.display_name()), vec![ty.clone(), CelType::Null], CelType::Bool).with_impl(cmp))
                    .with_overload(OverloadDecl::function(format!("{op}_agx_null_{}", ty.display_name()), vec![CelType::Null, ty], CelType::Bool).with_impl(cmp)),
            );
        }
    }

    env
}

/// Helper to check whether a CEL expression directly checks `handle.state == 'filled'`.
pub fn awaits_handle_filled(expr: &SpannedExpr, handle_var: &str) -> bool {
    match &expr.node {
        Expr::Binary { op: BinaryOp::Eq, left, right } => {
            let is_state = |e: &SpannedExpr| {
                matches!(&e.node, Expr::Member { expr: inner, field, .. } if field == "state" && matches!(&inner.node, Expr::Ident(n) if n == handle_var))
            };
            let is_filled = |e: &SpannedExpr| matches!(&e.node, Expr::String(s) if s == "filled");
            (is_state(left) && is_filled(right)) || (is_filled(left) && is_state(right))
        }
        Expr::Binary { op: BinaryOp::Or | BinaryOp::And, left, right } => {
            awaits_handle_filled(left, handle_var) || awaits_handle_filled(right, handle_var)
        }
        _ => false,
    }
}
