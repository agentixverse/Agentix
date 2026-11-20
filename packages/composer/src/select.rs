//! Selectors over a strategy's tree: Servo's engine (`selectors`, `cssparser`) reading each node through one
//! small adapter, which follows `scraper`'s `element_ref/element.rs` and `selector.rs`, the same three
//! packages joined for HTML pages (selectors "The crates").
//!
//!   element name   the node's type        `order`
//!   id             its title, lowercased, `-` for spaces   `#buy-full`
//!   classes        its tags               `.buys`
//!   attributes     its properties: number, title, state, active, runs, passed_at, bound, directions
//!   page states    always no              `:hover`, `:active`
//!
//! Matched on one mission's snapshot (rules 3 and 4), in tree order (rule 2). At save, a selector that
//! doesn't parse is refused with the engine's reason (rule 5), and every type, title, tag and property it
//! names must exist (rule 6); a property's value is not checked (rule 7). `$("…")` in a formula is 6.5's.
//!
//! Spec: docs/reference/composer/selectors.mdx.
use crate::file::Refusal;
use crate::tree::{id_of, in_order, Node};
use cssparser::{ParseError, Parser as CssParser, ToCss};
use ego_tree::{NodeRef, Tree};
use precomputed_hash::PrecomputedHash;
use selectors::attr::{AttrSelectorOperation, CaseSensitivity, NamespaceConstraint};
use selectors::bloom::BloomFilter;
use selectors::context::{MatchingContext, MatchingForInvalidation, MatchingMode, NeedsSelectorFlags, QuirksMode, SelectorCaches};
use selectors::matching::{matches_selector_list, ElementSelectorFlags};
use selectors::parser::{Component, ParseRelative, RelativeSelector, SelectorList, SelectorParseErrorKind};
use selectors::visitor::SelectorVisitor;
use selectors::{OpaqueElement, SelectorImpl};
use std::collections::{HashMap, HashSet};
use std::fmt;

/// The six types (blocks "Types"; selectors rule 6).
pub const TYPES: [&str; 6] = ["logic", "listen", "order", "line", "if", "all"];
/// The properties an attribute selector may name: every one on Blocks but `type` and `tags` (selectors "Fields").
pub const PROPERTIES: [&str; 8] = ["number", "title", "state", "active", "runs", "passed_at", "bound", "directions"];

// ── The engine's names, as scraper's `selector.rs` gives them ──

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Name(pub String);
impl<'a> From<&'a str> for Name {
    fn from(s: &'a str) -> Self {
        Name(s.to_string())
    }
}
impl ToCss for Name {
    fn to_css<W: fmt::Write>(&self, dest: &mut W) -> fmt::Result {
        cssparser::serialize_identifier(&self.0, dest)
    }
}
impl PrecomputedHash for Name {
    fn precomputed_hash(&self) -> u32 {
        // FNV-1a: the engine only uses it to skip work, so any stable hash does.
        self.0.bytes().fold(0x811c9dc5u32, |h, b| (h ^ b as u32).wrapping_mul(0x01000193))
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Text(pub String);
impl<'a> From<&'a str> for Text {
    fn from(s: &'a str) -> Self {
        Text(s.to_string())
    }
}
impl AsRef<str> for Text {
    fn as_ref(&self) -> &str {
        &self.0
    }
}
impl ToCss for Text {
    fn to_css<W: fmt::Write>(&self, dest: &mut W) -> fmt::Result {
        cssparser::serialize_string(&self.0, dest)
    }
}

/// A page's states. A strategy has none, so each is always no.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum PageState {
    Hover,
    Active,
    Focus,
    FocusWithin,
    FocusVisible,
    Visited,
    Link,
    AnyLink,
    Target,
    Checked,
    Disabled,
    Enabled,
}
impl PageState {
    const ALL: [(&'static str, PageState); 12] = [
        ("hover", PageState::Hover),
        ("active", PageState::Active),
        ("focus", PageState::Focus),
        ("focus-within", PageState::FocusWithin),
        ("focus-visible", PageState::FocusVisible),
        ("visited", PageState::Visited),
        ("link", PageState::Link),
        ("any-link", PageState::AnyLink),
        ("target", PageState::Target),
        ("checked", PageState::Checked),
        ("disabled", PageState::Disabled),
        ("enabled", PageState::Enabled),
    ];
}
impl ToCss for PageState {
    fn to_css<W: fmt::Write>(&self, dest: &mut W) -> fmt::Result {
        let name = Self::ALL.iter().find(|(_, s)| s == self).map(|(n, _)| *n).unwrap_or("hover");
        write!(dest, ":{name}")
    }
}
impl selectors::parser::NonTSPseudoClass for PageState {
    fn is_active_or_hover(&self) -> bool {
        matches!(self, PageState::Hover | PageState::Active)
    }
    fn is_user_action_state(&self) -> bool {
        matches!(self, PageState::Hover | PageState::Active | PageState::Focus)
    }
}

/// No pseudo-elements: a strategy has no `::before`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum NoPseudo {}
impl ToCss for NoPseudo {
    fn to_css<W: fmt::Write>(&self, _dest: &mut W) -> fmt::Result {
        match *self {}
    }
}
impl selectors::parser::PseudoElement for NoPseudo {}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Strategy;
impl SelectorImpl for Strategy {
    type ExtraMatchingData<'a> = ();
    type AttrValue = Text;
    type Identifier = Name;
    type LocalName = Name;
    type NamespaceUrl = Name;
    type NamespacePrefix = Name;
    type BorrowedNamespaceUrl = Name;
    type BorrowedLocalName = Name;
    type NonTSPseudoClass = PageState;
    type PseudoElement = NoPseudo;
}

struct Grammar;
impl<'i> selectors::parser::Parser<'i> for Grammar {
    type Impl = Strategy;
    type Error = SelectorParseErrorKind;
    fn parse_is_and_where(&self) -> bool {
        true
    }
    fn parse_has(&self) -> bool {
        true
    }
    fn parse_non_ts_pseudo_class(&self, name: &str) -> Result<PageState, ParseError<Self::Error>> {
        PageState::ALL
            .iter()
            .find(|(n, _)| name.eq_ignore_ascii_case(n))
            .map(|(_, s)| s.clone())
            .ok_or_else(|| ParseError::custom(SelectorParseErrorKind::UnsupportedPseudoClassOrElement))
    }
}

/// A selector, parsed, or the engine's reason it doesn't parse (rule 5).
pub fn parse(selector: &str) -> Result<SelectorList<Strategy>, String> {
    let mut parser = CssParser::new(selector);
    SelectorList::parse(&Grammar, &mut parser, ParseRelative::No).map_err(|e| format!("{:?}", e.kind).replace("Custom(", "").trim_end_matches(')').to_string())
}

// ── A node, as the engine reads it: scraper's `element_ref/element.rs` ──

/// What changes as a mission runs, per block number: `state`, `active`, `runs`, `passed_at`. A number not
/// in it is a block just started: `idle`, active, never passed (blocks "States").
pub type Snapshot = HashMap<String, HashMap<String, String>>;

#[derive(Clone, Copy, Debug)]
struct El<'a> {
    node: NodeRef<'a, Node>,
    snapshot: &'a Snapshot,
}

impl<'a> El<'a> {
    fn property(&self, name: &str) -> Option<String> {
        let n = self.node.value();
        let now = self.snapshot.get(crate::tree::key(n)).or_else(|| self.snapshot.get(&n.number));
        match name {
            "number" => Some(n.number.clone()),
            "title" => n.title.clone(),
            "state" => Some(now.and_then(|p| p.get("state")).cloned().unwrap_or_else(|| "idle".into())),
            "active" => Some(now.and_then(|p| p.get("active")).cloned().unwrap_or_else(|| "true".into())),
            "runs" => Some(now.and_then(|p| p.get("runs")).cloned().unwrap_or_else(|| "0".into())),
            "passed_at" => now.and_then(|p| p.get("passed_at")).cloned(),
            other => n.written.get(other).cloned(),
        }
    }
    fn wrap(&self, node: Option<NodeRef<'a, Node>>) -> Option<Self> {
        node.map(|node| El { node, snapshot: self.snapshot })
    }
}

impl<'a> selectors::Element for El<'a> {
    type Impl = Strategy;
    fn opaque(&self) -> OpaqueElement {
        OpaqueElement::new(self.node.value())
    }
    fn parent_element(&self) -> Option<Self> {
        self.wrap(self.node.parent())
    }
    fn parent_node_is_shadow_root(&self) -> bool {
        false
    }
    fn containing_shadow_host(&self) -> Option<Self> {
        None
    }
    fn is_pseudo_element(&self) -> bool {
        false
    }
    fn prev_sibling_element(&self) -> Option<Self> {
        self.wrap(self.node.prev_sibling())
    }
    fn next_sibling_element(&self) -> Option<Self> {
        self.wrap(self.node.next_sibling())
    }
    fn first_element_child(&self) -> Option<Self> {
        self.wrap(self.node.first_child())
    }
    fn is_html_element_in_html_document(&self) -> bool {
        false
    }
    fn has_local_name(&self, name: &Name) -> bool {
        self.node.value().kind.as_deref() == Some(name.0.as_str())
    }
    fn has_namespace(&self, ns: &Name) -> bool {
        ns.0.is_empty()
    }
    fn is_same_type(&self, other: &Self) -> bool {
        self.node.value().kind == other.node.value().kind
    }
    fn attr_matches(&self, ns: &NamespaceConstraint<&Name>, local_name: &Name, operation: &AttrSelectorOperation<&Text>) -> bool {
        if let NamespaceConstraint::Specific(url) = ns {
            if !url.0.is_empty() {
                return false;
            }
        }
        // Compared as text, as attributes are on a web page (selectors "What can be written").
        self.property(&local_name.0).is_some_and(|v| operation.eval_str(&v))
    }
    fn match_non_ts_pseudo_class(&self, _pc: &PageState, _context: &mut MatchingContext<Strategy>) -> bool {
        false
    }
    fn match_pseudo_element(&self, pe: &NoPseudo, _context: &mut MatchingContext<Strategy>) -> bool {
        match *pe {}
    }
    fn apply_selector_flags(&self, _flags: ElementSelectorFlags) {}
    fn is_link(&self) -> bool {
        false
    }
    fn is_html_slot_element(&self) -> bool {
        false
    }
    fn has_id(&self, id: &Name, case: CaseSensitivity) -> bool {
        self.node.value().title.as_deref().is_some_and(|t| case.eq(id_of(t).as_bytes(), id.0.as_bytes()))
    }
    fn has_class(&self, name: &Name, case: CaseSensitivity) -> bool {
        self.node.value().tags.iter().any(|t| case.eq(t.as_bytes(), name.0.as_bytes()))
    }
    fn has_custom_state(&self, _name: &Name) -> bool {
        false
    }
    fn imported_part(&self, _name: &Name) -> Option<Name> {
        None
    }
    fn is_part(&self, _name: &Name) -> bool {
        false
    }
    fn is_empty(&self) -> bool {
        !self.node.has_children()
    }
    fn is_root(&self) -> bool {
        self.node.parent().is_none()
    }
    fn add_element_unique_hashes(&self, _filter: &mut BloomFilter) -> bool {
        false
    }
}

/// The numbers of every block, group and branch a selector finds, in tree order (rule 2).
pub fn find(tree: &Tree<Node>, selector: &SelectorList<Strategy>, snapshot: &Snapshot) -> Vec<String> {
    let mut caches = SelectorCaches::default();
    let mut context = MatchingContext::new(MatchingMode::Normal, None, &mut caches, QuirksMode::NoQuirks, NeedsSelectorFlags::No, MatchingForInvalidation::No);
    in_order(tree)
        .filter(|node| matches_selector_list(selector, El { node: *node, snapshot }, &mut context))
        .map(|n| n.value().number.clone())
        .collect()
}

/// Like `find`, but returns each matched node's stable key (`id`, or place number if absent).
pub fn find_keys(tree: &Tree<Node>, selector: &SelectorList<Strategy>, snapshot: &Snapshot) -> Vec<String> {
    let mut caches = SelectorCaches::default();
    let mut context = MatchingContext::new(MatchingMode::Normal, None, &mut caches, QuirksMode::NoQuirks, NeedsSelectorFlags::No, MatchingForInvalidation::No);
    in_order(tree)
        .filter(|node| matches_selector_list(selector, El { node: *node, snapshot }, &mut context))
        .map(|n| crate::tree::key(n.value()).to_string())
        .collect()
}

// ── The save checks (rules 5 and 6) ──

/// Every name a selector uses: its types, titles, tags and properties, nested lists included.
#[derive(Default)]
struct Names {
    types: Vec<String>,
    ids: Vec<String>,
    tags: Vec<String>,
    properties: Vec<String>,
}
impl SelectorVisitor for Names {
    type Impl = Strategy;
    fn visit_attribute_selector(&mut self, _ns: &NamespaceConstraint<&Name>, name: &Name, _lower: &Name) -> bool {
        self.properties.push(name.0.clone());
        true
    }
    fn visit_simple_selector(&mut self, c: &Component<Strategy>) -> bool {
        match c {
            Component::LocalName(l) => self.types.push(l.name.0.clone()),
            Component::ID(i) => self.ids.push(i.0.clone()),
            Component::Class(t) => self.tags.push(t.0.clone()),
            _ => {}
        }
        true
    }
    fn visit_relative_selector_list(&mut self, list: &[RelativeSelector<Strategy>]) -> bool {
        list.iter().all(|r| r.selector.visit(self))
    }
}

/// Why one selector, written in a block, is refused at save: it doesn't parse, or it names what isn't there.
pub fn refused(tree: &Tree<Node>, selector: &str) -> Option<String> {
    refused_coded(tree, selector).map(|(_, reason)| reason)
}

/// Same as `refused`, with its stable code.
pub fn refused_coded(tree: &Tree<Node>, selector: &str) -> Option<(&'static str, String)> {
    let parsed = match parse(selector) {
        Ok(p) => p,
        Err(why) => return Some(("selector.parse", format!("the selector \"{selector}\" doesn't parse: {why}"))),
    };
    let mut names = Names::default();
    for s in parsed.slice() {
        s.visit(&mut names);
    }
    let ids: HashSet<String> = in_order(tree).filter_map(|n| n.value().title.as_deref().map(id_of)).collect();
    let tags: HashSet<&str> = in_order(tree).flat_map(|n| n.value().tags.iter().map(String::as_str)).collect::<Vec<_>>().into_iter().collect();
    let missing: Vec<String> = [
        names.types.iter().filter(|t| !TYPES.contains(&t.as_str())).map(|t| format!("{t} is not a type")).collect::<Vec<_>>(),
        names.ids.iter().filter(|i| !ids.contains(*i)).map(|i| format!("no block is titled #{i}")).collect(),
        names.tags.iter().filter(|t| !tags.contains(t.as_str())).map(|t| format!("no block is tagged .{t}")).collect(),
        names.properties.iter().filter(|p| !PROPERTIES.contains(&p.as_str())).map(|p| format!("{p} is not a property")).collect(),
    ]
    .concat();
    (!missing.is_empty()).then(|| ("selector.unknown_target", format!("the selector \"{selector}\" names nothing: {}", missing.join("; "))))
}

/// Every selector written in the file's blocks, checked; each refusal names its block's number.
pub fn check(tree: &Tree<Node>) -> Vec<Refusal> {
    let mut out = vec![];
    for n in in_order(tree) {
        for (i, selector) in n.value().on_pass.iter().enumerate() {
            if let Some((code, reason)) = refused_coded(tree, selector) {
                out.push(Refusal { block: Some(n.value().number.clone()), pointer: format!("{}/on_pass/{i}/0", n.value().pointer), code: code.into(), reason });
            }
        }
    }
    out
}
