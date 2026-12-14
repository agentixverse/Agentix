//! Spans and counts for spike 3 (build plan 6.6a): where a cycle's time goes, inside the module. Built only with the
//! `profile` feature, so the module the host runs imports nothing (`build:composer` checks it). The profile build
//! imports two clocks from `env`, the process's CPU time and its wall time, both in microseconds, and the spike
//! provides them. A span is inclusive: `pass` includes the formulas it runs.
//!
//! Spec: context/reports/6.6a.md, "Spike 3"; context/reports/6.6a/spike3-copies.ts.

#[cfg(feature = "profile")]
mod imp {
    use std::cell::RefCell;
    use std::collections::BTreeMap;

    #[derive(Default, Clone, Copy)]
    struct Span {
        cpu_us: f64,
        wall_us: f64,
        calls: u64,
    }

    #[derive(Default)]
    struct Stats {
        spans: BTreeMap<&'static str, Span>,
        counts: BTreeMap<&'static str, u64>,
    }

    thread_local! {
        static STATS: RefCell<Stats> = RefCell::new(Stats::default());
    }

    #[cfg(target_arch = "wasm32")]
    #[link(wasm_import_module = "env")]
    extern "C" {
        #[link_name = "cpu_us"]
        fn host_cpu_us() -> f64;
        #[link_name = "wall_us"]
        fn host_wall_us() -> f64;
    }

    #[cfg(target_arch = "wasm32")]
    fn clocks() -> (f64, f64) {
        // SAFETY: the host provides both imports in the profile build; they take no arguments.
        unsafe { (host_cpu_us(), host_wall_us()) }
    }

    #[cfg(not(target_arch = "wasm32"))]
    fn clocks() -> (f64, f64) {
        (0.0, 0.0)
    }

    pub fn span<T>(name: &'static str, f: impl FnOnce() -> T) -> T {
        let (c0, w0) = clocks();
        let out = f();
        let (c1, w1) = clocks();
        STATS.with(|s| {
            let mut s = s.borrow_mut();
            let span = s.spans.entry(name).or_default();
            span.cpu_us += c1 - c0;
            span.wall_us += w1 - w0;
            span.calls += 1;
        });
        out
    }

    pub fn count(name: &'static str, n: u64) {
        STATS.with(|s| *s.borrow_mut().counts.entry(name).or_default() += n);
    }

    pub fn reset() {
        STATS.with(|s| *s.borrow_mut() = Stats::default());
    }

    /// The spans and counts so far, as JSON text.
    pub fn report() -> String {
        STATS.with(|s| {
            let s = s.borrow();
            let spans: BTreeMap<&str, serde_json::Value> = s
                .spans
                .iter()
                .map(|(k, v)| (*k, serde_json::json!({ "cpu_us": v.cpu_us, "wall_us": v.wall_us, "calls": v.calls })))
                .collect();
            serde_json::json!({ "spans": spans, "counts": s.counts }).to_string()
        })
    }
}

#[cfg(not(feature = "profile"))]
mod imp {
    pub fn span<T>(_name: &'static str, f: impl FnOnce() -> T) -> T {
        f()
    }

    pub fn count(_name: &'static str, _n: u64) {}
}

pub use imp::{count, span};
#[cfg(feature = "profile")]
pub use imp::{report, reset};

/// The bytes a commit's save and trace take as JSON, counted (profile build only).
#[cfg(feature = "profile")]
pub fn commit_bytes<A: serde::Serialize, B: serde::Serialize>(save: &A, trace: &B) {
    count("bytes.save", serde_json::to_string(save).map(|s| s.len()).unwrap_or(0) as u64);
    count("bytes.trace", serde_json::to_string(trace).map(|s| s.len()).unwrap_or(0) as u64);
}

#[cfg(not(feature = "profile"))]
pub fn commit_bytes<A, B>(_save: &A, _trace: &B) {}
