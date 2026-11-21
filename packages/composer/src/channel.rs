//! The agent channel (build plan 6.7d): the composer's half of talking with the scout. Its messages are entries in the commit's
//! outbox (agent-channel "The three messages"), and its four block tools are events that wait their turn in the mailbox
//! (agent-channel rule 6). Every call is checked, and its answer lists each block it changed and each it refused, with the
//! reason (agent-channel rule 7).
//!
//! A tool's effect is made inside its mission's pass, before the blocks run, so a pick or a set is what the pass reads.
//!
//! Spec: docs/reference/composer/agent-channel.mdx; docs/reference/composer/scout-tools/select.mdx, read.mdx, fill.mdx, set.mdx.
use crate::block::{Found, Props, Reply, Run, State};
use crate::shapes::{Tool, ToolEvent};
use serde_json::{json, Value};
use std::rc::Rc;

/// What one tool call did in its mission. `body` is the answer, an entry sent to the scout (and journaled): `agent.read` for
/// `select` and `read`, which only read, and `scout.answered` for `fill` and `set`. `replies` answer the blocks that wait on an
/// ask. `picked` names the value connections the call picked, so the blocks that read them run again.
pub struct Outcome {
    pub body: Value,
    pub replies: Vec<Reply>,
    pub picked: Vec<String>,
}

/// The tool's name, as the journal and the scout's tools spell it.
pub fn name_of(tool: Tool) -> &'static str {
    match tool {
        Tool::Select => "select",
        Tool::Read => "read",
        Tool::Fill => "fill",
        Tool::Set => "set",
    }
}

/// One of the four tools, run in its mission. A call that can't be read at all is refused whole, with `-` for its block.
pub fn act(run: &mut Run, call: &ToolEvent) -> Outcome {
    match call.tool {
        Tool::Select => select(run, call),
        Tool::Read => read(run, call),
        Tool::Fill => fill(run, call),
        Tool::Set => set(run, call),
    }
}

/// An event for a mission that doesn't exist is answered rather than silently discarded.
pub fn missing_mission(call: &ToolEvent) -> Value {
    let reason = "the mission does not exist";
    match call.tool {
        Tool::Select | Tool::Read => read_answer(name_of(call.tool), &call.input, json!({ "error": reason })),
        Tool::Fill | Tool::Set => answered(name_of(call.tool), &call.input, vec![], vec![refusal("-", reason)]),
    }
}

/// The blocks a call's selector finds, in tree order, or why it can't find them.
fn found(run: &Run, input: &Value) -> Result<Vec<Found>, String> {
    let selector = input.get("selector").and_then(Value::as_str).ok_or_else(|| "the call names no selector".to_string())?;
    run.find(selector)
}

/// A block's place in the answer: its number, and its coin's word where it is a coin's copy.
fn label(run: &Run, f: &Found) -> String {
    run.label_of(f)
}

fn refusal(block: &str, reason: &str) -> Value {
    json!({ "block": block, "reason": reason })
}

fn answered(tool: &str, input: &Value, changed: Vec<String>, refused: Vec<Value>) -> Value {
    json!({ "type": "scout.answered", "content": { "tool": tool, "input": input, "changed": changed, "refused": refused } })
}

fn read_answer(tool: &str, input: &Value, answer: Value) -> Value {
    json!({ "type": "agent.read", "content": { "tool": tool, "input": input, "answer": answer } })
}

/// A call whose selector can't be read: refused, with nothing changed.
fn refused_call(tool: &str, input: &Value, why: &str) -> Outcome {
    Outcome { body: answered(tool, input, vec![], vec![refusal("-", why)]), replies: vec![], picked: vec![] }
}

/// `select(selector)`: the blocks it finds, with their number, title, type and state (select rule 1 and 2).
fn select(run: &Run, call: &ToolEvent) -> Outcome {
    let answer = match found(run, &call.input) {
        Ok(list) => Value::Array(
            list.iter()
                .map(|f| {
                    let v = run.value_for(f.id, f.coin.as_deref());
                    json!({ "number": label(run, f), "title": v.get("title").cloned().unwrap_or(Value::Null), "type": v["type"], "state": v["state"] })
                })
                .collect(),
        ),
        Err(why) => json!({ "error": why }),
    };
    Outcome { body: read_answer("select", &call.input, answer), replies: vec![], picked: vec![] }
}

/// `read(selector)`: each block's fields, properties and store (read rule 1 and 2).
fn read(run: &Run, call: &ToolEvent) -> Outcome {
    let answer = match found(run, &call.input) {
        Ok(list) => Value::Array(
            list.iter()
                .map(|f| {
                    let mut v = run.value_for(f.id, f.coin.as_deref());
                    v["number"] = json!(label(run, f));
                    v["fields"] = run.json(f.id).clone();
                    v["trace"] = json!(match &f.coin {
                        Some(word) => run.m.coins.get(word).and_then(|c| c.traces.get(&f.key)).cloned().unwrap_or_default(),
                        None => run.m.traces.get(&f.key).cloned().unwrap_or_default(),
                    });
                    v
                })
                .collect(),
        ),
        Err(why) => json!({ "error": why }),
    };
    Outcome { body: read_answer("read", &call.input, answer), replies: vec![], picked: vec![] }
}

/// The props a block has in its mission, its copy's when it is a coin's copy.
fn props_of(run: &Run, f: &Found) -> Option<Rc<Props>> {
    match &f.coin {
        Some(word) => run.m.coins.get(word).and_then(|c| c.blocks.get(&f.key)).cloned(),
        None => run.m.blocks.get(&f.key).cloned(),
    }
}

/// Whether a block waits on an ask of the scout or of you, and that ask's id.
fn waiting_ask(props: Option<&Rc<Props>>) -> Option<String> {
    let p = props?;
    if p.state != State::Waiting {
        return None;
    }
    p.out.as_ref().filter(|o| o.to == crate::shapes::TO_SCOUT || o.to == crate::shapes::TO_USER).map(|o| o.id.clone())
}

/// Whether a block's formulas read a name.
fn reads(run: &Run, block: &Value, name: &str) -> bool {
    crate::cycle::formulas(block).iter().any(|text| run.programs.get(text).is_ok_and(|f| f.reads.contains(name)))
}

/// How a value fits its connection's schema (connections "Who sets a value"): of the wrong shape, out of its bounds, or fine.
enum Fit {
    Ok,
    Shape,
    Bounds,
}

fn fits(run: &Run, name: &str, value: &Value) -> Fit {
    let schema = run.doc["connections"][name]["value"].clone();
    if !schema.is_object() {
        return Fit::Shape;
    }
    let shape_ok = match schema.get("type").and_then(Value::as_str) {
        Some("number") => value.is_number(),
        Some("integer") => value.is_i64() || value.is_u64(),
        Some("string") => value.is_string(),
        Some("boolean") => value.is_boolean(),
        _ => true,
    };
    if !shape_ok {
        return Fit::Shape;
    }
    let (mut schemas, mut compiler) = (boon::Schemas::new(), boon::Compiler::new());
    if compiler.add_resource("value.json", schema).is_err() {
        return Fit::Shape;
    }
    let Ok(index) = compiler.compile("value.json", &mut schemas) else {
        return Fit::Shape;
    };
    if schemas.validate(value, index).is_ok() {
        Fit::Ok
    } else {
        Fit::Bounds
    }
}

/// `fill(selector, name, value)` (fill rules 1 to 5). A `go` answers a block that asks for one; the value its `asks_scout`
/// names answers a block that asks for it; any other open or scout value a block reads is picked for the mission. A value
/// outside its bounds is refused and never moved to a bound. A late answer, one in the wrong shape, is a no where a block
/// waits on it (agent-channel rule 2).
fn fill(run: &mut Run, call: &ToolEvent) -> Outcome {
    let input = &call.input;
    let Some(name) = input.get("name").and_then(Value::as_str).map(str::to_string) else {
        return refused_call("fill", input, "the call names no field");
    };
    let Some(value) = input.get("value").cloned() else {
        return refused_call("fill", input, "the call gives no value");
    };
    let list = match found(run, input) {
        Ok(list) => list,
        Err(why) => return refused_call("fill", input, &why),
    };
    let (mut changed, mut refused, mut replies, mut picked) = (vec![], vec![], vec![], vec![]);
    for f in &list {
        let number = label(run, f);
        let block: &Value = run.json(f.id);
        let asks = block.get("asks_scout").and_then(Value::as_str);
        // A block asking you waits on a `go` the same way (agent-channel rule 10).
        let asks_go = asks == Some("go") || block.get("asks_user").and_then(Value::as_str) == Some("go");
        let props = props_of(run, f);
        let ask = waiting_ask(props.as_ref());
        if name == "go" && asks_go {
            match ask {
                None => refused.push(refusal(&number, "no ask waits for a go on this block: a late answer is a no")),
                Some(ask) => {
                    // A go that isn't true or false is a no (agent-channel rule 2).
                    replies.push(Reply::Scout { ask, yes: value.as_bool() == Some(true), value: None });
                    changed.push(number);
                }
            }
            continue;
        }
        if asks == Some(name.as_str()) {
            let Some(ask) = ask else {
                refused.push(refusal(&number, "no ask waits for it: a late answer is a no"));
                continue;
            };
            match fits(run, &name, &value) {
                Fit::Shape => {
                    replies.push(Reply::Scout { ask, yes: false, value: None });
                    changed.push(number);
                }
                Fit::Bounds => refused.push(refusal(&number, "outside the range the strategy gives: refused, and never moved to a bound")),
                Fit::Ok => {
                    run.m.picks.insert(name.clone(), value.clone());
                    picked.push(name.clone());
                    replies.push(Reply::Scout { ask, yes: true, value: Some(value.clone()) });
                    changed.push(number);
                }
            }
            continue;
        }
        // Any other value the block reads: only an open or scout value can be filled.
        let Some(conn) = run.doc["connections"].get(name.as_str()).filter(|c| c.get("value").is_some()) else {
            refused.push(refusal(&number, &format!("{name} isn't a value of the strategy: fill names an open or scout value, or go")));
            continue;
        };
        match conn.get("set_by").and_then(Value::as_str) {
            Some("open") | Some("scout") => {}
            Some("written") => {
                refused.push(refusal(&number, &format!("{name} is written in the file, and a written value can't be filled")));
                continue;
            }
            _ => {
                refused.push(refusal(&number, &format!("{name} can't be filled")));
                continue;
            }
        }
        if !reads(run, block, &name) {
            refused.push(refusal(&number, &format!("this block doesn't read {name}")));
            continue;
        }
        match fits(run, &name, &value) {
            Fit::Shape => refused.push(refusal(&number, &format!("{value} isn't a value {name} can take"))),
            Fit::Bounds => refused.push(refusal(&number, "outside the range the strategy gives: refused, and never moved to a bound")),
            Fit::Ok => {
                run.m.picks.insert(name.clone(), value.clone());
                picked.push(name.clone());
                changed.push(number);
            }
        }
    }
    Outcome { body: answered("fill", input, changed, refused), replies, picked }
}

/// `set(selector, property, value)` (set rules 1 and 3): only `active` may be set, on every block the selector finds. The
/// effect is the one a block's `on_pass` makes, so the pass reads it the same way (set rule 2).
fn set(run: &mut Run, call: &ToolEvent) -> Outcome {
    let input = &call.input;
    let list = match found(run, input) {
        Ok(list) => list,
        Err(why) => return refused_call("set", input, &why),
    };
    let property = input.get("property").and_then(Value::as_str).unwrap_or_default();
    let value = input.get("value").cloned().unwrap_or(Value::Null);
    if property != "active" || !value.is_boolean() {
        let why = if property != "active" {
            "only active may be set: the tree, the strategy and the runtime own every other property"
        } else {
            "active takes true or false"
        };
        let refused = list.iter().map(|f| refusal(&label(run, f), why)).collect();
        return Outcome { body: answered("set", input, vec![], refused), replies: vec![], picked: vec![] };
    }
    let selector = input.get("selector").and_then(Value::as_str).unwrap_or_default().to_string();
    let before = run.set_log.len();
    run.set("scout", &selector, "active", &value);
    let mut changed: Vec<String> = vec![];
    for w in &run.set_log[before..] {
        let num = crate::tree::by_key(run.tree, &w.number).map(|n| n.value().number.as_str()).unwrap_or(&w.number);
        let name = match &w.coin {
            Some(word) => format!("{num}@{word}"),
            None => num.to_string(),
        };
        if !changed.contains(&name) {
            changed.push(name);
        }
    }
    let refused = list
        .iter()
        .map(|f| label(run, f))
        .filter(|name| !changed.contains(name))
        .map(|name| refusal(&name, "it is a group, which has no active"))
        .collect();
    Outcome { body: answered("set", input, changed, refused), replies: vec![], picked: vec![] }
}
