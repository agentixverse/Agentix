//! The mailbox: the events that wait for their cycle, in arrival order (runtime Fields, "Mailbox"; rule 1). Only
//! a `door`, `agent`, `edit` or `mission` event queues: none is merged or dropped (runtime rule 13, decision 14).
//! Room data and clock ticks don't queue. Each connection holds its newest message, and `next()` runs a cycle
//! for what it holds (the program's `hold`, in cycle.rs).
//!
//! Spec: docs/reference/composer/runtime.mdx, Fields and rules 1 and 13.
use crate::shapes::{DoorEvent, MissionEvent, ToolEvent};
use std::collections::VecDeque;

/// An event that waits for its cycle, in the order it arrived.
#[derive(Clone, Debug, PartialEq)]
pub enum Queued {
    Door(DoorEvent),
    Agent(ToolEvent),
    Edit(ToolEvent),
    Mission(MissionEvent),
}

#[derive(Default)]
pub struct Mailbox {
    queue: VecDeque<Queued>,
}

impl Mailbox {
    /// Waits an event at the back of the queue.
    pub fn push(&mut self, event: Queued) {
        self.queue.push_back(event);
    }

    /// The next event to run, first come first served.
    pub fn take(&mut self) -> Option<Queued> {
        self.queue.pop_front()
    }

    pub fn is_empty(&self) -> bool {
        self.queue.is_empty()
    }
}
