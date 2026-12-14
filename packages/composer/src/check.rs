//! `agentix: 2` static checker:
//! - Schema & tree structure validation
//! - `uses`, `inputs`, `rooms` resolution
//! - Lexical scoping (`inputs`, `rooms`, `sys`, `state`, `let`, `call.as`)
//! - Tool safety class enforcement (refuses `pure !== true` in CEL; refuses money calls on `thread` capabilities)
//! - `wait` liveness check (refuses static waits referencing zero reactive sources)
//! - Protection Posture Analyzer (`venue`, `venue_and_harness`, `harness_only`, `none`)
use crate::file::{ProtectionSummary, Refusal, Warning};
use crate::formula::{self, awaits_handle_filled};
use crate::modes::ModeSpec;
use crate::tree::{self, Capability, Node, NodeKind, Strategy};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet};

pub const MONEY_TOOLS: [&str; 5] = ["trade", "amend", "cancel", "close", "transfer"];

pub fn is_money_tool(tool: &str) -> bool {
    MONEY_TOOLS.contains(&tool)
}

/// The system's one name (docs/reference/composer/system.mdx). It is never declared in `uses`, and neither are the
/// roles it holds.
pub const SYS: &str = "sys";
pub const RESERVED_HANDLES: [&str; 4] = ["sys", "scout", "user", "journal"];
/// What a strategy reads off `sys`.
pub const SYS_FIELDS: [&str; 8] = ["now", "test", "mode", "deployment", "sector", "version", "orbs", "mission"];
/// What a strategy calls on `sys`: the firm's roles and the journal. None moves money.
pub const SYS_TOOLS: [&str; 4] = ["scout.ask", "scout.notify", "user.ask", "journal.note"];

/// The type of `sys`, for the checker's names.
pub fn sys_schema() -> Value {
    json!({
        "type": "object",
        "properties": {
            "now": { "type": "integer" },
            "test": { "type": "boolean" },
            "mode": { "type": "string" },
            "deployment": { "type": ["integer", "null"] },
            "sector": { "type": ["integer", "null"] },
            "version": { "type": ["string", "null"] },
            "orbs": { "type": "object" },
            "mission": { "type": "object", "properties": { "id": { "type": "integer" } } }
        }
    })
}

fn expand_room_pattern(target: &str, pattern: &str) -> String {
    if let Some(rest) = pattern.strip_prefix("market.") {
        if rest.starts_with(&format!("{target}.")) {
            pattern.to_string()
        } else {
            format!("market.{target}.{rest}")
        }
    } else if let Some(rest) = pattern.strip_prefix("data.") {
        if rest.starts_with(&format!("{target}.")) {
            pattern.to_string()
        } else {
            format!("data.{target}.{rest}")
        }
    } else {
        pattern.to_string()
    }
}

fn room_pattern_matches(surface_pattern: &str, requested: &str) -> bool {
    let sp: Vec<&str> = surface_pattern.split('.').collect();
    let rq: Vec<&str> = requested.split('.').collect();
    if sp.len() != rq.len() {
        return false;
    }
    sp.iter().zip(rq.iter()).all(|(a, b)| {
        a == b
            || (a.starts_with('{') && a.ends_with('}'))
            || *a == "*"
            || (b.starts_with('{') && b.ends_with('}'))
    })
}

pub struct CheckOutcome {
    pub refusals: Vec<Refusal>,
    pub warnings: Vec<Warning>,
    pub protection: Vec<ProtectionSummary>,
    pub names: BTreeMap<String, Value>,
}

/// Check a parsed strategy against its surface. Explicit order declarations are checked at authoring and batch preparation.
pub fn check_strategy(strategy: &Strategy, surface: &Value, check_declared_orders: bool) -> CheckOutcome {
    let mut refusals = tree::check_structure(&strategy.tree);
    let mut warnings = vec![];

    let uses_scopes: BTreeSet<String> = strategy.uses.keys().cloned().collect();
    let room_names: BTreeSet<String> = strategy.rooms.keys().cloned().collect();

    // 0. The system and its roles are never declared.
    for handle in strategy.uses.keys() {
        if RESERVED_HANDLES.contains(&handle.as_str()) {
            refusals.push(Refusal {
                block: None,
                pointer: format!("/uses/{handle}"),
                code: "uses.reserved".into(),
                reason: format!("`{handle}` is the system's, not a capability"),
            });
        }
    }

    // 1. Validate rooms reference declared `uses` handles, declared `inputs` for assets,
    // and (when `surface.rooms` is provided) match an installed room pattern.
    let surface_rooms = surface.get("rooms").and_then(Value::as_object);
    for (rname, room) in &strategy.rooms {
        if !strategy.uses.contains_key(&room.from) {
            refusals.push(Refusal {
                block: None,
                pointer: format!("/rooms/{rname}/from"),
                code: "room.unknown_from".into(),
                reason: format!("room `{rname}` references undeclared capability `{}` in `uses`", room.from),
            });
        } else if let Some(srooms) = surface_rooms {
            if !room.room.starts_with("clock.") {
                let target = strategy
                    .uses
                    .get(&room.from)
                    .map(|c| c.target())
                    .unwrap_or(&room.from);
                let expanded = expand_room_pattern(target, &room.room);
                let matched = srooms.keys().any(|pat| room_pattern_matches(pat, &expanded));
                if !matched {
                    refusals.push(Refusal {
                        block: None,
                        pointer: format!("/rooms/{rname}/room"),
                        code: "room.unknown".into(),
                        reason: format!("room `{expanded}` is not declared by any installed thread"),
                    });
                }
            }
        }
        if let Some(assets) = &room.assets {
            for (i, item) in assets.iter().enumerate() {
                if let Some(input_name) = item.as_str() {
                    if !strategy.inputs.contains_key(input_name) {
                        refusals.push(Refusal {
                            block: None,
                            pointer: format!("/rooms/{rname}/assets/{i}"),
                            code: "room.unknown_asset_input".into(),
                            reason: format!("room `{rname}` references undeclared input `{input_name}`"),
                        });
                    }
                }
            }
        }
    }

    // 2. Build root lexical scope and typed names map.
    let mut names: BTreeMap<String, Value> = BTreeMap::new();
    names.insert(SYS.into(), sys_schema());

    let mut root_vars: BTreeSet<String> = BTreeSet::new();
    root_vars.insert(SYS.into());
    for (iname, spec) in &strategy.inputs {
        root_vars.insert(iname.clone());
        names.insert(iname.clone(), spec.schema.clone());
    }
    for rname in &room_names {
        root_vars.insert(rname.clone());
        names.insert(
            rname.clone(),
            json!({
                "type": "object",
                "properties": {
                    "body": { "type": "array", "items": {} },
                    "as_of": { "type": "integer" },
                    "age": { "type": "integer" }
                },
                "required": ["body", "as_of", "age"]
            }),
        );
    }

    // 3. Walk tree with lexical scoping, state tracking, and live order-handle tracking.
    let mut ctx = ScopeCtx {
        strategy,
        surface,
        check_declared_orders,
        uses_scopes: &uses_scopes,
        room_names: &room_names,
        refusals: &mut refusals,
        names: &mut names,
    };
    let mut vars = root_vars;
    let mut state_keys = BTreeSet::new();
    let mut live_handles = BTreeSet::new();
    check_node(&strategy.tree, "/tree", &mut vars, &mut state_keys, &mut live_handles, &mut ctx);

    // 4. Protection Posture Analyzer.
    let protection = analyze_protection(&strategy.tree, &mut warnings);

    CheckOutcome {
        refusals,
        warnings,
        protection,
        names,
    }
}

struct ScopeCtx<'a> {
    strategy: &'a Strategy,
    surface: &'a Value,
    check_declared_orders: bool,
    uses_scopes: &'a BTreeSet<String>,
    room_names: &'a BTreeSet<String>,
    refusals: &'a mut Vec<Refusal>,
    names: &'a mut BTreeMap<String, Value>,
}

fn check_cel(
    expr_str: &str,
    node_id: &str,
    pointer: &str,
    vars: &BTreeSet<String>,
    state_keys: &BTreeSet<String>,
    ctx: &mut ScopeCtx<'_>,
) -> Option<cel_core::SpannedExpr> {
    let ast = match formula::parse_expr(expr_str) {
        Ok(a) => a,
        Err(why) => {
            ctx.refusals.push(Refusal {
                block: Some(node_id.into()),
                pointer: pointer.into(),
                code: "cel.syntax".into(),
                reason: why,
            });
            return None;
        }
    };
    if formula::calls_dyn(&ast) {
        ctx.refusals.push(Refusal {
            block: Some(node_id.into()),
            pointer: pointer.into(),
            code: "cel.forbidden_dyn".into(),
            reason: "dyn() is not allowed in CEL expressions".into(),
        });
    }
    // Enforce pure: true on all scope.tool(...) calls inside CEL.
    for (scope, tool) in formula::tool_calls(&ast, ctx.uses_scopes) {
        if is_money_tool(&tool) {
            ctx.refusals.push(Refusal {
                block: Some(node_id.into()),
                pointer: pointer.into(),
                code: "cel.impure_tool".into(),
                reason: format!("money tool `{scope}.{tool}` cannot be called inside CEL; use a `call` leaf"),
            });
            continue;
        }
        let Some(cap) = ctx.strategy.uses.get(&scope) else { continue };
        let thread = cap.target();
        let full = format!("{thread}.{tool}");
        if let Some(tools_map) = ctx.surface.get("tools").and_then(Value::as_object) {
            if let Some(tool_spec) = tools_map.get(&full) {
                if tool_spec.get("pure").and_then(Value::as_bool) != Some(true) {
                    ctx.refusals.push(Refusal {
                        block: Some(node_id.into()),
                        pointer: pointer.into(),
                        code: "cel.impure_tool".into(),
                        reason: format!("tool `{scope}.{tool}` is not `pure: true` and cannot be called inside CEL"),
                    });
                }
            }
        }
    }
    // Check state.<key> reads.
    for k in formula::state_reads(&ast) {
        if !state_keys.contains(&k) {
            ctx.refusals.push(Refusal {
                block: Some(node_id.into()),
                pointer: pointer.into(),
                code: "cel.unknown_state".into(),
                reason: format!("`state.{k}` is not declared in any enclosing combinator's `state`"),
            });
        }
    }
    // Check `sys.<field>` reads name a field the system has.
    for k in formula::member_reads(&ast, SYS) {
        if !SYS_FIELDS.contains(&k.as_str()) {
            ctx.refusals.push(Refusal {
                block: Some(node_id.into()),
                pointer: pointer.into(),
                code: "cel.unknown_name".into(),
                reason: format!("undeclared name `sys.{k}` in CEL expression"),
            });
        }
    }
    // Check free variables are in scope (or `state` or a `uses` scope).
    for v in formula::free_vars(&ast) {
        if v == "state" || ctx.uses_scopes.contains(&v) || vars.contains(&v) {
            continue;
        }
        ctx.refusals.push(Refusal {
            block: Some(node_id.into()),
            pointer: pointer.into(),
            code: "cel.unknown_name".into(),
            reason: format!("undeclared name `{v}` in CEL expression"),
        });
    }
    Some(ast)
}

fn check_call_input_cels(
    val: &Value,
    node_id: &str,
    pointer: &str,
    vars: &BTreeSet<String>,
    state_keys: &BTreeSet<String>,
    ctx: &mut ScopeCtx<'_>,
) {
    match val {
        Value::Object(map) => {
            if map.len() == 1 {
                if let Some(Value::String(expr)) = map.get("cel") {
                    check_cel(expr, node_id, &format!("{pointer}/cel"), vars, state_keys, ctx);
                    return;
                }
            }
            for (k, v) in map {
                check_call_input_cels(v, node_id, &format!("{pointer}/{k}"), vars, state_keys, ctx);
            }
        }
        Value::Array(arr) => {
            for (i, item) in arr.iter().enumerate() {
                check_call_input_cels(item, node_id, &format!("{pointer}/{i}"), vars, state_keys, ctx);
            }
        }
        _ => {}
    }
}

fn check_combinator_header(
    node_id: &str,
    pointer: &str,
    each: &Option<String>,
    state: &BTreeMap<String, String>,
    vars: &BTreeSet<String>,
    state_keys: &mut BTreeSet<String>,
    ctx: &mut ScopeCtx<'_>,
) {
    if let Some(r) = each {
        if !ctx.room_names.contains(r) {
            ctx.refusals.push(Refusal {
                block: Some(node_id.into()),
                pointer: format!("{pointer}/each"),
                code: "combinator.unknown_each".into(),
                reason: format!("`each` references undeclared room `{r}`"),
            });
        }
    }
    for (k, init_expr) in state {
        check_cel(init_expr, node_id, &format!("{pointer}/state/{k}"), vars, state_keys, ctx);
        state_keys.insert(k.clone());
    }
}

fn check_node(
    node: &Node,
    pointer: &str,
    vars: &mut BTreeSet<String>,
    state_keys: &mut BTreeSet<String>,
    live_handles: &mut BTreeSet<String>,
    ctx: &mut ScopeCtx<'_>,
) {
    match &node.kind {
        NodeKind::Line { each, state, children } => {
            let mut inner_vars = vars.clone();
            let mut inner_state = state_keys.clone();
            let mut inner_handles = live_handles.clone();
            check_combinator_header(&node.id, pointer, each, state, &inner_vars, &mut inner_state, ctx);
            for (i, child) in children.iter().enumerate() {
                check_node(child, &format!("{pointer}/children/{i}"), &mut inner_vars, &mut inner_state, &mut inner_handles, ctx);
            }
        }
        NodeKind::If { each, state, cond, then, else_branch } => {
            let mut inner_vars = vars.clone();
            let mut inner_state = state_keys.clone();
            let mut inner_handles = live_handles.clone();
            check_combinator_header(&node.id, pointer, each, state, &inner_vars, &mut inner_state, ctx);
            check_cel(cond, &node.id, &format!("{pointer}/if"), &inner_vars, &inner_state, ctx);
            let mut then_vars = inner_vars.clone();
            let mut then_state = inner_state.clone();
            let mut then_handles = inner_handles.clone();
            for (i, child) in then.iter().enumerate() {
                check_node(child, &format!("{pointer}/then/{i}"), &mut then_vars, &mut then_state, &mut then_handles, ctx);
            }
            if let Some(els) = else_branch {
                for (i, child) in els.iter().enumerate() {
                    check_node(child, &format!("{pointer}/else/{i}"), &mut inner_vars, &mut inner_state, &mut inner_handles, ctx);
                }
            }
        }
        NodeKind::All { each, state, children } | NodeKind::Race { each, state, children } => {
            let mut base_vars = vars.clone();
            let mut base_state = state_keys.clone();
            let base_handles = live_handles.clone();
            check_combinator_header(&node.id, pointer, each, state, &base_vars, &mut base_state, ctx);
            for (i, child) in children.iter().enumerate() {
                let mut cv = base_vars.clone();
                let mut cs = base_state.clone();
                let mut ch = base_handles.clone();
                check_node(child, &format!("{pointer}/children/{i}"), &mut cv, &mut cs, &mut ch, ctx);
                // Keep outer base_vars clean across concurrent siblings.
                let _ = &mut base_vars;
            }
        }
        NodeKind::Watch { each, state, on, cond, children } => {
            if !ctx.room_names.contains(on) {
                ctx.refusals.push(Refusal {
                    block: Some(node.id.clone()),
                    pointer: format!("{pointer}/on"),
                    code: "watch.unknown_room".into(),
                    reason: format!("`watch.on` references undeclared room `{on}`"),
                });
            }
            let mut inner_vars = vars.clone();
            let mut inner_state = state_keys.clone();
            let mut inner_handles = live_handles.clone();
            check_combinator_header(&node.id, pointer, each, state, &inner_vars, &mut inner_state, ctx);
            if let Some(c) = cond {
                check_cel(c, &node.id, &format!("{pointer}/if"), &inner_vars, &inner_state, ctx);
            }
            for (i, child) in children.iter().enumerate() {
                check_node(child, &format!("{pointer}/children/{i}"), &mut inner_vars, &mut inner_state, &mut inner_handles, ctx);
            }
        }
        NodeKind::Wait { cond, .. } => {
            if let Some(ast) = check_cel(cond, &node.id, &format!("{pointer}/if"), vars, state_keys, ctx) {
                let free = formula::free_vars(&ast);
                let has_room = free.iter().any(|n| ctx.room_names.contains(n));
                let has_handle = free.iter().any(|n| live_handles.contains(n));
                let has_state = !formula::state_reads(&ast).is_empty();
                let has_now = formula::member_reads(&ast, SYS).contains("now");
                let is_literal_bool = matches!(cond.trim(), "true" | "false");
                if !is_literal_bool && !has_room && !has_handle && !has_state && !has_now {
                    ctx.refusals.push(Refusal {
                        block: Some(node.id.clone()),
                        pointer: format!("{pointer}/if"),
                        code: "wait.never_wakes".into(),
                        reason: "wait condition references zero rooms, zero live order handles, zero mutable state keys, and no `sys.now` clock — it could never wake".into(),
                    });
                }
            }
        }
        NodeKind::Let { values } => {
            for (k, expr) in values {
                check_cel(expr, &node.id, &format!("{pointer}/values/{k}"), vars, state_keys, ctx);
                vars.insert(k.clone());
                ctx.names.entry(k.clone()).or_insert_with(|| json!({}));
            }
        }
        NodeKind::Set { values } => {
            for (k, expr) in values {
                if !state_keys.contains(k) {
                    ctx.refusals.push(Refusal {
                        block: Some(node.id.clone()),
                        pointer: format!("{pointer}/values/{k}"),
                        code: "set.undeclared_state".into(),
                        reason: format!("`set` writes undeclared state key `{k}`; declare it in an enclosing combinator's `state`"),
                    });
                }
                check_cel(expr, &node.id, &format!("{pointer}/values/{k}"), vars, state_keys, ctx);
            }
        }
        NodeKind::Call { tool, input, try_call, bind_as, .. } => {
            let mut parts = tool.splitn(2, '.');
            let scope = parts.next().unwrap_or("");
            let tool_name = parts.next().unwrap_or("");
            match ctx.strategy.uses.get(scope) {
                None if scope == SYS => {
                    if !SYS_TOOLS.contains(&tool_name) {
                        ctx.refusals.push(Refusal {
                            block: Some(node.id.clone()),
                            pointer: format!("{pointer}/tool"),
                            code: "call.unknown_tool".into(),
                            reason: format!("the system has no tool `{tool}`"),
                        });
                    } else if tool_name == "journal.note" && input.get("text").is_none() {
                        ctx.refusals.push(Refusal {
                            block: Some(node.id.clone()),
                            pointer: format!("{pointer}/input/text"),
                            code: "call.missing_input".into(),
                            reason: "`sys.journal.note` needs `text`".into(),
                        });
                    }
                }
                None => {
                    ctx.refusals.push(Refusal {
                        block: Some(node.id.clone()),
                        pointer: format!("{pointer}/tool"),
                        code: "call.unknown_scope".into(),
                        reason: format!("call `{tool}` references undeclared capability `{scope}` in `uses`"),
                    });
                }
                Some(cap) => {
                    if ctx.check_declared_orders && tool_name == "trade" && matches!(cap, Capability::Orb { .. }) {
                        check_trade_order(node, input, cap.target(), pointer, ctx);
                    }
                    if is_money_tool(tool_name) && !matches!(cap, Capability::Orb { .. }) {
                        ctx.refusals.push(Refusal {
                            block: Some(node.id.clone()),
                            pointer: format!("{pointer}/tool"),
                            code: "call.money_requires_orb".into(),
                            reason: format!("money tool `{tool}` requires an `orb` capability, not a `thread`"),
                        });
                    } else if let Some(stools) = ctx.surface.get("tools").and_then(Value::as_object) {
                        let target = cap.target();
                        let fq = format!("{target}.{tool_name}");
                        let is_builtin_door = matches!(cap, Capability::Orb { .. }) && is_money_tool(tool_name);
                        let is_builtin_scout = target == "scout" && matches!(tool_name, "ask" | "notify");
                        let is_optional_skip = matches!(cap, Capability::Thread { .. }) && cap.in_test() == "skip" && *try_call;
                        if !is_builtin_door && !is_builtin_scout && !is_optional_skip && !stools.contains_key(&fq) {
                            ctx.refusals.push(Refusal {
                                block: Some(node.id.clone()),
                                pointer: format!("{pointer}/tool"),
                                code: "call.unknown_tool".into(),
                                reason: format!("tool `{tool}` (`{fq}`) is not declared by any installed thread"),
                            });
                        }
                    }
                }
            }
            check_call_input_cels(input, &node.id, &format!("{pointer}/input"), vars, state_keys, ctx);
            if let Some(as_name) = bind_as {
                vars.insert(as_name.clone());
                // A system tool is typed by its last part (`sys.scout.ask` like `ask`).
                let out_schema = output_schema_for_call(tool_name.rsplit('.').next().unwrap_or(tool_name), input, *try_call);
                ctx.names.insert(as_name.clone(), out_schema);
                // An order is a live handle with or without `try`: under `try` its fields sit in `value`.
                if tool_name == "trade" {
                    live_handles.insert(as_name.clone());
                }
            }
        }
    }
}

fn check_trade_order(node: &Node, input: &Value, target: &str, pointer: &str, ctx: &mut ScopeCtx<'_>) {
    let Some(modes) = ctx.surface.get("trading").and_then(|trading| trading.get(target)) else {
        return;
    };
    let Some(fields) = input.as_object() else { return };
    for (mode, order) in fields {
        let Some(order_type) = order.get("type").and_then(Value::as_str) else { continue };
        let Some(declared) = modes.get(mode).and_then(|m| m.get("order_types")).and_then(Value::as_array) else {
            continue;
        };
        // The harness implements close as a market exit. OCO requires its own declaration only.
        if order_type == "close" || declared.iter().any(|value| value.as_str() == Some(order_type)) {
            continue;
        }
        ctx.refusals.push(Refusal {
            block: Some(node.id.clone()),
            pointer: format!("{pointer}/input/{mode}/type"),
            code: "tool.unsupported_order_type".into(),
            reason: format!("`{target}` doesn't declare `{order_type}` orders for `{mode}`"),
        });
    }
}

fn output_schema_for_call(tool_name: &str, input: &Value, try_call: bool) -> Value {
    let inner = match tool_name {
        "trade" => json!({
            "type": "object",
            "properties": {
                "handle": { "type": "string" },
                "trade_id": { "type": "string" },
                "state": { "type": "string" },
                "price": { "type": ["number", "null"] },
                "qty": { "type": "number" },
                "trigger_price": { "type": ["number", "null"] },
                "slippage": { "type": ["number", "null"] },
                "fee_usd": { "type": ["number", "null"] },
                "at": { "type": "integer" }
            }
        }),
        "amend" => json!({
            "type": "object",
            "properties": {
                "handle": { "type": "string" },
                "state": { "type": "string" },
                "trigger_price": { "type": ["number", "null"] },
                "price": { "type": ["number", "null"] },
                "at": { "type": "integer" }
            }
        }),
        "cancel" => json!({
            "type": "object",
            "properties": {
                "handle": { "type": "string" },
                "state": { "type": "string" },
                "filled_qty": { "type": "number" },
                "at": { "type": "integer" }
            }
        }),
        "close" => json!({
            "type": "object",
            "properties": {
                "trade_id": { "type": "string" },
                "state": { "type": "string" },
                "price": { "type": "number" },
                "qty": { "type": "number" },
                "pnl_usd": { "type": ["number", "null"] },
                "slippage": { "type": ["number", "null"] },
                "at": { "type": "integer" }
            }
        }),
        "ask" => input.get("output_schema").cloned().unwrap_or_else(|| json!({ "type": "object" })),
        "note" => json!({ "type": "object", "properties": { "at": { "type": "integer" } } }),
        "send" | "notify" => json!({
            "type": "object",
            "properties": { "message_id": { "type": "string" }, "sent_at": { "type": "integer" } }
        }),
        _ => json!({}),
    };
    if try_call {
        json!({
            "type": "object",
            "properties": {
                "ok": { "type": "boolean" },
                "value": inner,
                "error": { "type": ["object", "null"] }
            }
        })
    } else {
        inner
    }
}

// ── Protection Posture Analyzer ──

/// The `(mode spec, order fields)` of a trade call's input: the first key that names a built mode.
fn mode_fields(input: &Value) -> Option<(&'static dyn ModeSpec, &Value)> {
    let obj = input.as_object()?;
    obj.iter().find_map(|(key, fields)| crate::modes::get(key).map(|spec| (spec, fields)))
}

fn is_opening_trade(node: &Node) -> Option<(&str, bool)> {
    let NodeKind::Call { tool, input, .. } = &node.kind else { return None };
    let (scope, name) = tool.split_once('.')?;
    if name != "trade" {
        return None;
    }
    let (spec, fields) = mode_fields(input)?;
    if !spec.is_entry(fields) {
        return None;
    }
    let has_bracket = fields.get("stop_loss").is_some() || fields.get("oco").is_some();
    Some((scope, has_bracket))
}

fn is_venue_stop_call(node: &Node, scope: &str) -> Option<(String, Option<String>)> {
    let NodeKind::Call { tool, input, try_call, bind_as, .. } = &node.kind else { return None };
    if *try_call || tool != &format!("{scope}.trade") {
        return None;
    }
    let (spec, fields) = mode_fields(input)?;
    if spec.is_venue_stop(fields) {
        Some((node.id.clone(), bind_as.clone()))
    } else {
        None
    }
}

fn is_close_call(node: &Node, scope: &str) -> bool {
    let NodeKind::Call { tool, input, .. } = &node.kind else { return false };
    if tool == &format!("{scope}.close") {
        return true;
    }
    if tool == &format!("{scope}.trade") {
        if let Some((spec, fields)) = mode_fields(input) {
            return spec.is_close(fields);
        }
    }
    false
}

fn analyze_protection(root: &Node, warnings: &mut Vec<Warning>) -> Vec<ProtectionSummary> {
    let mut out = vec![];
    scan_seq(std::slice::from_ref(root), &mut out, warnings);
    out
}

fn scan_seq(nodes: &[Node], out: &mut Vec<ProtectionSummary>, warnings: &mut Vec<Warning>) {
    for (i, node) in nodes.iter().enumerate() {
        if let Some((scope, has_bracket)) = is_opening_trade(node) {
            let tail = &nodes[i + 1..];
            let summary = classify_entry(node, scope, has_bracket, tail, warnings);
            out.push(summary);
        }
        match &node.kind {
            NodeKind::Line { children, .. }
            | NodeKind::All { children, .. }
            | NodeKind::Race { children, .. }
            | NodeKind::Watch { children, .. } => scan_seq(children, out, warnings),
            NodeKind::If { then, else_branch, .. } => {
                scan_seq(then, out, warnings);
                if let Some(els) = else_branch {
                    scan_seq(els, out, warnings);
                }
            }
            _ => {}
        }
    }
}

fn classify_entry(
    entry: &Node,
    scope: &str,
    has_bracket: bool,
    tail: &[Node],
    warnings: &mut Vec<Warning>,
) -> ProtectionSummary {
    let mut venue_stop_block: Option<String> = if has_bracket { Some(entry.id.clone()) } else { None };
    let mut stop_handle_var: Option<String> = None;
    let mut venue_stop_updates_on: Option<String> = None;
    let mut harness_exit_blocks: Vec<String> = vec![];
    let mut has_close = false;

    fn walk_tail(
        nodes: &[Node],
        scope: &str,
        venue_stop_block: &mut Option<String>,
        stop_handle_var: &mut Option<String>,
        venue_stop_updates_on: &mut Option<String>,
        harness_exit_blocks: &mut Vec<String>,
        has_close: &mut bool,
    ) {
        for n in nodes {
            if venue_stop_block.is_none() {
                if let Some((sid, handle_var)) = is_venue_stop_call(n, scope) {
                    *venue_stop_block = Some(sid);
                    *stop_handle_var = handle_var;
                }
            }
            if is_close_call(n, scope) {
                *has_close = true;
            }
            match &n.kind {
                NodeKind::Watch { on, children, .. } => {
                    if let Some(hv) = stop_handle_var.as_deref() {
                        if calls_amend_on(children, scope, hv) {
                            *venue_stop_updates_on = Some(on.clone());
                        }
                    }
                }
                NodeKind::Race { children, .. } => {
                    for ch in children {
                        match &ch.kind {
                            NodeKind::Wait { cond, .. } => {
                                let is_stop_wait = stop_handle_var
                                    .as_deref()
                                    .and_then(|hv| formula::parse_expr(cond).ok().map(|ast| awaits_handle_filled(&ast, hv)))
                                    .unwrap_or(false);
                                if !is_stop_wait {
                                    harness_exit_blocks.push(ch.id.clone());
                                }
                            }
                            NodeKind::Watch { on, children: wkids, .. } => {
                                if let Some(hv) = stop_handle_var.as_deref() {
                                    if calls_amend_on(wkids, scope, hv) {
                                        *venue_stop_updates_on = Some(on.clone());
                                    }
                                }
                            }
                            _ => {}
                        }
                    }
                }
                NodeKind::Line { children, .. } | NodeKind::All { children, .. } => {
                    walk_tail(children, scope, venue_stop_block, stop_handle_var, venue_stop_updates_on, harness_exit_blocks, has_close);
                }
                NodeKind::If { then, else_branch, .. } => {
                    walk_tail(then, scope, venue_stop_block, stop_handle_var, venue_stop_updates_on, harness_exit_blocks, has_close);
                    if let Some(els) = else_branch {
                        walk_tail(els, scope, venue_stop_block, stop_handle_var, venue_stop_updates_on, harness_exit_blocks, has_close);
                    }
                }
                NodeKind::Wait { cond, .. } => {
                    let is_stop_wait = stop_handle_var
                        .as_deref()
                        .and_then(|hv| formula::parse_expr(cond).ok().map(|ast| awaits_handle_filled(&ast, hv)))
                        .unwrap_or(false);
                    if !is_stop_wait {
                        harness_exit_blocks.push(n.id.clone());
                    }
                }
                _ => {}
            }
        }
    }

    walk_tail(
        tail,
        scope,
        &mut venue_stop_block,
        &mut stop_handle_var,
        &mut venue_stop_updates_on,
        &mut harness_exit_blocks,
        &mut has_close,
    );

    // Harness exit waits only count if there is a reachable close call.
    if !has_close {
        harness_exit_blocks.clear();
    }

    let has_venue = venue_stop_block.is_some();
    let has_harness = !harness_exit_blocks.is_empty();
    let (posture, survives_offline, reason) = match (has_venue, has_harness) {
        (true, false) => ("venue", true, None),
        (true, true) => ("venue_and_harness", true, None),
        (false, true) => ("harness_only", false, Some("strategy_choice".to_string())),
        (false, false) => ("none", false, None),
    };

    if posture == "harness_only" {
        warnings.push(Warning {
            block: Some(entry.id.clone()),
            pointer: "/tree".into(),
            code: "protection.harness_only".into(),
            severity: "warning".into(),
            reason: format!("entry `{}` has only harness-managed exits and requires Agentix online to close", entry.id),
        });
    } else if posture == "none" {
        warnings.push(Warning {
            block: Some(entry.id.clone()),
            pointer: "/tree".into(),
            code: "protection.none".into(),
            severity: "warning".into(),
            reason: format!("entry `{}` has neither a venue-resting stop nor a reachable harness exit", entry.id),
        });
    }

    ProtectionSummary {
        entry_block: entry.id.clone(),
        via: scope.to_string(),
        posture: posture.to_string(),
        reason,
        venue_stop_block,
        venue_stop_updates_on,
        harness_exit_blocks,
        survives_offline,
    }
}

fn calls_amend_on(nodes: &[Node], scope: &str, handle_var: &str) -> bool {
    let want_tool = format!("{scope}.amend");
    let want_cel = format!("{handle_var}.handle");
    for n in nodes {
        match &n.kind {
            NodeKind::Call { tool, input, .. } if tool == &want_tool => {
                if input.pointer("/handle/cel").and_then(Value::as_str) == Some(want_cel.as_str()) {
                    return true;
                }
            }
            NodeKind::Line { children, .. }
            | NodeKind::All { children, .. }
            | NodeKind::Race { children, .. }
            | NodeKind::Watch { children, .. } => {
                if calls_amend_on(children, scope, handle_var) {
                    return true;
                }
            }
            NodeKind::If { then, else_branch, .. } => {
                if calls_amend_on(then, scope, handle_var)
                    || else_branch.as_deref().is_some_and(|e| calls_amend_on(e, scope, handle_var))
                {
                    return true;
                }
            }
            _ => {}
        }
    }
    false
}
