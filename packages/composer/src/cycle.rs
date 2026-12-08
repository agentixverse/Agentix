//! `agentix: 2` two-phase deterministic runtime (`Program`):
//! - Phase 1: Cap'n Web Pure Gather Plan (`$ref` pipelining, CSE dedup, max 4 waves, max 256 calls/cycle, zero mutation).
//! - Phase 2: Synchronous tree step over all 9 primitives, atomic commit, auto-commit on money calls,
//!   live `OrderHandle` updates, and outbox `Ask` emission.
use crate::check::is_money_tool;
use crate::file::Refusal;
use crate::formula::{self, EvalOutcome, GatherPlanner, Wants, MAX_PURE_WAVES};
use crate::shapes::{
    Answer, Answers, Ask, Commit, DeploymentState, Event, EventError, Gather, Idle, Line,
    NodeState, Refused, RefusedError, Trace,
};
use crate::tree::{self, Node, NodeKind, Strategy};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::{BTreeMap, BTreeSet, VecDeque};

pub const WRITE_LIMIT: u64 = 128 * 1024 * 1024;

#[derive(Clone, Debug, Default, Deserialize, Serialize)]
pub struct LoadContext {
    #[serde(default)]
    pub unsupplied: Vec<String>,
    #[serde(default)]
    pub inputs: BTreeMap<String, Value>,
    #[serde(default)]
    pub in_test: bool,
    /// What the host says about this run, read as `sys.*` (mode, deployment, sector, version, orbs).
    /// The composer adds `sys.now`, `sys.test` and `sys.mission` itself.
    #[serde(default)]
    pub sys: BTreeMap<String, Value>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct RoomData {
    body: Vec<Value>,
    as_of: i64,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct PendingCall {
    ask_id: String,
    node_id: String,
    scope: String,
    tool_name: String,
    try_call: bool,
    bind_as: Option<String>,
    commit: bool,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct MissionState {
    id: i64,
    committed: bool,
    aborted: bool,
    ask_seq: u64,
    /// Node `id` -> current `NodeState`.
    node_states: BTreeMap<String, NodeState>,
    /// `if` node `id` -> chosen branch (`true` = `then`, `false` = `else`).
    if_branch: BTreeMap<String, bool>,
    /// Combinator `id` -> initialized mutable `state` map.
    comb_state: BTreeMap<String, BTreeMap<String, Value>>,
    /// Lexical bindings (`let` and `call.as`) scoped by mission.
    bindings: BTreeMap<String, Value>,
    /// Door logical order handle -> binding variable name (e.g. `"ord_1"` -> `"stop_ord"`).
    live_handles: BTreeMap<String, String>,
    /// Pending in-flight outbox asks keyed by `ask_id`.
    pending_calls: BTreeMap<String, PendingCall>,
    /// Replies delivered by `take(Connection)` waiting for Phase 2 application.
    delivered_replies: BTreeMap<String, Result<Value, EventError>>,
    /// Active `watch` nodes currently running their child body.
    watch_active: BTreeSet<String>,
}

impl MissionState {
    fn new(id: i64) -> Self {
        Self {
            id,
            committed: false,
            aborted: false,
            ask_seq: 0,
            node_states: BTreeMap::new(),
            if_branch: BTreeMap::new(),
            comb_state: BTreeMap::new(),
            bindings: BTreeMap::new(),
            live_handles: BTreeMap::new(),
            pending_calls: BTreeMap::new(),
            delivered_replies: BTreeMap::new(),
            watch_active: BTreeSet::new(),
        }
    }

    fn state_of(&self, id: &str) -> NodeState {
        self.node_states.get(id).copied().unwrap_or(NodeState::Idle)
    }

    fn set_state(&mut self, id: &str, to: NodeState, trace: &mut Vec<Line>) {
        let from = self.state_of(id);
        if from != to {
            self.node_states.insert(id.to_string(), to);
            trace.push(Line {
                mission: self.id,
                block: id.to_string(),
                id: Some(id.to_string()),
                coin: None,
                from,
                to,
            });
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
struct SavedState {
    now: i64,
    deployment: DeploymentState,
    scout_down: bool,
    rooms: BTreeMap<String, RoomData>,
    missions: BTreeMap<i64, MissionState>,
}

struct Gathering {
    event_id: String,
    fresh_rooms: BTreeSet<String>,
    planner: GatherPlanner,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ResolvedRoom {
    pub key: String,
    pub from: String,
    pub room: String,
    pub last: u64,
}

pub struct Program {
    strategy: Strategy,
    uses_scopes: BTreeSet<String>,
    ctx: LoadContext,
    /// Resolved concrete room pattern -> local room keys in `strategy.rooms`.
    room_aliases: BTreeMap<String, Vec<String>>,
    resolved_rooms: Vec<ResolvedRoom>,
    now: i64,
    deployment: DeploymentState,
    scout_down: bool,
    rooms: BTreeMap<String, RoomData>,
    missions: BTreeMap<i64, MissionState>,
    inbox: VecDeque<Event>,
    gathering: Option<Gathering>,
}

impl Program {
    pub fn load_with_context(
        doc: &Value,
        saved: &Value,
        surface: &Value,
        ctx: &LoadContext,
    ) -> Result<Self, Vec<Refusal>> {
        let text = serde_json::to_string(doc).unwrap_or_default();
        let schema_refusals = crate::file::check(&text);
        if !schema_refusals.is_empty() {
            return Err(schema_refusals);
        }
        let strategy = tree::parse(doc).map_err(|why| {
            vec![Refusal {
                block: None,
                pointer: String::new(),
                code: "file.parse".into(),
                reason: why,
            }]
        })?;
        // Restored programs still reach the door's admission check when they place an order.
        let checked = crate::check::check_strategy(&strategy, surface, false);
        if !checked.refusals.is_empty() {
            return Err(checked.refusals);
        }
        let unsupplied_refusals = validate_unsupplied(&strategy, ctx);
        if !unsupplied_refusals.is_empty() {
            return Err(unsupplied_refusals);
        }

        let uses_scopes: BTreeSet<String> = strategy.uses.keys().cloned().collect();
        let mut room_aliases: BTreeMap<String, Vec<String>> = BTreeMap::new();
        let mut resolved_rooms = vec![];
        let mut push_alias = |alias: String, key: &str| {
            let entry = room_aliases.entry(alias).or_default();
            if !entry.iter().any(|k| k == key) {
                entry.push(key.to_string());
            }
        };
        for (rkey, rspec) in &strategy.rooms {
            let target = strategy
                .uses
                .get(&rspec.from)
                .map(|c| c.target())
                .unwrap_or(&rspec.from);
            let concrete = resolve_room_pattern(target, &rspec.room, &rspec.assets, &strategy, ctx);
            push_alias(rkey.clone(), rkey);
            push_alias(rspec.room.clone(), rkey);
            push_alias(concrete.clone(), rkey);
            resolved_rooms.push(ResolvedRoom {
                key: rkey.clone(),
                from: rspec.from.clone(),
                room: concrete,
                last: rspec.last,
            });
        }

        let mut now = 0i64;
        let mut deployment = DeploymentState::Deployed;
        let mut scout_down = false;
        let mut rooms = BTreeMap::new();
        let mut missions = BTreeMap::new();
        if !saved.is_null() {
            if let Ok(s) = serde_json::from_value::<SavedState>(saved.clone()) {
                now = s.now;
                deployment = s.deployment;
                scout_down = s.scout_down;
                rooms = s.rooms;
                missions = s.missions;
            }
        }

        Ok(Self {
            strategy,
            uses_scopes,
            ctx: ctx.clone(),
            room_aliases,
            resolved_rooms,
            now,
            deployment,
            scout_down,
            rooms,
            missions,
            inbox: VecDeque::new(),
            gathering: None,
        })
    }

    pub fn rooms(&self) -> Vec<ResolvedRoom> {
        self.resolved_rooms.clone()
    }

    pub fn mission_ids(&self) -> Vec<i64> {
        self.missions.keys().copied().collect()
    }

    pub fn is_gathering(&self) -> bool {
        self.gathering.is_some()
    }

    pub fn has_ask(&self, ask_id: &str) -> bool {
        self.missions.values().any(|m| m.pending_calls.contains_key(ask_id))
    }

    pub fn has_placed_ask(&self, ask_id: &str) -> bool {
        self.has_ask(ask_id)
    }

    fn disarm_cond(&self, cond: &str) -> Option<bool> {
        if self.ctx.unsupplied.is_empty() {
            return None;
        }
        let ast = formula::parse_expr(cond).ok()?;
        let mut saw_pass = false;
        let mut saw_block = false;
        for var in formula::free_vars(&ast) {
            if !self.ctx.unsupplied.contains(&var) {
                continue;
            }
            if let Some(rspec) = self.strategy.rooms.get(&var) {
                match rspec.in_test.as_deref() {
                    Some("block") => saw_block = true,
                    Some("pass") => saw_pass = true,
                    _ => {}
                }
            }
        }
        if saw_block {
            Some(false)
        } else if saw_pass {
            Some(true)
        } else {
            None
        }
    }

    pub fn take(&mut self, event: Event) {
        self.inbox.push_back(event);
    }

    pub fn next(&mut self) -> Answer {
        if self.gathering.is_some() {
            return Answer::Idle(Idle {});
        }
        let Some(event) = self.inbox.pop_front() else {
            return Answer::Idle(Idle {});
        };
        let (event_id, fresh_rooms) = self.apply_event(event);
        let planner = GatherPlanner::new();
        self.run_cycle(event_id, fresh_rooms, planner)
    }

    pub fn answer(&mut self, answers: Answers) -> Answer {
        let Some(mut g) = self.gathering.take() else {
            return Answer::Idle(Idle {});
        };
        g.planner.record_answers(&answers.plan);
        g.planner.next_wave();
        self.run_cycle(g.event_id, g.fresh_rooms, g.planner)
    }

    fn apply_event(&mut self, event: Event) -> (String, BTreeSet<String>) {
        let mut fresh_rooms = BTreeSet::new();
        let id = match event {
            Event::Data(d) => {
                if let Some(t) = d.time {
                    if t > self.now {
                        self.now = t;
                    }
                }
                if let Some(body) = d.body {
                    let as_of = d.time.unwrap_or(self.now);
                    if let Some(k) = d.key {
                        // A keyed event lands only under keys this version aliases to the event's room, so a key
                        // reused on another source in another version never mixes into this version. The body is
                        // truncated to this version's declared window for the key (per-version `last`).
                        // The event's source handle must also match this version's key: `v1.prices` from `main`
                        // and `v2.prices` from `hedge` publish the same room, so room+key alone can't separate them.
                        if alias_covers(&self.room_aliases, &d.room, &k) {
                            if let Some(spec) = self.strategy.rooms.get(&k) {
                                if d.from.as_deref().is_none_or(|f| f == spec.from) {
                                    let mut body = body;
                                    body.truncate(spec.last as usize);
                                    self.rooms.insert(k.clone(), RoomData { body, as_of });
                                    fresh_rooms.insert(k);
                                }
                            }
                        }
                    } else if let Some(keys) = self.room_aliases.get(&d.room) {
                        for k in keys {
                            let mut body = body.clone();
                            if let Some(spec) = self.strategy.rooms.get(k) {
                                body.truncate(spec.last as usize);
                            }
                            self.rooms.insert(k.clone(), RoomData { body, as_of });
                            fresh_rooms.insert(k.clone());
                        }
                    } else {
                        self.rooms.insert(d.room.clone(), RoomData { body, as_of });
                        fresh_rooms.insert(d.room);
                    }
                }
                d.id
            }
            Event::Clock(c) => {
                if c.time > self.now {
                    self.now = c.time;
                }
                c.id
            }
            Event::Deployment(d) => {
                self.deployment = d.state;
                d.id
            }
            Event::ScoutState(s) => {
                self.scout_down = s.scout_down;
                s.id
            }
            Event::OrderUpdate(u) => {
                if let Some(t) = u.time {
                    if t > self.now {
                        self.now = t;
                    }
                }
                if let Some(m) = self.missions.get_mut(&u.mission) {
                    if let Some(var) = m.live_handles.get(&u.handle).cloned() {
                        merge_order_handle(m.bindings.get_mut(&var), &u.order);
                    }
                }
                u.id
            }
            Event::Connection(c) => {
                if let Some(t) = c.time {
                    if t > self.now {
                        self.now = t;
                    }
                }
                if c.connection == "mission" {
                    let mid = c
                        .body
                        .as_ref()
                        .and_then(|b| b.get("mission").or_else(|| b.get("mission_id")))
                        .and_then(Value::as_i64)
                        .unwrap_or(1);
                    let closed = c
                        .body
                        .as_ref()
                        .and_then(|b| b.get("closed"))
                        .and_then(Value::as_bool)
                        .unwrap_or(false);
                    if closed {
                        self.missions.remove(&mid);
                    } else {
                        self.missions.entry(mid).or_insert_with(|| MissionState::new(mid));
                    }
                } else {
                    // Reply to a pending call ask, or live order handle update.
                    let ask_id = c
                        .body
                        .as_ref()
                        .and_then(|b| b.get("ask").and_then(Value::as_str))
                        .or_else(|| c.error.as_ref().and_then(|e| e.ask.as_deref()))
                        .map(String::from);
                    if let Some(aid) = ask_id {
                        let reply = if let Some(err) = c.error {
                            Err(EventError {
                                kind: err.kind,
                                message: err.message,
                            })
                        } else {
                            let val = c
                                .body
                                .as_ref()
                                .and_then(|b| b.get("value").or_else(|| b.get("output")).cloned())
                                .or(c.body.clone())
                                .unwrap_or(Value::Null);
                            Ok(val)
                        };
                        for m in self.missions.values_mut() {
                            if m.pending_calls.contains_key(&aid) {
                                m.delivered_replies.insert(aid.clone(), reply.clone());
                            }
                        }
                    } else if let Some(body) = &c.body {
                        if let Some(handle) = body.get("handle").and_then(Value::as_str) {
                            for m in self.missions.values_mut() {
                                if let Some(var) = m.live_handles.get(handle).cloned() {
                                    merge_order_handle(m.bindings.get_mut(&var), body);
                                }
                            }
                        }
                    }
                }
                c.id
            }
            Event::VenueGone(g) => g.id,
        };
        (id, fresh_rooms)
    }

    fn run_cycle(&mut self, event_id: String, fresh_rooms: BTreeSet<String>, mut planner: GatherPlanner) -> Answer {
        // Phase 1: Dry-run active missions against immutable snapshot to collect pure calls.
        let mut dry_missions = self.missions.clone();
        let mut dry_outbox = vec![];
        let mut dry_trace = Trace {
            event: event_id.clone(),
            ..Default::default()
        };
        let mut needs_gather = false;
        for m in dry_missions.values_mut() {
            if m.aborted {
                continue;
            }
            let pending = self.step_mission(m, &fresh_rooms, &mut planner, &mut dry_outbox, &mut dry_trace, true);
            if pending {
                needs_gather = true;
            }
        }

        if needs_gather && !planner.plan.is_empty() && planner.wave < MAX_PURE_WAVES {
            let plan = planner.plan.clone();
            self.gathering = Some(Gathering {
                event_id: event_id.clone(),
                fresh_rooms,
                planner,
            });
            return Answer::Gather(Gather {
                event: event_id,
                plan,
                calls: vec![],
                version: None,
            });
        }

        // Phase 2: Synchronous step, commit, and outbox emission.
        let mut outbox = vec![];
        let mut trace = Trace {
            event: event_id,
            ..Default::default()
        };
        let mut missions = std::mem::take(&mut self.missions);
        for m in missions.values_mut() {
            if m.aborted {
                continue;
            }
            self.step_mission(m, &fresh_rooms, &mut planner, &mut outbox, &mut trace, false);
        }
        self.missions = missions;

        let save = serde_json::to_value(SavedState {
            now: self.now,
            deployment: self.deployment,
            scout_down: self.scout_down,
            rooms: self.rooms.clone(),
            missions: self.missions.clone(),
        })
        .unwrap_or(Value::Null);
        let bytes = serde_json::to_string(&save).map(|s| s.len() as u64).unwrap_or(0);
        if bytes > WRITE_LIMIT {
            return Answer::Refused(Refused {
                error: RefusedError::CommitTooLarge,
                reason: format!("commit size {bytes} exceeds limit {WRITE_LIMIT}"),
                bytes,
                limit: WRITE_LIMIT,
            });
        }

        Answer::Commit(Commit {
            save,
            outbox,
            trace,
            version: None,
            close_failed: vec![],
        })
    }

    fn base_bindings(&self, m: &MissionState, active_state: &BTreeMap<String, Value>) -> BTreeMap<String, Value> {
        let mut map = BTreeMap::new();
        let mut sys: serde_json::Map<String, Value> = self.ctx.sys.clone().into_iter().collect();
        sys.insert("now".into(), json!(self.now));
        sys.insert("test".into(), json!(self.ctx.in_test));
        sys.insert("mission".into(), json!({ "id": m.id }));
        map.insert(crate::check::SYS.into(), Value::Object(sys));
        for (iname, ispec) in &self.strategy.inputs {
            if let Some(v) = self.ctx.inputs.get(iname).or(ispec.default.as_ref()) {
                map.insert(iname.clone(), v.clone());
            }
        }
        for (rkey, rdata) in &self.rooms {
            let age = (self.now - rdata.as_of).max(0);
            map.insert(
                rkey.clone(),
                json!({
                    "body": rdata.body,
                    "as_of": rdata.as_of,
                    "age": age,
                }),
            );
        }
        for (k, v) in &m.bindings {
            map.insert(k.clone(), v.clone());
        }
        if !active_state.is_empty() {
            let obj: serde_json::Map<String, Value> = active_state
                .iter()
                .map(|(k, v)| (k.clone(), v.clone()))
                .collect();
            map.insert("state".into(), Value::Object(obj));
        }
        map
    }

    fn step_mission(
        &self,
        m: &mut MissionState,
        fresh_rooms: &BTreeSet<String>,
        planner: &mut GatherPlanner,
        outbox: &mut Vec<Ask>,
        trace: &mut Trace,
        dry_run: bool,
    ) -> bool {
        let mut active_state = BTreeMap::new();
        let mut state_owners = BTreeMap::new();
        let root = self.strategy.tree.clone();
        self.step_node(
            &root,
            m,
            fresh_rooms,
            &mut active_state,
            &mut state_owners,
            planner,
            outbox,
            trace,
            dry_run,
        )
    }

    #[allow(clippy::too_many_arguments)]
    fn step_node(
        &self,
        node: &Node,
        m: &mut MissionState,
        fresh_rooms: &BTreeSet<String>,
        active_state: &mut BTreeMap<String, Value>,
        state_owners: &mut BTreeMap<String, String>,
        planner: &mut GatherPlanner,
        outbox: &mut Vec<Ask>,
        trace: &mut Trace,
        dry_run: bool,
    ) -> bool {
        if m.aborted {
            return false;
        }
        let cur = m.state_of(&node.id);
        if matches!(cur, NodeState::Passed | NodeState::Spent | NodeState::Failed) {
            return false;
        }

        // Helper to initialize combinator `state` once on entry.
        let init_state = |comb_id: &str,
                          state_spec: &BTreeMap<String, String>,
                          m: &mut MissionState,
                          active_state: &mut BTreeMap<String, Value>,
                          state_owners: &mut BTreeMap<String, String>,
                          planner: &mut GatherPlanner|
         -> Result<bool, String> {
            if state_spec.is_empty() {
                return Ok(false);
            }
            if !m.comb_state.contains_key(comb_id) {
                let mut init_map = BTreeMap::new();
                for (k, expr) in state_spec {
                    let env = self.base_bindings(m, active_state);
                    match formula::eval_cel(expr, &env, &self.uses_scopes, planner, Wants::Any) {
                        EvalOutcome::Ready(v) => {
                            init_map.insert(k.clone(), v.clone());
                            active_state.insert(k.clone(), v);
                            state_owners.insert(k.clone(), comb_id.to_string());
                        }
                        EvalOutcome::Pending => return Ok(true),
                        EvalOutcome::CantSay(e) => return Err(e),
                    }
                }
                m.comb_state.insert(comb_id.to_string(), init_map);
            } else if let Some(existing) = m.comb_state.get(comb_id) {
                for (k, v) in existing {
                    active_state.insert(k.clone(), v.clone());
                    state_owners.insert(k.clone(), comb_id.to_string());
                }
            }
            Ok(false)
        };

        match &node.kind {
            NodeKind::Line { state, children, .. } => {
                m.set_state(&node.id, NodeState::Listening, &mut trace.lines);
                match init_state(&node.id, state, m, active_state, state_owners, planner) {
                    Ok(true) => return true,
                    Err(e) => {
                        trace.notes.push(format!("{}: state init can't say: {e}", node.id));
                        return false;
                    }
                    Ok(false) => {}
                }
                for child in children {
                    let st = m.state_of(&child.id);
                    if st == NodeState::Passed {
                        continue;
                    }
                    let pending = self.step_node(child, m, fresh_rooms, active_state, state_owners, planner, outbox, trace, dry_run);
                    if pending {
                        return true;
                    }
                    if m.aborted || m.state_of(&child.id) != NodeState::Passed {
                        return false;
                    }
                }
                m.set_state(&node.id, NodeState::Passed, &mut trace.lines);
                false
            }
            NodeKind::If { state, cond, then, else_branch, .. } => {
                m.set_state(&node.id, NodeState::Listening, &mut trace.lines);
                match init_state(&node.id, state, m, active_state, state_owners, planner) {
                    Ok(true) => return true,
                    Err(e) => {
                        trace.notes.push(format!("{}: state init can't say: {e}", node.id));
                        return false;
                    }
                    Ok(false) => {}
                }
                let branch = if let Some(b) = m.if_branch.get(&node.id).copied() {
                    b
                } else if let Some(disarmed) = self.disarm_cond(cond) {
                    m.if_branch.insert(node.id.clone(), disarmed);
                    disarmed
                } else {
                    let env = self.base_bindings(m, active_state);
                    match formula::eval_cel(cond, &env, &self.uses_scopes, planner, Wants::Bool) {
                        EvalOutcome::Ready(Value::Bool(b)) => {
                            m.if_branch.insert(node.id.clone(), b);
                            b
                        }
                        EvalOutcome::Pending => return true,
                        EvalOutcome::CantSay(e) => {
                            trace.notes.push(format!("{}: if can't say: {e}", node.id));
                            return false;
                        }
                        EvalOutcome::Ready(_) => return false,
                    }
                };
                let kids = if branch {
                    then.as_slice()
                } else if let Some(els) = else_branch {
                    els.as_slice()
                } else {
                    m.set_state(&node.id, NodeState::Passed, &mut trace.lines);
                    return false;
                };
                for child in kids {
                    if m.state_of(&child.id) == NodeState::Passed {
                        continue;
                    }
                    let pending = self.step_node(child, m, fresh_rooms, active_state, state_owners, planner, outbox, trace, dry_run);
                    if pending {
                        return true;
                    }
                    if m.aborted || m.state_of(&child.id) != NodeState::Passed {
                        return false;
                    }
                }
                m.set_state(&node.id, NodeState::Passed, &mut trace.lines);
                false
            }
            NodeKind::All { state, children, .. } => {
                m.set_state(&node.id, NodeState::Listening, &mut trace.lines);
                match init_state(&node.id, state, m, active_state, state_owners, planner) {
                    Ok(true) => return true,
                    Err(e) => {
                        trace.notes.push(format!("{}: state init can't say: {e}", node.id));
                        return false;
                    }
                    Ok(false) => {}
                }
                let mut any_pending = false;
                for child in children {
                    if m.state_of(&child.id) == NodeState::Passed {
                        continue;
                    }
                    if self.step_node(child, m, fresh_rooms, active_state, state_owners, planner, outbox, trace, dry_run) {
                        any_pending = true;
                    }
                }
                if any_pending {
                    return true;
                }
                if children.iter().all(|c| m.state_of(&c.id) == NodeState::Passed) {
                    m.set_state(&node.id, NodeState::Passed, &mut trace.lines);
                }
                false
            }
            NodeKind::Race { state, children, .. } => {
                m.set_state(&node.id, NodeState::Listening, &mut trace.lines);
                match init_state(&node.id, state, m, active_state, state_owners, planner) {
                    Ok(true) => return true,
                    Err(e) => {
                        trace.notes.push(format!("{}: state init can't say: {e}", node.id));
                        return false;
                    }
                    Ok(false) => {}
                }
                let mut any_pending = false;
                let mut winner: Option<usize> = None;
                for (idx, child) in children.iter().enumerate() {
                    if self.step_node(child, m, fresh_rooms, active_state, state_owners, planner, outbox, trace, dry_run) {
                        any_pending = true;
                        continue;
                    }
                    if m.state_of(&child.id) == NodeState::Passed {
                        winner = Some(idx);
                        break;
                    }
                }
                if let Some(w) = winner {
                    for (idx, child) in children.iter().enumerate() {
                        if idx != w {
                            cancel_subtree(child, m, &mut trace.lines);
                        }
                    }
                    m.set_state(&node.id, NodeState::Passed, &mut trace.lines);
                    return false;
                }
                any_pending
            }
            NodeKind::Watch { state, on, cond, children, .. } => {
                m.set_state(&node.id, NodeState::Listening, &mut trace.lines);
                match init_state(&node.id, state, m, active_state, state_owners, planner) {
                    Ok(true) => return true,
                    Err(e) => {
                        trace.notes.push(format!("{}: state init can't say: {e}", node.id));
                        return false;
                    }
                    Ok(false) => {}
                }
                let active = m.watch_active.contains(&node.id);
                if !active {
                    if !fresh_rooms.contains(on) {
                        return false;
                    }
                    if let Some(c) = cond {
                        let env = self.base_bindings(m, active_state);
                        match formula::eval_cel(c, &env, &self.uses_scopes, planner, Wants::Bool) {
                            EvalOutcome::Ready(Value::Bool(true)) => {}
                            EvalOutcome::Ready(Value::Bool(false)) => return false,
                            EvalOutcome::Pending => return true,
                            EvalOutcome::CantSay(e) => {
                                trace.notes.push(format!("{}: watch.if can't say: {e}", node.id));
                                return false;
                            }
                            EvalOutcome::Ready(_) => return false,
                        }
                    }
                    m.watch_active.insert(node.id.clone());
                }
                // Step watch children sequentially.
                for child in children {
                    if m.state_of(&child.id) == NodeState::Passed {
                        continue;
                    }
                    let pending = self.step_node(child, m, fresh_rooms, active_state, state_owners, planner, outbox, trace, dry_run);
                    if pending {
                        return true;
                    }
                    if m.aborted || m.state_of(&child.id) != NodeState::Passed {
                        return false;
                    }
                }
                // Watch body finished: reset children so it reacts on the next fresh message on `on`.
                for child in children {
                    reset_subtree(child, m);
                }
                m.watch_active.remove(&node.id);
                false
            }
            NodeKind::Wait { cond, commit } => {
                m.set_state(&node.id, NodeState::Listening, &mut trace.lines);
                if let Some(disarmed) = self.disarm_cond(cond) {
                    if disarmed {
                        if *commit == Some(true) {
                            m.committed = true;
                        }
                        m.set_state(&node.id, NodeState::Passed, &mut trace.lines);
                    }
                    return false;
                }
                let env = self.base_bindings(m, active_state);
                match formula::eval_cel(cond, &env, &self.uses_scopes, planner, Wants::Bool) {
                    EvalOutcome::Ready(Value::Bool(true)) => {
                        if *commit == Some(true) {
                            m.committed = true;
                        }
                        m.set_state(&node.id, NodeState::Passed, &mut trace.lines);
                        false
                    }
                    EvalOutcome::Ready(Value::Bool(false)) => false,
                    EvalOutcome::Pending => true,
                    EvalOutcome::CantSay(e) => {
                        trace.notes.push(format!("{}: wait can't say: {e}", node.id));
                        false
                    }
                    EvalOutcome::Ready(_) => false,
                }
            }
            NodeKind::Let { values } => {
                m.set_state(&node.id, NodeState::Listening, &mut trace.lines);
                for (k, expr) in values {
                    let env = self.base_bindings(m, active_state);
                    match formula::eval_cel(expr, &env, &self.uses_scopes, planner, Wants::Any) {
                        EvalOutcome::Ready(v) => {
                            m.bindings.insert(k.clone(), v);
                        }
                        EvalOutcome::Pending => return true,
                        EvalOutcome::CantSay(e) => {
                            trace.notes.push(format!("{}: let.{k} can't say: {e}", node.id));
                            return false;
                        }
                    }
                }
                m.set_state(&node.id, NodeState::Passed, &mut trace.lines);
                false
            }
            NodeKind::Set { values } => {
                m.set_state(&node.id, NodeState::Listening, &mut trace.lines);
                let mut updates = vec![];
                for (k, expr) in values {
                    let env = self.base_bindings(m, active_state);
                    match formula::eval_cel(expr, &env, &self.uses_scopes, planner, Wants::Any) {
                        EvalOutcome::Ready(v) => updates.push((k.clone(), v)),
                        EvalOutcome::Pending => return true,
                        EvalOutcome::CantSay(e) => {
                            trace.notes.push(format!("{}: set.{k} can't say: {e}", node.id));
                            return false;
                        }
                    }
                }
                for (k, v) in updates {
                    active_state.insert(k.clone(), v.clone());
                    if let Some(owner) = state_owners.get(&k) {
                        if let Some(map) = m.comb_state.get_mut(owner) {
                            map.insert(k, v);
                        }
                    }
                }
                m.set_state(&node.id, NodeState::Passed, &mut trace.lines);
                false
            }
            NodeKind::Call { tool, input, try_call, deadline, retries, bind_as, commit } => {
                let mut parts = tool.splitn(2, '.');
                let mut scope = parts.next().unwrap_or("").to_string();
                let mut tool_name = parts.next().unwrap_or("").to_string();
                // A system call goes to its role (`sys.scout.ask` → the scout's `ask`), the way the host routes it.
                if scope == crate::check::SYS {
                    let mut rp = tool_name.splitn(2, '.');
                    let role = rp.next().unwrap_or("").to_string();
                    let rest = rp.next().unwrap_or("").to_string();
                    scope = role;
                    tool_name = rest;
                }
                let money = is_money_tool(&tool_name);

                // If currently waiting on a pending call, check if its reply arrived.
                if cur == NodeState::Waiting {
                    let pending_id = m
                        .pending_calls
                        .values()
                        .find(|p| p.node_id == node.id)
                        .map(|p| p.ask_id.clone());
                    if let Some(aid) = pending_id {
                        if let Some(reply) = m.delivered_replies.remove(&aid) {
                            let pc = m.pending_calls.remove(&aid).unwrap();
                            match reply {
                                Ok(val) => {
                                    if matches!(pc.tool_name.as_str(), "trade" | "transfer") || pc.commit {
                                        m.committed = true;
                                    }
                                    if pc.tool_name == "amend" {
                                        if let Some(handle) = val.get("handle").and_then(Value::as_str) {
                                            if let Some(var) = m.live_handles.get(handle).cloned() {
                                                merge_order_handle(m.bindings.get_mut(&var), &val);
                                            }
                                        }
                                    }
                                    if let Some(as_name) = pc.bind_as {
                                        if pc.try_call {
                                            // Under `try` an order is still a live handle: its updates land in `value`.
                                            if pc.tool_name == "trade" {
                                                if let Some(handle) = val.get("handle").and_then(Value::as_str) {
                                                    m.live_handles.insert(handle.to_string(), as_name.clone());
                                                }
                                            }
                                            m.bindings.insert(
                                                as_name,
                                                json!({ "ok": true, "value": val, "error": null }),
                                            );
                                        } else {
                                            if pc.tool_name == "trade" {
                                                if let Some(handle) = val.get("handle").and_then(Value::as_str) {
                                                    m.live_handles.insert(handle.to_string(), as_name.clone());
                                                }
                                            }
                                            m.bindings.insert(as_name, val);
                                        }
                                    }
                                    m.set_state(&node.id, NodeState::Passed, &mut trace.lines);
                                }
                                Err(err) => {
                                    if pc.try_call {
                                        if let Some(as_name) = pc.bind_as {
                                            m.bindings.insert(
                                                as_name,
                                                json!({
                                                    "ok": false,
                                                    "value": null,
                                                    "error": { "kind": err.kind, "message": err.message }
                                                }),
                                            );
                                        }
                                        m.set_state(&node.id, NodeState::Passed, &mut trace.lines);
                                    } else {
                                        m.set_state(&node.id, NodeState::Failed, &mut trace.lines);
                                        m.aborted = true;
                                    }
                                }
                            }
                        }
                    }
                    return false;
                }

                // Handle `in_test: "skip"` for non-money capabilities in backtests.
                let cap_in_test = self.strategy.uses.get(&scope).map(|c| c.in_test()).unwrap_or("pass");
                if !money && (self.ctx.in_test || self.ctx.unsupplied.contains(&scope)) && cap_in_test == "skip" {
                    if *try_call {
                        if let Some(as_name) = bind_as {
                            m.bindings.insert(
                                as_name.clone(),
                                json!({
                                    "ok": false,
                                    "value": null,
                                    "error": { "kind": "skipped_in_test", "message": "skipped in test" }
                                }),
                            );
                        }
                        m.set_state(&node.id, NodeState::Passed, &mut trace.lines);
                    } else {
                        m.set_state(&node.id, NodeState::Failed, &mut trace.lines);
                        m.aborted = true;
                    }
                    return false;
                }

                // While paused/winding_down, hold new opening entry trades; exits still run.
                if self.deployment != DeploymentState::Deployed && is_opening_call(&tool_name, input) {
                    m.set_state(&node.id, NodeState::Listening, &mut trace.lines);
                    trace.notes.push(format!("{}: held because deployment is {:?}", node.id, self.deployment));
                    return false;
                }

                // Evaluate `{ "cel": "..." }` leaves inside `call.input`.
                let env = self.base_bindings(m, active_state);
                let resolved_input = match eval_call_input(input, &env, &self.uses_scopes, planner) {
                    Ok(Some(v)) => v,
                    Ok(None) => return true, // needs Phase 1 gather
                    Err(e) => {
                        trace.notes.push(format!("{}: call.input can't say: {e}", node.id));
                        return false;
                    }
                };

                // `sys.journal.note` writes and goes on: the journal doesn't answer, so nothing waits.
                if scope == "journal" && tool_name == "note" {
                    m.ask_seq += 1;
                    let ask_id = format!("ask:{}:{}:{}", m.id, node.id, m.ask_seq);
                    if !dry_run {
                        let mut content = json!({ "block": node.id, "id": node.id, "text": resolved_input.get("text").cloned().unwrap_or(json!("")) });
                        if let Some(f) = resolved_input.get("fields").filter(|f| f.is_object()) {
                            content["fields"] = f.clone();
                        }
                        outbox.push(Ask {
                            id: ask_id,
                            mission: m.id,
                            block: node.id.clone(),
                            block_id: Some(node.id.clone()),
                            to: scope.clone(),
                            body: json!({ "type": "note", "content": content }),
                        });
                    }
                    if let Some(as_name) = bind_as {
                        let at = json!({ "at": self.now });
                        m.bindings.insert(as_name.clone(), if *try_call { json!({ "ok": true, "value": at, "error": null }) } else { at });
                    }
                    m.set_state(&node.id, NodeState::Passed, &mut trace.lines);
                    return false;
                }

                m.ask_seq += 1;
                let ask_id = format!("ask:{}:{}:{}", m.id, node.id, m.ask_seq);
                let deadline_ms = deadline.as_deref().and_then(tree::parse_duration_ms);
                if !dry_run {
                    outbox.push(Ask {
                        id: ask_id.clone(),
                        mission: m.id,
                        block: node.id.clone(),
                        block_id: Some(node.id.clone()),
                        to: scope.clone(),
                        body: json!({
                            "tool": tool,
                            "scope": scope,
                            "input": resolved_input,
                            "deadline_ms": deadline_ms,
                            "retries": retries.unwrap_or(0),
                            "try": try_call,
                            "as": bind_as,
                            "node_id": node.id,
                            "money": money,
                            "commit": *commit == Some(true) || matches!(tool_name.as_str(), "trade" | "transfer"),
                        }),
                    });
                }
                m.pending_calls.insert(
                    ask_id.clone(),
                    PendingCall {
                        ask_id,
                        node_id: node.id.clone(),
                        scope,
                        tool_name,
                        try_call: *try_call,
                        bind_as: bind_as.clone(),
                        commit: *commit == Some(true),
                    },
                );
                m.set_state(&node.id, NodeState::Waiting, &mut trace.lines);
                false
            }
        }
    }
}

fn is_opening_call(tool_name: &str, input: &Value) -> bool {
    if tool_name != "trade" {
        return false;
    }
    let Some(obj) = input.as_object() else { return false };
    obj.iter().any(|(key, fields)| crate::modes::get(key).is_some_and(|spec| spec.is_entry(fields)))
}

fn eval_call_input(
    val: &Value,
    bindings: &BTreeMap<String, Value>,
    uses_scopes: &BTreeSet<String>,
    planner: &mut GatherPlanner,
) -> Result<Option<Value>, String> {
    match val {
        Value::Object(map) => {
            if map.len() == 1 {
                if let Some(Value::String(expr)) = map.get("cel") {
                    return match formula::eval_cel(expr, bindings, uses_scopes, planner, Wants::Any) {
                        EvalOutcome::Ready(v) => Ok(Some(v)),
                        EvalOutcome::Pending => Ok(None),
                        EvalOutcome::CantSay(e) => Err(e),
                    };
                }
            }
            let mut out = serde_json::Map::new();
            for (k, v) in map {
                let Some(rv) = eval_call_input(v, bindings, uses_scopes, planner)? else {
                    return Ok(None);
                };
                out.insert(k.clone(), rv);
            }
            Ok(Some(Value::Object(out)))
        }
        Value::Array(arr) => {
            let mut out = Vec::with_capacity(arr.len());
            for item in arr {
                let Some(rv) = eval_call_input(item, bindings, uses_scopes, planner)? else {
                    return Ok(None);
                };
                out.push(rv);
            }
            Ok(Some(Value::Array(out)))
        }
        other => Ok(Some(other.clone())),
    }
}

fn merge_order_handle(existing: Option<&mut Value>, update: &Value) {
    let Some(Value::Object(outer)) = existing else { return };
    // A `try` order is `{ ok, value, error }`: its handle's fields live in `value`.
    let dst = if outer.contains_key("ok") && matches!(outer.get("value"), Some(Value::Object(_))) {
        match outer.get_mut("value") {
            Some(Value::Object(inner)) => inner,
            _ => return,
        }
    } else {
        outer
    };
    let Some(Value::Object(src)) = Some(update) else { return };
    for (k, v) in src {
        if matches!(k.as_str(), "state" | "price" | "qty" | "trigger_price" | "slippage" | "fee_usd" | "at" | "handle") {
            dst.insert(k.clone(), v.clone());
        }
    }
}

fn cancel_subtree(node: &Node, m: &mut MissionState, trace: &mut Vec<Line>) {
    m.watch_active.remove(&node.id);
    m.pending_calls.retain(|_, p| p.node_id != node.id);
    if !matches!(m.state_of(&node.id), NodeState::Idle | NodeState::Passed | NodeState::Spent) {
        m.set_state(&node.id, NodeState::Idle, trace);
    }
    match &node.kind {
        NodeKind::Line { children, .. }
        | NodeKind::All { children, .. }
        | NodeKind::Race { children, .. }
        | NodeKind::Watch { children, .. } => {
            for c in children {
                cancel_subtree(c, m, trace);
            }
        }
        NodeKind::If { then, else_branch, .. } => {
            for c in then {
                cancel_subtree(c, m, trace);
            }
            if let Some(els) = else_branch {
                for c in els {
                    cancel_subtree(c, m, trace);
                }
            }
        }
        _ => {}
    }
}

fn reset_subtree(node: &Node, m: &mut MissionState) {
    m.node_states.insert(node.id.clone(), NodeState::Idle);
    m.if_branch.remove(&node.id);
    m.watch_active.remove(&node.id);
    match &node.kind {
        NodeKind::Line { children, .. }
        | NodeKind::All { children, .. }
        | NodeKind::Race { children, .. }
        | NodeKind::Watch { children, .. } => {
            for c in children {
                reset_subtree(c, m);
            }
        }
        NodeKind::If { then, else_branch, .. } => {
            for c in then {
                reset_subtree(c, m);
            }
            if let Some(els) = else_branch {
                for c in els {
                    reset_subtree(c, m);
                }
            }
        }
        _ => {}
    }
}

fn validate_unsupplied(strategy: &Strategy, ctx: &LoadContext) -> Vec<Refusal> {
    if ctx.unsupplied.is_empty() {
        return vec![];
    }
    let unsup: BTreeSet<&str> = ctx.unsupplied.iter().map(String::as_str).collect();
    let mut refusals = vec![];

    fn check_expr_vars(expr: &str) -> Vec<String> {
        formula::parse_expr(expr)
            .map(|ast| formula::free_vars(&ast).into_iter().collect())
            .unwrap_or_default()
    }

    fn collect_input_vars(val: &Value, out: &mut Vec<String>) {
        match val {
            Value::Object(map) => {
                if map.len() == 1 {
                    if let Some(Value::String(expr)) = map.get("cel") {
                        out.extend(check_expr_vars(expr));
                        return;
                    }
                }
                for v in map.values() {
                    collect_input_vars(v, out);
                }
            }
            Value::Array(arr) => {
                for v in arr {
                    collect_input_vars(v, out);
                }
            }
            _ => {}
        }
    }

    fn walk(node: &Node, strategy: &Strategy, unsup: &BTreeSet<&str>, refusals: &mut Vec<Refusal>) {
        match &node.kind {
            NodeKind::Line { children, .. }
            | NodeKind::All { children, .. }
            | NodeKind::Race { children, .. } => {
                for c in children {
                    walk(c, strategy, unsup, refusals);
                }
            }
            NodeKind::If { cond, then, else_branch, .. } => {
                for var in check_expr_vars(cond) {
                    if unsup.contains(var.as_str()) {
                        if let Some(rspec) = strategy.rooms.get(&var) {
                            if rspec.in_test.is_none() {
                                refusals.push(Refusal {
                                    block: Some(node.id.clone()),
                                    pointer: String::new(),
                                    code: "in_test.missing".into(),
                                    reason: format!("unsupplied room `{var}` has no `in_test` policy"),
                                });
                            }
                        }
                    }
                }
                for c in then {
                    walk(c, strategy, unsup, refusals);
                }
                if let Some(els) = else_branch {
                    for c in els {
                        walk(c, strategy, unsup, refusals);
                    }
                }
            }
            NodeKind::Watch { on, cond, children, .. } => {
                if unsup.contains(on.as_str()) {
                    if let Some(rspec) = strategy.rooms.get(on) {
                        if rspec.in_test.is_none() {
                            refusals.push(Refusal {
                                block: Some(node.id.clone()),
                                pointer: String::new(),
                                code: "in_test.missing".into(),
                                reason: format!("unsupplied room `{on}` has no `in_test` policy"),
                            });
                        }
                    }
                }
                if let Some(c) = cond {
                    for var in check_expr_vars(c) {
                        if unsup.contains(var.as_str()) {
                            if let Some(rspec) = strategy.rooms.get(&var) {
                                if rspec.in_test.is_none() {
                                    refusals.push(Refusal {
                                        block: Some(node.id.clone()),
                                        pointer: String::new(),
                                        code: "in_test.missing".into(),
                                        reason: format!("unsupplied room `{var}` has no `in_test` policy"),
                                    });
                                }
                            }
                        }
                    }
                }
                for c in children {
                    walk(c, strategy, unsup, refusals);
                }
            }
            NodeKind::Wait { cond, .. } => {
                for var in check_expr_vars(cond) {
                    if unsup.contains(var.as_str()) {
                        if let Some(rspec) = strategy.rooms.get(&var) {
                            if rspec.in_test.is_none() {
                                refusals.push(Refusal {
                                    block: Some(node.id.clone()),
                                    pointer: String::new(),
                                    code: "in_test.missing".into(),
                                    reason: format!("unsupplied room `{var}` has no `in_test` policy"),
                                });
                            }
                        }
                    }
                }
            }
            NodeKind::Call { input, .. } => {
                let mut vars = vec![];
                collect_input_vars(input, &mut vars);
                for var in vars {
                    if unsup.contains(var.as_str()) && strategy.rooms.contains_key(&var) {
                        refusals.push(Refusal {
                            block: Some(node.id.clone()),
                            pointer: String::new(),
                            code: "in_test.unsupplied_call_read".into(),
                            reason: format!("call `{}` reads unsupplied room `{var}` and cannot be disarmed", node.id),
                        });
                    }
                }
            }
            NodeKind::Let { values } | NodeKind::Set { values } => {
                for expr in values.values() {
                    for var in check_expr_vars(expr) {
                        if unsup.contains(var.as_str()) && strategy.rooms.contains_key(&var) {
                            refusals.push(Refusal {
                                block: Some(node.id.clone()),
                                pointer: String::new(),
                                code: "in_test.unsupplied_value_read".into(),
                                reason: format!("node `{}` reads unsupplied room `{var}` and cannot be disarmed", node.id),
                            });
                        }
                    }
                }
            }
        }
    }

    walk(&strategy.tree, strategy, &unsup, &mut refusals);
    refusals
}

/// One word in a room's name (docs/reference/threads/assets.mdx, "In a room's name"): parts joined by `-`, with a
/// `%`, `-`, `.` or `*` inside a part percent-encoded, as the host's `assetsSubject` and every thread write it.
fn assets_word(list: &[String]) -> String {
    list.iter()
        .map(|a| a.replace('%', "%25").replace('-', "%2D").replace('.', "%2E").replace('*', "%2A"))
        .collect::<Vec<_>>()
        .join("-")
}

/// Whether this version aliases `key` to `room`: exact, or under a `{hole}` pattern such as
/// `statement.{thread}` covering the host-resolved `statement.hsk-chain`.
fn alias_covers(aliases: &BTreeMap<String, Vec<String>>, room: &str, key: &str) -> bool {
    aliases.iter().any(|(alias, keys)| {
        if !keys.iter().any(|k| k == key) {
            return false;
        }
        if alias == room {
            return true;
        }
        let a: Vec<&str> = alias.split('.').collect();
        let r: Vec<&str> = room.split('.').collect();
        a.len() == r.len()
            && a.iter().zip(&r).all(|(p, w)| {
                (p.starts_with('{') && p.ends_with('}')) || p == w
            })
    })
}

fn resolve_room_pattern(
    target: &str,
    pattern: &str,
    assets: &Option<Vec<Value>>,
    strategy: &Strategy,
    ctx: &LoadContext,
) -> String {
    // Expand `market.{assets}.bar.5m` -> `market.<target>.<assets>.bar.5m`
    let mut full = if let Some(rest) = pattern.strip_prefix("market.") {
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
    };
    if full.contains("{assets}") {
        if let Some(first) = assets.as_ref().and_then(|a| a.first()) {
            let resolved = if let Some(input_name) = first.as_str() {
                ctx.inputs
                    .get(input_name)
                    .or_else(|| strategy.inputs.get(input_name).and_then(|i| i.default.as_ref()))
            } else {
                Some(first)
            };
            if let Some(Value::Array(arr)) = resolved {
                let joined: Vec<String> = arr
                    .iter()
                    .filter_map(|v| v.as_str().map(String::from))
                    .collect();
                if !joined.is_empty() {
                    full = full.replace("{assets}", &assets_word(&joined));
                }
            }
        }
    }
    full
}

/// Parse `answer(json)` input: accepts `{ "answers": { "p0": ... } }` or `{ "plan": { "p0": ... } }`
/// or `{ "answers": [{ "connection": "p0", "output": ... }] }`.
pub fn answers_of(raw: &str) -> Answers {
    let mut out = Answers::default();
    let Ok(v) = serde_json::from_str::<Value>(raw) else {
        return out;
    };
    let map_val = v.get("plan").or_else(|| v.get("answers"));
    match map_val {
        Some(Value::Object(obj)) => {
            for (k, val) in obj {
                if let Some(err_obj) = val.get("error").and_then(Value::as_object) {
                    let kind = err_obj.get("kind").and_then(Value::as_str).unwrap_or("failed").to_string();
                    let message = err_obj.get("message").and_then(Value::as_str).unwrap_or("error").to_string();
                    out.plan.insert(k.clone(), Err(EventError { kind, message }));
                } else {
                    out.plan.insert(k.clone(), Ok(val.clone()));
                }
            }
        }
        Some(Value::Array(arr)) => {
            for item in arr {
                let Some(key) = item.get("connection").or_else(|| item.get("id")).and_then(Value::as_str) else {
                    continue;
                };
                if let Some(err_obj) = item.get("error").and_then(Value::as_object) {
                    let kind = err_obj.get("kind").and_then(Value::as_str).unwrap_or("failed").to_string();
                    let message = err_obj.get("message").and_then(Value::as_str).unwrap_or("error").to_string();
                    out.plan.insert(key.to_string(), Err(EventError { kind, message }));
                } else if let Some(output) = item.get("output") {
                    out.plan.insert(key.to_string(), Ok(output.clone()));
                }
            }
        }
        _ => {}
    }
    out
}

pub fn to_text(answer: &Answer) -> String {
    serde_json::to_string(answer).unwrap_or_else(|_| r#"{"answer":"idle"}"#.into())
}
