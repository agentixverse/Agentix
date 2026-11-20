//! Makes the composer's Rust structs from the JSON Schema files, so a shape has one source: its JSON Schema in
//! packages/spec/schemas, which is the source now that the zod shapes are gone.
//!
//! zod writes a union as `anyOf` and a literal as `const`. typify reads `anyOf` as "any subset of the
//! variants" and makes a tagged enum only from `oneOf` with `enum`. Every union in these schemas is told
//! apart by a literal, or by required keys on closed objects, so `oneOf` says the same thing; the file is
//! still validated against the schema as written, by `file.rs`. Found in build plan 6.1e's spike 4.
//!
//! `composer.event` and `composer.answer` are not made here: typify 0.6.2 panics on them, so they are
//! written by hand in `src/shapes.rs`, and a test holds them to their schemas.
use std::{env, fs, path::Path};

const MADE: [&str; 6] = ["strategy", "connection", "block", "group", "composer.check", "composer.rooms"];

fn main() {
    let dir = Path::new(&env::var("CARGO_MANIFEST_DIR").unwrap()).join("../spec/schemas");
    let mut out = String::new();
    for id in MADE {
        let path = dir.join(format!("{id}.schema.json"));
        println!("cargo:rerun-if-changed={}", path.display());
        let mut raw: serde_json::Value = serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap();
        exclusive(&mut raw);
        let schema: schemars::schema::RootSchema = serde_json::from_value(raw).unwrap();
        let mut space = typify::TypeSpace::new(typify::TypeSpaceSettings::default().with_struct_builder(false));
        space.add_root_schema(schema).unwrap_or_else(|e| panic!("{id}: {e}"));
        let file: syn::File = syn::parse2(space.to_stream()).unwrap();
        out.push_str(&format!("/// Made from `{id}.schema.json`.\n#[allow(clippy::all, dead_code, non_camel_case_types)]\npub mod {} {{\n{}\n}}\n", id.replace('.', "_"), prettyplease::unparse(&file)));
    }
    fs::write(Path::new(&env::var("OUT_DIR").unwrap()).join("shapes.rs"), out).unwrap();
}

/// `anyOf` to `oneOf`, and `const` to a one-value `enum`, everywhere in the schema.
fn exclusive(v: &mut serde_json::Value) {
    match v {
        serde_json::Value::Object(m) => {
            if let Some(a) = m.remove("anyOf") {
                m.insert("oneOf".into(), a);
            }
            // typify reads a `not` as "everything except", and drops the properties beside it (logic and
            // order lost `asks_scout` and `asks_user`). The Rust types needn't hold the rule: `check` refuses
            // a file the real schema refuses before any struct reads it.
            m.remove("not");
            if let Some(c) = m.remove("const") {
                m.insert("enum".into(), serde_json::Value::Array(vec![c]));
            }
            for x in m.values_mut() {
                exclusive(x);
            }
        }
        serde_json::Value::Array(a) => a.iter_mut().for_each(exclusive),
        _ => {}
    }
}
