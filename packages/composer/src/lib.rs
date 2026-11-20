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
pub mod profile;
pub mod select;
pub mod shapes;
pub mod shell;
pub mod trace;
pub mod tree;
pub mod types;

use serde_json::{json, Value};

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
    // The tree's own checks run on a file its schema passed: a title alike, a selector that names nothing.
    if refusals.is_empty() {
        if let Some(tree) = serde_json::from_str::<Value>(file).ok().as_ref().and_then(tree::read) {
            refusals.extend(tree::ids(&tree));
            refusals.extend(tree::titles(&tree));
            refusals.extend(select::check(&tree));
            // Dead ends and the strategy's own limits (6.4c).
            refusals.extend(check::check(&serde_json::from_str::<Value>(file).unwrap_or_default(), &tree));
            refusals.extend(group::when::check(&tree, &serde_json::from_str::<Value>(file).unwrap_or_default()));
            let doc: Value = serde_json::from_str(file).unwrap_or_default();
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
        json!({ "passed": true, "names": names, "file": connection::with_channels(&doc) }).to_string()
    } else {
        json!({ "passed": false, "refusals": refusals }).to_string()
    }
}

thread_local! {
    /// The deployment's program, made by `load`. WebAssembly runs one thread, so one program is the whole state.
    static PROGRAM: std::cell::RefCell<Option<cycle::Program>> = const { std::cell::RefCell::new(None) };
}

/// `load(file, saved, surface)`: the rooms to join, or why the file can't run here. The surface is the
/// stored one the file was checked against; its store schemas type each block's writes (overview rule 18).
pub fn load(file: &str, saved: &str, surface: &str) -> String {
    let doc: Value = match serde_json::from_str(file) {
        Ok(doc) => doc,
        Err(e) => {
            PROGRAM.with(|p| *p.borrow_mut() = None);
            return json!({ "rooms": [], "refused": [format!("the file isn't JSON: {e}")] }).to_string();
        }
    };
    let saved: Value = if saved.trim().is_empty() { Value::Null } else {
        match serde_json::from_str(saved) {
            Ok(saved) => saved,
            Err(e) => {
                PROGRAM.with(|p| *p.borrow_mut() = None);
                return json!({ "rooms": [], "refused": [format!("the saved state isn't readable: {e}")] }).to_string();
            }
        }
    };
    let surface: Value = if surface.trim().is_empty() { Value::Null } else {
        match serde_json::from_str(surface) {
            Ok(surface) => surface,
            Err(e) => {
                PROGRAM.with(|p| *p.borrow_mut() = None);
                return json!({ "rooms": [], "refused": [format!("the surface isn't readable: {e}")] }).to_string();
            }
        }
    };
    match cycle::Program::load(&doc, &saved, &surface) {
        Ok(program) => {
            let rooms: Vec<Value> = program.rooms().into_iter().map(|(room, last)| json!({ "room": room, "last": last })).collect();
            PROGRAM.with(|p| *p.borrow_mut() = Some(program));
            json!({ "rooms": rooms }).to_string()
        }
        Err(refused) => {
            PROGRAM.with(|p| *p.borrow_mut() = None);
            // Each as the host reads it: the block's number and the pointer where it has them, and why.
            let refused: Vec<String> = refused.into_iter().map(|r| {
                let block = r.block.map(|b| format!("{b}: ")).unwrap_or_default();
                let at = if r.pointer.is_empty() { String::new() } else { format!("{}: ", r.pointer) };
                format!("{block}{at}{}", r.reason)
            }).collect();
            json!({ "rooms": [], "refused": refused }).to_string()
        }
    }
}

/// `take(event)`: a door, agent, edit or mission event joins the mailbox; room data and clock ticks are held, the
/// newest of each. Returns nothing when it was taken, else why it wasn't.
pub fn take(event: &str) -> String {
    let event: shapes::Event = match profile::span("parse", || serde_json::from_str(event)) {
        Ok(event) => event,
        Err(e) => return format!("not an event: {e}"),
    };
    PROGRAM.with(|p| match p.borrow_mut().as_mut() {
        Some(program) => {
            profile::span("take", || program.take(event));
            String::new()
        }
        None => "no strategy is loaded".into(),
    })
}

/// `next()`: one of the four answers (`refused` is a commit too large to save: runtime rule 17). With no program loaded there is nothing to do.
pub fn next() -> String {
    PROGRAM.with(|p| match p.borrow_mut().as_mut() {
        Some(program) => cycle::to_text(&profile::span("next", || program.next())),
        None => json!({ "answer": "idle" }).to_string(),
    })
}

/// `answer(answers)`: the tool answers of the gather, then one of the four answers. Unreadable answers count as
/// none, so every call goes unanswered and its readers can't say (cycle::answers_of).
pub fn answer(answers: &str) -> String {
    PROGRAM.with(|p| match p.borrow_mut().as_mut() {
        Some(program) => cycle::to_text(&profile::span("answer", || program.answer(cycle::answers_of(answers)))),
        None => json!({ "answer": "idle" }).to_string(),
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
