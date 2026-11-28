//! Formulas in CEL (docs/reference/composer/cel.mdx), parsed, checked and run by one engine, cel-core
//! (build plan 6.3c; vendored in `vendor/cel-core`).
//!
//!   compile    once, at save (rule 6): `$("…")` with a literal selector (rule 2; selectors rule 8),
//!              then the names it reads and its cost, from its parsed tree
//!   check      cel-core's type checker, with every name typed from its JSON Schema (types.rs): every name
//!              and field exists, every operator fits its operands, and the answer is the type wanted
//!              (cel "Our three checks")
//!   run        per event (rule 6), on what a formula sees: each connection's four names, `self`, `$()`,
//!              `event`; an answer of the wrong type is can't say (rule 7)
//!
//! `$` isn't a CEL identifier: each `$("…")` is read out before parsing and becomes a name of its own,
//! `__blocks_<n>`, whose value is the blocks that selector finds. A `$` whose argument isn't one string
//! literal is refused.
//!
//! Every number a formula reads is a decimal (rule 9). A whole number written in a formula stays whole:
//! arithmetic with a decimal is refused at save, and a comparison mixes them exactly, by the six comparison
//! operators declared below for (double, int) and (int, double).
//!
//! Spec: docs/reference/composer/cel.mdx; selectors.mdx rule 8; runtime.mdx rule 14.
use crate::types::{Resolver, Types};
use cel_core::{BinaryOp, CelType, CheckErrorKind, CompileError, Env, Expr, FunctionDecl, MapActivation, OverloadDecl, SpannedExpr, UnaryOp, Value};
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
    /// A function connection's input, or a store: whatever it gives.
    Any,
}

/// A formula, compiled.
pub struct Formula {
    pub text: String,
    /// The text with each `$("…")` read out.
    rewritten: String,
    program: cel_core::Program,
    /// The selectors its `$("…")` name, in order: `__blocks_<n>` is the n-th.
    pub selectors: Vec<String>,
    /// The names it reads, each a connection, `self` or `event` (runtime rule 14).
    pub reads: BTreeSet<String>,
    expression: SpannedExpr,
}

impl std::fmt::Debug for Formula {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Formula").field("text", &self.text).field("selectors", &self.selectors).field("reads", &self.reads).finish()
    }
}

/// The formulas a program evaluates, each compiled once and reused (runtime Fields, "Programs"): a formula is compiled
/// at load, or at its first use if load didn't see it, and every later use is the same compiled formula. A compile
/// error is kept too, so a formula that can't compile fails the same way every time.
#[derive(Default)]
pub struct Programs {
    compiled: std::cell::RefCell<BTreeMap<String, Result<std::rc::Rc<Formula>, String>>>,
}

impl Programs {
    /// Compiles `text` now, if it hasn't been: at load, so a formula is compiled once before any pass runs it.
    pub fn preload(&self, text: &str) {
        let _ = self.get(text);
    }

    /// The compiled formula for `text`, compiled now if it hasn't been.
    pub fn get(&self, text: &str) -> Result<std::rc::Rc<Formula>, String> {
        if let Some(found) = self.compiled.borrow().get(text) {
            return found.clone();
        }
        crate::profile::count("compile", 1);
        let made = compile(text).map(std::rc::Rc::new);
        self.compiled.borrow_mut().insert(text.to_string(), made.clone());
        made
    }
}

/// Reads each `$("…")` out of the text, outside its string literals: a literal selector becomes `__blocks_<n>`.
fn take_selectors(text: &str) -> Result<(String, Vec<String>), String> {
    let chars: Vec<char> = text.chars().collect();
    let (mut out, mut found) = (String::new(), Vec::<String>::new());
    let mut i = 0;
    // A string literal from `i`: its end and its value, or None. CEL's quotes, single, double or triple; a
    // raw string, `r"…"`, has no escapes.
    let literal_of = |i: usize, raw: bool| -> Option<(usize, String)> {
        let q = *chars.get(i)?;
        if q != '"' && q != '\'' {
            return None;
        }
        let triple = chars.get(i + 1) == Some(&q) && chars.get(i + 2) == Some(&q);
        let mut j = if triple { i + 3 } else { i + 1 };
        let mut value = String::new();
        while j < chars.len() {
            if chars[j] == '\\' && !raw {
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
    let literal = |i: usize| literal_of(i, false);
    while i < chars.len() {
        let c = chars[i];
        let word_before = i > 0 && (chars[i - 1].is_alphanumeric() || chars[i - 1] == '_');
        if (c == 'r' || c == 'R') && !word_before && matches!(chars.get(i + 1), Some('"' | '\'')) {
            let (end, _) = literal_of(i + 1, true).ok_or("a string is never closed")?;
            out.extend(&chars[i..end]);
            i = end;
            continue;
        }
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

/// The names a formula reads that nothing in it binds: a macro's own variables, such as `b` in `map(b, …)`.
fn free(e: &SpannedExpr, bound: &mut Vec<String>, out: &mut BTreeSet<String>) {
    match &e.node {
        Expr::Ident(name) | Expr::RootIdent(name) => {
            if !bound.contains(name) {
                out.insert(name.clone());
            }
        }
        // A function's name isn't a name it reads.
        Expr::Call { expr, args } => {
            if let Expr::Member { expr: target, .. } = &expr.node {
                free(target, bound, out);
            }
            args.iter().for_each(|a| free(a, bound, out));
        }
        Expr::Comprehension(c) => {
            free(&c.iter_range, bound, out);
            free(&c.accu_init, bound, out);
            let vars = [&c.iter_var, &c.iter_var2, &c.accu_var];
            let n = vars.iter().filter(|v| !v.is_empty()).count();
            bound.extend(vars.iter().filter(|v| !v.is_empty()).map(|v| v.to_string()));
            for x in [&c.loop_condition, &c.loop_step, &c.result] {
                free(x, bound, out);
            }
            bound.truncate(bound.len() - n);
        }
        Expr::Bind { var_name, init, body } => {
            free(init, bound, out);
            bound.push(var_name.clone());
            free(body, bound, out);
            bound.pop();
        }
        _ => kids(e).into_iter().for_each(|k| free(k, bound, out)),
    }
}

/// The functions a formula calls by name, `f(x)` or `x.f()`.
fn calls(e: &SpannedExpr, out: &mut BTreeSet<String>) {
    if let Expr::Call { expr, .. } = &e.node {
        match &expr.node {
            Expr::Ident(name) => {
                out.insert(name.clone());
            }
            Expr::Member { field, .. } => {
                out.insert(field.clone());
            }
            _ => {}
        }
    }
    kids(e).into_iter().for_each(|k| calls(k, out));
}

/// 2^53: past it, a decimal can't hold every whole number, so a comparison mixing the two may be wrong.
const EXACT: u64 = 1 << 53;

/// The first whole-number literal whose magnitude is above 2^53 (rule 9).
fn too_large(e: &SpannedExpr) -> Option<String> {
    let n = match &e.node {
        Expr::Int(i) if i.unsigned_abs() > EXACT => Some(i.to_string()),
        Expr::UInt(u) if *u > EXACT => Some(u.to_string()),
        // `-9007199254740993` is the negation of a literal that doesn't fit: the parser reads it whole.
        _ => None,
    };
    if let Some(n) = n {
        return Some(format!("it writes the whole number {n}, too large to compare exactly: above 2^53 (rule 9)"));
    }
    kids(e).into_iter().find_map(too_large)
}

fn parse(rewritten: &str) -> Result<SpannedExpr, String> {
    let parsed = cel_core::parse(rewritten);
    if let Some(first) = parsed.errors.first() {
        return Err(format!("it doesn't parse: {}", first.message).replace("__blocks_", "$#"));
    }
    parsed.ast.ok_or_else(|| "it doesn't parse".to_string())
}

/// A null object field is absent for `has`, while the value itself stays unchanged.
fn null_aware_has(e: &mut SpannedExpr) {
    match &mut e.node {
        Expr::List(items) => for item in items { null_aware_has(&mut item.expr); },
        Expr::Map(entries) => for entry in entries { null_aware_has(&mut entry.key); null_aware_has(&mut entry.value); },
        Expr::Unary { expr, .. } | Expr::Member { expr, .. } => null_aware_has(expr),
        Expr::Binary { left, right, .. } => { null_aware_has(left); null_aware_has(right); },
        Expr::Ternary { cond, then_expr, else_expr } => { null_aware_has(cond); null_aware_has(then_expr); null_aware_has(else_expr); },
        Expr::Index { expr, index, .. } => { null_aware_has(expr); null_aware_has(index); },
        Expr::Call { expr, args } => { null_aware_has(expr); for arg in args { null_aware_has(arg); } },
        Expr::Struct { type_name, fields } => { null_aware_has(type_name); for field in fields { null_aware_has(&mut field.value); } },
        Expr::Comprehension(c) => { null_aware_has(&mut c.iter_range); null_aware_has(&mut c.accu_init); null_aware_has(&mut c.loop_condition); null_aware_has(&mut c.loop_step); null_aware_has(&mut c.result); },
        Expr::Bind { init, body, .. } => { null_aware_has(init); null_aware_has(body); },
        Expr::MemberTestOnly { expr, .. } => {
            null_aware_has(expr);
            let tested = e.clone();
            let Expr::MemberTestOnly { expr, field } = &tested.node else { unreachable!() };
            let member = SpannedExpr { id: e.id, span: e.span.clone(), node: Expr::Member { expr: expr.clone(), field: field.clone(), optional: false } };
            let null = SpannedExpr { id: e.id, span: e.span.clone(), node: Expr::Null };
            let nonnull = SpannedExpr { id: e.id, span: e.span.clone(), node: Expr::Binary { op: BinaryOp::Ne, left: Box::new(member), right: Box::new(null) } };
            e.node = Expr::Binary { op: BinaryOp::And, left: Box::new(tested), right: Box::new(nonnull) };
        }
        _ => {}
    }
}

/// What one formula reads is compiled once, at save (rule 6).
pub fn compile(text: &str) -> Result<Formula, String> {
    let (rewritten, selectors) = take_selectors(text)?;
    let expression = parse(&rewritten)?;
    if let Some(why) = too_large(&expression) {
        return Err(why);
    }
    let mut reads = BTreeSet::new();
    free(&expression, &mut vec![], &mut reads);
    reads.retain(|n| !n.starts_with("__blocks_"));
    let env = base();
    let mut runtime_expr = expression.clone();
    null_aware_has(&mut runtime_expr);
    let ast = cel_core::Ast::new_unchecked(runtime_expr, rewritten.clone());
    let program = env.program(&ast).map_err(|e| e.to_string())?;
    Ok(Formula { text: text.into(), rewritten, program, selectors, reads, expression })
}

/// How many items a list holds, as far as the save can know: a connection's `last`, a literal's length,
/// the blocks a selector finds, and for an unknown list the room's longest.
fn list_size(e: &SpannedExpr, sizes: &BTreeMap<String, u64>, blocks: &[u64]) -> u64 {
    match &e.node {
        Expr::Member { expr, field, .. } if field == "body" => match &expr.node {
            Expr::Ident(name) => *sizes.get(name).unwrap_or(&UNKNOWN_LIST),
            _ => UNKNOWN_LIST,
        },
        Expr::Ident(name) if name.starts_with("__blocks_") => name["__blocks_".len()..].parse::<usize>().ok().and_then(|n| blocks.get(n)).copied().unwrap_or(UNKNOWN_LIST),
        Expr::List(l) => l.len().max(1) as u64,
        // Two lists joined are as long as both (the master's review 2).
        Expr::Binary { op: cel_core::BinaryOp::Add, left, right } => list_size(left, sizes, blocks).saturating_add(list_size(right, sizes, blocks)),
        // A map or a filter is as long as what it runs over.
        Expr::Comprehension(c) => list_size(&c.iter_range, sizes, blocks),
        Expr::Call { expr, args } => match &expr.node {
            Expr::Member { expr: target, field, .. } if field == "sort" => list_size(target, sizes, blocks),
            Expr::Ident(name) if name == "sort" => args.first().map(|x| list_size(x, sizes, blocks)).unwrap_or(UNKNOWN_LIST),
            // A flattened list is as long as its outer list times its inner ones (the master's review 1).
            Expr::Member { expr: target, field, .. } if field == "flatten" => list_size(target, sizes, blocks).saturating_mul(item_size(target, sizes, blocks)),
            Expr::Ident(name) if name == "flatten" => args.first().map(|x| list_size(x, sizes, blocks).saturating_mul(item_size(x, sizes, blocks))).unwrap_or(UNKNOWN_LIST),
            _ => UNKNOWN_LIST,
        },
        _ => UNKNOWN_LIST,
    }
}

/// How long each item of a list of lists is, as far as the save can know: a literal's longest item, a
/// map's item as its step makes it, else a room's longest.
fn item_size(e: &SpannedExpr, sizes: &BTreeMap<String, u64>, blocks: &[u64]) -> u64 {
    fn one_item(e: &SpannedExpr) -> Option<&SpannedExpr> {
        match &e.node {
            Expr::List(l) if l.len() == 1 => Some(&l[0].expr),
            _ => kids(e).into_iter().find_map(one_item),
        }
    }
    match &e.node {
        Expr::List(l) => l.iter().map(|x| list_size(&x.expr, sizes, blocks)).max().unwrap_or(1),
        Expr::Comprehension(c) => one_item(&c.loop_step).map(|x| list_size(x, sizes, blocks)).unwrap_or(UNKNOWN_LIST),
        _ => UNKNOWN_LIST,
    }
}

/// The formula's size times the sizes of the lists it nests through (rule 8).
fn cost_of(e: &SpannedExpr, sizes: &BTreeMap<String, u64>, blocks: &[u64]) -> u64 {
    match &e.node {
        Expr::Comprehension(c) => {
            let n = list_size(&c.iter_range, sizes, blocks);
            let body = cost_of(&c.loop_condition, sizes, blocks).saturating_add(cost_of(&c.loop_step, sizes, blocks));
            1u64.saturating_add(cost_of(&c.iter_range, sizes, blocks)).saturating_add(cost_of(&c.accu_init, sizes, blocks)).saturating_add(n.saturating_mul(body)).saturating_add(cost_of(&c.result, sizes, blocks))
        }
        _ => kids(e).into_iter().fold(1u64, |t, k| t.saturating_add(cost_of(k, sizes, blocks))),
    }
}

/// A selector occurrence and its literal list index, or an unknown dynamic index.
fn selected_index(e: &SpannedExpr) -> Option<(usize, Option<usize>)> {
    let Expr::Index { expr, index, .. } = &e.node else { return None };
    let Expr::Ident(name) = &expr.node else { return None };
    let selector = name.strip_prefix("__blocks_")?.parse().ok()?;
    let item = match &index.node {
        Expr::Int(i) => usize::try_from(*i).ok(),
        Expr::UInt(i) => usize::try_from(*i).ok(),
        _ => None,
    };
    Some((selector, item))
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
        let env = base();
        called.into_iter().filter(|f| f == "dyn" || !env.functions().contains_key(f)).collect()
    }

    /// Whether something outside its own store gives it a value: it reads a connection, `event`, a block a
    /// selector finds, or a property of `self` that isn't its store, or it tests a field with `has()`.
    pub fn anchored(&self) -> bool {
        fn walk(e: &SpannedExpr) -> bool {
            match &e.node {
                Expr::MemberTestOnly { .. } => true,
                Expr::Member { expr, field, .. } if field != "store" && matches!(&expr.node, Expr::Ident(n) if n == "self") => true,
                _ => kids(e).into_iter().any(walk),
            }
        }
        !self.selectors.is_empty() || self.reads.iter().any(|n| n != "self") || walk(&self.expression)
    }

    /// Store keys read through each selector (including presence tests).
    pub fn selected_store_reads(&self) -> BTreeMap<(usize, Option<usize>), BTreeSet<String>> {
        fn walk(e: &SpannedExpr, out: &mut BTreeMap<(usize, Option<usize>), BTreeSet<String>>) {
            if let Expr::Member { expr, field, .. } | Expr::MemberTestOnly { expr, field } = &e.node {
                if let Expr::Member { expr: target, field: store, .. } = &expr.node {
                    if store == "store" {
                        if let Some(n) = selected_index(target) { out.entry(n).or_default().insert(field.clone()); }
                    }
                }
            }
            kids(e).into_iter().for_each(|child| walk(child, out));
        }
        let mut out = BTreeMap::new();
        walk(&self.expression, &mut out);
        out
    }

    /// Whether a formula can evaluate while the named own-store fields are absent. An explicit
    /// presence test chooses its absent branch; unknown conditions must have two viable branches.
    pub fn starts_without_stores(&self, missing: &BTreeSet<String>, selected: &BTreeMap<(usize, Option<usize>), BTreeSet<String>>) -> bool {
        fn own_store(e: &SpannedExpr) -> bool {
            matches!(&e.node, Expr::Member { expr, field, .. } if field == "store" && matches!(&expr.node, Expr::Ident(n) if n == "self"))
        }
        fn absent(expr: &SpannedExpr, field: &str, missing: &BTreeSet<String>, selected: &BTreeMap<(usize, Option<usize>), BTreeSet<String>>) -> bool {
            if own_store(expr) { return missing.contains(field); }
            if let Expr::Member { expr: target, field: store, .. } = &expr.node {
                if store == "store" {
                    if let Some(index) = selected_index(target) {
                        return selected.get(&index).is_some_and(|keys| keys.contains(field));
                    }
                }
            }
            false
        }
        fn definitely_absent(expr: &SpannedExpr, field: &str, missing: &BTreeSet<String>, selected: &BTreeMap<(usize, Option<usize>), BTreeSet<String>>) -> bool {
            if !absent(expr, field, missing, selected) { return false; }
            if own_store(expr) { return true; }
            matches!(&expr.node, Expr::Member { expr: target, .. } if selected_index(target).is_some_and(|(_, item)| item.is_some()))
        }
        fn safe(e: &SpannedExpr, missing: &BTreeSet<String>, selected: &BTreeMap<(usize, Option<usize>), BTreeSet<String>>) -> bool {
            match &e.node {
                Expr::MemberTestOnly { expr, field } if absent(expr, field, missing, selected) => true,
                Expr::Member { expr, field, .. } if absent(expr, field, missing, selected) => false,
                Expr::Ternary { cond, then_expr, else_expr } => {
                    if let Expr::MemberTestOnly { expr, field } = &cond.node {
                        if definitely_absent(expr, field, missing, selected) {
                            return safe(else_expr, missing, selected);
                        }
                    }
                    if let Expr::Unary { op: cel_core::UnaryOp::Not, expr } = &cond.node {
                        if let Expr::MemberTestOnly { expr, field } = &expr.node {
                            if definitely_absent(expr, field, missing, selected) {
                                return safe(then_expr, missing, selected);
                            }
                        }
                    }
                    safe(cond, missing, selected) && safe(then_expr, missing, selected) && safe(else_expr, missing, selected)
                }
                _ => kids(e).into_iter().all(|child| safe(child, missing, selected)),
            }
        }
        safe(&self.expression, missing, selected)
    }

    /// The names it reads in a store, as `self.store.<key>`: what a store's type waits on (6.3c).
    pub fn own_store_reads(&self) -> BTreeSet<String> {
        fn walk(e: &SpannedExpr, out: &mut BTreeSet<String>) {
            if let Expr::Member { expr, field, .. } = &e.node {
                if let Expr::Member { expr: inner, field: store, .. } = &expr.node {
                    if store == "store" && matches!(&inner.node, Expr::Ident(n) if n == "self") {
                        out.insert(field.clone());
                    }
                }
            }
            kids(e).into_iter().for_each(|k| walk(k, out));
        }
        let mut out = BTreeSet::new();
        walk(&self.expression, &mut out);
        out
    }

    /// Runs it on what it sees: `names` holds each connection's value (its four names), `self` and `event`;
    /// `blocks` the items each of its selectors finds, in order. The answer, or why it can't say (rule 7).
    pub fn run(&self, names: &BTreeMap<String, Json>, blocks: &[Json], wants: Wants) -> Result<Json, String> {
        let refs: BTreeMap<&str, &Json> = names.iter().map(|(name, value)| (name.as_str(), value)).collect();
        self.run_refs(&refs, blocks, wants)
    }

    /// `run`, with the names by reference: only the names it reads are converted, so a name no formula reads costs nothing.
    pub fn run_refs(&self, names: &BTreeMap<&str, &Json>, blocks: &[Json], wants: Wants) -> Result<Json, String> {
        crate::profile::count("run_refs", 1);
        let mut act = crate::profile::span("in", || {
            let mut act = MapActivation::new();
            for name in &self.reads {
                if let Some(value) = names.get(name.as_str()) {
                    act.insert(name.clone(), to_value(value));
                }
            }
            act
        });
        for (n, items) in blocks.iter().enumerate() {
            act.insert(format!("__blocks_{n}"), to_value(items));
        }
        let value = crate::profile::span("eval", || self.program.eval(&act));
        if let Value::Error(e) = &value {
            let said = e.to_string();
            return Err(match said.strip_prefix("no such key: ") {
                Some(field) => format!("it reads {field}, which isn't there"),
                None => said.replace("__blocks_", "$#"),
            });
        }
        let ok = match wants {
            Wants::Bool => matches!(value, Value::Bool(_)),
            Wants::Number => matches!(value, Value::Int(_) | Value::UInt(_) | Value::Double(_)),
            Wants::Any => true,
        };
        if !ok {
            return Err(format!("it answered {}, and {} is wanted here", kind(&value), wanted(wants)));
        }
        crate::profile::span("out", || from_value(&value))
    }

    /// If every occurrence of selector `selector_idx` is indexed by the same literal integer, return that index.
    fn unique_selector_index(&self, selector_idx: usize) -> Option<usize> {
        fn walk(e: &SpannedExpr, target_name: &str, found: &mut Option<Option<usize>>) {
            if let Some((sel, item)) = selected_index(e) {
                if sel == target_name.strip_prefix("__blocks_").and_then(|s| s.parse().ok()).unwrap_or(usize::MAX) {
                    match (*found, item) {
                        (None, Some(i)) => *found = Some(Some(i)),
                        (Some(Some(prev)), Some(i)) if prev == i => {}
                        _ => *found = Some(None),
                    }
                    return;
                }
            }
            if matches!(&e.node, Expr::Ident(n) if n == target_name) {
                *found = Some(None);
                return;
            }
            for k in kids(e) {
                walk(k, target_name, found);
            }
        }
        let mut found = None;
        walk(&self.expression, &format!("__blocks_{selector_idx}"), &mut found);
        found.flatten()
    }

    /// Its type, checked by cel-core with every name it reads typed (types.rs): `names` each connection's
    /// schema and, when given, `self`'s and `event`'s; `blocks` the schema of one item each selector finds.
    /// Why it's refused, if it is.
    pub fn typed(&self, names: &BTreeMap<String, Name>, blocks: &dyn Fn(&str) -> (u64, Json), wants: Wants, types: &Arc<Types>) -> Result<CelType, String> {
        self.typed_at(names, &|s, _| blocks(s), wants, types)
    }

    /// Like `typed`, but `blocks` receives a literal index when the selector only picks one block.
    pub fn typed_at(&self, names: &BTreeMap<String, Name>, blocks: BlocksAt<'_>, wants: Wants, types: &Arc<Types>) -> Result<CelType, String> {
        let ast = self.checked_at(names, blocks, types)?;
        optional_reads(ast.expr(), ast.type_info(), types, &BTreeSet::new())?;
        if mixed_lists(ast.expr(), ast.type_info()) {
            return Err("it mixes types in one list: give every item one type".into());
        }
        let ty = ast.result_type().cloned().unwrap_or(CelType::Dyn);
        if let Some(why) = types.reason(&ty) {
            return Err(why);
        }
        // Dyn never satisfies a wanted type, and a list or map of mixed types read where one is wanted is
        // refused (the master's review 1): nothing could check what it reads.
        if wants != Wants::Any && mixed(ast.expr(), ast.type_info()) {
            return Err("it mixes types in one list or map, so nothing can check what it reads: keep each list or map to one type".into());
        }
        let ok = match wants {
            Wants::Bool => ty == CelType::Bool,
            Wants::Number => matches!(ty, CelType::Double | CelType::Int | CelType::UInt),
            Wants::Any => true,
        };
        if !ok {
            return Err(format!("it answers {}, and {} is wanted here", type_kind(&ty), wanted(wants)));
        }
        Ok(ty)
    }

    /// The schema of a formula's result, retaining schemas for values passed through.
    pub fn output_schema(&self, names: &BTreeMap<String, Name>, blocks: &dyn Fn(&str) -> (u64, Json), wants: Wants, types: &Arc<Types>) -> Result<Json, String> {
        self.output_schema_at(names, &|s, _| blocks(s), wants, types)
    }

    /// Like `output_schema`, but `blocks` receives a literal index when the selector only picks one block.
    pub fn output_schema_at(&self, names: &BTreeMap<String, Name>, blocks: BlocksAt<'_>, wants: Wants, types: &Arc<Types>) -> Result<Json, String> {
        self.typed_at(names, blocks, wants, types)?;
        let ast = self.checked_at(names, blocks, types)?;
        let schema = expression_schema(ast.expr(), ast.type_info(), types);
        let ty = types.of(&schema, "the formula's result");
        if let Some(reason) = types.reason(&ty) { return Err(reason); }
        Ok(schema)
    }

    /// Why a function connection's input doesn't fit its tool's input schema, by type, on every branch it
    /// can take (cel "Our three checks"; connections rule 5), or nothing.
    pub fn input_refused(&self, names: &BTreeMap<String, Name>, blocks: &dyn Fn(&str) -> (u64, Json), schema: &Json) -> Option<String> {
        self.input_refused_at(names, &|s, _| blocks(s), schema)
    }

    /// Like `input_refused`, but `blocks` receives a literal index when the selector only picks one block.
    pub fn input_refused_at(&self, names: &BTreeMap<String, Name>, blocks: BlocksAt<'_>, schema: &Json) -> Option<String> {
        let types = Types::new();
        let ast = match self.checked_at(names, blocks, &types) {
            Ok(a) => a,
            Err(why) => return Some(why),
        };
        // The tool's input schema is read by types.rs, as every name a formula reads is (the master's review 3).
        let wanted = types.of(schema, "the input");
        if let Some(why) = types.reason(&wanted).filter(|_| union_branches(schema).is_none()) {
            return Some(format!("its tool's input schema can't be typed: {why}"));
        }
        fits_type(ast.expr(), ast.type_info(), &types, &wanted, Some(schema), "the input")
    }

    /// The formula checked by cel-core with every name it reads typed.
    fn checked_at(&self, names: &BTreeMap<String, Name>, blocks: BlocksAt<'_>, types: &Arc<Types>) -> Result<cel_core::Ast, String> {
        let mut env = base().with_proto_registry(Arc::new(Resolver(types.clone())));
        for name in &self.reads {
            let schema = match (names.get(name), name.as_str()) {
                (Some(n), _) => n.schema.clone(),
                (None, "self") => block_schema(&serde_json::json!({ "type": "object", "properties": {}, "additionalProperties": false })),
                (None, "event") => event_schema(),
                (None, _) => return Err(format!("it reads {name}, which is no connection here")),
            };
            env = env.with_variable(name.clone(), types.of(&schema, name));
        }
        for (n, s) in self.selectors.iter().enumerate() {
            let item = blocks(s, self.unique_selector_index(n)).1;
            env = env.with_variable(format!("__blocks_{n}"), CelType::list(types.of(&item, &format!("$({s:?})[]"))));
        }
        let ast = env.compile(&self.rewritten).map_err(|e| said(&e, types, &self.text))?;
        narrow_ast(&self.rewritten, ast, &mut env, types, &self.text)
    }
}

/// A stable path for a presence check within this formula.
fn access_path(e: &SpannedExpr) -> Option<String> {
    match &e.node {
        Expr::Ident(n) => Some(n.clone()),
        Expr::Member { expr, field, .. } => Some(format!("{}.{field}", access_path(expr)?)),
        Expr::Index { expr, index, .. } => match &index.node {
            Expr::Int(n) => Some(format!("{}[{n}]", access_path(expr)?)),
            Expr::UInt(n) => Some(format!("{}[{n}u]", access_path(expr)?)),
            Expr::String(n) => Some(format!("{}[{}]", access_path(expr)?, serde_json::json!(n))),
            _ => None,
        },
        _ => None,
    }
}

fn presence_guard(e: &SpannedExpr, positive: bool) -> Option<String> {
    match &e.node {
        Expr::MemberTestOnly { expr, field } if positive => Some(format!("{}.{field}", access_path(expr)?)),
        Expr::Binary { op, left, right } if (*op == BinaryOp::Eq) == positive && matches!(op, BinaryOp::Eq | BinaryOp::Ne) => {
            match (&left.node, &right.node) {
                (_, Expr::String(value)) => Some(format!("{}={}", access_path(left)?, serde_json::json!(value))),
                (Expr::String(value), _) => Some(format!("{}={}", access_path(right)?, serde_json::json!(value))),
                _ => None,
            }
        }
        Expr::Unary { op: UnaryOp::Not, expr } => presence_guard(expr, !positive),
        _ => None,
    }
}

/// A filter preserves only items satisfying its tag check; rebind that check to the next iterator.
fn filter_guards(range: &SpannedExpr, next_var: &str) -> Vec<String> {
    let Expr::Comprehension(c) = &range.node else { return vec![] };
    let Expr::Ternary { cond, then_expr, else_expr } = &c.loop_step.node else { return vec![] };
    let Expr::Binary { op: BinaryOp::Add, left, right } = &then_expr.node else { return vec![] };
    if !matches!(&left.node, Expr::Ident(n) if n == &c.accu_var)
        || !matches!(&else_expr.node, Expr::Ident(n) if n == &c.accu_var)
        || !matches!(&right.node, Expr::List(items) if items.len() == 1 && matches!(&items[0].expr.node, Expr::Ident(n) if n == &c.iter_var)) { return vec![]; }
    fn checks(e: &SpannedExpr, out: &mut Vec<String>) {
        if let Expr::Binary { op: BinaryOp::And, left, right } = &e.node {
            checks(left, out); checks(right, out);
        } else if let Some(g) = presence_guard(e, true) { if g.contains('=') { out.push(g); } }
    }
    let mut found = vec![]; checks(cond, &mut found);
    let prefix = format!("{}.", c.iter_var);
    found.into_iter().filter_map(|g| g.strip_prefix(&prefix).map(|tail| format!("{next_var}.{tail}"))).collect()
}

fn tag_guards(e: &SpannedExpr, positive: bool, out: &mut BTreeMap<String, (String, Json)>) {
    match &e.node {
        Expr::Binary { op: BinaryOp::And, left, right } if positive => {
            tag_guards(left, true, out);
            tag_guards(right, true, out);
        }
        Expr::Binary { op: BinaryOp::Or, left, right } if !positive => {
            tag_guards(left, false, out);
            tag_guards(right, false, out);
        }
        Expr::Unary { op: UnaryOp::Not, expr } => tag_guards(expr, !positive, out),
        Expr::Binary { op, left, right } if (*op == BinaryOp::Eq) == positive && matches!(op, BinaryOp::Eq | BinaryOp::Ne) => {
            let lit = |node: &Expr| -> Option<Json> {
                match node {
                    Expr::String(s) => Some(Json::String(s.clone())),
                    Expr::Bool(b) => Some(Json::Bool(*b)),
                    Expr::Int(i) => Some(Json::from(*i)),
                    Expr::UInt(u) => Some(Json::from(*u)),
                    _ => None,
                }
            };
            let pair = if let Some(v) = lit(&right.node) {
                Some((left.as_ref(), v))
            } else {
                lit(&left.node).map(|v| (right.as_ref(), v))
            };
            if let Some((member, val)) = pair {
                if let Expr::Member { expr: base, field, .. } = &member.node {
                    if let Some(base_path) = access_path(base) {
                        out.insert(base_path, (field.clone(), val));
                    }
                }
            }
        }
        _ => {}
    }
}

fn is_filter_comprehension(e: &SpannedExpr) -> Option<(&cel_core::ComprehensionData, &SpannedExpr)> {
    let Expr::Comprehension(c) = &e.node else { return None };
    let Expr::Ternary { cond, then_expr, else_expr } = &c.loop_step.node else { return None };
    let Expr::Binary { op: BinaryOp::Add, left, right } = &then_expr.node else { return None };
    if !matches!(&left.node, Expr::Ident(n) if n == &c.accu_var)
        || !matches!(&else_expr.node, Expr::Ident(n) if n == &c.accu_var)
        || !matches!(&right.node, Expr::List(items) if items.len() == 1 && matches!(&items[0].expr.node, Expr::Ident(n) if n == &c.iter_var))
    {
        return None;
    }
    Some((c, cond))
}

fn narrow_ast(
    source: &str,
    ast: cel_core::Ast,
    env: &mut cel_core::Env,
    types: &Arc<Types>,
    original_text: &str,
) -> Result<cel_core::Ast, String> {
    fn collect(
        e: &SpannedExpr,
        info: Option<&cel_core::CheckResult>,
        types: &Types,
        guards: &BTreeMap<String, (String, Json)>,
        out: &mut Vec<(std::ops::Range<usize>, String, CelType)>,
    ) {
        if let Some((c, cond)) = is_filter_comprehension(e) {
            let mut fguards = BTreeMap::new();
            tag_guards(cond, true, &mut fguards);
            if let Some((tag, val)) = fguards.get(&c.iter_var) {
                if let Some(CelType::List(inner)) = info.and_then(|i| i.get_type(c.iter_range.id)) {
                    if let CelType::Message(item_msg) = inner.as_ref() {
                        if let Some(branch) = types.narrowed_branch(item_msg, tag, val) {
                            let var = format!("__narrow_{}", out.len());
                            let ty = CelType::list(types.of(&branch, &c.iter_var));
                            out.push((e.span.clone(), var, ty));
                            return;
                        }
                    }
                }
            }
        }
        match &e.node {
            Expr::Binary { op: BinaryOp::And, left, right } => {
                collect(left, info, types, guards, out);
                let mut next = guards.clone();
                tag_guards(left, true, &mut next);
                collect(right, info, types, &next, out);
            }
            Expr::Binary { op: BinaryOp::Or, left, right } => {
                collect(left, info, types, guards, out);
                let mut next = guards.clone();
                tag_guards(left, false, &mut next);
                collect(right, info, types, &next, out);
            }
            Expr::Ternary { cond, then_expr, else_expr } => {
                collect(cond, info, types, guards, out);
                let mut yes = guards.clone();
                let mut no = guards.clone();
                tag_guards(cond, true, &mut yes);
                tag_guards(cond, false, &mut no);
                collect(then_expr, info, types, &yes, out);
                collect(else_expr, info, types, &no, out);
            }
            Expr::Ident(_) | Expr::Member { .. } => {
                if let Some(path) = access_path(e) {
                    if let Some((tag, val)) = guards.get(&path) {
                        if let Some(CelType::Message(msg)) = info.and_then(|i| i.get_type(e.id)) {
                            if let Some(branch) = types.narrowed_branch(msg, tag, val) {
                                let var = format!("__narrow_{}", out.len());
                                let ty = types.of(&branch, &path);
                                out.push((e.span.clone(), var, ty));
                                return;
                            }
                        }
                    }
                }
                for child in kids(e) {
                    collect(child, info, types, guards, out);
                }
            }
            _ => {
                for child in kids(e) {
                    collect(child, info, types, guards, out);
                }
            }
        }
    }

    let mut replacements = vec![];
    collect(ast.expr(), ast.type_info(), types, &BTreeMap::new(), &mut replacements);
    if replacements.is_empty() {
        return Ok(ast);
    }
    let mut rewritten = source.to_string();
    replacements.sort_by_key(|b| std::cmp::Reverse(b.0.start));
    let mut last_start = usize::MAX;
    for (span, var, ty) in replacements {
        if span.end <= last_start && span.end <= rewritten.len() {
            rewritten.replace_range(span.clone(), &var);
            last_start = span.start;
            *env = std::mem::replace(env, base()).with_variable(var, ty);
        }
    }
    env.compile(&rewritten).map_err(|e| said(&e, types, original_text))
}

fn optional_reads(e: &SpannedExpr, info: Option<&cel_core::CheckResult>, types: &Types, guards: &BTreeSet<String>) -> Result<(), String> {
    match &e.node {
        Expr::Comprehension(c) => {
            optional_reads(&c.iter_range, info, types, guards)?;
            optional_reads(&c.accu_init, info, types, guards)?;
            let mut narrowed = guards.clone();
            narrowed.extend(filter_guards(&c.iter_range, &c.iter_var));
            optional_reads(&c.loop_condition, info, types, &narrowed)?;
            optional_reads(&c.loop_step, info, types, &narrowed)?;
            optional_reads(&c.result, info, types, &narrowed)
        }
        Expr::MemberTestOnly { expr, .. } => if access_path(expr).is_some() { Ok(()) } else { optional_reads(expr, info, types, guards) },
        Expr::Binary { op: BinaryOp::And, left, right } | Expr::Binary { op: BinaryOp::Or, left, right } => {
            optional_reads(left, info, types, guards)?;
            let positive = matches!(&e.node, Expr::Binary { op: BinaryOp::And, .. });
            let mut next = guards.clone();
            if let Some(path) = presence_guard(left, positive) { next.insert(path); }
            optional_reads(right, info, types, &next)
        }
        Expr::Ternary { cond, then_expr, else_expr } => {
            optional_reads(cond, info, types, guards)?;
            let mut yes = guards.clone();
            let mut no = guards.clone();
            if let Some(path) = presence_guard(cond, true) { yes.insert(path); }
            if let Some(path) = presence_guard(cond, false) { no.insert(path); }
            optional_reads(then_expr, info, types, &yes)?;
            optional_reads(else_expr, info, types, &no)
        }
        Expr::Member { expr, field, .. } => {
            optional_reads(expr, info, types, guards)?;
            if let Some(CelType::Message(name)) = info.and_then(|i| i.get_type(expr.id)) {
                if let Some((fields, required)) = types.fields_of(name) {
                    let nullable = types.field_schema(name, field).is_some_and(|s| s.get("type").and_then(Json::as_array).is_some_and(|a| a.contains(&Json::from("null"))) || ["anyOf", "oneOf"].iter().any(|k| s.get(k).and_then(Json::as_array).is_some_and(|a| a.iter().any(|x| x.get("type") == Some(&Json::from("null"))))));
                    let disagreeing = types.is_disagreeing(name, field);
                    if fields.contains(field) && (!required.contains(field) || nullable || disagreeing) {
                        let path = access_path(e).unwrap_or_else(|| field.clone());
                        let tagged = types.tag_for_field(name, field).is_some_and(|(tag, values)| {
                            access_path(expr).is_some_and(|base| values.iter().any(|value| guards.contains(&format!("{base}.{tag}={value}"))))
                        });
                        let guarded = !disagreeing && (guards.contains(&path) || guards.iter().any(|g| g.starts_with(&path) && g.as_bytes().get(path.len()) == Some(&b'.')));
                        if !guarded && !tagged { return Err(format!("it reads optional {path}: check has({path}) or its tag first in this formula")); }
                    }
                }
            }
            Ok(())
        }
        _ => { for child in kids(e) { optional_reads(child, info, types, guards)?; } Ok(()) }
    }
}

/// Trace fixed record fields and source field accesses before falling back to CEL's type.
fn expression_schema(e: &SpannedExpr, info: Option<&cel_core::CheckResult>, types: &Types) -> Json {
    let fallback = || info.and_then(|i| i.get_type(e.id)).map(|t| crate::types::schema_of(t, types))
        .unwrap_or_else(|| serde_json::json!({ crate::types::REFUSED: "an untyped expression" }));
    match &e.node {
        Expr::Member { expr, field, .. } => {
            if let Some(CelType::Message(name)) = info.and_then(|i| i.get_type(expr.id)) {
                if let Some(schema) = types.field_schema(name, field) { return schema; }
            }
            fallback()
        }
        Expr::Call { expr, args } if args.is_empty() => {
            if let Expr::Member { expr: list, field, .. } = &expr.node {
                if field == "sort" { return expression_schema(list, info, types); }
            }
            fallback()
        }
        Expr::Comprehension(c) => {
            if let Expr::Binary { right, .. } = &c.loop_step.node {
                if let Expr::List(items) = &right.node {
                    if items.len() == 1 {
                        return serde_json::json!({"type":"array", "items":expression_schema(&items[0].expr, info, types)});
                    }
                }
            }
            fallback()
        }
        Expr::Ternary { then_expr, else_expr, .. } => {
            let yes = expression_schema(then_expr, info, types);
            let no = expression_schema(else_expr, info, types);
            if yes == no { yes } else { serde_json::json!({"oneOf":[yes, no]}) }
        }
        Expr::Map(entries) => {
            let mut fields = serde_json::Map::new();
            for entry in entries {
                let Expr::String(key) = &entry.key.node else { return fallback() };
                let field_schema = match &entry.value.node {
                    Expr::String(value) => serde_json::json!({"type":"string", "const":value}),
                    _ => expression_schema(&entry.value, info, types),
                };
                fields.insert(key.clone(), field_schema);
            }
            let required: Vec<String> = fields.keys().cloned().collect();
            serde_json::json!({"type":"object", "properties":fields, "required":required, "additionalProperties":false})
        }
        _ => fallback(),
    }
}

fn mixed_lists(e: &SpannedExpr, info: Option<&cel_core::CheckResult>) -> bool {
    let here = matches!(&e.node, Expr::List(items) if !items.is_empty())
        && matches!(info.and_then(|i| i.get_type(e.id)), Some(CelType::List(item)) if **item == CelType::Dyn);
    here || kids(e).into_iter().any(|child| mixed_lists(child, info))
}

/// Whether a list or map literal in it holds mixed types: its type, as the checker gives it, holds dyn.
fn mixed(e: &SpannedExpr, info: Option<&cel_core::CheckResult>) -> bool {
    let dyn_in = |t: &CelType| match t {
        CelType::List(x) => **x == CelType::Dyn,
        CelType::Map(_, v) => **v == CelType::Dyn,
        _ => false,
    };
    // An empty literal, such as the list a macro starts from, holds nothing to mix.
    let filled = match &e.node {
        Expr::List(l) => !l.is_empty(),
        Expr::Map(m) => !m.is_empty(),
        _ => false,
    };
    let here = filled && info.and_then(|i| i.get_type(e.id)).is_some_and(dyn_in);
    here || kids(e).into_iter().any(|k| mixed(k, info))
}

/// Why a value of this expression doesn't fit a JSON Schema, by its type, following each branch of a
/// ternary and each field of a map literal, or nothing.
fn fits_type(e: &SpannedExpr, info: Option<&cel_core::CheckResult>, types: &Types, wanted: &CelType, schema: Option<&Json>, at: &str) -> Option<String> {
    // A ternary and a map literal are walked for a better reason: which branch, which field.
    if let Expr::Ternary { then_expr, else_expr, .. } = &e.node {
        return fits_type(then_expr, info, types, wanted, schema, at).or_else(|| fits_type(else_expr, info, types, wanted, schema, at));
    }
    // A union of different types in an input fits if its value fits any branch (the manager's review of
    // review 3). A formula reading such a value is still refused: CEL can't type it.
    if let Some(branches) = schema.and_then(union_branches) {
        let mut first = None;
        for b in &branches {
            let w = types.of(b, at);
            let why = fits_type(e, info, types, &w, Some(b), at)?;
            first = first.or(Some(why));
        }
        return Some(format!("{at} fits none of the types its tool takes: {}", first.unwrap_or_default()));
    }
    // An empty list has no items to be wrong (the master's review 3).
    if matches!(&e.node, Expr::List(l) if l.is_empty()) && matches!(wanted, CelType::List(_)) {
        return None;
    }
    if let Some(why) = schema.and_then(|s| literal_in(e, s, at)) {
        return Some(why);
    }
    if let (Expr::Map(entries), CelType::Message(wm)) = (&e.node, wanted) {
        let mut given = BTreeSet::new();
        for entry in entries {
            let Expr::String(key) = &entry.key.node else { return Some(format!("{at} has a key that isn't written as text, so its fields can't be checked")) };
            given.insert(key.clone());
            match types.field(wm, key) {
                Some(fty) => {
                    if let Some(why) = fits_type(&entry.value, info, types, &fty, types.field_schema(wm, key).as_ref(), &format!("{at}'s {key}")) {
                        return Some(why);
                    }
                }
                // An extra key is allowed unless the schema closes the object (the master's review 3).
                None if types.closed(wm) => return Some(format!("{at} gives {key}, which its tool doesn't take")),
                None => {}
            }
        }
        let required = types.fields_of(wm).map(|f| f.1).unwrap_or_default();
        let missing: Vec<&String> = required.iter().filter(|k| !given.contains(*k)).collect();
        return (!missing.is_empty()).then(|| format!("{at} leaves out {}, which its tool needs", missing.iter().map(|k| k.as_str()).collect::<Vec<_>>().join(", ")));
    }
    if let (Expr::Map(entries), CelType::Map(_, w)) = (&e.node, wanted) {
        return entries.iter().find_map(|x| fits_type(&x.value, info, types, w, None, &format!("{at}'s values")));
    }
    // Anything else, by the checker's type of the whole expression.
    let ty = info.and_then(|i| i.get_type(e.id)).cloned().unwrap_or(CelType::Dyn);
    fits_ty(&ty, wanted, types, at)
}

/// The branches of a union of different types: `anyOf`, `oneOf`, or a `type` list, `null` left out, when
/// more than one type is left. A union of one type is typed by types.rs as that type.
fn union_branches(schema: &Json) -> Option<Vec<Json>> {
    let branches: Vec<Json> = if let Some(b) = schema.get("anyOf").or_else(|| schema.get("oneOf")).and_then(Json::as_array) {
        b.iter().filter(|x| x.get("type") != Some(&Json::from("null"))).cloned().collect()
    } else {
        let kinds = schema.get("type").and_then(Json::as_array)?;
        kinds.iter().filter(|k| k.as_str() != Some("null")).map(|k| {
            let mut one = schema.clone();
            one["type"] = k.clone();
            one
        }).collect()
    };
    let kind = |b: &Json| b.get("type").map(|t| t.to_string()).unwrap_or_else(|| b.to_string());
    let first = branches.first().map(kind);
    (branches.len() > 1 && branches.iter().any(|b| Some(kind(b)) != first)).then_some(branches)
}

/// A literal where the schema lists its values (`enum`, `const`) must be one of them.
fn literal_in(e: &SpannedExpr, schema: &Json, at: &str) -> Option<String> {
    let values = schema.get("enum").and_then(Json::as_array).cloned().or_else(|| schema.get("const").map(|c| vec![c.clone()]))?;
    let given = match &e.node {
        Expr::Int(i) => Json::from(*i),
        Expr::UInt(u) => Json::from(*u),
        Expr::Float(f) => Json::from(*f),
        Expr::String(t) => Json::from(t.clone()),
        Expr::Bool(b) => Json::from(*b),
        _ => return None,
    };
    let same = |v: &Json| v.as_f64().zip(given.as_f64()).map_or(*v == given, |(a, b)| a == b);
    (!values.iter().any(same)).then(|| format!("{at} is {given}, which isn't one of {}", Json::Array(values.clone())))
}

/// Why a value of the type `given` doesn't fit the type `wanted`, both made by types.rs: a list's items, and
/// an object's fields, recursively. A field counts as given only if its own schema requires it.
fn fits_ty(given: &CelType, wanted: &CelType, types: &Types, at: &str) -> Option<String> {
    let number = |t: &CelType| matches!(t, CelType::Double | CelType::Int | CelType::UInt);
    match (wanted, given) {
        // An empty list's items have no type, so they fit any (the master's review 3).
        (_, CelType::TypeVar(_) | CelType::TypeParam(_)) => None,
        (_, CelType::Dyn) => Some(format!("{at}'s type can't be known at save, so it can't be checked against its tool's")),
        (w, g) if number(w) && number(g) => None,
        (CelType::String, CelType::String) | (CelType::Bool, CelType::Bool) | (CelType::Null, CelType::Null) => None,
        (CelType::List(w), CelType::List(g)) => fits_ty(g, w, types, &format!("{at}'s items")),
        (CelType::Message(wm), CelType::Message(gm)) => {
            let (wanted_fields, wanted_required) = types.fields_of(wm).unwrap_or_default();
            let (given_fields, given_required) = types.fields_of(gm).unwrap_or_default();
            for f in &wanted_required {
                if !given_fields.contains(f) {
                    return Some(format!("{at} leaves out {f}, which its tool needs"));
                }
                if !given_required.contains(f) {
                    return Some(format!("{at}'s {f} may be missing, since its own schema doesn't require it, and its tool needs it"));
                }
            }
            for f in &given_fields {
                if wanted_fields.contains(f) {
                    let g = types.field(gm, f).unwrap_or(CelType::Dyn);
                    let here = format!("{at}'s {f}");
                    let why = match types.field_schema(wm, f).as_ref().and_then(union_branches) {
                        Some(branches) => (!branches.iter().any(|b| fits_ty(&g, &types.of(b, &here), types, &here).is_none())).then(|| format!("{here} fits none of the types its tool takes")),
                        None => fits_ty(&g, &types.field(wm, f).unwrap_or(CelType::Dyn), types, &here),
                    };
                    if why.is_some() {
                        return why;
                    }
                } else if types.closed(wm) {
                    return Some(format!("{at} gives {f}, which its tool doesn't take"));
                }
            }
            None
        }
        // A map's keys aren't known by its type, so the fields its tool needs can't be checked.
        (CelType::Message(wm), CelType::Map(..)) => {
            let required = types.fields_of(wm).map(|f| f.1).unwrap_or_default();
            (!required.is_empty()).then(|| format!("{at} is an object whose fields can't be known at save: write it as a map literal, {{'field': …}}"))
        }
        (CelType::Map(_, w), CelType::Message(gm)) => types.fields_of(gm).unwrap_or_default().0.iter().find_map(|f| fits_ty(&types.field(gm, f).unwrap_or(CelType::Dyn), w, types, &format!("{at}'s {f}"))),
        (CelType::Map(_, w), CelType::Map(_, v)) => fits_ty(v, w, types, &format!("{at}'s values")),
        (w, g) => Some(format!("{at} is {}, and its tool takes {}", type_kind(g), type_kind(w))),
    }
}

fn wanted(w: Wants) -> &'static str {
    match w {
        Wants::Bool => "true or false",
        Wants::Number => "a number",
        Wants::Any => "anything",
    }
}

fn type_kind(t: &CelType) -> &'static str {
    match t {
        CelType::Bool => "true or false",
        CelType::Int | CelType::UInt | CelType::Double => "a number",
        CelType::String => "text",
        CelType::List(_) => "a list",
        CelType::Map(_, _) | CelType::Message(_) => "an object",
        CelType::Null => "null",
        _ => "something else",
    }
}

/// A checker's refusal in our words, naming the path it reads rather than a type's inner name.
fn said(e: &CompileError, types: &Types, text: &str) -> String {
    let errors = match e {
        CompileError::Check(errors) => errors,
        other => return other.to_string().replace("__blocks_", "$#"),
    };
    let Some(first) = errors.first() else { return e.to_string() };
    let named = |t: &CelType| match t {
        CelType::Message(n) => types.path_of(n).unwrap_or_else(|| n.to_string()),
        other => other.display_name(),
    };
    let arithmetic = |f: &str| matches!(f, "_+_" | "_-_" | "_*_" | "_/_" | "_%_" | "-_");
    let ordering = |f: &str| matches!(f, "_<_" | "_<=_" | "_>_" | "_>=_");
    match &first.kind {
        CheckErrorKind::UndefinedField { type_name, field } => types.reason_in(type_name).unwrap_or_else(|| {
            let of = types.path_of(type_name).unwrap_or_else(|| type_name.clone());
            if matches!(field.as_str(), "range" | "latest")
                && types.fields_of(type_name).is_some_and(|(f, _)| ["body", "as_of", "age"].iter().all(|k| f.iter().any(|x| x == k)))
            {
                return format!("it reads {field}, which is gone: read body instead");
            }
            format!("it reads {field}, which is no field of {of}")
        }),
        CheckErrorKind::NoMatchingOverload { function, arg_types } => {
            if let Some(why) = arg_types.iter().find_map(|t| types.reason(t)) {
                return why;
            }
            let number = |t: &CelType| matches!(t, CelType::Double | CelType::Int | CelType::UInt);
            let numeric = arithmetic(function) || ordering(function);
            if numeric && arg_types.iter().any(|t| matches!(t, CelType::List(_))) {
                "it reads a list where a number is expected (connections rule 3)".into()
            } else if numeric && arg_types.iter().any(|t| matches!(t, CelType::Map(..) | CelType::Message(_))) {
                "it reads an object where a number is expected (connections rule 3)".into()
            } else if numeric && arg_types.contains(&CelType::String) && arg_types.iter().any(number) {
                "it reads text where a number is expected (connections rule 3)".into()
            } else if arithmetic(function) && arg_types.contains(&CelType::Int) && arg_types.contains(&CelType::Double) && text.contains("size(") {
                "size() is a whole number: write double(size(…)) (rule 9)".into()
            } else if function == "@in" && matches!(arg_types.as_slice(), [CelType::Double, CelType::List(x)] if **x == CelType::Int) {
                "it looks for a decimal among whole numbers: write 1.0, 2.0 for 1, 2 (rule 9)".into()
            } else if arithmetic(function) && arg_types.contains(&CelType::Int) && arg_types.contains(&CelType::Double) {
                "it mixes a whole number with a decimal in arithmetic, which CEL doesn't do: write a whole number as a decimal, such as 2.0 for 2 (rule 9)".into()
            } else if matches!(function.as_str(), "_&&_" | "_||_" | "!_") {
                let not: Vec<&str> = arg_types.iter().filter(|t| !matches!(t, CelType::Bool | CelType::Dyn)).map(type_kind).collect();
                format!("it joins {} with {}, which takes true or false", not.join(" and "), function.trim_matches('_').replace('_', ""))
            } else {
                let given: Vec<String> = arg_types.iter().map(named).collect();
                format!("{} can't take {}", function.trim_matches('_').replace('_', " "), given.join(" and "))
            }
        }
        CheckErrorKind::UndeclaredReference { name, .. } => format!("it reads {name}, which is no connection here"),
        _ => {
            let text = first.to_string();
            let named = types.reason_in(&text);
            named.unwrap_or_else(|| text.replace("__blocks_", "$#"))
        }
    }
}

fn kind(v: &Value) -> &'static str {
    match v {
        Value::Bool(_) => "true or false",
        Value::Int(_) | Value::UInt(_) | Value::Double(_) => "a number",
        Value::String(_) => "text",
        Value::List(_) => "a list",
        Value::Map(_) => "an object",
        Value::Null => "null",
        _ => "something else",
    }
}

/// Every number as a decimal (rule 9): JSON writes `100.0` as `100`.
pub fn decimal(v: &Json) -> Json {
    match v {
        Json::Number(n) => n.as_f64().and_then(serde_json::Number::from_f64).map(Json::Number).unwrap_or(Json::Null),
        Json::Array(a) => Json::Array(a.iter().map(decimal).collect()),
        Json::Object(o) => Json::Object(o.iter().map(|(k, v)| (k.clone(), decimal(v))).collect()),
        other => other.clone(),
    }
}

/// A JSON value as CEL sees it, every number a decimal (rule 9).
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
        Value::Double(f) => serde_json::Number::from_f64(*f).map(Json::Number).ok_or("it answered a number that isn't finite")?,
        Value::String(s) => Json::String(s.to_string()),
        Value::List(l) => Json::Array(l.iter().map(from_value).collect::<Result<_, _>>()?),
        Value::Map(m) => Json::Object(m.iter().map(|(k, v)| Ok((match k.to_value() { Value::String(s) => s.to_string(), other => format!("{other}") }, from_value(v)?))).collect::<Result<_, String>>()?),
        other => return Err(format!("it answered {}, which has no JSON", kind(other))),
    })
}

// ── The five list functions (rule 1), and rule 9's exact comparisons ──

fn fail(why: &str) -> Value {
    Value::Error(Arc::new(cel_core::EvalError::new(cel_core::EvalErrorKind::Internal, why)))
}

fn numbers(v: &Value) -> Option<Vec<f64>> {
    match v {
        Value::List(l) => l.iter().map(|x| match x { Value::Double(d) => Some(*d), Value::Int(i) => Some(*i as f64), Value::UInt(u) => Some(*u as f64), _ => None }).collect(),
        _ => None,
    }
}

/// A whole number against a decimal, exactly: `9007199254740993 > 9007199254740992.0` is true, though
/// the whole number as a decimal would be equal. None for NaN and the infinities.
pub fn exact(f: f64, i: i64) -> Option<std::cmp::Ordering> {
    use std::cmp::Ordering::*;
    if !f.is_finite() {
        return if f.is_nan() { None } else if f > 0.0 { Some(Greater) } else { Some(Less) };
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

/// Why the functions a formula calls aren't offered (rule 1). `dyn()` is CEL's, but it turns the checks off.
pub fn not_offered(unknown: &[String]) -> String {
    if unknown.iter().any(|f| f == "dyn") {
        return "it calls dyn(), which turns the type checks off, so it isn't offered (rule 1)".into();
    }
    format!("it calls {}, which CEL doesn't have: only standard CEL, $() and {} (rule 1)", unknown.join(", "), ADDED.join(", "))
}

/// The standard library, the five list functions and the mixed comparisons: what every formula is
/// checked and run with.
fn base() -> Env {
    let list = CelType::list(CelType::Double);
    let fold = |name: &'static str, f: fn(f64, f64) -> f64, from: Option<f64>| {
        let imp = move |a: &[Value]| match numbers(&a[0]) {
            Some(xs) => match xs.into_iter().fold(from, |acc, x| Some(acc.map_or(x, |a| f(a, x)))) {
                Some(r) => Value::Double(r),
                None => fail(&format!("{name} of an empty list")),
            },
            None => fail(&format!("{name} takes a list of numbers")),
        };
        FunctionDecl::new(name)
            .with_overload(OverloadDecl::function(format!("{name}_list"), vec![list.clone()], CelType::Double).with_impl(imp))
            .with_overload(OverloadDecl::method(format!("list_{name}"), vec![list.clone()], CelType::Double).with_impl(imp))
    };
    let sort = |a: &[Value]| match numbers(&a[0]) {
        Some(mut xs) if xs.iter().all(|x| !x.is_nan()) => {
            xs.sort_by(|a, b| a.partial_cmp(b).expect("no NaN"));
            Value::list(xs)
        }
        _ => fail("sort takes a list of numbers"),
    };
    let flatten = |a: &[Value]| match &a[0] {
        Value::List(l) => Value::list(l.iter().flat_map(|x| match x { Value::List(i) => i.to_vec(), o => vec![o.clone()] })),
        _ => fail("flatten takes a list"),
    };
    let lists = CelType::list(CelType::list(CelType::type_param("T")));
    let mut env = Env::with_standard_library()
        .with_function(fold("sum", |a, b| a + b, Some(0.0)))
        .with_function(fold("min", f64::min, None))
        .with_function(fold("max", f64::max, None))
        .with_function(FunctionDecl::new("sort")
            .with_overload(OverloadDecl::function("sort_list", vec![list.clone()], list.clone()).with_impl(sort))
            .with_overload(OverloadDecl::method("list_sort", vec![list.clone()], list.clone()).with_impl(sort)))
        .with_function(FunctionDecl::new("flatten")
            .with_overload(OverloadDecl::function("flatten_list", vec![lists.clone()], CelType::list(CelType::type_param("T"))).with_type_params(vec!["T".into()]).with_impl(flatten))
            .with_overload(OverloadDecl::method("list_flatten", vec![lists], CelType::list(CelType::type_param("T"))).with_type_params(vec!["T".into()]).with_impl(flatten)));
    // Rule 9: a comparison mixes a whole number and a decimal, exactly.
    for (op, keep) in [("_<_", [true, false, false]), ("_<=_", [true, true, false]), ("_>_", [false, false, true]), ("_>=_", [false, true, true]), ("_==_", [false, true, false]), ("_!=_", [true, false, true])] {
        let pick = move |o: std::cmp::Ordering| keep[(o as i8 + 1) as usize];
        let nan = op == "_!=_";
        let di = move |a: &[Value]| match (&a[0], &a[1]) {
            (Value::Double(f), Value::Int(i)) => Value::Bool(exact(*f, *i).map_or(nan, pick)),
            _ => fail("compares a decimal with a whole number"),
        };
        let id = move |a: &[Value]| match (&a[0], &a[1]) {
            (Value::Int(i), Value::Double(f)) => Value::Bool(exact(*f, *i).map_or(nan, |o| pick(o.reverse()))),
            _ => fail("compares a whole number with a decimal"),
        };
        env = env.with_function(FunctionDecl::new(op)
            .with_overload(OverloadDecl::function(format!("{op}_agx_double_int"), vec![CelType::Double, CelType::Int], CelType::Bool).with_impl(di))
            .with_overload(OverloadDecl::function(format!("{op}_agx_int_double"), vec![CelType::Int, CelType::Double], CelType::Bool).with_impl(id)));
    }
    env
}

// ── At save, with each name's schema ──

/// What a name is, for the checks: the JSON Schema of its value as a formula sees it, and its list size.
#[derive(Clone, Debug, Default)]
pub struct Name {
    pub schema: Json,
    /// For a room or function connection: `last`, or the room's `max`.
    pub last: Option<u64>,
}

/// What `self` and each block a selector finds is, with `store` its store's schema (blocks "Properties").
pub fn block_schema(store: &Json) -> Json {
    serde_json::json!({ "type": "object", "properties": {
        "number": { "type": "string" }, "title": { "type": "string" }, "type": { "type": "string" },
        "tags": { "type": "array", "items": { "type": "string" } },
        "state": { "type": "string", "enum": ["idle", "listening", "waiting", "passed", "spent", "locked", "failed"] },
        "active": { "type": "boolean" }, "runs": { "type": "number" }, "passed_at": { "type": "number" },
        "store": store
    }, "required": ["number", "title", "type", "tags", "state", "active", "runs", "store"] })
}

/// What one block a selector finds is, across every block it can find (6.3c): a store field every one of
/// them keeps with one type is typed; one that some don't keep, or keep as another type, is refused when read.
pub fn found_schema(selector: &str, stores: &[Json]) -> Json {
    let mut fields = serde_json::Map::new();
    let keys: BTreeSet<&String> = stores.iter().flat_map(|s| s.get("properties").and_then(Json::as_object).into_iter().flatten().map(|(k, _)| k)).collect();
    for k in keys {
        let each: Vec<Option<&Json>> = stores.iter().map(|s| s.get("properties").and_then(|p| p.get(k))).collect();
        let schema = match each.first().copied().flatten() {
            Some(first) if each.iter().all(|x| *x == Some(first)) => first.clone(),
            _ if each.iter().any(Option::is_none) => serde_json::json!({ crate::types::REFUSED: format!("not every block $({selector:?}) finds keeps {k} in its store") }),
            _ => serde_json::json!({ crate::types::REFUSED: format!("the blocks $({selector:?}) finds keep {k} as different types") }),
        };
        fields.insert(k.clone(), schema);
    }
    let required: Vec<String> = fields.keys().cloned().collect();
    block_schema(&serde_json::json!({ "type": "object", "properties": fields, "required": required, "additionalProperties": false }))
}

/// The schema of a JSON value, for a store's value as a case gives it.
pub fn schema_of_value(v: &Json) -> Json {
    match v {
        Json::Null => serde_json::json!({ "type": "null" }),
        Json::Bool(_) => serde_json::json!({ "type": "boolean" }),
        Json::Number(_) => serde_json::json!({ "type": "number" }),
        Json::String(_) => serde_json::json!({ "type": "string" }),
        Json::Array(items) => {
            let types: Vec<Json> = items.iter().map(schema_of_value).collect();
            let item = match types.first() {
                Some(t) if types.iter().all(|x| x == t) => t.clone(),
                _ => serde_json::json!({ crate::types::REFUSED: "a list whose items aren't one type" }),
            };
            serde_json::json!({ "type": "array", "items": item })
        }
        Json::Object(o) => serde_json::json!({ "type": "object", "properties": o.iter().map(|(k, v)| (k.clone(), schema_of_value(v))).collect::<serde_json::Map<_, _>>(), "additionalProperties": false }),
    }
}

/// What `event` is (cel "Fields").
pub fn event_schema() -> Json {
    serde_json::json!({ "type": "object", "properties": {
        "kind": { "type": "string" }, "room": { "type": "string" }, "id": { "type": "string" }, "time": { "type": "number" }
    }})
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

/// Why a formula is refused at save, or nothing: a selector that isn't a literal (it doesn't compile), a
/// name that isn't there, a function nothing has, its cost, or what cel-core's checker refuses, with each
/// name typed from its schema. `blocks` gives, for a selector, how many blocks it finds and the schema of
/// one of them.
pub fn refused(text: &str, names: &BTreeMap<String, Name>, blocks: &dyn Fn(&str) -> (u64, Json), wants: Wants) -> Option<String> {
    refused_at(text, names, &|s, _| blocks(s), wants)
}

pub type BlocksAt<'a> = &'a dyn Fn(&str, Option<usize>) -> (u64, Json);

/// Like `refused`, but `blocks` receives a literal index when the selector only picks one block.
pub fn refused_at(text: &str, names: &BTreeMap<String, Name>, blocks: BlocksAt<'_>, wants: Wants) -> Option<String> {
    let f = match compile(text) {
        Ok(f) => f,
        Err(why) => return Some(why),
    };
    let missing: Vec<&String> = f.reads.iter().filter(|n| !names.contains_key(*n) && !OWN.contains(&n.as_str())).collect();
    if !missing.is_empty() {
        return Some(format!("it reads {}, which {} no connection here", missing.iter().map(|n| n.as_str()).collect::<Vec<_>>().join(", "), if missing.len() == 1 { "is" } else { "are" }));
    }
    let unknown = f.unknown_functions();
    if !unknown.is_empty() {
        return Some(not_offered(&unknown));
    }
    let sizes: BTreeMap<String, u64> = names.iter().filter_map(|(k, v)| v.last.map(|l| (k.clone(), l))).collect();
    let counts: Vec<u64> = f.selectors.iter().map(|s| blocks(s, None).0).collect();
    let cost = f.cost(&sizes, &counts);
    if cost > COST_LIMIT {
        return Some(format!("its cost is {cost}, over the limit of {COST_LIMIT} (rule 8)"));
    }
    f.typed_at(names, blocks, wants, &Types::new()).err()
}

// ── At save, over a whole file ──

// Its tests are tests/one_engine.rs and tests/cases.rs: the library has no unit tests (Cargo.toml).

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
                        ("keep" | "let", Json::Object(map)) => {
                            for (name, f) in map {
                                if let Json::String(s) = f {
                                    out.push((format!("{here}/{name}"), s.clone(), Wants::Any));
                                }
                            }
                        }
                        ("update", Json::Object(upd)) => {
                            if let Some(Json::String(w)) = upd.get("when") {
                                out.push((format!("{here}/when"), w.clone(), Wants::Bool));
                            }
                            if let Some(fields) = upd.get("fields") {
                                walk(fields, &format!("{here}/fields"), out);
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
    if let Some(Json::Object(root_let)) = doc.get("let") {
        for (name, f) in root_let {
            if let Json::String(s) = f {
                out.push((format!("/let/{name}"), s.clone(), Wants::Any));
            }
        }
    }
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

/// Map a formula refusal's plain-word reason to its stable code.
pub fn code_of_reason(why: &str) -> &'static str {
    if why.starts_with("it doesn't parse") || why.starts_with("a selector") {
        "cel.parse"
    } else if why.contains("above 2^53") {
        "cel.int_too_large"
    } else if why.contains("no connection here") {
        "cel.unknown_name"
    } else if why.starts_with("it calls ") {
        "cel.unknown_function"
    } else if why.starts_with("its cost is ") {
        "cel.cost_over_limit"
    } else if why.starts_with("the selector ") {
        if why.contains("doesn't parse") { "selector.parse" } else { "selector.unknown_target" }
    } else if why.starts_with("it reads optional ") {
        "type.unguarded"
    } else if why.starts_with("it reads ") && why.contains("without checking its tag") {
        "type.untagged"
    } else if why.starts_with("it mixes types") {
        "type.mixed_list"
    } else if why.contains("can't be typed")
        || why.contains("has no type")
        || why.contains("open keys")
        || why.contains("different types")
        || why.contains("ambiguous")
        || why.contains("which a store can't keep")
        || why.contains("in a cycle of stores")
    {
        "type.untyped_schema"
    } else {
        "cel.type"
    }
}

/// The checks a file can make by itself: each formula compiles, with its selectors literal and found, and
/// reads only its connections, `self` and `event`; calls only CEL's functions and rule 1's; and is under
/// its cost. Its types need each connection's schema, which the surface brings (connection.rs).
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
        let mut no = |reason: String| out.push(Refusal { block: block.clone(), pointer: pointer.clone(), code: code_of_reason(&reason).into(), reason: format!("the formula \"{text}\": {reason}") });
        let f = match compile(&text) {
            Ok(f) => f,
            Err(why) => {
                no(why);
                continue;
            }
        };
        let let_keys = crate::connection::let_keys_at(doc, tree, &pointer);
        let missing: Vec<&str> = f
            .reads
            .iter()
            .map(String::as_str)
            .filter(|n| !connections.contains_key(*n) && !OWN.contains(n) && !let_keys.contains(*n))
            .collect();
        if !missing.is_empty() {
            no(format!("it reads {}, which {} no connection here", missing.join(", "), if missing.len() == 1 { "is" } else { "are" }));
            continue;
        }
        let unknown = f.unknown_functions();
        if !unknown.is_empty() {
            no(not_offered(&unknown));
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

