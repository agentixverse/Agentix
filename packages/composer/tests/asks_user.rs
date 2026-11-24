//! asks_user (agent-channel rule 10): a block stops to ask you, with a deadline; a
//! silence by the deadline is a no, and the block's catch does not run (logic rule 4).
use agentix_composer::{block::{Mission, State, Step}, formula::Programs, group, tree};
use serde_json::{json, Value};

fn strategy() -> Value {
    let cases: Value = serde_json::from_str(&std::fs::read_to_string(concat!(env!("CARGO_MANIFEST_DIR"), "/../spec/cases/asks-user.json")).unwrap()).unwrap();
    cases[0]["strategy"].clone()
}

// The mission keeps a block's state by its stable id when the file gives one (tree::key; group schema: "the node's
// stable id, unique in the file"), and the case's ask block is `n_1_1`. Its number, 1.1, still names it in the trace.
const ASK: &str = "n_1_1";

// proves: composer/agent-channel.10
#[test]
fn a_block_asking_you_waits_with_a_deadline_and_a_silence_is_a_no() {
    let doc = strategy();
    let tree = tree::read(&doc).unwrap();
    let mut mission = Mission::new(1, &tree);
    let step: Step = serde_json::from_value(json!({ "event": "e1", "names": {}, "now": 0 })).unwrap();
    let passed = group::pass(&doc, &tree, &Programs::default(), &mut mission, &step);
    assert_eq!(mission.state(ASK), State::Waiting, "{:?}", passed.trace);
    let ask = passed.outbox.iter().find(|a| a.to == "user").expect("an ask to you");
    assert_eq!(ask.body["type"], json!("block.asked"), "{:?}", passed.outbox);
    assert_eq!(ask.body["content"]["to"], json!("user"));
    assert_eq!(ask.body["content"]["block"], json!("1.1"));
    assert_eq!(ask.body["content"]["deadline"], json!(10000), "the deadline is the block's ask.deadline, from now: {:?}", passed.outbox);
    assert!(passed.outbox.iter().all(|a| a.to != "scout"), "you are asked, not the scout: {:?}", passed.outbox);
    // The clock steps past the 10 seconds without an answer: the block reads no.
    let step: Step = serde_json::from_value(json!({ "event": "e2", "names": {}, "now": 10000 })).unwrap();
    let passed = group::pass(&doc, &tree, &Programs::default(), &mut mission, &step);
    assert_eq!(mission.state(ASK), State::Listening, "{:?}", passed.trace);
    assert!(passed.outbox.is_empty(), "a silence is a no: nothing is sent: {:?}", passed.outbox);
}

// proves: composer/agent-channel.10
#[test]
fn an_answer_yes_passes_and_an_answer_no_leaves_the_block_listening() {
    let doc = strategy();
    let tree = tree::read(&doc).unwrap();
    let mut mission = Mission::new(1, &tree);
    let step: Step = serde_json::from_value(json!({ "event": "e1", "names": {}, "now": 0 })).unwrap();
    let passed = group::pass(&doc, &tree, &Programs::default(), &mut mission, &step);
    let ask = passed.outbox.iter().find(|a| a.to == "user").expect("an ask to you").id.clone();
    // Your yes: the block passes.
    let step: Step = serde_json::from_value(json!({ "event": "e2", "names": {}, "now": 1000, "replies": [{ "from": "scout", "ask": ask, "yes": true }] })).unwrap();
    let passed = group::pass(&doc, &tree, &Programs::default(), &mut mission, &step);
    assert!(passed.trace.iter().any(|line| line.contains("waiting → passed")), "your yes passes the block: {:?}", passed.trace);
    // Your no: the block listens again.
    let mut mission = Mission::new(1, &tree);
    let step: Step = serde_json::from_value(json!({ "event": "e1", "names": {}, "now": 0 })).unwrap();
    let passed = group::pass(&doc, &tree, &Programs::default(), &mut mission, &step);
    let ask = passed.outbox.iter().find(|a| a.to == "user").expect("an ask to you").id.clone();
    let step: Step = serde_json::from_value(json!({ "event": "e2", "names": {}, "now": 9000, "replies": [{ "from": "scout", "ask": ask, "yes": false }] })).unwrap();
    let passed = group::pass(&doc, &tree, &Programs::default(), &mut mission, &step);
    assert_eq!(mission.state(ASK), State::Listening, "{:?}", passed.trace);
}
