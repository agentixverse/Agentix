//! `agentix: 2` Composer — one deterministic Rust/WASM runtime for all strategies.
//!
//! Exports preserved for the Host/Workerd WASM boundary:
//! `composer_alloc`, `composer_free`, `composer_check`, `composer_order_schema`,
//! `composer_load`, `composer_load_with_context`, `composer_load_version`,
//! `composer_take`, `composer_next`, `composer_answer`, `composer_threshold`.
pub mod check;
pub mod cycle;
pub mod file;
pub mod formula;
pub mod modes;
pub mod profile;
pub mod shapes;
pub mod tree;

use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};

/// `check(file, surface)`: validates an `agentix: 2` strategy file against `strategy.schema.json`,
/// runs lexical scoping, tool safety class, `wait` liveness, and Protection Posture checks.
pub fn check(file: &str, surface: &str) -> String {
    let mut refusals = file::check(file);
    let surface: Value = match serde_json::from_str(surface) {
        Ok(Value::Object(object)) => Value::Object(object),
        _ => {
            return json!({
                "passed": false,
                "refusals": [{
                    "block": null,
                    "pointer": "/surface",
                    "code": "surface.not_object",
                    "reason": "the surface must be a JSON object"
                }]
            })
            .to_string();
        }
    };
    let mut warnings = vec![];
    let mut protection = vec![];
    let mut names = BTreeMap::new();

    if refusals.is_empty() {
        if let Ok(doc) = serde_json::from_str::<Value>(file) {
            match tree::parse(&doc) {
                Ok(strategy) => {
                    let outcome = check::check_strategy(&strategy, &surface, true);
                    refusals.extend(outcome.refusals);
                    warnings.extend(outcome.warnings);
                    protection.extend(outcome.protection);
                    names = outcome.names;
                }
                Err(why) => {
                    refusals.push(file::Refusal {
                        block: None,
                        pointer: String::new(),
                        code: "file.parse".into(),
                        reason: why,
                    });
                }
            }
        }
    }

    if refusals.is_empty() {
        let doc: Value = serde_json::from_str(file).unwrap_or_default();
        json!({
            "passed": true,
            "names": names,
            "file": doc,
            "warnings": warnings,
            "protection": protection
        })
        .to_string()
    } else {
        json!({
            "passed": false,
            "refusals": refusals,
            "warnings": warnings,
            "protection": protection
        })
        .to_string()
    }
}

/// Progressive sparse-JSON order schema descriptor for `(surface, trade, mode, order_type?)`.
pub fn order_schema(surface: &str, trade: &str, mode: &str, order_type: &str) -> String {
    let surface: Value = serde_json::from_str(surface).unwrap_or_else(|_| json!({}));
    let ot = if order_type.trim().is_empty() {
        None
    } else {
        Some(order_type.trim())
    };
    modes::order_schema(&surface, trade, mode, ot).to_string()
}

struct LoadedPrograms {
    versions: BTreeMap<String, cycle::Program>,
    current: String,
    mission_version: HashMap<i64, String>,
}

thread_local! {
    static PROGRAM: std::cell::RefCell<Option<LoadedPrograms>> = const { std::cell::RefCell::new(None) };
}

fn build_program(file: &str, saved: &str, surface: &str, context: &str) -> Result<cycle::Program, String> {
    let doc: Value = match serde_json::from_str(file) {
        Ok(doc) => doc,
        Err(e) => return Err(json!({ "rooms": [], "refused": [format!("the file isn't JSON: {e}")] }).to_string()),
    };
    let saved: Value = if saved.trim().is_empty() {
        Value::Null
    } else {
        match serde_json::from_str(saved) {
            Ok(saved) => saved,
            Err(e) => return Err(json!({ "rooms": [], "refused": [format!("the saved state isn't readable: {e}")] }).to_string()),
        }
    };
    let surface: Value = if surface.trim().is_empty() {
        Value::Null
    } else {
        match serde_json::from_str(surface) {
            Ok(surface) => surface,
            Err(e) => return Err(json!({ "rooms": [], "refused": [format!("the surface isn't readable: {e}")] }).to_string()),
        }
    };
    let ctx: cycle::LoadContext = if context.trim().is_empty() || context.trim() == "null" {
        cycle::LoadContext::default()
    } else {
        match serde_json::from_str(context) {
            Ok(ctx) => ctx,
            Err(e) => return Err(json!({ "rooms": [], "refused": [format!("the load context isn't readable: {e}")] }).to_string()),
        }
    };
    cycle::Program::load_with_context(&doc, &saved, &surface, &ctx).map_err(|refused| {
        let refused: Vec<String> = refused
            .into_iter()
            .map(|r| {
                let block = r.block.map(|b| format!("{b}: ")).unwrap_or_default();
                let at = if r.pointer.is_empty() {
                    String::new()
                } else {
                    format!("{}: ", r.pointer)
                };
                format!("{block}{at}{}", r.reason)
            })
            .collect();
        json!({ "rooms": [], "refused": refused }).to_string()
    })
}

fn rooms_json(program: &cycle::Program) -> String {
    let rooms: Vec<Value> = program
        .rooms()
        .into_iter()
        .map(|r| json!({ "key": r.key, "from": r.from, "room": r.room, "last": r.last }))
        .collect();
    json!({ "rooms": rooms }).to_string()
}

fn whole_id(v: &Value) -> Option<i64> {
    v.as_i64()
        .or_else(|| v.as_f64().filter(|f| f.fract() == 0.0).map(|f| f as i64))
}

pub fn load(file: &str, saved: &str, surface: &str) -> String {
    load_with_context(file, saved, surface, "{}")
}

pub fn load_with_context(file: &str, saved: &str, surface: &str, context: &str) -> String {
    match build_program(file, saved, surface, context) {
        Ok(program) => {
            let rooms = rooms_json(&program);
            let key = file.to_string();
            let mut mission_version = HashMap::new();
            for id in program.mission_ids() {
                mission_version.insert(id, key.clone());
            }
            PROGRAM.with(|p| {
                *p.borrow_mut() = Some(LoadedPrograms {
                    versions: BTreeMap::from([(key.clone(), program)]),
                    current: key,
                    mission_version,
                })
            });
            rooms
        }
        Err(refused) => {
            PROGRAM.with(|p| *p.borrow_mut() = None);
            refused
        }
    }
}

pub fn load_version(file: &str, saved: &str, surface: &str) -> String {
    match build_program(file, saved, surface, "{}") {
        Ok(program) => {
            let rooms = rooms_json(&program);
            let key = file.to_string();
            let ids = program.mission_ids();
            PROGRAM.with(|p| {
                let mut loaded = p.borrow_mut().take().unwrap_or(LoadedPrograms {
                    versions: BTreeMap::new(),
                    current: String::new(),
                    mission_version: HashMap::new(),
                });
                loaded.versions.insert(key.clone(), program);
                for id in ids {
                    loaded.mission_version.insert(id, key.clone());
                }
                loaded.current = key;
                *p.borrow_mut() = Some(loaded);
            });
            rooms
        }
        Err(refused) => refused,
    }
}

pub fn take(event: &str) -> String {
    let event: shapes::Event = match profile::span("parse", || serde_json::from_str(event)) {
        Ok(event) => event,
        Err(e) => return format!("not an event: {e}"),
    };
    PROGRAM.with(|p| {
        let mut guard = p.borrow_mut();
        let Some(loaded) = guard.as_mut() else {
            return "no strategy is loaded".into();
        };
        match &event {
            shapes::Event::Data(_)
            | shapes::Event::Clock(_)
            | shapes::Event::ScoutState(_)
            | shapes::Event::Deployment(_) => {
                for prog in loaded.versions.values_mut() {
                    profile::span("take", || prog.take(event.clone()));
                }
            }
            shapes::Event::OrderUpdate(u) => {
                let owner = loaded
                    .mission_version
                    .get(&u.mission)
                    .cloned()
                    .unwrap_or_else(|| loaded.current.clone());
                if let Some(prog) = loaded.versions.get_mut(&owner) {
                    profile::span("take", || prog.take(event));
                }
            }
            shapes::Event::Connection(c) if c.connection == "mission" => {
                let mission = c
                    .body
                    .as_ref()
                    .and_then(|b| b.get("mission").or_else(|| b.get("mission_id")).and_then(whole_id))
                    .unwrap_or(0);
                if c.body.as_ref().and_then(|b| b.get("closed")).and_then(Value::as_bool) == Some(true) {
                    let owner = loaded
                        .mission_version
                        .remove(&mission)
                        .or_else(|| {
                            loaded
                                .versions
                                .iter()
                                .find(|(_, prog)| prog.mission_ids().contains(&mission))
                                .map(|(k, _)| k.clone())
                        });
                    if let Some(owner) = owner {
                        if let Some(prog) = loaded.versions.get_mut(&owner) {
                            profile::span("take", || prog.take(event));
                        }
                    }
                } else {
                    let current = loaded.current.clone();
                    loaded.mission_version.insert(mission, current.clone());
                    if let Some(prog) = loaded.versions.get_mut(&current) {
                        profile::span("take", || prog.take(event));
                    }
                }
            }
            shapes::Event::Connection(c) => {
                let body = c.body.as_ref();
                let mission = body.and_then(|b| b.get("mission").or_else(|| b.get("mission_id")).and_then(whole_id));
                let ask = body
                    .and_then(|b| b.get("ask").and_then(Value::as_str))
                    .or_else(|| c.error.as_ref().and_then(|e| e.ask.as_deref()));
                let owner = mission
                    .and_then(|id| loaded.mission_version.get(&id).cloned())
                    .or_else(|| {
                        ask.and_then(|a| {
                            loaded
                                .versions
                                .iter()
                                .find(|(_, prog)| prog.has_ask(a))
                                .map(|(k, _)| k.clone())
                        })
                    })
                    .or_else(|| {
                        mission.and_then(|id| {
                            loaded
                                .versions
                                .iter()
                                .find(|(_, prog)| prog.mission_ids().contains(&id))
                                .map(|(k, _)| k.clone())
                        })
                    })
                    .unwrap_or_else(|| loaded.current.clone());
                if let Some(prog) = loaded.versions.get_mut(&owner) {
                    profile::span("take", || prog.take(event));
                }
            }
            shapes::Event::VenueGone(g) => {
                let owner = g
                    .gone
                    .iter()
                    .find_map(|entry| {
                        loaded
                            .versions
                            .iter()
                            .find(|(_, prog)| prog.has_ask(&entry.ask) || prog.has_placed_ask(&entry.ask))
                            .map(|(k, _)| k.clone())
                    })
                    .unwrap_or_else(|| loaded.current.clone());
                if let Some(prog) = loaded.versions.get_mut(&owner) {
                    profile::span("take", || prog.take(event));
                }
            }
        }
        String::new()
    })
}

fn tag(mut answer: shapes::Answer, version: &str, multi: bool) -> String {
    if multi {
        match &mut answer {
            shapes::Answer::Gather(g) => g.version = Some(version.to_string()),
            shapes::Answer::Commit(c) => c.version = Some(version.to_string()),
            _ => {}
        }
    }
    cycle::to_text(&answer)
}

pub fn next() -> String {
    PROGRAM.with(|p| {
        let mut guard = p.borrow_mut();
        let Some(loaded) = guard.as_mut() else {
            return json!({ "answer": "idle" }).to_string();
        };
        let multi = loaded.versions.len() > 1;
        let gathering: Vec<String> = loaded
            .versions
            .iter()
            .filter(|(_, prog)| prog.is_gathering())
            .map(|(k, _)| k.clone())
            .collect();
        for key in &gathering {
            if let Some(prog) = loaded.versions.get_mut(key) {
                let answer = profile::span("next", || prog.next());
                if !matches!(&answer, shapes::Answer::Idle(_)) {
                    return tag(answer, key, multi);
                }
            }
        }
        let mut keys: Vec<String> = vec![loaded.current.clone()];
        keys.extend(loaded.versions.keys().filter(|k| *k != &loaded.current).cloned());
        for key in keys {
            if let Some(prog) = loaded.versions.get_mut(&key) {
                let answer = profile::span("next", || prog.next());
                if !matches!(&answer, shapes::Answer::Idle(_)) {
                    return tag(answer, &key, multi);
                }
            }
        }
        json!({ "answer": "idle" }).to_string()
    })
}

pub fn answer(answers: &str) -> String {
    PROGRAM.with(|p| {
        let mut guard = p.borrow_mut();
        let Some(loaded) = guard.as_mut() else {
            return json!({ "answer": "idle" }).to_string();
        };
        let multi = loaded.versions.len() > 1;
        let gathering: Vec<String> = loaded
            .versions
            .iter()
            .filter(|(_, prog)| prog.is_gathering())
            .map(|(k, _)| k.clone())
            .collect();
        for key in &gathering {
            if let Some(prog) = loaded.versions.get_mut(key) {
                let answer = profile::span("answer", || prog.answer(cycle::answers_of(answers)));
                return tag(answer, key, multi);
            }
        }
        json!({ "answer": "idle" }).to_string()
    })
}

pub fn threshold(formula: &str, facts: &str) -> String {
    let cant = |reason: String| json!({ "result": "cant_say", "reason": reason }).to_string();
    let facts: BTreeMap<String, Value> = match serde_json::from_str(facts) {
        Ok(f) => f,
        Err(e) => return cant(format!("the facts aren't a JSON object: {e}")),
    };
    match formula::eval_threshold(formula, &facts) {
        Ok(v) => json!({ "result": v }).to_string(),
        Err(why) => cant(why),
    }
}

// ── WebAssembly Exports ──

#[no_mangle]
pub extern "C" fn composer_alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::NonNull::dangling().as_ptr();
    }
    let mut buf = Vec::<u8>::with_capacity(len);
    let ptr = buf.as_mut_ptr();
    std::mem::forget(buf);
    ptr
}

/// # Safety
/// `ptr` and `len` must match a previous `composer_alloc` or returned buffer.
#[no_mangle]
pub unsafe extern "C" fn composer_free(ptr: *mut u8, len: usize) {
    if len > 0 {
        drop(Vec::from_raw_parts(ptr, 0, len));
    }
}

unsafe fn text<'a>(ptr: *const u8, len: usize) -> &'a str {
    std::str::from_utf8(std::slice::from_raw_parts(ptr, len)).unwrap_or("")
}

fn give(out: String) -> u64 {
    let bytes = Box::into_raw(out.into_bytes().into_boxed_slice());
    let (ptr, len) = (bytes as *mut u8 as u64, bytes.len() as u64);
    (ptr << 32) | len
}

/// # Safety
/// Pointers must reference valid UTF-8 written via `composer_alloc`.
#[no_mangle]
pub unsafe extern "C" fn composer_check(file: *const u8, file_len: usize, surface: *const u8, surface_len: usize) -> u64 {
    give(check(text(file, file_len), text(surface, surface_len)))
}

/// # Safety
/// Pointers must reference valid UTF-8 written via `composer_alloc`.
#[no_mangle]
pub unsafe extern "C" fn composer_load(file: *const u8, file_len: usize, saved: *const u8, saved_len: usize, surface: *const u8, surface_len: usize) -> u64 {
    give(load(text(file, file_len), text(saved, saved_len), text(surface, surface_len)))
}

/// # Safety
/// Pointers must reference valid UTF-8 written via `composer_alloc`.
#[no_mangle]
pub unsafe extern "C" fn composer_load_with_context(
    file: *const u8, file_len: usize,
    saved: *const u8, saved_len: usize,
    surface: *const u8, surface_len: usize,
    ctx: *const u8, ctx_len: usize,
) -> u64 {
    give(load_with_context(text(file, file_len), text(saved, saved_len), text(surface, surface_len), text(ctx, ctx_len)))
}

/// # Safety
/// Pointers must reference valid UTF-8 written via `composer_alloc`.
#[no_mangle]
pub unsafe extern "C" fn composer_load_version(file: *const u8, file_len: usize, saved: *const u8, saved_len: usize, surface: *const u8, surface_len: usize) -> u64 {
    give(load_version(text(file, file_len), text(saved, saved_len), text(surface, surface_len)))
}

/// # Safety
/// Pointers must reference valid UTF-8 written via `composer_alloc`.
#[no_mangle]
pub unsafe extern "C" fn composer_take(event: *const u8, event_len: usize) -> u64 {
    give(take(text(event, event_len)))
}

#[no_mangle]
pub extern "C" fn composer_next() -> u64 {
    give(next())
}

/// # Safety
/// Pointers must reference valid UTF-8 written via `composer_alloc`.
#[no_mangle]
pub unsafe extern "C" fn composer_answer(answers: *const u8, answers_len: usize) -> u64 {
    give(answer(text(answers, answers_len)))
}

/// # Safety
/// Pointers must reference valid UTF-8 written via `composer_alloc`.
#[no_mangle]
pub unsafe extern "C" fn composer_threshold(formula: *const u8, formula_len: usize, facts: *const u8, facts_len: usize) -> u64 {
    give(threshold(text(formula, formula_len), text(facts, facts_len)))
}

/// # Safety
/// Pointers must reference valid UTF-8 written via `composer_alloc`.
#[no_mangle]
pub unsafe extern "C" fn composer_order_schema(
    surface: *const u8, surface_len: usize,
    trade: *const u8, trade_len: usize,
    mode: *const u8, mode_len: usize,
    order_type: *const u8, order_type_len: usize,
) -> u64 {
    give(order_schema(
        text(surface, surface_len),
        text(trade, trade_len),
        text(mode, mode_len),
        text(order_type, order_type_len),
    ))
}

#[cfg(feature = "profile")]
#[no_mangle]
pub extern "C" fn composer_profile() -> u64 {
    give(profile::report())
}

#[cfg(feature = "profile")]
#[no_mangle]
pub extern "C" fn composer_profile_reset() {
    profile::reset()
}

/// Fixed deterministic fill for `getrandom` on wasm32-unknown-unknown so `composer.wasm` has ZERO imports.
///
/// # Safety
/// `dest` must name `len` writable bytes.
#[cfg(target_arch = "wasm32")]
#[no_mangle]
unsafe extern "Rust" fn __getrandom_v03_custom(dest: *mut u8, len: usize) -> Result<(), getrandom::Error> {
    for (i, b) in std::slice::from_raw_parts_mut(dest, len).iter_mut().enumerate() {
        *b = (i as u8).wrapping_mul(151).wrapping_add(17);
    }
    Ok(())
}
