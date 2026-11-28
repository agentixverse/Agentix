//! A strategy's connections (docs/reference/composer/connections.mdx): the four kinds, read from the file with
//! their types from the surface; a room's name for each of its lists; the four names a block reads; the
//! three wake rules and an `all` round's deadline; `each`, with one call of `{ jobs }`; and the checks at
//! save that need the surface or that JSON Schema can't make.
//!
//! The surface is what the host hands `check` at every save, read from the installed manifests (rule 11):
//!
//!   { "rooms":   { "<pattern>": { "body": <schema>, "max": <n> } },
//!     "tools":   { "<thread>.<tool>": { "input": <schema>, "output": <schema>, "pure": <bool> } },
//!     "trading": { "<thread>": { "<mode>": { "order_types": [...], "brackets": <bool> } } } }
//!
//! It carries no tick or lot step: the host fits a quantity and a price just before the door (6.8a). An
//! empty surface, `{}`, is a check of the file alone, as the case files make it.
//!
//! Spec: connections.mdx; strategy-file.mdx "A connection"; runtime.mdx rules 2, 5, 12, 14; errors.mdx rule 6;
//! threads/tools/overview.mdx rule 3; threads/assets.mdx.
use crate::file::Refusal;
use crate::formula::{self, Name, Wants};
use crate::tree::Node;
use ego_tree::Tree;
use serde_json::{json, Value as Json};
use std::collections::{BTreeMap, BTreeSet};

/// When a connection's messages wake a block (connections "The wake rules").
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Wake {
    /// Every new item: a room connection with no `wake` wakes so.
    Each,
    /// So often, from `clock.<interval>`, with the lists as they stand then.
    Every(String),
    /// When every coin has an item for the same `time`, or this long after the first coin's item for it.
    All(String),
}

/// One connection, by its kind (connections "The four kinds").
#[derive(Clone, Debug)]
pub enum Kind {
    /// `set_by`: `written` is fixed and holds `is`; `open` is filled before deploy; `scout` is picked inside the schema's bounds.
    Value { schema: Json, set_by: String, is: Option<Json> },
    Room { room: String, assets: Vec<Json>, last: u64, wake: Wake },
    Function { function: String, when: String, input: String, deadline: String },
    Trade { trade: String, mode: String, assets: Option<Json> },
    /// The scout, the journal or the mission, under its fixed name (data-plane rule 1): nothing a block reads by name, but
    /// what crosses it still passes its modifiers.
    Channel { channel: String },
}

/// The connections every strategy has, under fixed names (build plan 6.7f; data-plane rule 1).
pub const CHANNELS: [&str; 3] = ["scout", "journal", "mission"];

#[derive(Clone, Debug, Default)]
pub struct Modifiers {
    pub in_mods: Vec<String>,
    pub out_mods: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct Connection {
    pub name: String,
    pub kind: Kind,
    /// How a block that reads it behaves in a test that can't supply it, kept for 6.10a (connections "In a test").
    pub in_test: Option<String>,
    pub modifiers: Modifiers,
}

/// Every connection in the file, by name. A file that its schema passed has only these four kinds.
pub fn read(doc: &Json) -> BTreeMap<String, Connection> {
    let mut out = BTreeMap::new();
    for (name, c) in doc.get("connections").and_then(Json::as_object).into_iter().flatten() {
        let text = |k: &str| c.get(k).and_then(Json::as_str).map(str::to_string);
        let kind = if let Some(schema) = c.get("value") {
            Kind::Value { schema: schema.clone(), set_by: text("set_by").unwrap_or_default(), is: c.get("is").cloned() }
        } else if let Some(room) = text("room") {
            let wake = match c.get("wake") {
                Some(w) if w.get("every").is_some() => Wake::Every(w["every"].as_str().unwrap_or_default().into()),
                Some(w) if w.get("all").is_some() => Wake::All(w["all"].as_str().unwrap_or_default().into()),
                _ => Wake::Each,
            };
            Kind::Room { room, assets: c.get("assets").and_then(Json::as_array).cloned().unwrap_or_default(), last: c.get("last").and_then(Json::as_u64).unwrap_or(0), wake }
        } else if let Some(function) = text("function") {
            Kind::Function { function, when: text("when").unwrap_or_default(), input: text("input").unwrap_or_default(), deadline: text("deadline").unwrap_or_else(|| "2s".into()) }
        } else if let Some(trade) = text("trade") {
            Kind::Trade { trade, mode: text("mode").unwrap_or_default(), assets: c.get("assets").cloned() }
        } else if let Some(channel) = text("channel") {
            Kind::Channel { channel }
        } else {
            continue;
        };
        let mods = |k: &str| -> Vec<String> {
            c.get("modifiers")
                .and_then(|m| m.get(k))
                .and_then(Json::as_array)
                .into_iter()
                .flatten()
                .filter_map(Json::as_str)
                .map(str::to_string)
                .collect()
        };
        let modifiers = Modifiers { in_mods: mods("in"), out_mods: mods("out") };
        out.insert(name.clone(), Connection { name: name.clone(), kind, in_test: text("in_test"), modifiers });
    }
    out
}

// ── Room names (strategy-file "A connection"; threads/assets) ──

/// A list of assets as one word of a room's name: each asset with `%`, `-`, `.` and `*` escaped, joined by
/// `-`; a list nested inside, by `+` (threads/assets.mdx).
pub fn word_of(list: &Json) -> String {
    let esc = |a: &str| a.replace('%', "%25").replace('-', "%2D").replace('.', "%2E").replace('*', "%2A");
    match list {
        Json::Array(parts) => parts
            .iter()
            .map(|p| match p {
                Json::Array(inner) => inner.iter().filter_map(Json::as_str).map(esc).collect::<Vec<_>>().join("+"),
                other => esc(other.as_str().unwrap_or_default()),
            })
            .collect::<Vec<_>>()
            .join("-"),
        other => esc(other.as_str().unwrap_or_default()),
    }
}

/// A coin's word read back as its pair for a message: each list item joined by `/`, as `binance:SOL/binance:USDT`.
pub fn label_of_word(word: &str) -> String {
    let unesc = |a: &str| a.replace("%2D", "-").replace("%2E", ".").replace("%2A", "*").replace("%25", "%");
    word.split('-').map(unesc).collect::<Vec<_>>().join("/")
}

/// A room connection's rooms: its name with `{assets}` filled from each list, one room per list.
pub fn rooms(c: &Connection) -> Vec<String> {
    match &c.kind {
        Kind::Room { room, assets, .. } if room.contains("{assets}") => assets.iter().map(|list| room.replace("{assets}", &word_of(list))).collect(),
        Kind::Room { room, .. } => vec![room.clone()],
        _ => vec![],
    }
}

/// A room pattern of the surface and a connection's room agree word for word: a `{…}` hole in
/// `pattern` matches any concrete segment (or `{assets}` in `room`), while unfilled placeholders
/// other than `{assets}` in `room` (e.g. `{interval}`) are rejected.
pub fn fits_pattern(pattern: &str, room: &str) -> bool {
    let (p, r): (Vec<&str>, Vec<&str>) = (pattern.split('.').collect(), room.split('.').collect());
    p.len() == r.len()
        && p.iter().zip(&r).all(|(a, b)| {
            if b.starts_with('{') && *b != "{assets}" {
                return false;
            }
            a == b || a.starts_with('{') || *b == "{assets}"
        })
}

// ── The four names (connections "The four names") ──

/// One item of a room: `{ id, time, body }`, oldest first in `range`.
pub type Item = Json;

/// What a block reads of one room connection, from the items the runtime holds: `latest`, `range` (oldest
/// first, ending in `latest`), `as_of` and `age`. Can't say when the list holds an error or is empty (rules 6
/// and 7; errors rule 6). A message replaced before a cycle reads it is never seen, and there is no gap to check
/// (runtime rule 12).
pub fn room_names(items: &[Item], error: Option<&str>, now: f64) -> Result<Json, String> {
    if let Some(e) = error {
        return Err(format!("the room said an error in place of its list: {e}"));
    }
    let newest = items.first().ok_or("the room has no items yet")?;
    let as_of = newest
        .get("time")
        .or_else(|| newest.get("as_of"))
        .or_else(|| newest.get("at"))
        .and_then(Json::as_f64)
        .unwrap_or(0.0);
    Ok(json!({ "body": items, "as_of": as_of, "age": now - as_of }))
}

/// What a block reads of one function connection: its newest answer as `body`, `as_of` and `age`. Can't say
/// when it gave none in time, or answered an error (rule 6; runtime rule 5).
pub fn function_names(answer: Option<&Json>, answered_at: f64, now: f64) -> Result<Json, String> {
    let answer = answer.ok_or("it gave no answer before its deadline")?;
    if answer.get("error").is_some() && answer.as_object().is_some_and(|o| o.len() == 1) {
        return Err(format!("it answered an error: {}", answer["error"]));
    }
    Ok(json!({ "body": answer, "as_of": answered_at, "age": now - answered_at }))
}

// ── The wake rules (connections "The wake rules"; rule 9) ──

/// An `all` round: one `time`, the coins that have an item for it, and its deadline from the first.
#[derive(Clone, Debug)]
pub struct AllRound {
    pub time: f64,
    pub deadline_at: f64,
    pub arrived: BTreeSet<String>,
}

impl AllRound {
    /// The first coin's item for `time` opens the round, which closes `wait_ms` later at the latest.
    pub fn open(time: f64, first: &str, arrived_at: f64, wait_ms: f64) -> Self {
        AllRound { time, deadline_at: arrived_at + wait_ms, arrived: BTreeSet::from([first.to_string()]) }
    }
    pub fn arrive(&mut self, coin: &str) {
        self.arrived.insert(coin.to_string());
    }
    /// Whether the round wakes its blocks now: every coin is in, or the deadline has passed.
    pub fn ready(&self, coins: &[String], now: f64) -> bool {
        coins.iter().all(|c| self.arrived.contains(c)) || now >= self.deadline_at
    }
    /// The coins that sit the round out, and their journal entry: `connection.missed` (rule 9).
    pub fn missed(&self, connection: &str, coins: &[(String, Json)]) -> Option<Json> {
        let out: Vec<Json> = coins.iter().filter(|(w, _)| !self.arrived.contains(w)).map(|(_, list)| list.clone()).collect();
        (!out.is_empty()).then(|| json!({ "type": "connection.missed", "content": { "connection": connection, "coins": out } }))
    }
}

/// A duration as milliseconds: a whole number of at least 1 and `s`, `m`, `h`, `d` or `w` (strategy-file rule 7).
pub fn ms_of(d: &str) -> Option<f64> {
    let (n, unit) = d.split_at(d.len().checked_sub(1)?);
    let n: f64 = n.parse().ok()?;
    Some(n * match unit { "s" => 1e3, "m" => 6e4, "h" => 3.6e6, "d" => 8.64e7, "w" => 6.048e8, _ => return None })
}

// ── `each` (rules 8 and 12; tools rule 3) ──

/// A function connection following a room a group runs `each` over is called once, as `{ jobs }`: one job
/// per list with a new item, in the order of `assets`. `inputs` is each list's input, from its formula.
pub fn jobs(lists: &[Json], new: &BTreeSet<String>, inputs: &dyn Fn(&Json) -> Json) -> (Vec<String>, Json) {
    let picked: Vec<&Json> = lists.iter().filter(|l| new.contains(&word_of(l))).collect();
    (picked.iter().map(|l| word_of(l)).collect(), json!({ "jobs": picked.iter().map(|l| inputs(l)).collect::<Vec<_>>() }))
}

/// Each copy's own answer, back from one `{ jobs }` call, by its list's word.
pub fn answers(words: &[String], output: &Json) -> BTreeMap<String, Json> {
    let jobs = output.get("jobs").and_then(Json::as_array).cloned().unwrap_or_default();
    words.iter().cloned().zip(jobs).collect()
}

// ── At save ──

/// What a formula sees of each connection, with the surface's schemas where it has them (cel "Our three
/// checks"; rules 3 and 5). A trade connection is read by `via`, not by a formula.
pub fn names(connections: &BTreeMap<String, Connection>, surface: &Json) -> BTreeMap<String, Name> {
    let mut out = BTreeMap::new();
    for name in reading_order(connections) {
        let c = &connections[&name];
        let n = match &c.kind {
            Kind::Channel { .. } => continue,
            Kind::Value { schema, .. } => Name { schema: schema.clone(), last: None },
            Kind::Room { room, last, .. } => {
                let item = room_entry(surface, room).and_then(|r| r.get("body")).map(inline_local_refs).unwrap_or(json!({}));
                Name { schema: three_names(json!({ "type": "array", "items": item })), last: Some(*last) }
            }
            Kind::Function { function, .. } => {
                let output = surface.get("tools").and_then(|t| t.get(function)).and_then(|t| t.get("output")).map(inline_local_refs).unwrap_or(json!({}));
                Name { schema: three_names(output), last: Some(1) }
            }
            Kind::Trade { .. } => {
                let door_answer: Json = serde_json::from_str(include_str!("../../spec/schemas/composer.door-answer.schema.json")).unwrap_or(json!({}));
                Name { schema: door_answer, last: None }
            }
        };
        if !c.modifiers.in_mods.is_empty() {
            out.insert(name.clone(), trace_in_modifiers(&c.modifiers.in_mods, n, &out, surface));
        } else {
            out.insert(name.clone(), n);
        }
    }
    out
}

/// The connections a group runs `each` over: the coin sets that a formula outside a copy reads as every coin together.
pub fn coin_sets_run_each(tree: &Tree<Node>) -> BTreeSet<String> {
    crate::tree::in_order(tree).filter_map(|n| n.value().each.clone()).collect()
}

/// What a formula outside a copy of an `each` group sees: for a connection a group runs `each` over, every coin's four
/// names together, as a list in the order of the assets; a function over one is the same, one answer per coin (connections
/// rule 8). Any other connection keeps its own names. Inside a copy, the same name is the copy's own coin (`names`).
pub fn names_outside(connections: &BTreeMap<String, Connection>, surface: &Json, each_over: &BTreeSet<String>) -> BTreeMap<String, Name> {
    let mut out = names(connections, surface);
    for (name, c) in connections {
        let listed = match &c.kind {
            Kind::Room { .. } => each_over.contains(name),
            Kind::Function { when, .. } => each_over.contains(when),
            Kind::Value { .. } | Kind::Trade { .. } | Kind::Channel { .. } => false,
        };
        if let (true, Some(n)) = (listed, out.get_mut(name)) {
            n.schema = json!({ "type": "array", "items": n.schema.clone() });
        }
    }
    out
}

/// Whether a formula sits in a copy of an `each` group, where a connection over several coins is one coin (connections
/// rule 8). A formula of a connection, such as a function's input, is evaluated once per coin, so it counts as one.
fn in_copy(doc: &Json, tree: &Tree<Node>, pointer: &str) -> bool {
    match crate::tree::number_at(doc, pointer) {
        None => true,
        Some(number) => crate::tree::in_order(tree).find(|n| n.value().number == number).is_some_and(|n| n.ancestors().any(|a| a.value().each.is_some())),
    }
}

fn three_names(body: Json) -> Json {
    json!({ "type": "object", "properties": { "body": body, "as_of": { "type": "number" }, "age": { "type": "number" } }, "required": ["body", "as_of", "age"] })
}

fn room_entry<'a>(surface: &'a Json, room: &str) -> Option<&'a Json> {
    surface.get("rooms")?.as_object()?.iter().find(|(p, _)| fits_pattern(p, room)).map(|(_, v)| v)
}

/// One value a block keeps: its block's number, its key, its formula and where that sits.
struct Kept { block: String, key: String, text: String, pointer: String }

fn kept(doc: &Json, tree: &Tree<Node>) -> Vec<Kept> {
    let mut out = vec![];
    for n in crate::tree::in_order(tree) {
        let node = n.value();
        let keep = doc.pointer(&node.pointer).and_then(|v| v.get("keep")).and_then(Json::as_object).cloned().unwrap_or_default();
        for (key, f) in keep {
            if let Json::String(text) = f {
                out.push(Kept { block: node.number.clone(), key: key.clone(), text, pointer: format!("{}/keep/{}", node.pointer, key.replace('~', "~0").replace('/', "~1")) });
            }
        }
    }
    out
}

/// The blocks a selector finds, by number.
pub(crate) fn found(tree: &Tree<Node>, selector: &str) -> Vec<String> {
    crate::select::parse(selector).map(|p| crate::select::find(tree, &p, &Default::default())).unwrap_or_default()
}

/// What each block keeps, its store's schema by block number, typed by cel-core in the order the stores
/// read each other (6.3c): a store is typed after every store its formula reads, its own block's through
/// `self.store` and every block's a selector in it finds. Stores that read each other in a cycle are typed
/// together if one type, a number, true or false, or text, settles all of them; if none does, they are
/// refused, named. A store whose formula is refused is refused when read, with that reason.
pub fn stores(doc: &Json, tree: &Tree<Node>, names: &BTreeMap<String, Name>) -> (BTreeMap<String, Json>, Vec<Refusal>) {
    use crate::types::{Types, REFUSED};
    let all = kept(doc, tree);
    let compiled: Vec<Option<formula::Formula>> = all.iter().map(|k| formula::compile(&k.text).ok()).collect();
    // What each store waits on.
    let index = |block: &str, key: &str| all.iter().position(|k| k.block == block && k.key == key);
    let waits: Vec<Vec<usize>> = all.iter().zip(&compiled).map(|(k, f)| {
        let Some(f) = f else { return vec![] };
        let mut on: Vec<usize> = f.own_store_reads().iter().filter_map(|key| index(&k.block, key)).collect();
        let selected = f.selected_store_reads();
        for (sel_idx, s) in f.selectors.iter().enumerate() {
            let at = found(tree, s);
            let mut indexed: Vec<usize> = vec![];
            let mut all_indexed = false;
            for (si, item_idx) in selected.keys() {
                if *si == sel_idx {
                    if let Some(idx) = item_idx {
                        all_indexed = true;
                        indexed.push(*idx);
                    } else {
                        all_indexed = false;
                        break;
                    }
                }
            }
            if all_indexed {
                for idx in indexed {
                    if let Some(b) = at.get(idx) {
                        on.extend(all.iter().enumerate().filter(|(_, x)| x.block == *b).map(|(i, _)| i));
                    }
                }
            } else {
                for b in at {
                    on.extend(all.iter().enumerate().filter(|(_, x)| x.block == b).map(|(i, _)| i));
                }
            }
        }
        on.sort();
        on.dedup();
        on
    }).collect();
    // The stores in the order they can be typed: each group of stores that read each other, after what they read (Tarjan).
    let groups = strongly_connected(&waits);
    let mut typed: BTreeMap<usize, Json> = BTreeMap::new();
    let mut refusals = vec![];
    let store_of = |block: &str, typed: &BTreeMap<usize, Json>| -> Json {
        let fields: serde_json::Map<String, Json> = typed.iter().filter(|(i, _)| all[**i].block == block).map(|(i, s)| (all[*i].key.clone(), s.clone())).collect();
        let required: Vec<String> = fields.keys().cloned().collect();
        json!({ "type": "object", "properties": fields, "required": required, "additionalProperties": false })
    };
    let type_one = |i: usize, typed: &BTreeMap<usize, Json>, types: &std::sync::Arc<Types>| -> Result<Json, String> {
        let f = compiled[i].as_ref().ok_or_else(|| format!("{}'s formula doesn't compile", all[i].key))?;
        let mut seen = names.clone();
        seen.insert("self".into(), Name { schema: formula::block_schema(&store_of(&all[i].block, typed)), last: None });
        let blocks = |s: &str, idx: Option<usize>| -> (u64, Json) {
            let at = found(tree, s);
            let stores: Vec<Json> = match idx {
                Some(i) => at.get(i).map(|b| store_of(b, typed)).into_iter().collect(),
                None => at.iter().map(|b| store_of(b, typed)).collect(),
            };
            (at.len().max(1) as u64, formula::found_schema(s, &stores))
        };
        f.output_schema_at(&seen, &blocks, Wants::Any, types)
    };
    for group in groups {
        let cycle = group.len() > 1 || waits[group[0]].contains(&group[0]);
        if !cycle {
            let i = group[0];
            let types = Types::new();
            // A formula refused is refused once, by the formula checks; a type no store can hold is refused here,
            // naming its block and store (the master's review 1).
            let res = type_one(i, &typed, &types);
            let schema = match &res {
                Ok(s) => s.clone(),
                Err(why) => {
                    if why.contains("which a store can't keep") {
                        refusals.push(Refusal { block: Some(all[i].block.clone()), pointer: all[i].pointer.clone(), code: "store.unholdable".into(), reason: format!("{} keeps {}, which a store can't hold: {why}", all[i].block, all[i].key) });
                    }
                    json!({ REFUSED: format!("{} keeps {}, whose formula is refused: {why}", all[i].block, all[i].key) })
                }
            };
            if compiled[i].is_some() && res.is_ok() && schema.to_string().contains(REFUSED) {
                let why = crate::types::first_reason(&schema).unwrap_or_default();
                refusals.push(Refusal { block: Some(all[i].block.clone()), pointer: all[i].pointer.clone(), code: "store.unholdable".into(), reason: format!("{} keeps {}, which a store can't hold: {why}", all[i].block, all[i].key) });
            }
            typed.insert(i, schema);
            continue;
        }
        let named: Vec<String> = group.iter().map(|i| format!("{} {}", all[*i].block, all[*i].key)).collect();
        // A cycle nothing outside anchors never holds a value, whatever its type (the master's review 2).
        let anchored = group.iter().any(|i| compiled[*i].as_ref().is_some_and(|f| f.anchored()) || waits[*i].iter().any(|j| !group.contains(j)));
        if !anchored {
            let first = &all[group[0]];
            let reason = if group.len() == 1 { format!("{} reads only itself, so it never holds a value", named[0]) } else { format!("{} read only each other, so they never hold a value", named.join(", ")) };
            refusals.push(Refusal { block: Some(first.block.clone()), pointer: first.pointer.clone(), code: "store.unanchored_cycle".into(), reason });
            for i in &group {
                typed.insert(*i, json!({ REFUSED: format!("{} is in a cycle of stores that never holds a value", all[*i].key) }));
            }
            continue;
        }
        let settles: Vec<Json> = [json!({ "type": "number" }), json!({ "type": "boolean" }), json!({ "type": "string" })].into_iter().filter(|guess| {
            let mut trial = typed.clone();
            for i in &group {
                trial.insert(*i, guess.clone());
            }
            group.iter().all(|i| type_one(*i, &trial, &Types::new()).as_ref() == Ok(guess))
        }).collect();
        match settles.as_slice() {
            [t] => group.iter().for_each(|i| { typed.insert(*i, t.clone()); }),
            // More than one type settles it: nothing outside anchors it, so it never holds a value.
            [_, _, ..] => {
                let first = &all[group[0]];
                let reason = if group.len() == 1 { format!("{} reads only itself, so it never holds a value", named[0]) } else { format!("{} read only each other, so they never hold a value", named.join(", ")) };
                refusals.push(Refusal { block: Some(first.block.clone()), pointer: first.pointer.clone(), code: "store.unanchored_cycle".into(), reason });
                for i in &group {
                    typed.insert(*i, json!({ REFUSED: format!("{} is in a cycle of stores that never holds a value", all[*i].key) }));
                }
            }
            [] => {
                let first = &all[group[0]];
                refusals.push(Refusal { block: Some(first.block.clone()), pointer: first.pointer.clone(), code: "store.untyped_cycle".into(), reason: format!("the stores {} read each other in a cycle, and no one type settles them: a number, true or false, or text", named.join(", ")) });
                for i in &group {
                    typed.insert(*i, json!({ REFUSED: format!("{} is in a cycle of stores that can't be typed", all[*i].key) }));
                }
            }
        }
    }
    let mut out: BTreeMap<String, Json> = BTreeMap::new();
    for n in crate::tree::in_order(tree) {
        out.insert(n.value().number.clone(), store_of(&n.value().number, &typed));
    }
    (out, refusals)
}

/// The groups of a graph's nodes that reach each other, each after the groups it reaches (Tarjan's).
pub fn strongly_connected(edges: &[Vec<usize>]) -> Vec<Vec<usize>> {
    struct S<'a> { edges: &'a [Vec<usize>], index: Vec<Option<usize>>, low: Vec<usize>, on: Vec<bool>, stack: Vec<usize>, next: usize, out: Vec<Vec<usize>> }
    fn visit(s: &mut S, v: usize) {
        s.index[v] = Some(s.next);
        s.low[v] = s.next;
        s.next += 1;
        s.stack.push(v);
        s.on[v] = true;
        for &w in &s.edges[v] {
            match s.index[w] {
                None => {
                    visit(s, w);
                    s.low[v] = s.low[v].min(s.low[w]);
                }
                Some(i) if s.on[w] => s.low[v] = s.low[v].min(i),
                _ => {}
            }
        }
        if Some(s.low[v]) == s.index[v] {
            let mut group = vec![];
            while let Some(w) = s.stack.pop() {
                s.on[w] = false;
                group.push(w);
                if w == v {
                    break;
                }
            }
            group.sort();
            s.out.push(group);
        }
    }
    let n = edges.len();
    let mut s = S { edges, index: vec![None; n], low: vec![0; n], on: vec![false; n], stack: vec![], next: 0, out: vec![] };
    for v in 0..n {
        if s.index[v].is_none() {
            visit(&mut s, v);
        }
    }
    s.out
}

/// Whether a surface was handed in: `{}` checks the file alone.
pub fn has_surface(surface: &Json) -> bool {
    surface.as_object().is_some_and(|o| !o.is_empty())
}

/// The fields of an order that are a number, where a formula must answer one.
const NUMBER_FIELDS: [&str; 4] = ["qty", "quote_qty", "price", "trigger_price"];

/// Every check at save that needs the surface, or that JSON Schema can't make because it can't follow
/// `each` to a room's lists. Each refusal names the block's number, or the connection.
pub fn check(doc: &Json, tree: &Tree<Node>, surface: &Json) -> Vec<Refusal> {
    let connections = read(doc);
    let mut out = vec![];
    let refuse = |block: Option<String>, pointer: String, code: &str, reason: String| Refusal { block, pointer, code: code.into(), reason };

    // Rules 3 and 14: each value fits its own schema, and each connection a block names is there, of its kind.
    let (refused_values, untyped) = values(&connections);
    out.extend(refused_values);
    out.extend(named(doc, tree, &connections));

    // The scout, the journal and the mission are their own kinds, each under its own fixed name (data-plane rule 1).
    for (name, c) in &connections {
        let channel = match &c.kind { Kind::Channel { channel } => Some(channel.as_str()), _ => None };
        if CHANNELS.contains(&name.as_str()) && channel != Some(name.as_str()) {
            out.push(refuse(None, format!("/connections/{name}"), "connection.fixed_name", format!("{name} is the {name}'s own connection: write it as {{ \"channel\": \"{name}\" }}, and give the other connection another name")));
        } else if let Some(channel) = channel.filter(|ch| *ch != name) {
            out.push(refuse(None, format!("/connections/{name}"), "connection.fixed_name", format!("{name} is the {channel}'s connection, which is named {channel}")));
        }
    }

    // Every room connection names a positive whole `last`, with no default (decision of 2026-11-19).
    for (name, c) in &connections {
        if let Kind::Room { last: 0, .. } = &c.kind {
            out.push(refuse(None, format!("/connections/{name}/last"), "connection.bad_room_max", format!("{name}: a room connection needs a positive whole last, with no default")));
        }
    }

    // Rule 11: every room, tool and trading thread the file names is on the surface.
    if has_surface(surface) {
        for (name, c) in &connections {
            let pointer = format!("/connections/{name}");
            match &c.kind {
                Kind::Room { room, .. } => match room_entry(surface, room) {
                    None => out.push(refuse(None, pointer, "connection.missing_room", format!("{name}: no installed thread has the room {room}"))),
                    Some(entry) => {
                        if let Some(why) = schema_problem(entry.get("body"), true) {
                            let code = if why.starts_with("can't be typed") { "type.untyped_schema" } else { "connection.bad_tool_schema" };
                            out.push(refuse(None, pointer, code, format!("{name}: room {room} body schema {why}")));
                        }
                    }
                },
                Kind::Function { function, .. } => match surface.get("tools").and_then(|t| t.get(function)) {
                    None => out.push(refuse(None, pointer, "connection.missing_tool", format!("{name}: no installed thread has the tool {function}"))),
                    Some(entry) => for field in ["input", "output"] {
                        if let Some(why) = schema_problem(entry.get(field), field == "output") {
                            let code = if why.starts_with("can't be typed") { "type.untyped_schema" } else { "connection.bad_tool_schema" };
                            out.push(refuse(None, pointer.clone(), code, format!("{name}: tool {function} {field} schema {why}")));
                        }
                    },
                },
                Kind::Trade { trade, mode, .. } if surface.get("trading").and_then(|t| t.get(trade)).and_then(|t| t.get(mode)).is_none() => {
                    out.push(refuse(None, pointer, "connection.missing_trade", format!("{name}: no installed thread trades {mode} as {trade}")))
                }
                _ => {}
            }
        }
    }
    if !out.is_empty() {
        return out;
    }

    // A function's `when` is a room connection.
    for (name, c) in &connections {
        if let Kind::Function { when, .. } = &c.kind {
            if !matches!(connections.get(when).map(|w| &w.kind), Some(Kind::Room { .. })) {
                out.push(refuse(None, format!("/connections/{name}/when"), "connection.bad_when", format!("{name} follows {when}, which is no room connection here")));
            }
        }
    }

    // Rules 3 and 5, with the surface: each formula's dry run and its answer's type, and a function's input
    // fitting its tool's input schema.
    if has_surface(surface) {
        let seen = names(&connections, surface);
        let outside = names_outside(&connections, surface, &coin_sets_run_each(tree));
        let (kept, cycles) = stores(doc, tree, &seen);
        out.extend(cycles);
        let blocks = |s: &str, idx: Option<usize>| -> (u64, Json) {
            let at = found(tree, s);
            let each: Vec<Json> = match idx {
                Some(i) => at.get(i).map(|b| kept.get(b).cloned().unwrap_or(json!({}))).into_iter().collect(),
                None => at.iter().map(|b| kept.get(b).cloned().unwrap_or(json!({}))).collect(),
            };
            (at.len().max(1) as u64, formula::found_schema(s, &each))
        };
        for (pointer, text, wants) in formula::in_file(doc) {
            // A formula reading a value whose schema was refused is refused there, once.
            if formula::compile(&text).is_ok_and(|f| f.reads.iter().any(|n| untyped.contains(n))) {
                continue;
            }
            let wants = if wants == Wants::Any && NUMBER_FIELDS.iter().any(|f| pointer.contains(&format!("/fields/{f}/cel"))) { Wants::Number } else { wants };
            // The names it sees: a copy's coin inside an `each`, every coin together outside one.
            let mut seen = if in_copy(doc, tree, &pointer) { seen.clone() } else { outside.clone() };
            // `self` is the block the formula sits in, with what it keeps (and resting order fields for `update`).
            if let Some(store) = crate::tree::number_at(doc, &pointer).and_then(|b| kept.get(&b)) {
                let mut self_schema = formula::block_schema(store);
                if pointer.contains("/update/") {
                    if let Some(props) = self_schema.get_mut("properties").and_then(Json::as_object_mut) {
                        for k in ["trigger_price", "price", "qty"] {
                            props.entry(k.to_string()).or_insert_with(|| json!({ "type": "number" }));
                        }
                    }
                    let req = self_schema.as_object_mut().and_then(|o| {
                        Some(o.entry("required").or_insert_with(|| json!([])).as_array_mut()?)
                    });
                    if let Some(req) = req {
                        for k in ["trigger_price", "price", "qty"] {
                            if !req.iter().any(|v| v.as_str() == Some(k)) {
                                req.push(json!(k));
                            }
                        }
                    }
                }
                seen.insert("self".into(), Name { schema: self_schema, last: None });
            } else if pointer.contains("/update/") {
                seen.insert(
                    "self".into(),
                    Name {
                        schema: json!({
                            "type": "object",
                            "properties": {
                                "trigger_price": { "type": "number" },
                                "price": { "type": "number" },
                                "qty": { "type": "number" }
                            },
                            "required": ["trigger_price", "price", "qty"],
                            "additionalProperties": false
                        }),
                        last: None,
                    },
                );
            }
            // Inject in-scope `let` bindings so formulas can reference them with full type checking.
            inject_let_names_at(doc, tree, &pointer, &mut seen, &blocks, &std::sync::Arc::new(crate::types::Types::default()));
            if let Some(why) = formula::refused_at(&text, &seen, &blocks, wants) {
                out.push(refuse(crate::tree::number_at(doc, &pointer), pointer.clone(), formula::code_of_reason(&why), format!("the formula \"{text}\": {why}")));
                continue;
            }
            // A function's input, from a sample, fits what its tool takes (rule 5).
            if let Some(name) = pointer.strip_prefix("/connections/").and_then(|p| p.strip_suffix("/input")) {
                if let Some(Kind::Function { function, .. }) = connections.get(name).map(|c| &c.kind) {
                    // By type, on every branch it can take (the master's review 1), not on one sample.
                    let input_schema = inline_local_refs(&surface["tools"][function]["input"]);
                    if let Ok(f) = formula::compile(&text) {
                        if let Some(why) = f.input_refused_at(&seen, &blocks, &input_schema) {
                            out.push(refuse(None, pointer.clone(), "type.input_mismatch", format!("{name}'s input doesn't fit {function}'s: {why}")));
                        }
                    }
                }
            }
        }
        // The trade connections a sell sized `"held"` goes through: their `out` modifiers also take that form (9.4d).
        let held_via: BTreeSet<String> = crate::tree::in_order(tree)
            .filter(|n| doc.pointer(&format!("{}/fields/qty", n.value().pointer)) == Some(&json!("held")))
            .filter_map(|n| n.value().via.clone())
            .collect();
        check_modifiers(&connections, surface, &seen, &blocks, &held_via, &mut out);
    }
    check_modifier_loops(&connections, &mut out);

    // The three checks on a trade connection's list, which JSON Schema can't follow through `each`.
    for n in crate::tree::in_order(tree) {
        let node = n.value();
        let Some(via) = node.via.as_deref() else { continue };
        let Some(Kind::Trade { mode, assets, .. }) = connections.get(via).map(|c| &c.kind) else { continue };
        let each = n.ancestors().find_map(|a| a.value().each.clone());
        // An `each` that names no room connection is refused once, by `named`.
        if each.as_ref().is_some_and(|e| !matches!(connections.get(e).map(|c| &c.kind), Some(Kind::Room { assets, .. }) if !assets.is_empty())) {
            continue;
        }
        let pointer = format!("{}/via", node.pointer);
        match (&each, assets) {
            (None, None) => out.push(refuse(Some(node.number.clone()), pointer, "trade.missing_assets", format!("{via} names no assets, and this order is under no `each` group to give its list"))),
            (Some(e), Some(_)) => out.push(refuse(Some(node.number.clone()), pointer, "trade.duplicate_assets", format!("{via} names its assets, and this order is under `each: {e}`, whose copy gives the list: leave `assets` off"))),
            (Some(e), None) => {
                // Spot trades `[base, quote]` (spot rule 11): each list of the room it runs over must be two.
                if mode == "spot" {
                    if let Some(Kind::Room { assets: lists, .. }) = connections.get(e).map(|c| &c.kind) {
                        for list in lists {
                            let size = list.as_array().map(Vec::len).unwrap_or(0);
                            if size != 2 {
                                out.push(refuse(Some(node.number.clone()), pointer.clone(), "trade.bad_spot_assets", format!("a spot order trades [base, quote], and {e} has a list of {size}: {list}")));
                            }
                        }
                    }
                }
            }
            (None, Some(_)) => {}
        }
    }
    out
}

/// Rule 3: a written value's `is`, and a value's `default`, fit its own schema; and some value can.
/// Also the values whose schema gives no type, refused here once rather than at every formula reading them.
fn values(connections: &BTreeMap<String, Connection>) -> (Vec<Refusal>, BTreeSet<String>) {
    let mut out = vec![];
    let mut untyped = BTreeSet::new();
    for (name, c) in connections {
        let Kind::Value { schema, is, .. } = &c.kind else { continue };
        let pointer = format!("/connections/{name}");
        let types = crate::types::Types::new();
        if let Some(why) = types.source_problem(schema, name) {
            out.push(Refusal { block: None, pointer: format!("{pointer}/value"), code: "type.untyped_schema".into(), reason: format!("{name}'s value schema: {why}") });
            untyped.insert(name.clone());
            continue;
        }
        if let Some(why) = unsatisfiable(schema) {
            out.push(Refusal { block: None, pointer: format!("{pointer}/value"), code: "value.unsatisfiable".into(), reason: format!("{name}'s value schema: no value fits it, since {why}") });
            continue;
        }
        if let Some(why) = is.as_ref().and_then(|v| fits(schema, v)) {
            out.push(Refusal { block: None, pointer: format!("{pointer}/is"), code: "value.limits".into(), reason: format!("{name} is {}, which doesn't fit its value schema: {why}", is.as_ref().unwrap()) });
        }
        if let Some(d) = schema.get("default") {
            if let Some(why) = fits(schema, d) {
                out.push(Refusal { block: None, pointer: format!("{pointer}/value/default"), code: "value.limits".into(), reason: format!("{name}'s default {d} doesn't fit its value schema: {why}") });
            }
        }
    }
    (out, untyped)
}

/// Why no value can fit a schema, for the bounds a value schema writes, or nothing.
fn unsatisfiable(schema: &Json) -> Option<String> {
    let n = |k: &str| schema.get(k).and_then(Json::as_f64);
    let low = n("minimum").map(|v| (v, false)).into_iter().chain(n("exclusiveMinimum").map(|v| (v, true))).max_by(|a, b| a.0.total_cmp(&b.0));
    let high = n("maximum").map(|v| (v, false)).into_iter().chain(n("exclusiveMaximum").map(|v| (v, true))).min_by(|a, b| a.0.total_cmp(&b.0));
    if let (Some((lo, lx)), Some((hi, hx))) = (low, high) {
        if lo > hi || (lo == hi && (lx || hx)) {
            return Some(format!("its lowest, {lo}, is above its highest, {hi}"));
        }
    }
    for (min, max) in [("minLength", "maxLength"), ("minItems", "maxItems"), ("minProperties", "maxProperties")] {
        if let (Some(a), Some(b)) = (n(min), n(max)) {
            if a > b {
                return Some(format!("{min} {a} is above {max} {b}"));
            }
        }
    }
    if schema.get("enum").and_then(Json::as_array).is_some_and(Vec::is_empty) {
        return Some("its enum lists nothing".into());
    }
    None
}

/// Rule 14: each connection a block names, by `via`, `on`, `asks_scout` or `each`, is there and of its kind.
fn named(doc: &Json, tree: &Tree<Node>, connections: &BTreeMap<String, Connection>) -> Vec<Refusal> {
    let mut out = vec![];
    for n in crate::tree::in_order(tree) {
        let node = n.value();
        let v = doc.pointer(&node.pointer).unwrap_or(&Json::Null);
        type NamedField = (&'static str, &'static str, fn(&Kind) -> bool);
        let fields: [NamedField; 4] = [
            ("via", "trade", |k| matches!(k, Kind::Trade { .. })),
            ("on", "room or function", |k| matches!(k, Kind::Room { .. } | Kind::Function { .. })),
            ("asks_scout", "value", |k| matches!(k, Kind::Value { .. })),
            ("each", "room", |k| matches!(k, Kind::Room { .. })),
        ];
        for (field, kind, fits) in fields {
            let Some(name) = v.get(field).and_then(Json::as_str) else { continue };
            if field == "asks_scout" && name == "go" {
                continue;
            }
            let refuse = |code: &str, reason: String| Refusal { block: Some(node.number.clone()), pointer: format!("{}/{field}", node.pointer), code: code.into(), reason };
            match connections.get(name).map(|c| &c.kind) {
                Some(k) if !fits(k) => out.push(refuse("connection.wrong_kind", format!("{field} names {name}, which is no {kind} connection here"))),
                None => out.push(refuse("connection.wrong_kind", format!("{field} names {name}, which is no {kind} connection here"))),
                // `each` copies a group per list, so its room needs lists (the master's review 2).
                Some(Kind::Room { assets, .. }) if field == "each" && assets.is_empty() => out.push(refuse("connection.each_no_assets", format!("each names {name}, which has no asset lists to copy over"))),
                // A value the scout fills is one it may set: a written or open value is fixed (the master's review 2).
                Some(Kind::Value { set_by, .. }) if field == "asks_scout" && set_by != "scout" => out.push(refuse("connection.scout_readonly", format!("asks_scout names {name}, which is {set_by}, so the scout can't set it: make it set_by scout"))),
                _ => {}
            }
        }
    }
    out
}

fn schema_problem(schema: Option<&Json>, read: bool) -> Option<String> {
    let Some(schema) = schema else { return Some("is missing".into()) };
    if read {
        if let Some(why) = crate::types::Types::new().source_problem(schema, "the source") {
            return Some(format!("can't be typed: {why}"));
        }
    }
    let (mut schemas, mut compiler) = (boon::Schemas::new(), boon::Compiler::new());
    if let Err(e) = compiler.add_resource("https://agentix.invalid/surface.json", schema.clone()) {
        return Some(format!("is invalid: {e}"));
    }
    compiler.compile("https://agentix.invalid/surface.json", &mut schemas).err().map(|e| format!("is invalid: {e}"))
}

/// Why a value doesn't fit a JSON Schema, or nothing.
pub(crate) fn fits(schema: &Json, value: &Json) -> Option<String> {
    let (mut schemas, mut compiler) = (boon::Schemas::new(), boon::Compiler::new());
    if let Err(e) = compiler.add_resource("https://agentix.invalid/tool-input.json", schema.clone()) { return Some(format!("invalid schema: {e}")); }
    let index = match compiler.compile("https://agentix.invalid/tool-input.json", &mut schemas) {
        Ok(index) => index,
        Err(e) => return Some(format!("invalid schema: {e}")),
    };
    schemas.validate(value, index).err().map(|e| e.to_string())
}

// ── The type of every name (connections "The type of every name") ──

/// Inline acyclic local JSON Pointer references in one schema document. Unresolved,
/// external, recursive and validation-sibling references remain intact; composition is
/// retained rather than approximated. The root must be the original schema document.
pub fn inline_local_refs(schema: &Json) -> Json {
    fn walk(node: &Json, root: &Json, active: &mut BTreeSet<String>) -> Json {
        match node {
            Json::Object(map) => {
                if map.keys().all(|k| matches!(k.as_str(), "$ref" | "$defs" | "definitions" | "$schema" | "$id" | "title" | "description")) {
                    if let Some(reference) = map.get("$ref").and_then(Json::as_str) {
                        if let Some(pointer) = reference.strip_prefix('#') {
                            if let Some(target) = root.pointer(pointer) {
                                if active.insert(reference.to_string()) {
                                    let result = walk(target, root, active);
                                    active.remove(reference);
                                    return result;
                                }
                            }
                        }
                    }
                }
                Json::Object(map.iter().map(|(k, v)| {
                    let value = if matches!(k.as_str(), "default" | "examples" | "example" | "const" | "enum") { v.clone() } else { walk(v, root, active) };
                    (k.clone(), value)
                }).collect())
            }
            Json::Array(a) => Json::Array(a.iter().map(|v| walk(v, root, active)).collect()),
            _ => node.clone(),
        }
    }
    walk(schema, schema, &mut BTreeSet::new())
}

// Paths ending in `[]` describe an arbitrary array item, not a concrete index.
fn flatten_type(path: &str, schema: &Json, root: &Json, out: &mut BTreeMap<String, Json>, refs: &mut BTreeSet<String>) {
    out.insert(path.to_string(), schema.clone());
    if let Some(reference) = schema.get("$ref").and_then(Json::as_str) {
        if let Some(pointer) = reference.strip_prefix('#') {
            if refs.insert(reference.to_string()) {
                if let Some(target) = root.pointer(pointer) {
                    flatten_type(path, target, root, out, refs);
                }
                refs.remove(reference);
            }
        }
    }
    if let Some(properties) = schema.get("properties").and_then(Json::as_object) {
        for (name, child) in properties {
            flatten_type(&format!("{path}.{name}"), child, root, out, refs);
        }
    }
    if let Some(items) = schema.get("items").filter(|v| v.is_object() || v.is_boolean()) {
        flatten_type(&format!("{path}[]"), items, root, out, refs);
    }
    if let Some(parts) = schema.get("allOf").and_then(Json::as_array) {
        for part in parts {
            let mut found = BTreeMap::new();
            flatten_type(path, part, root, &mut found, refs);
            found.remove(path);
            for (key, value) in found {
                match out.get(&key) {
                    Some(previous) if previous != &value => { out.insert(key, json!({"allOf": [previous, value]})); }
                    _ => { out.insert(key, value); }
                }
            }
        }
    }
    for keyword in ["anyOf", "oneOf"] {
        if let Some(parts) = schema.get(keyword).and_then(Json::as_array).filter(|p| !p.is_empty()) {
            let branches: Vec<_> = parts.iter().map(|part| {
                let mut found = BTreeMap::new();
                flatten_type(path, part, root, &mut found, refs);
                found
            }).collect();
            for (key, first) in &branches[0] {
                if key == path { continue; }
                let values: Option<Vec<_>> = branches.iter().map(|b| b.get(key).cloned()).collect();
                if let Some(values) = values {
                    let value = if values.iter().all(|v| v == first) { first.clone() } else { json!({ (keyword): values }) };
                    out.insert(key.clone(), value);
                }
            }
        }
    }
}


/// Every name a formula in this file can read, by its path, each with its JSON Schema from the surface: what
/// `check` gives back when it passes, for an editor and the scout to complete and type-check from.
pub fn typed_names(doc: &Json, tree: &Tree<Node>, surface: &Json) -> BTreeMap<String, Json> {
    let mut out = BTreeMap::new();
    let flatten = |path: &str, schema: &Json, out: &mut BTreeMap<String, Json>| {
        flatten_type(path, schema, schema, out, &mut BTreeSet::new());
    };
    let connections = read(doc);
    // Outside a copy, a connection a group runs `each` over is the list of every coin's names, in asset order
    // (connections rule 8). Inside a copy, the same name is the coin's own names, so both views are named: the
    // list under `name`, the coin's names under `name[]`, and under `name` alone when no group runs `each` over it.
    let outside = names_outside(&connections, surface, &coin_sets_run_each(tree));
    for (name, n) in names(&connections, surface) {
        let listed = outside.get(&name).is_some_and(|o| o.schema.get("type") == Some(&json!("array")));
        let mut bases = vec![name.clone()];
        if listed {
            bases.push(format!("{name}[]"));
        }
        for base in &bases {
            flatten(base, &n.schema, &mut out);
            // The room body and tool output are independent schema documents. Their local
            // references are relative to that document, not to the four-names wrapper.
            match &connections[&name].kind {
                Kind::Room { room, .. } => if let Some(body) = room_entry(surface, room).and_then(|r| r.get("body")) {
                    flatten(&format!("{base}.body[]"), body, &mut out);
                },
                Kind::Function { function, .. } => if let Some(output) = surface.get("tools").and_then(|t| t.get(function)).and_then(|t| t.get("output")) {
                    flatten(&format!("{base}.body"), output, &mut out);
                },
                _ => {}
            }
        }
        if let (true, Some(list)) = (listed, outside.get(&name)) {
            out.insert(name.clone(), list.schema.clone());
        }
    }
    // `self`, each selector's blocks and each titled block's store, with what each block keeps typed (6.3c).
    let (kept, _) = stores(doc, tree, &names(&connections, surface));
    let empty = json!({ "type": "object", "properties": {}, "additionalProperties": false });
    flatten("self", &formula::block_schema(&empty), &mut out);
    flatten("event", &formula::event_schema(), &mut out);
    for (_, text, _) in formula::in_file(doc) {
        if let Ok(f) = formula::compile(&text) {
            for s in &f.selectors {
                let each: Vec<Json> = found(tree, s).iter().map(|b| kept.get(b).cloned().unwrap_or(empty.clone())).collect();
                flatten(&format!("$({s:?})"), &json!({ "type": "array", "items": formula::found_schema(s, &each) }), &mut out);
            }
        }
    }
    for n in crate::tree::in_order(tree) {
        let Some(title) = &n.value().title else { continue };
        if let Some(store) = kept.get(&n.value().number) {
            for (k, schema) in store.get("properties").and_then(Json::as_object).into_iter().flatten() {
                flatten(&format!("$(\"#{}\").store.{k}", crate::tree::id_of(title)), schema, &mut out);
            }
        }
    }
    out
}

fn raw_in_name(c: &Connection, surface: &Json) -> Name {
    match &c.kind {
        Kind::Value { schema, .. } => Name { schema: schema.clone(), last: None },
        Kind::Room { room, last, .. } => {
            let item = room_entry(surface, room).and_then(|r| r.get("body")).map(inline_local_refs).unwrap_or(json!({}));
            Name { schema: three_names(json!({ "type": "array", "items": item })), last: Some(*last) }
        }
        Kind::Function { function, .. } => {
            let output = surface.get("tools").and_then(|t| t.get(function)).and_then(|t| t.get("output")).map(inline_local_refs).unwrap_or(json!({}));
            Name { schema: three_names(output), last: Some(1) }
        }
        Kind::Trade { .. } => {
            let door_answer: Json = serde_json::from_str(include_str!("../../spec/schemas/composer.door-answer.schema.json")).unwrap_or(json!({}));
            Name { schema: door_answer, last: None }
        }
        Kind::Channel { channel } => Name { schema: channel_in(channel).unwrap_or(json!({})), last: None },
    }
}

/// What arrives on the scout's or the mission's connection, before its `in` modifiers: the scout's tool call, or the
/// mission's start (data-plane rule 4). The journal sends nothing back.
pub fn channel_in(channel: &str) -> Option<Json> {
    match channel {
        // A tagged choice by `tool`: each call with its own tool's input (scout tools).
        "scout" => {
            let inputs = [
                ("select", include_str!("../../spec/schemas/scout.select.input.schema.json")),
                ("read", include_str!("../../spec/schemas/scout.read.input.schema.json")),
                ("fill", include_str!("../../spec/schemas/scout.fill.input.schema.json")),
                ("set", include_str!("../../spec/schemas/scout.set.input.schema.json")),
            ];
            let calls: Vec<Json> = inputs.iter().map(|(tool, text)| {
                let mut input: Json = serde_json::from_str(text).unwrap_or(json!({}));
                if let Some(o) = input.as_object_mut() {
                    for k in ["$schema", "$id", "title"] {
                        o.remove(k);
                    }
                }
                json!({ "type": "object", "properties": { "mission": { "type": "integer" }, "tool": { "type": "string", "const": tool }, "input": input }, "required": ["mission", "tool", "input"], "additionalProperties": false })
            }).collect();
            Some(json!({ "anyOf": calls }))
        }
        "mission" => Some(json!({ "type": "object", "properties": { "mission": { "type": "integer" } }, "required": ["mission"], "additionalProperties": false })),
        _ => None,
    }
}

/// What leaves a block on the scout's or the journal's connection, which its `out` modifiers must still fit: a block's
/// question (`block.asked`) or a block's note (`block.notified`), as the journal room's entry has them. The runtime's own
/// record, such as `block.failed` or the no-stop report, isn't a block's, and passes no modifier (decision 50).
pub fn channel_out(channel: &str) -> Option<Json> {
    let (kind, entry) = match channel {
        "scout" => ("block.asked", include_str!("../../spec/schemas/journal.block-asked.schema.json")),
        "journal" => ("block.notified", include_str!("../../spec/schemas/journal.block-notified.schema.json")),
        _ => return None,
    };
    let entry: Json = serde_json::from_str(entry).ok()?;
    Some(json!({ "type": "object", "properties": { "type": { "type": "string", "const": kind }, "content": entry["properties"]["content"].clone() }, "required": ["type", "content"], "additionalProperties": false }))
}

/// The schema what a connection's last `out` modifier gives must fit: the venue's order, the tool's input, or the scout's or
/// the journal's entry. `None` for a connection nothing leaves by.
pub fn out_schema(c: &Connection, surface: &Json) -> Option<Json> {
    match &c.kind {
        Kind::Trade { .. } => serde_json::from_str(include_str!("../../spec/schemas/composer.order.schema.json")).ok(),
        Kind::Function { function, .. } => Some(inline_local_refs(&surface["tools"][function]["input"])),
        Kind::Channel { channel } => channel_out(channel),
        Kind::Value { .. } | Kind::Room { .. } => None,
    }
}

/// The connections in the order their `in` modifiers read each other: each after every connection it reads, else by name.
/// A loop keeps its members in name order; it is refused at save (`connection.modifier_loop`).
pub fn reading_order(connections: &BTreeMap<String, Connection>) -> Vec<String> {
    let names: Vec<&String> = connections.keys().collect();
    let edges: Vec<Vec<usize>> = names.iter().map(|n| {
        let mut on: Vec<usize> = in_reads(&connections[*n]).iter().filter_map(|r| names.iter().position(|m| *m == r)).collect();
        on.sort();
        on.dedup();
        on
    }).collect();
    strongly_connected(&edges).into_iter().flatten().map(|i| names[i].clone()).collect()
}

/// The connections a connection's `in` modifiers read by name.
fn in_reads(c: &Connection) -> BTreeSet<String> {
    c.modifiers.in_mods.iter().filter_map(|t| formula::compile(t).ok()).flat_map(|f| f.reads.into_iter()).filter(|r| r != "data").collect()
}

/// The file as it is saved: the scout, the journal and the mission written in under their fixed names, where it doesn't
/// have them (build plan 6.7f, "written into every saved file").
pub fn with_channels(doc: &Json) -> Json {
    let mut out = doc.clone();
    if let Some(connections) = out.get_mut("connections").and_then(Json::as_object_mut) {
        for channel in CHANNELS {
            connections.entry(channel).or_insert_with(|| json!({ "channel": channel }));
        }
    }
    out
}

fn trace_in_modifiers(mods: &[String], initial: Name, other_names: &BTreeMap<String, Name>, _surface: &Json) -> Name {
    let mut current = initial;
    let types = std::sync::Arc::new(crate::types::Types::new());
    let no_blocks = |_: &str| (0, json!({}));
    for text in mods {
        let mut seen = other_names.clone();
        seen.insert("data".into(), current.clone());
        if let Ok(compiled) = formula::compile(text) {
            if let Ok(schema) = compiled.output_schema(&seen, &no_blocks, Wants::Any, &types) {
                current = Name { schema, last: current.last };
            }
        }
    }
    current
}

fn check_modifier_loops(connections: &BTreeMap<String, Connection>, out: &mut Vec<Refusal>) {
    let mut edges: BTreeMap<&str, BTreeSet<String>> = BTreeMap::new();
    for (name, c) in connections {
        let mut reads = BTreeSet::new();
        // Only `in` modifiers make names others read: an `out` modifier reads the names as they stand, so it waits on none.
        for r in in_reads(c) {
            if connections.contains_key(&r) {
                reads.insert(r);
            }
        }
        edges.insert(name.as_str(), reads);
    }
    fn has_cycle<'a>(
        node: &'a str,
        edges: &'a BTreeMap<&'a str, BTreeSet<String>>,
        visiting: &mut BTreeSet<&'a str>,
        visited: &mut BTreeSet<&'a str>,
    ) -> bool {
        if !visiting.insert(node) {
            return true;
        }
        if let Some(nexts) = edges.get(node) {
            for next in nexts {
                if !visited.contains(next.as_str()) && has_cycle(next.as_str(), edges, visiting, visited) {
                    return true;
                }
            }
        }
        visiting.remove(node);
        visited.insert(node);
        false
    }
    let mut visited = BTreeSet::new();
    for name in connections.keys() {
        let mut visiting = BTreeSet::new();
        if !visited.contains(name.as_str()) && has_cycle(name.as_str(), &edges, &mut visiting, &mut visited) {
            out.push(Refusal {
                block: None,
                pointer: format!("/connections/{name}/modifiers"),
                code: "connection.modifier_loop".into(),
                reason: format!("{name}'s modifiers form a dependency loop"),
            });
        }
    }
}

fn check_modifiers(
    connections: &BTreeMap<String, Connection>,
    surface: &Json,
    seen: &BTreeMap<String, Name>,
    blocks: formula::BlocksAt<'_>,
    held_via: &BTreeSet<String>,
    out: &mut Vec<Refusal>,
) {
    let types = std::sync::Arc::new(crate::types::Types::new());
    for (name, c) in connections {
        if !c.modifiers.in_mods.is_empty() {
            let mut data = raw_in_name(c, surface);
            let last_idx = c.modifiers.in_mods.len() - 1;
            let channel_target = match &c.kind {
                Kind::Channel { channel } => channel_in(channel),
                _ => None,
            };
            for (idx, text) in c.modifiers.in_mods.iter().enumerate() {
                let mut scope = seen.clone();
                scope.insert("data".into(), data.clone());
                let pointer = format!("/connections/{name}/modifiers/in/{idx}");
                if let Some(why) = formula::refused_at(text, &scope, blocks, Wants::Any) {
                    out.push(Refusal { block: None, pointer, code: formula::code_of_reason(&why).to_string(), reason: format!("the modifier \"{text}\": {why}") });
                    break;
                }
                if let Ok(f) = formula::compile(text) {
                    if idx == last_idx {
                        if let Some(ref target) = channel_target {
                            if let Some(why) = f.input_refused_at(&scope, blocks, target) {
                                out.push(Refusal { block: None, pointer, code: "connection.modifier_mismatch".into(), reason: format!("{name}'s in modifier doesn't fit its schema: {why}") });
                            }
                        }
                    }
                    if let Ok(schema) = f.output_schema(&scope, &|s| blocks(s, None), Wants::Any, &types) {
                        data = Name { schema, last: data.last };
                    }
                }
            }
        }
        if !c.modifiers.out_mods.is_empty() {
            let target_schema = out_schema(c, surface);
            let full = target_schema.clone().unwrap_or(json!({}));
            // A trade order reaches the modifiers in one of two forms, each its own input: a qty that is a number, and a
            // sell's written `"held"` (spot rule 8), only on a connection such a sell goes through. Every result is
            // checked against the whole receiver schema (modifiers rule 3).
            let inputs = if matches!(c.kind, Kind::Trade { .. }) {
                let mut forms = vec![qty_form(&full, false)];
                if held_via.contains(name) {
                    forms.push(qty_form(&full, true));
                }
                forms
            } else {
                vec![full]
            };
            let before = out.len();
            for input in inputs {
                let mut data = Name { schema: input, last: None };
                let last_idx = c.modifiers.out_mods.len() - 1;
                for (idx, text) in c.modifiers.out_mods.iter().enumerate() {
                    let mut scope = seen.clone();
                    scope.insert("data".into(), data.clone());
                    let pointer = format!("/connections/{name}/modifiers/out/{idx}");
                    if let Some(why) = formula::refused_at(text, &scope, blocks, Wants::Any) {
                        out.push(Refusal { block: None, pointer, code: formula::code_of_reason(&why).to_string(), reason: format!("the modifier \"{text}\": {why}") });
                        break;
                    }
                    if let Ok(f) = formula::compile(text) {
                        if idx == last_idx {
                            if let Some(ref target) = target_schema {
                                if let Some(why) = f.input_refused_at(&scope, blocks, target) {
                                    out.push(Refusal { block: None, pointer, code: "connection.modifier_mismatch".into(), reason: format!("{name}'s out modifier doesn't fit its schema: {why}") });
                                }
                            }
                        }
                        if let Ok(schema) = f.output_schema(&scope, &|s| blocks(s, None), Wants::Any, &types) {
                            data = Name { schema, last: None };
                        }
                    }
                }
            }
            // One fault seen through both forms is said once.
            let mut said = BTreeSet::new();
            let mut i = before;
            while i < out.len() {
                if said.insert((out[i].pointer.clone(), out[i].reason.clone())) {
                    i += 1;
                } else {
                    out.remove(i);
                }
            }
        }
    }
}

/// The composer order schema with each `qty` as one form: a number (`held` false), or a sell's `"held"` (`held` true),
/// dropping the order types that can't take that form. A union of a number and a string has no CEL type (types rule).
fn qty_form(schema: &Json, held: bool) -> Json {
    let mut s = schema.clone();
    if let Some(branches) = s.get_mut("anyOf").and_then(Json::as_array_mut) {
        branches.retain_mut(|b| {
            let Some(q) = b.pointer_mut("/properties/qty") else { return !held };
            let Some(choices) = q.get("anyOf").and_then(Json::as_array).cloned() else { return !held };
            let (named, numbers): (Vec<Json>, Vec<Json>) = choices.into_iter().partition(|c| c.get("const") == Some(&json!("held")));
            if held {
                if named.is_empty() {
                    return false;
                }
                *q = json!({ "const": "held" });
                if let Some(required) = b.get_mut("required").and_then(Json::as_array_mut) {
                    if !required.contains(&json!("qty")) {
                        required.push(json!("qty"));
                    }
                } else {
                    b["required"] = json!(["qty"]);
                }
                if let Some(side) = b.pointer_mut("/properties/side") {
                    *side = json!({ "type": "string", "const": "sell" });
                }
            } else {
                *q = if numbers.len() == 1 { numbers[0].clone() } else { json!({ "anyOf": numbers }) };
            }
            true
        });
    }
    s
}

pub struct CelModifier {
    pub header: crate::shell::ShellHeader,
    pub formula: String,
}

impl crate::shell::ModifierShell for CelModifier {
    fn header(&self) -> &crate::shell::ShellHeader {
        &self.header
    }

    fn turn(&self, view: &crate::shell::ShellView<'_>, input: Json) -> Result<Json, String> {
        let mut names = view.names.cloned().unwrap_or_default();
        names.insert("data".to_string(), input);
        let f = view.programs.get(&self.formula)?;
        f.run(&names, &[], Wants::Any)
    }
}

/// Run a list of modifier formulas in order, each receiving the previous output as `data`.
pub fn apply_modifiers(
    mods: &[String],
    view: &crate::shell::ShellView<'_>,
    initial: Json,
    notes: &mut Vec<String>,
    conn_name: &str,
    way: &str,
) -> Result<Json, String> {
    use crate::shell::ModifierShell;
    let mut current = initial;
    for (idx, text) in mods.iter().enumerate() {
        let shell = CelModifier {
            header: crate::shell::ShellHeader {
                id: format!("{conn_name}.modifiers.{way}.{idx}"),
                programs: vec![text.clone()],
                ..Default::default()
            },
            formula: text.clone(),
        };
        let next = shell.turn(view, current.clone())?;
        notes.push(format!("{conn_name} {way}[{idx}]: {current} → {next}"));
        current = next;
    }
    Ok(current)
}

pub struct ValueShell {
    pub header: crate::shell::ShellHeader,
    pub conn: Connection,
}

pub struct RoomShell {
    pub header: crate::shell::ShellHeader,
    pub conn: Connection,
}

pub struct FunctionShell {
    pub header: crate::shell::ShellHeader,
    pub conn: Connection,
}

pub struct TradeShell {
    pub header: crate::shell::ShellHeader,
    pub conn: Connection,
}

/// The scout's, the journal's or the mission's connection: no name a block reads, no room, no call.
pub struct ChannelShell {
    pub header: crate::shell::ShellHeader,
    pub conn: Connection,
}

impl crate::shell::ConnectionShell for ChannelShell {
    fn header(&self) -> &crate::shell::ShellHeader { &self.header }
    fn subscribe(&self) -> Vec<(String, u64)> { vec![] }
    fn wake(&self, _view: &crate::shell::ShellView<'_>) -> crate::shell::WakeEffect { Default::default() }
    fn gather(&self, _view: &crate::shell::ShellView<'_>) -> Vec<crate::shell::Call> { vec![] }
    fn answer(&self, _view: &crate::shell::ShellView<'_>, _value: Json, _at: i64) -> crate::shell::AnswerEffect { Default::default() }
    fn send(&self, _view: &crate::shell::ShellView<'_>, _body: Json) -> Option<crate::shapes::Ask> { None }
    fn receive(&self, _view: &crate::shell::ShellView<'_>, _event: &crate::shapes::DoorEvent) -> crate::shell::Receive { crate::shell::Receive::Unknown }
    fn value(&self, _view: &crate::shell::ShellView<'_>, _coin: Option<&str>) -> Option<Json> { None }
    fn check(&self, ctx: &crate::shell::CheckCtx<'_>) -> Vec<Refusal> {
        check_one(ctx.file, ctx.tree, ctx.surface, &self.conn.name)
    }
}

impl crate::shell::ConnectionShell for ValueShell {
    fn header(&self) -> &crate::shell::ShellHeader { &self.header }
    fn subscribe(&self) -> Vec<(String, u64)> { vec![] }
    fn wake(&self, _view: &crate::shell::ShellView<'_>) -> crate::shell::WakeEffect { Default::default() }
    fn gather(&self, _view: &crate::shell::ShellView<'_>) -> Vec<crate::shell::Call> { vec![] }
    fn answer(&self, _view: &crate::shell::ShellView<'_>, _value: Json, _at: i64) -> crate::shell::AnswerEffect { Default::default() }
    fn send(&self, _view: &crate::shell::ShellView<'_>, _body: Json) -> Option<crate::shapes::Ask> { None }
    fn receive(&self, _view: &crate::shell::ShellView<'_>, _event: &crate::shapes::DoorEvent) -> crate::shell::Receive { crate::shell::Receive::Unknown }
    fn value(&self, _view: &crate::shell::ShellView<'_>, _coin: Option<&str>) -> Option<Json> {
        match &self.conn.kind {
            Kind::Value { set_by, is: Some(v), .. } if set_by == "written" => Some(v.clone()),
            _ => None,
        }
    }
    fn check(&self, ctx: &crate::shell::CheckCtx<'_>) -> Vec<Refusal> {
        check_one(ctx.file, ctx.tree, ctx.surface, &self.conn.name)
    }
}

impl crate::shell::ConnectionShell for RoomShell {
    fn header(&self) -> &crate::shell::ShellHeader { &self.header }
    fn subscribe(&self) -> Vec<(String, u64)> {
        let Kind::Room { last, wake, .. } = &self.conn.kind else { return vec![] };
        let mut out: Vec<(String, u64)> = rooms(&self.conn).into_iter().map(|r| (r, *last)).collect();
        if let Wake::Every(d) = wake {
            out.push((format!("clock.{d}"), 1));
        }
        out
    }
    fn wake(&self, view: &crate::shell::ShellView<'_>) -> crate::shell::WakeEffect {
        let Kind::Room { wake, .. } = &self.conn.kind else { return Default::default() };
        let Some(rows) = view.rows else { return Default::default() };
        let Some(posted) = view.posted else { return Default::default() };
        let is_new = |room: &str, row: &crate::cycle::Row| {
            posted.get(room).map(|p| p.id.as_str()) != Some(row.key().as_str())
        };
        let mut fresh: Vec<String> = rooms(&self.conn)
            .into_iter()
            .filter(|room| rows.get(room).is_some_and(|row| is_new(room, row)))
            .collect();
        let mut effect = crate::shell::WakeEffect::default();
        if let Wake::All(wait) = wake {
            let mut rounds = view.rounds.cloned().unwrap_or_default();
            let all_rooms = rooms(&self.conn);
            let res = crate::cycle::all_round(&mut rounds, rows, view.now, &self.conn.name, (&all_rooms, self.coins()), wait, &fresh);
            effect.rounds_update = Some(crate::shell::RoundsUpdate {
                open: rounds.open.remove(&self.conn.name),
                closed: rounds.closed.remove(&self.conn.name),
            });
            let Some((arrived, sat_out)) = res else {
                return effect;
            };
            fresh = arrived;
            if !sat_out.is_empty() {
                let lists: Vec<Json> = sat_out.iter().map(|(_, list)| list.clone()).collect();
                effect.sat_out.extend(sat_out.iter().map(|(word, _)| word.clone()));
                effect.missed.push(json!({ "type": "connection.missed", "content": { "connection": self.conn.name, "coins": lists } }));
            }
            effect.woke = true;
            effect.event = fresh.first().and_then(|room| rows.get(room)).map(|row| row.event.clone());
            effect.fresh = fresh;
            return effect;
        }
        let ticks = view.ticks;
        let (woken, event) = match wake {
            Wake::Each if !fresh.is_empty() => (true, rows.get(&fresh[0]).map(|row| row.event.clone())),
            Wake::Every(d) => match ticks.and_then(|t| t.get(&format!("clock.{d}"))) {
                Some(tick) => (true, Some(tick.clone())),
                None => (false, None),
            },
            Wake::Each | Wake::All(_) => (false, None),
        };
        if woken {
            effect.woke = true;
            effect.fresh = fresh;
            effect.event = event;
        }
        effect
    }
    fn gather(&self, _view: &crate::shell::ShellView<'_>) -> Vec<crate::shell::Call> { vec![] }
    fn answer(&self, _view: &crate::shell::ShellView<'_>, _value: Json, _at: i64) -> crate::shell::AnswerEffect { Default::default() }
    fn send(&self, _view: &crate::shell::ShellView<'_>, _body: Json) -> Option<crate::shapes::Ask> { None }
    fn receive(&self, _view: &crate::shell::ShellView<'_>, _event: &crate::shapes::DoorEvent) -> crate::shell::Receive { crate::shell::Receive::Unknown }
    fn value(&self, view: &crate::shell::ShellView<'_>, coin: Option<&str>) -> Option<Json> {
        let snapshot = view.snapshot?;
        if self.coins().is_some() {
            let of = view.coins?.get(&self.conn.name).map(Vec::as_slice).unwrap_or_default();
            if let Some(word) = coin {
                return of.iter().find(|c| c.word == word).and_then(|c| c.names.as_ref().ok().map(|r| (**r).clone()));
            }
            let outside_reads = view.outside_reads?;
            let each_over = view.each_over?;
            if !outside_reads.contains(&self.conn.name) {
                return None;
            }
            if each_over.contains(&self.conn.name) {
                let lists: Vec<Json> = of.iter().filter_map(|c| c.names.as_ref().ok()).map(|r| (**r).clone()).collect();
                return Some(Json::Array(lists));
            }
            if let [only] = of {
                return only.names.as_ref().ok().map(|r| (**r).clone());
            }
            return None;
        }
        if coin.is_some() {
            return None;
        }
        let room = rooms(&self.conn).remove(0);
        crate::cycle::room_names(snapshot, &room, view.now).ok()
    }
    fn check(&self, ctx: &crate::shell::CheckCtx<'_>) -> Vec<Refusal> {
        check_one(ctx.file, ctx.tree, ctx.surface, &self.conn.name)
    }
    fn coins(&self) -> Option<&[Json]> {
        match &self.conn.kind {
            Kind::Room { room, assets, .. } if room.contains("{assets}") => Some(assets),
            _ => None,
        }
    }
    fn coin_rooms(&self) -> Vec<(String, Json)> {
        let Some(assets) = self.coins() else { return vec![] };
        rooms(&self.conn).into_iter().zip(assets.iter().cloned()).collect()
    }
}

impl crate::shell::ConnectionShell for FunctionShell {
    fn header(&self) -> &crate::shell::ShellHeader { &self.header }
    fn subscribe(&self) -> Vec<(String, u64)> { vec![] }
    fn wake(&self, _view: &crate::shell::ShellView<'_>) -> crate::shell::WakeEffect { Default::default() }
    fn gather(&self, view: &crate::shell::ShellView<'_>) -> Vec<crate::shell::Call> {
        let Kind::Function { function, when, input, deadline } = &self.conn.kind else { return vec![] };
        let Some(woke) = view.woke else { return vec![] };
        if !woke.contains(when) {
            return vec![];
        }
        let Some(names) = view.names else { return vec![] };
        let deadline_ms = ms_of(deadline).map(|ms| ms as i64).unwrap_or(crate::cycle::DEFAULT_DEADLINE_MS);
        let coins = view.coins;
        let fresh = view.fresh;
        match coins.and_then(|c| c.get(when)) {
            Some(set) => {
                let (mut words, mut jobs) = (vec![], vec![]);
                for coin in set.iter().filter(|coin| fresh.is_some_and(|f| f.contains(&coin.room))) {
                    let Ok(record) = &coin.names else { continue };
                    let mut own: BTreeMap<&str, &Json> = names.iter().map(|(n, v)| (n.as_str(), v)).collect();
                    own.insert(when.as_str(), record);
                    if let Ok(job) = view.programs.get(input).and_then(|f| f.run_refs(&own, &[], Wants::Any)) {
                        words.push(coin.word.clone());
                        crate::profile::count("jobs", 1);
                        jobs.push(job);
                    }
                }
                if jobs.is_empty() {
                    return vec![];
                }
                vec![crate::shell::Call {
                    connection: self.conn.name.clone(),
                    tool: function.clone(),
                    deadline_ms,
                    input: json!({ "jobs": jobs }),
                    job_words: words,
                }]
            }
            None => match view.programs.get(input).and_then(|f| f.run(names, &[], Wants::Any)) {
                Ok(value) => vec![crate::shell::Call {
                    connection: self.conn.name.clone(),
                    tool: function.clone(),
                    deadline_ms,
                    input: value,
                    job_words: vec![],
                }],
                Err(_) => vec![],
            },
        }
    }
    fn answer(&self, _view: &crate::shell::ShellView<'_>, value: Json, at: i64) -> crate::shell::AnswerEffect {
        crate::shell::AnswerEffect { hold: vec![(self.conn.name.clone(), value, at)] }
    }
    fn send(&self, _view: &crate::shell::ShellView<'_>, _body: Json) -> Option<crate::shapes::Ask> { None }
    fn receive(&self, _view: &crate::shell::ShellView<'_>, _event: &crate::shapes::DoorEvent) -> crate::shell::Receive { crate::shell::Receive::Unknown }
    fn value(&self, view: &crate::shell::ShellView<'_>, coin: Option<&str>) -> Option<Json> {
        let Kind::Function { when, .. } = &self.conn.kind else { return None };
        let answers = view.answers?;
        let missed = view.missed?;
        if let Some(word) = coin {
            let key = format!("{}@{word}", self.conn.name);
            let held = answers.get(&key).filter(|_| !missed.contains(&key))?;
            return function_names(Some(&held.value), held.at as f64, view.now as f64).ok();
        }
        let is_set = view.connections.get(when).is_some_and(|c| matches!(&c.kind, Kind::Room { room, .. } if room.contains("{assets}")));
        if is_set {
            let of = view.coins?.get(when).map(Vec::as_slice).unwrap_or_default();
            let ans = of.iter().filter_map(|c| {
                let key = format!("{}@{}", self.conn.name, c.word);
                let held = answers.get(&key).filter(|_| !missed.contains(&key))?;
                function_names(Some(&held.value), held.at as f64, view.now as f64).ok()
            });
            let each_over = view.each_over?;
            let outside_reads = view.outside_reads?;
            if each_over.contains(when) {
                if outside_reads.contains(&self.conn.name) {
                    return Some(Json::Array(ans.collect()));
                }
                return None;
            }
            let collected: Vec<Json> = ans.collect();
            if let [only] = collected.as_slice() {
                return Some(only.clone());
            }
            return None;
        }
        let held = answers.get(&self.conn.name).filter(|_| !missed.contains(&self.conn.name))?;
        function_names(Some(&held.value), held.at as f64, view.now as f64).ok()
    }
    fn check(&self, ctx: &crate::shell::CheckCtx<'_>) -> Vec<Refusal> {
        check_one(ctx.file, ctx.tree, ctx.surface, &self.conn.name)
    }
    fn copy_over(&self) -> Option<&str> {
        match &self.conn.kind {
            Kind::Function { when, .. } => Some(when.as_str()),
            _ => None,
        }
    }
    fn would_gather(&self, woke: &BTreeSet<String>) -> bool {
        self.copy_over().is_some_and(|w| woke.contains(w))
    }
}

impl crate::shell::ConnectionShell for TradeShell {
    fn header(&self) -> &crate::shell::ShellHeader { &self.header }
    fn subscribe(&self) -> Vec<(String, u64)> { vec![] }
    fn wake(&self, _view: &crate::shell::ShellView<'_>) -> crate::shell::WakeEffect { Default::default() }
    fn gather(&self, _view: &crate::shell::ShellView<'_>) -> Vec<crate::shell::Call> { vec![] }
    fn answer(&self, _view: &crate::shell::ShellView<'_>, _value: Json, _at: i64) -> crate::shell::AnswerEffect { Default::default() }
    fn send(&self, _view: &crate::shell::ShellView<'_>, _body: Json) -> Option<crate::shapes::Ask> { None }
    fn receive(&self, view: &crate::shell::ShellView<'_>, event: &crate::shapes::DoorEvent) -> crate::shell::Receive {
        let Some(missions) = view.missions else { return crate::shell::Receive::Unknown };
        for (&id, inst) in missions {
            if inst.asks.contains_key(&event.ask) {
                return crate::shell::Receive::Recorded { mission: id, note: None };
            }
        }
        crate::shell::Receive::Unknown
    }
    fn value(&self, view: &crate::shell::ShellView<'_>, coin: Option<&str>) -> Option<Json> {
        let map = view.trade_answers?;
        let key = match coin {
            Some(word) => format!("{}@{word}", self.conn.name),
            None => self.conn.name.clone(),
        };
        // A copy reads only its coin's answers; outside every copy, only the connection's own (connections rule 10).
        let (body, as_of) = map.get(&key)?;
        Some(json!({
            "body": body,
            "as_of": *as_of as f64,
            "age": (view.now - *as_of) as f64,
        }))
    }
    fn check(&self, ctx: &crate::shell::CheckCtx<'_>) -> Vec<Refusal> {
        check_one(ctx.file, ctx.tree, ctx.surface, &self.conn.name)
    }
}

fn check_one(doc: &Json, tree: &Tree<Node>, surface: &Json, name: &str) -> Vec<Refusal> {
    check(doc, tree, surface)
        .into_iter()
        .filter(|r| r.pointer.starts_with(&format!("/connections/{name}")))
        .collect()
}

/// Build all `ConnectionShell`s for a strategy file, with `ports` filled from `names`/`names_outside` and trade schemas.
pub fn connection_shells(doc: &Json, tree: &Tree<Node>, surface: &Json) -> BTreeMap<String, Box<dyn crate::shell::ConnectionShell>> {
    let conns = read(doc);
    let inside = names(&conns, surface);
    let outside = names_outside(&conns, surface, &coin_sets_run_each(tree));
    let order_schema: Json = serde_json::from_str(include_str!("../../spec/schemas/composer.order.schema.json")).unwrap_or(Json::Null);
    let door_answer_schema: Json = serde_json::from_str(include_str!("../../spec/schemas/composer.door-answer.schema.json")).unwrap_or(Json::Null);
    let mut out: BTreeMap<String, Box<dyn crate::shell::ConnectionShell>> = BTreeMap::new();
    for (name, conn) in conns {
        let (takes, gives_inside, gives_outside) = match &conn.kind {
            Kind::Trade { .. } => (order_schema.clone(), door_answer_schema.clone(), door_answer_schema.clone()),
            Kind::Function { function, .. } => (
                surface.get("tools").and_then(|t| t.get(function)).and_then(|t| t.get("input")).cloned().unwrap_or(Json::Null),
                inside.get(&name).map(|n| n.schema.clone()).unwrap_or(Json::Null),
                outside.get(&name).map(|n| n.schema.clone()).unwrap_or(Json::Null),
            ),
            _ => (
                Json::Null,
                inside.get(&name).map(|n| n.schema.clone()).unwrap_or(Json::Null),
                outside.get(&name).map(|n| n.schema.clone()).unwrap_or(Json::Null),
            ),
        };
        let header = crate::shell::ShellHeader {
            id: name.clone(),
            programs: match &conn.kind {
                Kind::Function { input, .. } => vec![input.clone()],
                _ => vec![],
            },
            reads: Default::default(),
            ports: crate::shell::Ports { takes, gives_inside, gives_outside },
        };
        let shell: Box<dyn crate::shell::ConnectionShell> = match &conn.kind {
            Kind::Value { .. } => Box::new(ValueShell { header, conn }),
            Kind::Room { .. } => Box::new(RoomShell { header, conn }),
            Kind::Function { .. } => Box::new(FunctionShell { header, conn }),
            Kind::Trade { .. } => Box::new(TradeShell { header, conn }),
            Kind::Channel { .. } => Box::new(ChannelShell { header, conn }),
        };
        out.insert(name, shell);
    }
    out
}

/// Collect all in-scope `let` bindings (`name -> cel_expr`) visible at `pointer`, walking from
/// the strategy root `/let` down through every ancestor group whose pointer is a prefix of `pointer`.
pub fn lets_at(doc: &Json, tree: &Tree<Node>, pointer: &str) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    if let Some(root_let) = doc.get("let").and_then(Json::as_object) {
        for (k, v) in root_let {
            if let Some(s) = v.as_str() {
                out.insert(k.clone(), s.to_string());
            }
        }
    }
    let mut matching: Vec<&Node> = crate::tree::in_order(tree)
        .map(|n| n.value())
        .filter(|n| pointer == n.pointer || pointer.starts_with(&format!("{}/", n.pointer)))
        .collect();
    matching.sort_by_key(|n| n.pointer.len());
    for n in matching {
        if let Some(group_let) = doc.pointer(&format!("{}/let", n.pointer)).and_then(Json::as_object) {
            for (k, v) in group_let {
                if let Some(s) = v.as_str() {
                    out.insert(k.clone(), s.to_string());
                }
            }
        }
    }
    out
}

/// All `let` binding names visible at `pointer`.
pub fn let_keys_at(doc: &Json, tree: &Tree<Node>, pointer: &str) -> BTreeSet<String> {
    lets_at(doc, tree, pointer).into_keys().collect()
}

/// Infer output schemas for all in-scope `let` bindings at `pointer` (iteratively to handle
/// `let` bindings referencing earlier `let` bindings) and insert them into `names`.
pub fn inject_let_names_at(
    doc: &Json,
    tree: &Tree<Node>,
    pointer: &str,
    names: &mut BTreeMap<String, Name>,
    blocks: formula::BlocksAt<'_>,
    types: &std::sync::Arc<crate::types::Types>,
) {
    let lets = lets_at(doc, tree, pointer);
    if lets.is_empty() {
        return;
    }
    // Fixed-point pass so `let` bindings referencing other `let` bindings resolve in dependency order.
    for _ in 0..lets.len().min(64) {
        let mut changed = false;
        for (k, expr) in &lets {
            if names.contains_key(k) {
                continue;
            }
            let Ok(compiled) = formula::compile(expr) else { continue };
            let blk = |s: &str| blocks(s, None);
            if let Ok(schema) = compiled.output_schema(names, &blk, Wants::Any, types) {
                names.insert(k.clone(), Name { schema, last: None });
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
}

/// Convenience helper for nodes (such as `block/order.rs`) to inject in-scope `let` bindings.
pub fn inject_let_names(
    doc: &Json,
    node: ego_tree::NodeRef<'_, Node>,
    names: &mut BTreeMap<String, Name>,
    types: &std::sync::Arc<crate::types::Types>,
) {
    let mut lets = BTreeMap::new();
    if let Some(root_let) = doc.get("let").and_then(Json::as_object) {
        for (k, v) in root_let {
            if let Some(s) = v.as_str() {
                lets.insert(k.clone(), s.to_string());
            }
        }
    }
    let mut ancestors: Vec<&Node> = node.ancestors().map(|a| a.value()).collect();
    ancestors.reverse();
    ancestors.push(node.value());
    for n in ancestors {
        if let Some(group_let) = doc.pointer(&format!("{}/let", n.pointer)).and_then(Json::as_object) {
            for (k, v) in group_let {
                if let Some(s) = v.as_str() {
                    lets.insert(k.clone(), s.to_string());
                }
            }
        }
    }
    if lets.is_empty() {
        return;
    }
    let empty_blocks = |_: &str| (1u64, json!({ "type": "object", "properties": { "store": { "type": "object", "additionalProperties": {} } } }));
    for _ in 0..lets.len().min(64) {
        let mut changed = false;
        for (k, expr) in &lets {
            if names.contains_key(k) {
                continue;
            }
            let Ok(compiled) = formula::compile(expr) else { continue };
            if let Ok(schema) = compiled.output_schema(names, &empty_blocks, Wants::Any, types) {
                names.insert(k.clone(), Name { schema, last: None });
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn schema_paths_cover_refs_composition_and_arrays() {
        let schema = json!({"$defs": {"item": {"type": "object", "properties": {"price": {"type": "number"}}}},
            "type": "object", "properties": {"data": {"type": "array", "items": {"$ref": "#/$defs/item"}}},
            "allOf": [{"properties": {"side": {"type": "string"}}}],
            "anyOf": [{"properties": {"common": {"type": "string"}, "only_a": {"type": "number"}}},
                      {"properties": {"common": {"type": "number"}}}]});
        let mut paths = BTreeMap::new();
        flatten_type("x", &schema, &schema, &mut paths, &mut BTreeSet::new());
        assert_eq!(paths["x.data[].price"]["type"], "number");
        assert_eq!(paths["x.side"]["type"], "string");
        assert_eq!(paths["x.common"]["anyOf"].as_array().unwrap().len(), 2);
        assert!(!paths.contains_key("x.only_a"));
        let expanded = inline_local_refs(&schema);
        assert_eq!(expanded["properties"]["data"]["items"]["properties"]["price"]["type"], "number");
    }

    #[test]
    fn names_type_each_store_from_its_formula() {
        let doc = json!({"tree": {"type": "group", "title": "Root", "tags": ["a"],
            "keep": {"count": "1.0", "when": "event.time", "label": "'x'"}}});
        let tree = crate::tree::read(&doc).unwrap();
        let paths = typed_names(&doc, &tree, &json!({}));
        assert_eq!(paths["$(\"#root\").store.count"]["type"], "number");
        assert_eq!(paths["$(\"#root\").store.when"]["type"], "number");
        assert_eq!(paths["$(\"#root\").store.label"]["type"], "string");
    }
}
