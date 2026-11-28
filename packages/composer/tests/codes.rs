//! Every refusal and runtime error code emitted in `packages/composer/src/` is documented on
//! `docs/reference/composer/codes.mdx`, and every code on that page is emitted in `src/`.
use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

fn root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../..")
}

fn collect_rs(dir: &Path, out: &mut Vec<PathBuf>) {
    for entry in fs::read_dir(dir).unwrap() {
        let p = entry.unwrap().path();
        if p.is_dir() {
            collect_rs(&p, out);
        } else if p.extension().and_then(|e| e.to_str()) == Some("rs") {
            out.push(p);
        }
    }
}

/// Extract `| \`family.code\` |` table entries from `docs/reference/composer/codes.mdx`.
fn codes_in_docs() -> BTreeSet<String> {
    let page = root().join("docs/reference/composer/codes.mdx");
    let text = fs::read_to_string(&page).unwrap_or_else(|e| panic!("read {}: {e}", page.display()));
    let mut out = BTreeSet::new();
    for line in text.lines() {
        let trimmed = line.trim();
        if let Some(rest) = trimmed.strip_prefix("| `") {
            if let Some(code) = rest.split('`').next() {
                if code.contains('.') && code.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '.') {
                    out.insert(code.to_string());
                }
            }
        }
    }
    out
}

/// Extract `"family.code"` string literals from `packages/composer/src/` that match known code families.
fn codes_in_src() -> BTreeSet<String> {
    let families = [
        "file.", "tree.", "expect.", "on_pass.", "ask.", "stop.", "entry.", "let.", "race.",
        "selector.", "cel.", "type.", "connection.", "trade.", "value.", "store.", "order.",
        "surface.", "save.",
    ];
    let mut files = vec![];
    collect_rs(&root().join("packages/composer/src"), &mut files);
    let mut out = BTreeSet::new();
    for file in files {
        let text = fs::read_to_string(&file).unwrap();
        let bytes = text.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == b'"' {
                let start = i + 1;
                i += 1;
                while i < bytes.len() && bytes[i] != b'"' {
                    if bytes[i] == b'\\' {
                        i += 1;
                    }
                    i += 1;
                }
                if i < bytes.len() {
                    let lit = &text[start..i];
                    if families.iter().any(|f| lit.starts_with(f))
                        && lit.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '_' || c == '.')
                        && !lit.ends_with('.')
                        && !lit.ends_with(".json")
                        && lit != "connection.missed"
                        && lit != "order.modified"
                    {
                        out.insert(lit.to_string());
                    }
                }
            }
            i += 1;
        }
    }
    out
}

/// A refusal built as JSON text (`json!({ "pointer": …, "reason": … })`) rather than as a `Refusal` carries a `code` too: the
/// struct makes the field required, `json!` doesn't, which is how one site escaped 6.7h (the master's review of 6.7f, 5).
#[test]
fn every_refusal_built_with_json_carries_a_code() {
    let mut files = vec![];
    collect_rs(&root().join("packages/composer/src"), &mut files);
    let mut missing = vec![];
    for file in files {
        let text = fs::read_to_string(&file).unwrap();
        for (i, line) in text.lines().enumerate() {
            if line.contains("json!") && line.contains("\"pointer\"") && line.contains("\"reason\"") && !line.contains("\"code\"") {
                missing.push(format!("{}:{}", file.display(), i + 1));
            }
        }
    }
    assert!(missing.is_empty(), "refusals built with json! and no code: {missing:?}");
}

#[test]
fn every_code_in_src_is_on_the_page_and_every_code_on_the_page_is_in_src() {
    let docs = codes_in_docs();
    let src = codes_in_src();
    assert!(!src.is_empty(), "no codes found in src/");
    let missing_from_docs: Vec<_> = src.difference(&docs).cloned().collect();
    let missing_from_src: Vec<_> = docs.difference(&src).cloned().collect();
    assert!(
        missing_from_docs.is_empty() && missing_from_src.is_empty(),
        "codes mismatch:\n  in src/ but not codes.mdx: {missing_from_docs:?}\n  in codes.mdx but not src/: {missing_from_src:?}"
    );
}
