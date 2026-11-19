//! JSON Schema to CEL types, for cel-core's checker (build plan 6.3c; connections "The type of every name").
//!
//! Every name a formula reads has a JSON Schema (rooms rule 13). Each schema becomes a CEL type:
//!
//!   number, integer      double: every number a formula reads is a decimal (cel rule 9)
//!   string, boolean      string, bool
//!   array                list of its `items`' type
//!   object with fields   a message type of its own, `agx.T<n>`, whose fields are typed when first read, so a
//!                        local `$ref` that recurses is typed as it is read, never unrolled
//!   object of one kind   map(string, T), from `additionalProperties` given as a schema
//!   allOf                one object, the branches' fields together
//!   anyOf, oneOf, enum,  their one type, with `null` left out; branches of different types are refused
//!   const, type: [..]
//!
//! Nothing is typed `dyn`. A schema that can't be typed (branches of different kinds, an object whose keys
//! are left open, no schema at all) becomes a refused type, `agx.R<n>`, carrying its reason: a formula that
//! reads into one, or uses it as a value, is refused with that reason, naming the path. One that never
//! reads it is not affected.
use cel_core::{CelType, MessageValue, ProtoRegistry, ProtoTypeResolver, ResolvedProtoType, StructFieldValue, Value};
use serde_json::{json, Value as Json};
use std::sync::{Arc, Mutex};

#[derive(Debug, Clone)]
enum Entry {
    /// An object with fields: its document (for its local `$ref`s), its pointer in it, and its path for people.
    Object { root: Arc<Json>, pointer: String, path: String },
    /// A schema that can't be typed, and why.
    Refused { reason: String },
}

/// The message types made from the schemas so far. One per check.
#[derive(Debug, Default)]
pub struct Types {
    entries: Mutex<Vec<Entry>>,
    /// One message type per object schema, by its document and pointer: two reads of one schema are one
    /// type, so a list literal of them keeps it (the master's review 1, finding 5).
    objects: Mutex<std::collections::HashMap<(String, String), usize>>,
}

const DEPTH: usize = 64;

/// The key of a schema the composer refuses itself, with its reason.
pub const REFUSED: &str = "x-agx-refused";

fn escape(field: &str) -> String {
    field.replace('~', "~0").replace('/', "~1")
}

impl Types {
    pub fn new() -> Arc<Self> {
        Arc::new(Self::default())
    }

    fn push(&self, e: Entry) -> usize {
        let mut entries = self.entries.lock().expect("one checker at a time");
        entries.push(e);
        entries.len() - 1
    }

    /// The entry of an object schema: the one already made for the same document and pointer, or a new one.
    fn object(&self, root: &Arc<Json>, pointer: &str, path: &str) -> usize {
        let key = (root.to_string(), pointer.to_string());
        if let Some(n) = self.objects.lock().expect("one checker at a time").get(&key) {
            return *n;
        }
        let n = self.push(Entry::Object { root: root.clone(), pointer: pointer.to_string(), path: path.to_string() });
        self.objects.lock().expect("one checker at a time").insert(key, n);
        n
    }

    /// The field names an object type has, and which its schema requires, followed through a local `$ref`.
    pub fn fields_of(&self, message: &str) -> Option<(Vec<String>, Vec<String>)> {
        let n: usize = message.strip_prefix("agx.T")?.parse().ok()?;
        let (root, pointer) = match self.entries.lock().ok()?.get(n)?.clone() {
            Entry::Object { root, pointer, .. } => (root, pointer),
            Entry::Refused { .. } => return None,
        };
        let (_, schema) = self.resolve(&root, &pointer, 0);
        let names = |k: &str| -> Vec<String> { schema.get(k).and_then(Json::as_object).map(|o| o.keys().cloned().collect()).unwrap_or_default() };
        let required = schema.get("required").and_then(Json::as_array).map(|a| a.iter().filter_map(Json::as_str).map(str::to_string).collect()).unwrap_or_default();
        Some((names("properties"), required))
    }

    /// Whether an object type's schema closes it: `additionalProperties: false`.
    pub fn closed(&self, message: &str) -> bool {
        self.schema_of_message(message).is_some_and(|s| s.get("additionalProperties") == Some(&Json::Bool(false)))
    }

    /// A field's own schema in an object type, its `$ref`s followed.
    pub fn field_schema(&self, message: &str, field: &str) -> Option<Json> {
        let n: usize = message.strip_prefix("agx.T")?.parse().ok()?;
        let (root, pointer) = match self.entries.lock().ok()?.get(n)?.clone() {
            Entry::Object { root, pointer, .. } => (root, pointer),
            Entry::Refused { .. } => return None,
        };
        let (at, _) = self.resolve(&root, &pointer, 0);
        let (_, schema) = self.resolve(&root, &format!("{at}/properties/{}", escape(field)), 0);
        (!schema.is_null()).then_some(schema)
    }

    fn schema_of_message(&self, message: &str) -> Option<Json> {
        let n: usize = message.strip_prefix("agx.T")?.parse().ok()?;
        let (root, pointer) = match self.entries.lock().ok()?.get(n)?.clone() {
            Entry::Object { root, pointer, .. } => (root, pointer),
            Entry::Refused { .. } => return None,
        };
        Some(self.resolve(&root, &pointer, 0).1)
    }

    /// A tag value that permits a field, when this is a tagged choice.
    pub fn tag_for_field(&self, message: &str, field: &str) -> Option<(String, Vec<Json>)> {
        let schema = self.schema_of_message(message)?;
        let meta = schema.get("x-agx-choice")?;
        let tag = meta.get("tag")?.as_str()?.to_string();
        let values = meta.get("fields")?.get(field)?.as_array()?.clone();
        Some((tag, values))
    }

    /// Whether `field` in a tagged choice has different types across branches.
    pub fn is_disagreeing(&self, message: &str, field: &str) -> bool {
        self.schema_of_message(message)
            .and_then(|s| s.get("x-agx-choice")?.get("disagree")?.as_array().cloned())
            .is_some_and(|a| a.contains(&Json::String(field.to_string())))
    }

    /// The single branch schema of a tagged choice `message` when `tag_field` equals `tag_value`.
    pub fn narrowed_branch(&self, message: &str, tag_field: &str, tag_value: &Json) -> Option<Json> {
        let schema = self.schema_of_message(message)?;
        if schema.get("x-agx-choice")?.get("tag")?.as_str()? != tag_field {
            return None;
        }
        let original = schema.get("x-agx-original")?;
        let branches = original.get("oneOf").or_else(|| original.get("anyOf"))?.as_array()?;
        branches.iter().find(|b| {
            let Some(prop) = b.get("properties").and_then(|p| p.get(tag_field)) else { return false };
            prop.get("const") == Some(tag_value)
                || prop.get("enum").and_then(Json::as_array).is_some_and(|e| e.len() == 1 && &e[0] == tag_value)
        }).cloned()
    }

    /// A refused type whose reason is `reason`.
    pub fn refused(&self, reason: String) -> CelType {
        let n = self.push(Entry::Refused { reason });
        CelType::Message(format!("agx.R{n}").into())
    }

    /// Why a type is refused, if it is one: a refused type or any type it holds.
    pub fn reason(&self, ty: &CelType) -> Option<String> {
        match ty {
            CelType::Message(name) => {
                let n: usize = name.strip_prefix("agx.R")?.parse().ok()?;
                match self.entries.lock().ok()?.get(n)? {
                    Entry::Refused { reason } => Some(reason.clone()),
                    _ => None,
                }
            }
            CelType::List(item) => self.reason(item),
            CelType::Map(k, v) => self.reason(k).or_else(|| self.reason(v)),
            _ => None,
        }
    }

    /// First untypable part of a source, including nested fields and items.
    pub fn source_problem(&self, schema: &Json, path: &str) -> Option<String> {
        fn visit(types: &Types, ty: &CelType, seen: &mut std::collections::BTreeSet<String>) -> Option<String> {
            if let Some(why) = types.reason(ty) { return Some(why); }
            match ty {
                CelType::List(item) => visit(types, item, seen),
                CelType::Map(key, value) => visit(types, key, seen).or_else(|| visit(types, value, seen)),
                CelType::Message(name) if seen.insert(name.to_string()) => types.fields(name).iter()
                    .find_map(|field| types.field(name, field).and_then(|t| visit(types, &t, seen))),
                _ => None,
            }
        }
        visit(self, &self.of(schema, path), &mut std::collections::BTreeSet::new())
    }

    /// The reason a type name carries, from a checker message that names it.
    pub fn reason_in(&self, text: &str) -> Option<String> {
        let at = text.find("agx.R")?;
        let digits: String = text[at + 5..].chars().take_while(|c| c.is_ascii_digit()).collect();
        self.reason(&CelType::Message(format!("agx.R{digits}").into()))
    }

    /// The path a message type stands for, for people.
    pub fn path_of(&self, name: &str) -> Option<String> {
        let n: usize = name.strip_prefix("agx.T")?.parse().ok()?;
        match self.entries.lock().ok()?.get(n)? {
            Entry::Object { path, .. } => Some(path.clone()),
            _ => None,
        }
    }

    /// The CEL type of a whole schema document, named `path` in reasons.
    pub fn of(&self, schema: &Json, path: &str) -> CelType {
        self.at(&Arc::new(schema.clone()), "", path, 0)
    }

    /// The CEL type of the schema at `pointer` in `root`.
    fn at(&self, root: &Arc<Json>, pointer: &str, path: &str, depth: usize) -> CelType {
        if depth > DEPTH {
            return self.refused(format!("{path}'s schema refers to itself with no object between"));
        }
        let Some(schema) = root.pointer(pointer) else {
            return self.refused(format!("{path} points at {pointer}, which its schema doesn't have"));
        };
        match schema {
            Json::Bool(true) => return self.refused(format!("{path} has no schema, so its type isn't known")),
            Json::Bool(false) => return self.refused(format!("{path} can never hold a value")),
            _ => {}
        }
        // A type the composer itself refuses, such as a store not every block a selector finds keeps.
        if let Some(why) = schema.get(REFUSED).and_then(Json::as_str) {
            return self.refused(why.to_string());
        }
        if schema.get("x-agx-disagree").is_some() {
            return CelType::Dyn;
        }
        if let Some(r) = schema.get("$ref").and_then(Json::as_str) {
            return match r.strip_prefix('#') {
                Some(local) => self.at(root, local, path, depth + 1),
                None => self.refused(format!("{path} refers to {r}, outside its own schema")),
            };
        }
        if let Some(all) = schema.get("allOf").and_then(Json::as_array) {
            // One object, its fields and each branch's together.
            let mut merged = schema.clone();
            merged.as_object_mut().expect("an object schema").remove("allOf");
            let mut props = merged.get("properties").cloned().unwrap_or(json!({}));
            let mut required: Vec<Json> = merged.get("required").and_then(Json::as_array).cloned().unwrap_or_default();
            for (i, branch) in all.iter().enumerate() {
                let here = format!("{pointer}/allOf/{i}");
                let resolved = self.resolve(root, &here, depth);
                for (k, _) in resolved.1.get("properties").and_then(Json::as_object).into_iter().flatten() {
                    props[k] = json!({ "$ref": format!("#{}/properties/{}", resolved.0, escape(k)) });
                }
                // What each branch requires, and a branch that closes the object, hold for the whole (the master's review 3).
                for k in resolved.1.get("required").and_then(Json::as_array).into_iter().flatten() {
                    if !required.contains(k) {
                        required.push(k.clone());
                    }
                }
                if resolved.1.get("additionalProperties") == Some(&Json::Bool(false)) {
                    merged["additionalProperties"] = json!(false);
                }
                if branch.get("type").and_then(Json::as_str).is_some_and(|t| t != "object") {
                    return self.refused(format!("{path} is all of several types"));
                }
            }
            merged["properties"] = props;
            if !required.is_empty() {
                merged["required"] = Json::Array(required);
            }
            merged["type"] = json!("object");
            // The merged schema keeps its `$ref`s pointing into the original document.
            let mut doc = (**root).clone();
            let slot = format!("/$agx_merged_{}", self.entries.lock().map(|e| e.len()).unwrap_or(0));
            doc.as_object_mut().map(|o| o.insert(slot[1..].to_string(), merged));
            return self.at(&Arc::new(doc), &slot, path, depth + 1);
        }
        for key in ["anyOf", "oneOf"] {
            if let Some(branches) = schema.get(key).and_then(Json::as_array) {
                if let Some(mut choice) = tagged_choice(branches) {
                    choice["x-agx-original"] = schema.clone();
                    return self.of(&choice, path);
                }
                let types: Vec<CelType> = (0..branches.len()).map(|i| self.at(root, &format!("{pointer}/{key}/{i}"), path, depth + 1)).filter(|t| *t != CelType::Null).collect();
                return self.one(types, path, "one of several types");
            }
        }
        let values = schema.get("enum").and_then(Json::as_array).cloned().or_else(|| schema.get("const").map(|c| vec![c.clone()]));
        if let Some(values) = values {
            let types: Vec<CelType> = values.iter().map(value_type).filter(|t| *t != CelType::Null).collect();
            return self.one(types, path, "one of values of several types");
        }
        match schema.get("type") {
            Some(Json::Array(kinds)) => {
                let types: Vec<CelType> = kinds.iter().filter_map(Json::as_str).filter(|k| *k != "null").map(|k| {
                    let mut one = schema.clone();
                    one["type"] = json!(k);
                    let mut doc = (**root).clone();
                    let slot = format!("/$agx_kind_{k}_{}", self.entries.lock().map(|e| e.len()).unwrap_or(0));
                    doc.as_object_mut().map(|o| o.insert(slot[1..].to_string(), one));
                    self.at(&Arc::new(doc), &slot, path, depth + 1)
                }).collect();
                self.one(types, path, "one of several types")
            }
            Some(Json::String(kind)) => self.kind(root, pointer, schema, kind, path, depth),
            _ if schema.get("properties").is_some() => self.kind(root, pointer, schema, "object", path, depth),
            _ if schema.get("items").is_some() => self.kind(root, pointer, schema, "array", path, depth),
            _ => self.refused(format!("{path} has no type in its schema")),
        }
    }

    /// The schema at a pointer, its `$ref`s followed: its pointer and itself.
    fn resolve(&self, root: &Arc<Json>, pointer: &str, depth: usize) -> (String, Json) {
        let mut at = pointer.to_string();
        for _ in depth..DEPTH {
            let s = root.pointer(&at).cloned().unwrap_or(Json::Null);
            match s.get("$ref").and_then(Json::as_str).and_then(|r| r.strip_prefix('#')) {
                Some(next) => at = next.to_string(),
                None => return (at, s),
            }
        }
        (at, Json::Null)
    }

    fn one(&self, types: Vec<CelType>, path: &str, what: &str) -> CelType {
        match types.first() {
            None => CelType::Null,
            Some(first) if types.iter().all(|t| same(t, first, self)) => first.clone(),
            _ => self.refused(format!("{path} is {what}, so its type isn't known: give it one")),
        }
    }

    fn kind(&self, root: &Arc<Json>, pointer: &str, schema: &Json, kind: &str, path: &str, depth: usize) -> CelType {
        match kind {
            "number" | "integer" => CelType::Double,
            "string" => CelType::String,
            "boolean" => CelType::Bool,
            "null" => CelType::Null,
            "array" => match schema.get("items") {
                Some(_) => CelType::list(self.at(root, &format!("{pointer}/items"), &format!("{path}[]"), depth + 1)),
                None => CelType::list(self.refused(format!("{path} is a list whose items have no schema"))),
            },
            "object" => {
                if schema.get("properties").and_then(Json::as_object).is_some_and(|p| !p.is_empty()) {
                    return CelType::Message(format!("agx.T{}", self.object(root, pointer, path)).into());
                }
                match schema.get("additionalProperties") {
                    Some(Json::Object(_)) => CelType::map(CelType::String, self.at(root, &format!("{pointer}/additionalProperties"), &format!("{path}[]"), depth + 1)),
                    // No fields and none allowed: reading any is refused, by the checker.
                    Some(Json::Bool(false)) => {
                        CelType::Message(format!("agx.T{}", self.object(root, pointer, path)).into())
                    }
                    _ => self.refused(format!("{path} is an object whose fields aren't declared, so their types aren't known")),
                }
            }
            other => self.refused(format!("{path} has the type {other}, which CEL doesn't have")),
        }
    }

    /// A field's type, when the checker reads it.
    pub fn field(&self, message: &str, field: &str) -> Option<CelType> {
        let n: usize = message.strip_prefix("agx.T")?.parse().ok()?;
        let (root, pointer, path) = match self.entries.lock().ok()?.get(n)?.clone() {
            Entry::Object { root, pointer, path } => (root, pointer, path),
            Entry::Refused { .. } => return None,
        };
        let schema = root.pointer(&pointer)?;
        let here = format!("{path}.{field}");
        if schema.get("properties").and_then(|p| p.get(field)).is_some() {
            return Some(self.at(&root, &format!("{pointer}/properties/{}", escape(field)), &here, 0));
        }
        match schema.get("additionalProperties") {
            Some(Json::Object(_)) => Some(self.at(&root, &format!("{pointer}/additionalProperties"), &here, 0)),
            _ => None,
        }
    }
}

fn self_type_for_choice(schema: &Json) -> Option<String> {
    if let Some(kind) = schema.get("type").and_then(Json::as_str) { return Some(kind.to_string()); }
    schema.get("const").map(|v| match v { Json::String(_) => "string", Json::Number(_) => "number", Json::Bool(_) => "boolean", Json::Null => "null", Json::Array(_) => "array", Json::Object(_) => "object" }.to_string())
}

/// Build a checker-visible record from branches distinguished by one fixed field.
fn tagged_choice(branches: &[Json]) -> Option<Json> {
    if branches.len() < 2 { return None; }
    fn properties(b: &Json) -> Option<&serde_json::Map<String, Json>> { b.get("properties")?.as_object() }
    let first = properties(&branches[0])?;
    let fixed = |v: &Json| v.get("const").cloned().or_else(|| {
        let e = v.get("enum")?.as_array()?;
        (e.len() == 1).then(|| e[0].clone())
    });
    let tag = first.keys().find(|k| {
        let values: Option<Vec<Json>> = branches.iter().map(|b| {
            let required = b.get("required")?.as_array()?;
            if !required.contains(&Json::String((*k).clone())) { return None; }
            fixed(properties(b)?.get(*k)?)
        }).collect();
        values.is_some_and(|vs| vs.iter().enumerate().all(|(i, v)| !vs[..i].contains(v)))
    })?.clone();
    let tags: Vec<Json> = branches.iter().map(|b| fixed(&b["properties"][&tag]).unwrap()).collect();
    let mut fields = serde_json::Map::new();
    let mut availability = serde_json::Map::new();
    let mut disagree = std::collections::BTreeSet::new();
    for (branch, tag_value) in branches.iter().zip(tags.iter()) {
        for (key, value) in properties(branch)? {
            if key != &tag {
                if let Some(previous) = fields.get(key) {
                    let previous_type = self_type_for_choice(previous);
                    let value_type = self_type_for_choice(value);
                    if previous_type != value_type {
                        disagree.insert(key.clone());
                    }
                }
            }
            fields.entry(key.clone()).or_insert_with(|| value.clone());
            availability.entry(key.clone()).or_insert_with(|| json!([])).as_array_mut()?.push(tag_value.clone());
        }
    }
    for key in &disagree {
        fields.insert(key.clone(), json!({"x-agx-disagree": true}));
    }
    // A tag can be any of its branch values, not merely the first branch's constant.
    fields.insert(tag.clone(), json!({"enum": tags}));
    let required: Vec<String> = fields.keys().filter(|key| branches.iter().all(|b| b.get("required").and_then(Json::as_array).is_some_and(|a| a.contains(&Json::String((*key).clone()))))).cloned().collect();
    let disagree_list: Vec<String> = disagree.into_iter().collect();
    Some(json!({"type":"object", "properties":fields, "required":required, "additionalProperties":false,
        "x-agx-choice":{"tag":tag,"fields":availability,"disagree":disagree_list}, "x-agx-original":{"oneOf":branches}}))
}

/// Two types are the same for a union: equal, or two objects (message types), which are only the same if
/// they are one.
fn same(a: &CelType, b: &CelType, _t: &Types) -> bool {
    a == b
}

/// The CEL type of a JSON value, for `enum` and `const`.
pub fn value_type(v: &Json) -> CelType {
    match v {
        Json::Null => CelType::Null,
        Json::Bool(_) => CelType::Bool,
        Json::Number(_) => CelType::Double,
        Json::String(_) => CelType::String,
        Json::Array(_) => CelType::list(CelType::Dyn),
        Json::Object(_) => CelType::map(CelType::String, CelType::Dyn),
    }
}

/// The checker reads message types through this. Values are never messages: a formula's values are maps,
/// so the registry's value calls are never made.
#[derive(Debug, Clone)]
pub struct Resolver(pub Arc<Types>);

impl ProtoTypeResolver for Resolver {
    fn get_field_type(&self, message: &str, field: &str) -> Option<CelType> {
        self.0.field(message, field)
    }
    fn has_message(&self, message: &str) -> bool {
        message.starts_with("agx.")
    }
    fn is_extension(&self, _: &str, _: &str) -> bool {
        false
    }
    fn get_enum_value(&self, _: &str, _: &str) -> Option<i32> {
        None
    }
    fn resolve_qualified(&self, _: &[&str], _: &str) -> Option<ResolvedProtoType> {
        None
    }
    fn resolve_message_name(&self, _: &str, _: &str) -> Option<String> {
        None
    }
    fn as_any(&self) -> &dyn std::any::Any {
        self
    }
}

impl ProtoRegistry for Resolver {
    fn construct_message(&self, _: &str, _: &[StructFieldValue], _: bool) -> Value {
        Value::Null
    }
    fn message_field_access(&self, _: &dyn MessageValue, _: &str, _: bool, _: bool) -> Value {
        Value::Null
    }
    fn message_has_field(&self, _: &dyn MessageValue, _: &str) -> Value {
        Value::Bool(false)
    }
    fn get_extension_value(&self, _: &dyn MessageValue, _: &str, _: bool, _: bool) -> Option<Value> {
        None
    }
    fn has_extension(&self, _: &dyn MessageValue, _: &str) -> Option<bool> {
        None
    }
}

/// A JSON Schema for a CEL type, for a store's type and for `names` (connections "The type of every name").
/// An object is written out field by field, to a depth of eight; deeper, or a refused type, is refused
/// when read.
pub fn schema_of(ty: &CelType, t: &Types) -> Json {
    fn go(ty: &CelType, t: &Types, depth: usize) -> Json {
        if let Some(why) = t.reason(ty) {
            return json!({ REFUSED: why });
        }
        match ty {
            CelType::Double | CelType::Int | CelType::UInt => json!({ "type": "number" }),
            CelType::String => json!({ "type": "string" }),
            CelType::Bool => json!({ "type": "boolean" }),
            CelType::Null => json!({ "type": "null" }),
            CelType::List(item) => json!({ "type": "array", "items": go(item, t, depth + 1) }),
            CelType::Map(_, v) => json!({ "type": "object", "additionalProperties": go(v, t, depth + 1) }),
            CelType::Message(name) if depth < 8 => t.schema_of_message(name)
                .map(|s| s.get("x-agx-original").cloned().unwrap_or(s))
                .unwrap_or_else(|| json!({ REFUSED: "an unknown object type" })),
            CelType::Message(_) => json!({ REFUSED: "an object nested deeper than eight" }),
            other => json!({ REFUSED: format!("a value of type {}, which a store can't keep", other.display_name()) }),
        }
    }
    go(ty, t, 0)
}

impl Types {
    /// The fields a message type declares.
    pub fn fields(&self, message: &str) -> Vec<String> {
        let Some(n) = message.strip_prefix("agx.T").and_then(|n| n.parse::<usize>().ok()) else { return vec![] };
        let Some(Entry::Object { root, pointer, .. }) = self.entries.lock().ok().and_then(|e| e.get(n).cloned()) else { return vec![] };
        root.pointer(&pointer).and_then(|s| s.get("properties")).and_then(Json::as_object).map(|p| p.keys().cloned().collect()).unwrap_or_default()
    }
}

/// The first reason a schema made by `schema_of` holds for a type it refused, anywhere inside it.
pub fn first_reason(schema: &Json) -> Option<String> {
    match schema {
        Json::Object(o) => o.get(REFUSED).and_then(Json::as_str).map(str::to_string).or_else(|| o.values().find_map(first_reason)),
        Json::Array(a) => a.iter().find_map(first_reason),
        _ => None,
    }
}
