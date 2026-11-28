//! A block's store: written only by its own block, through `keep`, when it passes; read by any block,
//! through `$()` and `self` (blocks rules 5 and 7; strategy-file `keep`). At most 64 values, each at most
//! 1 MiB of JSON (blocks "What is bounded"; decision 43).
//!
//! One mission of a program, with its block states and stores (missions.6, missions.8): `Instance`, one per
//! `mission` event, many per program. Its fills are what the door has said of its orders, so whether it holds
//! anything is worked out here, from the mission's own door events (runtime Fields, Step).
//!
//! Spec: docs/reference/composer/blocks/overview.mdx "Store and properties", "What is bounded", rules 5, 7, 12;
//! docs/reference/composer/missions.mdx rules 6, 8 and 11.
use crate::block::{Mission, Run, State};
use crate::formula::Wants;
use crate::tree::Node;
use ego_tree::{NodeId, Tree};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

/// A store holds at most this many values (decision 43).
pub const STORE_VALUES: usize = 64;
/// Each value at most this many bytes of JSON: 1 MiB (decision 43).
pub const VALUE_BYTES: usize = 1024 * 1024;

/// When a block passes: each `keep` formula is run on the pass's snapshot and written to its own store. A
/// formula that can't say, or a value over 1 MiB, leaves that value as it was, and the trace says why.
/// A value that doesn't fit the store's traced type (overview rule 18) is not stored: the block fails.
pub fn keep(run: &mut Run, id: NodeId) -> Option<String> {
    let bkey = crate::tree::key(run.node(id)).to_string();
    let number = run.node(id).number.clone();
    let keep = run.json(id).get("keep").and_then(Value::as_object).cloned()?;
    let mut failed: Option<String> = None;
    for (at, (key, f)) in keep.iter().enumerate() {
        if at >= STORE_VALUES {
            run.trace.push(format!("{number} can't keep {key}: a store holds {STORE_VALUES} values"));
            continue;
        }
        let Some(text) = f.as_str() else { continue };
        match run.formula(id, text, Wants::Any) {
            Ok(v) if v.to_string().len() > VALUE_BYTES => {
                run.trace.push(format!("{number} can't keep {key}: {} bytes of JSON, over {VALUE_BYTES}", v.to_string().len()));
            }
            Ok(v) => {
                if let Some(why) = fitted(run, &number, key, &v) {
                    run.trace.push(format!("{number} can't keep {key}: {why}"));
                    if failed.is_none() {
                        failed = Some(format!("{number} keeps {key}, which doesn't fit its type: {why}"));
                    }
                    continue;
                }
                let store = &mut run.props(&bkey).store;
                if !store.is_object() {
                    *store = Value::Object(Default::default());
                }
                store[key.as_str()] = v;
            }
            Err(why) => run.trace.push(format!("{number} can't keep {key}: {why}")),
        }
    }
    failed
}

/// Whether a kept value fits the store's traced type, or why not. None when the file was checked
/// without a surface, or the store has no schema for this key: then a write is not checked.
fn fitted(run: &Run, number: &str, key: &str, value: &Value) -> Option<String> {
    let store = run.step.stores.get(number)?;
    let schema = store.get("properties")?.get(key)?;
    crate::connection::fits(schema, value)
}

/// What the door has filled for one of the mission's orders, by the ask's id: the order's side, the coin it trades (its copy's
/// word, empty outside a copy), and how much has filled so far, in the base's smallest unit. The door says the total each time,
/// so it replaces.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct Fill {
    pub side: String,
    pub filled: String,
    #[serde(default)]
    pub coin: String,
    /// The block that asked, with its coin's word in a copy.
    #[serde(default)]
    pub block: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub block_id: Option<String>,
    /// The trade the door says this fill belongs to (`DoorEvent.trade`): an entry's opens it, and a close or sell that names it
    /// closes it (overview rule 6; if rule 4).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trade: Option<String>,
}

/// Where one of the mission's asks to the door stands, by its id, from the door's own answers (order rule 10; runtime Fields,
/// "Open asks"). Every door answer is matched against this record, whether or not a block still waits on it.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct OpenAsk {
    pub side: String,
    #[serde(default)]
    pub coin: String,
    pub status: AskStatus,
    /// A `stop_loss` order, or an entry with one attached: what keeps a holding protected (overview rule 12).
    #[serde(default)]
    pub stop: bool,
    /// An entry whose fields carry an attached `stop_loss`: its stop is on its way while it is out, and rests once it fills.
    #[serde(default)]
    pub bracket: bool,
    /// The block that asked, with its coin's word in a copy: what a report names.
    #[serde(default)]
    pub block: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub block_id: Option<String>,
}

/// A holding with no stop resting (decision 50; overview rule 12): why, by coin, and the coins reported since a stop last rested.
#[derive(Clone, Debug, Default, Deserialize, Serialize, PartialEq)]
pub struct NoStop {
    /// The last thing that left a coin without its stop: the block, and why.
    pub causes: BTreeMap<String, (String, String)>,
    pub reported: std::collections::BTreeSet<String>,
}

/// An open ask's place: out and not yet answered, sent to the venue, resting there, unknown (its deadline passed with no answer:
/// errors rule 3), or superseded (a close tried again under a new id: its late fills still count, and it no longer holds anything
/// in flight).
#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum AskStatus {
    #[default]
    Out,
    Sent,
    Resting,
    Unknown,
    Superseded,
}

impl AskStatus {
    /// Whether the ask may still fill and its block or close isn't settled: out, sent or unknown. A resting stop is placed, not in
    /// flight.
    pub fn in_flight(self) -> bool {
        matches!(self, AskStatus::Out | AskStatus::Sent | AskStatus::Unknown)
    }
}

/// One mission's blocks and stores, its fills, and its open asks.
#[derive(Clone, Debug, Deserialize, Serialize, PartialEq)]
pub struct Instance {
    pub mission: Mission,
    pub fills: BTreeMap<String, Fill>,
    #[serde(default)]
    pub asks: BTreeMap<String, OpenAsk>,
    #[serde(default)]
    pub no_stop: NoStop,
    /// Each trade connection's door answers to this mission (newest first, at most 64, with when the newest arrived), keyed
    /// by the connection, or `connection@word` for a copy's coin: what its blocks read as the connection's `body` (data-plane
    /// rule 3; missions rule 8).
    #[serde(default)]
    pub answers: BTreeMap<String, (Vec<Value>, i64)>,
    /// Rooms that already had a posted message when this mission started (`room -> posted.id`).
    /// Pruned per room once a fresh message arrives; until then, blocks reading that room arm
    /// `Idle -> Listening` without firing on pre-existing cached bars across clock ticks.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub stale_rooms: BTreeMap<String, String>,
}

/// Every mission of a program, by its id. The ids come from the host's `mission` events, so the order they
/// were started in is the order they run in.
pub type Instances = BTreeMap<i64, Instance>;

impl Instance {
    /// A mission that has started: every block idle, nothing filled.
    pub fn new(id: i64, tree: &Tree<Node>) -> Self {
        Instance {
            mission: Mission::new(id, tree),
            fills: BTreeMap::new(),
            asks: BTreeMap::new(),
            no_stop: NoStop::default(),
            answers: BTreeMap::new(),
            stale_rooms: BTreeMap::new(),
        }
    }

    /// Whether one coin's fills show a holding (its copy's word, or empty outside a copy). Each coin is its own: one coin's
    /// buys never stand for another's. An unreadable or overflowing amount is not evidence of being flat.
    pub fn holds_of(&self, coin: &str) -> Result<bool, String> {
        let mut net = 0i128;
        for (id, fill) in self.fills.iter().filter(|(_, f)| f.coin == coin) {
            let qty: i128 = fill.filled.parse().map_err(|_| format!("fill {id} has an unreadable amount"))?;
            let delta = if fill.side == "buy" { qty } else { qty.checked_neg().ok_or("fill amount overflow")? };
            net = net.checked_add(delta).ok_or("fill total overflow")?;
        }
        Ok(net > 0)
    }

    /// A door answer to this mission, newest first, under its connection or its copy's coin.
    pub fn answered(&mut self, key: String, item: Value, now: i64) {
        let entry = self.answers.entry(key).or_insert_with(|| (vec![], now));
        entry.0.insert(0, item);
        entry.0.truncate(64);
        entry.1 = now;
    }

    /// Forgets an ask the mission no longer stands behind: a gone stop placed again under a new id (overview rule 13).
    pub fn forget(&mut self, ask: &str) {
        self.asks.remove(ask);
    }

    /// The coins with an open entry whose deadline passed unanswered: no new entry on them is sent until it resolves (overview
    /// rule 9).
    pub fn unknown_opens(&self) -> std::collections::BTreeSet<String> {
        self.asks.values().filter(|a| a.side == "buy" && a.status == AskStatus::Unknown).map(|a| a.coin.clone()).collect()
    }

    /// Whether the mission holds anything, on any coin: what a block outside every copy reads.
    pub fn holds(&self) -> Result<bool, String> {
        let coins: std::collections::BTreeSet<&str> = self.fills.values().map(|f| f.coin.as_str()).collect();
        let mut any = false;
        for coin in coins {
            any |= self.holds_of(coin)?;
        }
        Ok(any)
    }

    /// The trades the mission's entries opened that no sell has closed yet, each with the block that asked and its coin: what
    /// an `if`'s close names (if rule 4). A sell that names a trade closes it; an entry the door gave no trade id still counts,
    /// with no id, so its branch is known to hold the coin.
    pub fn opened(&self) -> Vec<crate::block::Opened> {
        let closed: std::collections::BTreeSet<&str> = self.fills.values().filter(|f| f.side != "buy").filter_map(|f| f.trade.as_deref()).collect();
        self.fills
            .values()
            .filter(|f| f.side == "buy" && !f.trade.as_deref().is_some_and(|t| closed.contains(t)))
            .filter_map(|f| f.block_id.clone().map(|block_id| crate::block::Opened { block_id, coin: f.coin.clone(), trade: f.trade.clone() }))
            .collect()
    }

    /// Each copy's coin and whether it holds, for the copies' own readers. An unreadable fill is `holds`' error, for every coin.
    pub fn holds_by(&self) -> BTreeMap<String, bool> {
        self.fills.values().map(|f| f.coin.clone()).filter(|c| !c.is_empty()).map(|c| { let h = self.holds_of(&c).unwrap_or(true); (c, h) }).collect()
    }

    /// Whether something of the mission's is at the door and not yet settled (runtime Step, "in_flight"): a block waiting on the
    /// door, or an ask out, sent or unknown.
    pub fn in_flight(&self) -> bool {
        let waiting = |p: &crate::block::Props| p.state == State::Waiting && p.out.as_ref().is_some_and(|o| crate::shapes::is_door_to(&o.to));
        self.mission.blocks.values().chain(self.mission.coins.values().flat_map(|coin| coin.blocks.values())).any(|p| waiting(p))
            || self.asks.values().any(|a| a.status.in_flight())
    }

    /// The coins that hold with no stop resting and none on its way, to report now (decision 50): each coin once when it starts,
    /// and again only after a stop has rested on it since. Gives the coin, the block, and why. A coin whose holdings can't be read
    /// is left to `holds`' error.
    pub fn no_stop_reports(&mut self) -> Vec<(String, String, String)> {
        let coins: std::collections::BTreeSet<String> = self.fills.values().map(|f| f.coin.clone()).collect();
        let mut out = vec![];
        for coin in coins {
            let stops = || self.asks.values().filter(|a| a.coin == coin && a.stop);
            // A stop resting, or one the pass has sent and is on its way, clears the coin: a later loss is reported again.
            // An unknown stop (its deadline passed with no answer) isn't known to rest, so it doesn't clear the coin (decision 50);
            // `in_flight` still counts it, for the door's sizing of a close (door rule 13).
            if stops().any(|a| matches!(a.status, AskStatus::Resting | AskStatus::Out | AskStatus::Sent)) {
                self.no_stop.reported.remove(&coin);
                self.no_stop.causes.remove(&coin);
                continue;
            }
            if self.holds_of(&coin) != Ok(true) || self.no_stop.reported.contains(&coin) {
                continue;
            }
            // What decision 50 names: a stop refused or failed, tries spent, a late fill; or else, at the end of the cycle that held
            // the coin, its stop not reached (behind a gate that hasn't opened).
            let unknown = stops().find(|a| a.status == AskStatus::Unknown).map(|a| (a.block_id.clone().unwrap_or_else(|| a.block.clone()), "stop unknown (no answer from the door)".to_string()));
            let (block, why) = self.no_stop.causes.get(&coin).cloned().or(unknown).unwrap_or_else(|| {
                let block = self.fills.values().rev().find(|f| f.coin == coin && f.side == "buy" && !f.block.is_empty()).map(|f| f.block_id.clone().unwrap_or_else(|| f.block.clone())).unwrap_or_else(|| "1".into());
                (block, "stop not reached: its entry filled, and the pass hasn't sent its stop".into())
            });
            self.no_stop.reported.insert(coin.clone());
            out.push((coin, block, why));
        }
        out
    }

    /// Whether something of one coin's copy is at the door and not yet settled.
    pub fn in_flight_by(&self) -> BTreeMap<String, bool> {
        let mut out: BTreeMap<String, bool> = BTreeMap::new();
        for (word, coin) in &self.mission.coins {
            let waiting = coin.blocks.values().any(|p| p.state == State::Waiting && p.out.as_ref().is_some_and(|o| crate::shapes::is_door_to(&o.to)));
            out.insert(word.clone(), waiting);
        }
        for a in self.asks.values().filter(|a| !a.coin.is_empty()) {
            *out.entry(a.coin.clone()).or_default() |= a.status.in_flight();
        }
        out
    }
}
