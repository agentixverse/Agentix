//! The composer: one strategy's runtime. It never talks to the outside: the host hands it an event, and it
//! answers "I need these answers" or "save this, then send that".
//!
//! The six calls are below: `check` (the file's schema, its tree and formulas, and the surface's checks), `load`,
//! `take`, `next` and `answer` (the loop, 6.6a), and `threshold` (6.5). One program per deployment holds the
//! loop's state (`cycle::Program`); a pass of one mission over the tree is `group::pass` (6.4b).
//!
//! The host reaches it through WebAssembly exports that pass JSON text: `composer_alloc` and `composer_free` for memory (not `alloc` and `free`, which would replace the C library's in a native build), and
//! one export per call. A call's answer is returned as `pointer << 32 | length`, freed by the host.
//!
//! Spec: context/build-plan.md, "The composer's shape" and "The composer's calls";
//! docs/reference/composer/overview.mdx, rule 2.
pub mod block;
pub mod channel;
pub mod check;
pub mod connection;
pub mod cycle;
pub mod file;
pub mod formula;
pub mod group;
pub mod instance;
pub mod mailbox;
pub mod modes;
pub mod profile;
pub mod select;
pub mod shapes;
pub mod shell;
pub mod trace;
pub mod tree;
pub mod types;

use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};

/// `check(file, surface)`: passed, with the names and the file as it is saved, or each refusal with its block's number and
/// the reason. The surface is each
/// room's and tool's schemas and each trading thread's order types, from the installed manifests (connection.rs).
pub fn check(file: &str, surface: &str) -> String {
    let mut refusals = file::check(file);
    let surface: Value = match serde_json::from_str(surface) {
        Ok(Value::Object(object)) => Value::Object(object),
        _ => {
            return json!({ "passed": false, "refusals": [{ "block": null, "pointer": "/surface", "code": "surface.not_object", "reason": "the surface must be a JSON object" }] }).to_string();
        }
    };
    let mut warnings = vec![];
    let mut protection = vec![];
    // The tree's own checks run on a file its schema passed: a title alike, a selector that names nothing.
    if refusals.is_empty() {
        if let Some(tree) = serde_json::from_str::<Value>(file).ok().as_ref().and_then(tree::read) {
            let doc: Value = serde_json::from_str(file).unwrap_or_default();
            refusals.extend(tree::ids(&tree));
            refusals.extend(tree::titles(&tree));
            refusals.extend(select::check(&tree));
            // Dead ends, capability-aware exits, let/race/update checks, protection posture, and limits.
            let (check_refusals, check_warnings, check_protection) = check::check_with_warnings(&doc, &tree, &surface);
            refusals.extend(check_refusals);
            warnings.extend(check_warnings);
            protection.extend(check_protection);
            refusals.extend(group::when::check(&tree, &doc));
            let in_file = formula::check(&doc, &tree);
            // The surface's checks, and those JSON Schema can't follow through `each` (6.3), then an order's
            // type and attachments (6.4b). One refusal per cause: a formula the file check refused isn't
            // refused again (the master's review 1).
            let refused: std::collections::BTreeSet<String> = in_file.iter().map(|r| r.pointer.clone()).collect();
            refusals.extend(in_file);
            for r in connection::check(&doc, &tree, &surface).into_iter().chain(block::order::check(&doc, &tree, &surface)) {
                if !refused.contains(&r.pointer) && !refusals.contains(&r) {
                    refusals.push(r);
                }
            }
        }
    }
    if refusals.is_empty() {
        // The type of every name a formula can read, for an editor and the scout (6.3).
        let doc: Value = serde_json::from_str(file).unwrap_or_default();
        let names = tree::read(&doc).map(|t| connection::typed_names(&doc, &t, &surface)).unwrap_or_default();
        // The file as it is saved, with the scout, the journal and the mission written in (build plan 6.7f).
        json!({ "passed": true, "names": names, "file": connection::with_channels(&doc), "warnings": warnings, "protection": protection }).to_string()
    } else {
        json!({ "passed": false, "refusals": refusals, "warnings": warnings, "protection": protection }).to_string()
    }
}

/// Progressive sparse-JSON order schema descriptor for `(surface, trade, mode, order_type?)`.
pub fn order_schema(surface: &str, trade: &str, mode: &str, order_type: &str) -> String {
    let surface: Value = serde_json::from_str(surface).unwrap_or_else(|_| json!({}));
    let ot = if order_type.trim().is_empty() { None } else { Some(order_type.trim()) };
    modes::order_schema(&surface, trade, mode, ot).to_string()
}

/// The deployment's loaded versions (F1): one `LoadedVersion` per active version, keyed by the file text as passed
/// to `load`/`load_version`. Each version is a full `cycle::Program` with its own tree, connections, instances,
/// held answers, rounds and outbox: a mission keeps the version it started under (overview rule 5), while new
/// missions start on `current`. The host reads `version: <file text>` on each gather/commit, hashes it with
/// `canonicalHash` (which is the template version's hash) and keeps each version's save apart.
struct LoadedPrograms {
    versions: BTreeMap<String, cycle::Program>,
    current: String,
    mission_version: HashMap<i64, String>,
}

thread_local! {
    /// The deployment's program, made by `load`. WebAssembly runs one thread, so one program is the whole state.
    static PROGRAM: std::cell::RefCell<Option<LoadedPrograms>> = const { std::cell::RefCell::new(None) };
}

/// Build one version from `file`/`saved`/`surface`/`context`, or the refusal JSON as the host reads it.
fn build_program(file: &str, saved: &str, surface: &str, context: &str) -> Result<cycle::Program, String> {
    let doc: Value = match serde_json::from_str(file) {
        Ok(doc) => doc,
        Err(e) => return Err(json!({ "rooms": [], "refused": [format!("the file isn't JSON: {e}")] }).to_string()),
    };
    let saved: Value = if saved.trim().is_empty() { Value::Null } else {
        match serde_json::from_str(saved) {
            Ok(saved) => saved,
            Err(e) => return Err(json!({ "rooms": [], "refused": [format!("the saved state isn't readable: {e}")] }).to_string()),
        }
    };
    let surface: Value = if surface.trim().is_empty() { Value::Null } else {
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
        let refused: Vec<String> = refused.into_iter().map(|r| {
            let block = r.block.map(|b| format!("{b}: ")).unwrap_or_default();
            let at = if r.pointer.is_empty() { String::new() } else { format!("{}: ", r.pointer) };
            format!("{block}{at}{}", r.reason)
        }).collect();
        json!({ "rooms": [], "refused": refused }).to_string()
    })
}

/// The rooms of a freshly built version, as `load` answers.
fn rooms_json(program: &cycle::Program) -> String {
    let rooms: Vec<Value> = program.rooms().into_iter().map(|(room, last)| json!({ "room": room, "last": last })).collect();
    json!({ "rooms": rooms }).to_string()
}

/// A mission id as a number arrives: a number CEL gives is a decimal, and a whole one reads as the id (modifiers rule 1).
fn whole_id(v: &Value) -> Option<i64> {
    v.as_i64().or_else(|| v.as_f64().filter(|f| f.fract() == 0.0).map(|f| f as i64))
}

/// `load(file, saved, surface)`: the rooms to join, or why the file can't run here. The surface is the
/// stored one the file was checked against; its store schemas type each block's writes (overview rule 18).
pub fn load(file: &str, saved: &str, surface: &str) -> String {
    load_with_context(file, saved, surface, "{}")
}

/// `load_with_context(file, saved, surface, context)`: `load` with an explicit JSON context (`{ unsupplied: [...] }`).
pub fn load_with_context(file: &str, saved: &str, surface: &str, context: &str) -> String {
    match build_program(file, saved, surface, context) {
        Ok(program) => {
            let rooms = rooms_json(&program);
            let key = file.to_string();
            let mut mission_version = HashMap::new();
            for id in program.mission_ids() { mission_version.insert(id, key.clone()); }
            PROGRAM.with(|p| *p.borrow_mut() = Some(LoadedPrograms { versions: BTreeMap::from([(key.clone(), program)]), current: key, mission_version }));
            rooms
        }
        Err(refused) => {
            PROGRAM.with(|p| *p.borrow_mut() = None);
            refused
        }
    }
}

/// `load_version(file, saved, surface)`: add one more version beside the loaded ones (F1), or replace the loaded
/// one with the same file. The new version becomes `current`, so new missions start on it; every other version
/// keeps its instances, answers and rounds untouched. A refusal leaves the loaded versions running.
pub fn load_version(file: &str, saved: &str, surface: &str) -> String {
    match build_program(file, saved, surface, "{}") {
        Ok(program) => {
            let rooms = rooms_json(&program);
            let key = file.to_string();
            let ids = program.mission_ids();
            PROGRAM.with(|p| {
                let mut loaded = p.borrow_mut().take().unwrap_or(LoadedPrograms { versions: BTreeMap::new(), current: String::new(), mission_version: HashMap::new() });
                // Replace only the same file; other versions keep their state.
                loaded.versions.insert(key.clone(), program);
                for id in ids { loaded.mission_version.insert(id, key.clone()); }
                loaded.current = key;
                *p.borrow_mut() = Some(loaded);
            });
            rooms
        }
        Err(refused) => refused,
    }
}

/// `take(event)`: a door, agent, edit or mission event joins the mailbox; room data and clock ticks are held, the
/// newest of each. Returns nothing when it was taken, else why it wasn't.
pub fn take(event: &str) -> String {
    let event: shapes::Event = match profile::span("parse", || serde_json::from_str(event)) {
        Ok(event) => event,
        Err(e) => return format!("not an event: {e}"),
    };
    PROGRAM.with(|p| {
        let mut guard = p.borrow_mut();
        let Some(loaded) = guard.as_mut() else { return "no strategy is loaded".into(); };
        match &event {
            shapes::Event::Data(_) | shapes::Event::Clock(_) | shapes::Event::ScoutState(_) | shapes::Event::Deployment(_) => {
                // Room data, ticks and the deployment/scout state mean the same to every version: fan out.
                for prog in loaded.versions.values_mut() { profile::span("take", || prog.take(event.clone())); }
            }
            shapes::Event::Connection(c) if c.connection == "mission" => {
                let mission = c.body.as_ref().and_then(|b| b.get("mission").or_else(|| b.get("mission_id")).and_then(whole_id)).unwrap_or(0);
                if c.body.as_ref().and_then(|b| b.get("closed")).and_then(Value::as_bool) == Some(true) {
                    // Retire a closed exploration/mission from whichever version owns it (F13).
                    let owner = loaded.mission_version.remove(&mission)
                        .or_else(|| loaded.versions.iter().find(|(_, prog)| prog.mission_ids().contains(&mission)).map(|(k, _)| k.clone()));
                    if let Some(owner) = owner {
                        if let Some(prog) = loaded.versions.get_mut(&owner) { profile::span("take", || prog.take(event)); }
                    }
                } else {
                    // A mission starts once, on `current`. Record which version owns it for later door/scout replies.
                    let current = loaded.current.clone();
                    loaded.mission_version.insert(mission, current.clone());
                    if let Some(prog) = loaded.versions.get_mut(&current) { profile::span("take", || prog.take(event)); }
                }
            }
            shapes::Event::Connection(c) => {
                // Door/scout replies route to the version that owns the mission, or holds the ask.
                let body = c.body.as_ref();
                let mission = body.and_then(|b| b.get("mission").or_else(|| b.get("mission_id")).and_then(whole_id));
                let ask = body.and_then(|b| b.get("ask").and_then(Value::as_str)).or_else(|| c.error.as_ref().and_then(|e| e.ask.as_deref()));
                let owner = mission.and_then(|id| loaded.mission_version.get(&id).cloned())
                    .or_else(|| ask.and_then(|a| loaded.versions.iter().find(|(_, prog)| prog.has_ask(a)).map(|(k, _)| k.clone())))
                    .or_else(|| mission.and_then(|id| loaded.versions.iter().find(|(_, prog)| prog.mission_ids().contains(&id)).map(|(k, _)| k.clone())))
                    .unwrap_or_else(|| loaded.current.clone());
                if let Some(prog) = loaded.versions.get_mut(&owner) { profile::span("take", || prog.take(event)); }
            }
            shapes::Event::Edit(e) => {
                let owner = loaded.mission_version.get(&e.mission).cloned()
                    .or_else(|| loaded.versions.iter().find(|(_, prog)| prog.mission_ids().contains(&e.mission)).map(|(k, _)| k.clone()))
                    .unwrap_or_else(|| loaded.current.clone());
                if let Some(prog) = loaded.versions.get_mut(&owner) { profile::span("take", || prog.take(event)); }
            }
            shapes::Event::VenueGone(g) => {
                // Route to the version owning any gone ask (held ask or placed block), else current.
                let owner = g.gone.iter().find_map(|entry| loaded.versions.iter().find(|(_, prog)| prog.has_ask(&entry.ask) || prog.has_placed_ask(&entry.ask)).map(|(k, _)| k.clone())).unwrap_or_else(|| loaded.current.clone());
                if let Some(prog) = loaded.versions.get_mut(&owner) { profile::span("take", || prog.take(event)); }
            }
        }
        String::new()
    })
}

/// Tag a gather/commit with the version whose program produced it (F1), so the host keeps each version's
/// held answers, saves and tool journal entries apart. A single version stays untagged, so its answers read
/// byte for byte as before.
fn tag(answer: shapes::Answer, version: &str, multi: bool) -> String {
    let mut answer = answer;
    if multi {
        match &mut answer {
            shapes::Answer::Gather(g) => g.version = Some(version.to_string()),
            shapes::Answer::Commit(c) => c.version = Some(version.to_string()),
            _ => {}
        }
    }
    cycle::to_text(&answer)
}

/// `next()`: the next answer from any loaded version (`refused` is a commit too large to save: runtime rule 17).
/// A version already gathering goes first, so only one version is ever waiting on tool answers at a time.
pub fn next() -> String {
    PROGRAM.with(|p| {
        let mut guard = p.borrow_mut();
        let Some(loaded) = guard.as_mut() else { return json!({ "answer": "idle" }).to_string(); };
        let multi = loaded.versions.len() > 1;
        // A version waiting on tool answers is answered before any version starts new work.
        let gathering: Vec<String> = loaded.versions.iter().filter(|(_, prog)| prog.is_gathering()).map(|(k, _)| k.clone()).collect();
        for key in &gathering {
            if let Some(prog) = loaded.versions.get_mut(key) {
                let answer = profile::span("next", || prog.next());
                match &answer { shapes::Answer::Idle(_) => continue, _ => return tag(answer, key, multi), }
            }
        }
        // Current first, then the rest in file order: one answer per call, the host loops until idle.
        let mut keys: Vec<String> = vec![loaded.current.clone()];
        keys.extend(loaded.versions.keys().filter(|k| *k != &loaded.current).cloned());
        for key in keys {
            if let Some(prog) = loaded.versions.get_mut(&key) {
                let answer = profile::span("next", || prog.next());
                match &answer { shapes::Answer::Idle(_) => continue, _ => return tag(answer, &key, multi), }
            }
        }
        json!({ "answer": "idle" }).to_string()
    })
}

/// `answer(answers)`: the tool answers of the gather, then one of the four answers. Unreadable answers count as
/// none, so every call goes unanswered and its readers can't say (cycle::answers_of).
pub fn answer(answers: &str) -> String {
    PROGRAM.with(|p| {
        let mut guard = p.borrow_mut();
        let Some(loaded) = guard.as_mut() else { return json!({ "answer": "idle" }).to_string(); };
        let multi = loaded.versions.len() > 1;
        let gathering: Vec<String> = loaded.versions.iter().filter(|(_, prog)| prog.is_gathering()).map(|(k, _)| k.clone()).collect();
        for key in &gathering {
            if let Some(prog) = loaded.versions.get_mut(key) {
                let answer = profile::span("answer", || prog.answer(cycle::answers_of(answers)));
                return tag(answer, key, multi);
            }
        }
        json!({ "answer": "idle" }).to_string()
    })
}

/// `threshold(formula, facts)`: true, false or can't say (cel rule 7), the facts being each name the formula
/// reads. Built in 6.5; the door asks it from 6.8b.
pub fn threshold(formula: &str, facts: &str) -> String {
    let cant = |reason: String| json!({ "result": "cant_say", "reason": reason }).to_string();
    let facts: std::collections::BTreeMap<String, Value> = match serde_json::from_str(facts) {
        Ok(f) => f,
        Err(e) => return cant(format!("the facts aren't a JSON object: {e}")),
    };
    let f = match formula::compile(formula) {
        Ok(f) => f,
        Err(why) => return cant(why),
    };
    if let Some(missing) = f.reads.iter().find(|n| !facts.contains_key(*n)) {
        return cant(format!("no fact {missing}"));
    }
    // A function nothing offers is refused before it runs, as at save (cel rule 1): a branch that never
    // reaches it would otherwise hide it from every check.
    let unknown = f.unknown_functions();
    if !unknown.is_empty() {
        return cant(formula::not_offered(&unknown));
    }
    match f.run(&facts, &[], formula::Wants::Bool) {
        Ok(v) => json!({ "result": v }).to_string(),
        Err(why) => cant(why),
    }
}

// ── The WebAssembly exports ──

/// Memory for the host to write a call's text into.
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

/// Gives back memory from `alloc`, or from a call's answer.
///
/// # Safety
/// `ptr` and `len` must be exactly what `composer_alloc` or an answer gave.
#[no_mangle]
pub unsafe extern "C" fn composer_free(ptr: *mut u8, len: usize) {
    // Nothing was allocated for an empty text or answer.
    if len > 0 {
        drop(Vec::from_raw_parts(ptr, 0, len));
    }
}

/// # Safety
/// `ptr` and `len` must name text the host wrote with `composer_alloc`.
unsafe fn text<'a>(ptr: *const u8, len: usize) -> &'a str {
    std::str::from_utf8(std::slice::from_raw_parts(ptr, len)).unwrap_or("")
}

fn give(out: String) -> u64 {
    // A boxed slice's capacity is its length, so `composer_free(ptr, len)` gives back exactly what was taken.
    let bytes = Box::into_raw(out.into_bytes().into_boxed_slice());
    let (ptr, len) = (bytes as *mut u8 as u64, bytes.len() as u64);
    (ptr << 32) | len
}

/// # Safety
/// Each pointer and length must name text the host wrote with `composer_alloc`.
#[no_mangle]
pub unsafe extern "C" fn composer_check(file: *const u8, file_len: usize, surface: *const u8, surface_len: usize) -> u64 {
    give(check(text(file, file_len), text(surface, surface_len)))
}

/// # Safety
/// As `composer_check`.
#[no_mangle]
pub unsafe extern "C" fn composer_load(file: *const u8, file_len: usize, saved: *const u8, saved_len: usize, surface: *const u8, surface_len: usize) -> u64 {
    give(load(text(file, file_len), text(saved, saved_len), text(surface, surface_len)))
}

/// # Safety
/// As `composer_load`, with an additional JSON context string (`{ "unsupplied": [...] }`).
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
/// As `composer_load`.
#[no_mangle]
pub unsafe extern "C" fn composer_load_version(file: *const u8, file_len: usize, saved: *const u8, saved_len: usize, surface: *const u8, surface_len: usize) -> u64 {
    give(load_version(text(file, file_len), text(saved, saved_len), text(surface, surface_len)))
}

/// # Safety
/// As `composer_check`.
#[no_mangle]
pub unsafe extern "C" fn composer_take(event: *const u8, event_len: usize) -> u64 {
    give(take(text(event, event_len)))
}

#[no_mangle]
pub extern "C" fn composer_next() -> u64 {
    give(next())
}

/// # Safety
/// As `composer_check`.
#[no_mangle]
pub unsafe extern "C" fn composer_answer(answers: *const u8, answers_len: usize) -> u64 {
    give(answer(text(answers, answers_len)))
}

/// # Safety
/// As `composer_check`.
#[no_mangle]
pub unsafe extern "C" fn composer_threshold(formula: *const u8, formula_len: usize, facts: *const u8, facts_len: usize) -> u64 {
    give(threshold(text(formula, formula_len), text(facts, facts_len)))
}

/// # Safety
/// Each pointer and length must name UTF-8 text written with `composer_alloc`.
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

/// The profile build's spans and counts, as JSON text, and their reset: spike 3 only (profile.rs).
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

/// Keeps every library the composer will use in the module now, so its size is known before the steps
/// that use them (build plan 6.1e, spike 2). Nothing calls it.
#[no_mangle]
pub extern "C" fn composer_libraries() -> u32 {
    let mut tree = ego_tree::Tree::new(1u32);
    tree.root_mut().append(2);
    let _ = cssparser::Parser::new("order").next();
    let _ = std::any::type_name::<selectors::matching::MatchingMode>();
    let ok = formula::compile("1.0 + 2.0 == 3.0").ok().and_then(|f| f.run(&Default::default(), &[], formula::Wants::Bool).ok());
    let v: Value = json!(ok == Some(json!(true)));
    tree.nodes().count() as u32 + v.as_bool().unwrap_or(false) as u32
}

/// The bytes getrandom asks for on WebAssembly. Only `ahash`'s hash seeds read them, through `boon`,
/// and nothing the composer answers depends on a map's order, so a fixed fill does: the module imports
/// nothing, and a replay runs the same (build plan 6.1e, spike 3).
///
/// # Safety
/// `dest` must name `len` writable bytes, as getrandom promises.
#[cfg(target_arch = "wasm32")]
#[no_mangle]
unsafe extern "Rust" fn __getrandom_v03_custom(dest: *mut u8, len: usize) -> Result<(), getrandom::Error> {
    for (i, b) in std::slice::from_raw_parts_mut(dest, len).iter_mut().enumerate() {
        *b = (i as u8).wrapping_mul(151).wrapping_add(17);
    }
    Ok(())
}
