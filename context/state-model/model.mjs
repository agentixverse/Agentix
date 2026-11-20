// The run path of Agentix as a transition system: signal → mission → action → fill.
// It is small on purpose. One orb, a pair or two, a few units of quantity, and a budget
// of faults. check.mjs walks every reachable state of it.
//
// Words match docs/project/state-machine.mdx. `FIXES` are the twelve rules that page found
// were missing; `RULES` are ones the concept pages always stated. Turning any of them off
// must make the checker fail, which is how each one proves it is needed.

export const FIXES = {
  neverLeft: true, //     a `requested` action found at boot is failed: it never left
  sentFirst: true, //     `sent` is committed before the action goes to the thread
  fence: true, //         a "not found" answer also burns the id at the thread
  closableNet: true, //   a close is capped by the position minus closes in flight
  opening: true, //       a mission starts `opening`, so it can end with no fills
  quietClose: true, //    `closed` also needs nothing in flight
  resting: true, //       an order waiting at the venue is `resting`, not `done`
  cancelFirst: true, //   a resting stop is cancelled before anything closes around it
  orbFence: true, //      an orb that can't be resolved at boot is fenced; the door still opens
  exitHalts: true, //     force_exit also halts, so new missions can't start behind it
  bootExpiry: true, //    signals and unstarted entries from before a crash are dropped
  staleCheck: true, //    the pre-check refuses stale tape, so it holds with the scout off
};

export const RULES = {
  checkAtMint: true, //  the door checks limits when it mints, not only in the pre-check
  unknownSpent: true, // an `unknown` action still counts against limits
  noSquash: true, //     `unknown` never becomes `failed` without asking
  recoverFirst: true, // the door opens only after recovery
  closeThroughHalt: true, // closes pass a halt
  onePerPair: true, //   one open mission per orb and pair
  fillsClose: true, //   a mission closes on fills, never on an agent's word
};

export const INFLIGHT = new Set(["requested", "sent", "unknown", "resting"]);

export function initial(cfg) {
  return {
    h: "open", // host
    t: 1, // thread up
    f: 0, // orb fenced
    halt: 0,
    breach: 0,
    stale: 0,
    dep: "deployed",
    b: {
      crash: cfg.crash ?? 0,
      lost: cfg.lost ?? 0,
      slow: cfg.slow ?? 0,
      down: cfg.down ?? 0,
      reject: cfg.reject ?? 0,
      partial: cfg.partial ?? 0,
      stop: cfg.stops ?? 0,
      halt: cfg.halts ?? 0,
      stale: cfg.stales ?? 0,
      exit: cfg.forceExit ?? 0,
      dep: cfg.depMoves ?? 0,
    },
    sig: Array.from({ length: cfg.signals }, (_, i) => ({
      st: "none",
      p: i % (cfg.pairs ?? 1),
      old: 0,
      sc: 0,
    })),
    m: [],
    a: [],
    v: [],
    out: [],
    inb: [],
    g: "", // ghost: an event-level violation, for check() to report
  };
}

const clone = (s) => ({
  ...s,
  b: { ...s.b },
  sig: s.sig.map((x) => ({ ...x })),
  m: s.m.map((x) => ({ ...x })),
  a: s.a.map((x) => ({ ...x })),
  v: s.v.map((x) => ({ ...x })),
  out: [...s.out],
  inb: s.inb.map((x) => ({ ...x })),
});

const signOf = (k) => (k === "entry" ? 1 : k === "close" || k === "stop" ? -1 : 0);

export function position(s, mi) {
  let n = 0;
  for (const a of s.a) if (a.m === mi) n += signOf(a.k) * a.acc;
  return n;
}

export function exposure(s, mi) {
  let n = 0;
  s.a.forEach((a, i) => {
    if (a.m === mi) n += signOf(a.k) * s.v[i].x;
  });
  return n;
}

const inflightOf = (s, mi) => s.a.filter((a) => a.m === mi && INFLIGHT.has(a.st));
const isOpen = (m) => m.st !== "closed";
const pairBusy = (s, p) => s.m.some((m) => m.p === p && isOpen(m));

// What the door counts against a limit: positions plus entries not yet settled.
function committed(s, fx, rules) {
  let n = 0;
  s.m.forEach((_, mi) => (n += Math.max(position(s, mi), 0)));
  for (const a of s.a) {
    if (a.k !== "entry" || !INFLIGHT.has(a.st)) continue;
    if (a.st === "unknown" && !rules.unknownSpent) continue;
    n += a.q - a.acc;
  }
  return n;
}

function mint(s, mi, k, q, extra = {}) {
  s.a.push({ m: mi, k, q, st: "requested", acc: 0, w: 0, orphan: 0, pb: 0, ...extra });
  s.v.push({ s: "none", x: 0 });
  if (s.m[mi] && s.m[mi].st === "closed") s.g = "S7: action minted on a closed mission";
}

// Level-triggered flips. They run in the same transaction as whatever changed the facts,
// so there is no crash window between a fill and the mission moving.
function settle(s, cfg, fx) {
  s.m.forEach((m, mi) => {
    const pos = position(s, mi);
    const busy = inflightOf(s, mi).length > 0;
    const hadFill = s.a.some((a) => a.m === mi && a.k === "entry" && a.acc > 0);
    if (m.st === "opening" && pos > 0) m.st = "live";
    if (m.st === "opening" && m.entry && pos === 0 && !busy) m.st = "closed";
    if (m.st === "live" && pos === 0 && hadFill) m.st = "closing";
    if (m.st === "closing" && pos === 0 && (!fx.quietClose || !busy)) m.st = "closed";
  });
  if (s.dep === "winding_down" && !s.m.some(isOpen)) s.dep = "stopped";
  if (s.f && s.t && !s.a.some((a) => a.st === "sent" || a.st === "unknown")) s.f = 0;
  return s;
}

function reply(s, a, kind, x) {
  if (s.h !== "down") s.inb.push({ a, kind, x });
}

// Applying what the thread said. Idempotent: a fill is the running total for that action.
function apply(s, ai, kind, x, fx) {
  const a = s.a[ai];
  if (a.st === "done" || a.st === "failed") return; // final: a late report changes nothing
  if (kind === "fill") {
    a.acc = Math.max(a.acc, x);
    a.st = "done";
  } else if (kind === "reject") {
    a.st = "failed";
  } else if (kind === "resting") {
    a.acc = Math.max(a.acc, x);
    a.st = fx.resting ? "resting" : "done";
  }
  a.pb = 0;
}

export function events(s0, cfg, fx, rules) {
  const out = [];
  const add = (name, tag, fn) => {
    const s = clone(s0);
    s.g = "";
    if (fn(s) === false) return;
    if (s.a.length > (cfg.maxActions ?? 8)) {
      s.g = "";
      out.truncated = true;
      return;
    }
    out.push({ name, tag, next: settle(s, cfg, fx) });
  };

  // ── the host ──────────────────────────────────────────────────────────────
  if (s0.h !== "down" && s0.b.crash > 0)
    add("crash", "fault", (s) => {
      s.b.crash--;
      s.h = "down";
      s.inb = [];
      s.a.forEach((a) => (a.w = 0));
      s.sig.forEach((g) => {
        if (["fired", "judging", "go"].includes(g.st)) g.old = 1;
      });
      s.m.forEach((m) => {
        if (m.st === "opening" && !m.entry) m.old = 1;
        if (m.st === "live" && !m.entry) m.old = 1;
      });
    });

  if (s0.h === "down")
    add("boot", "sys", (s) => {
      s.h = "recovering";
      s.a.forEach((a) => {
        if (a.st === "sent") a.st = "unknown";
        if (a.st === "unknown") a.pb = 1;
        if (a.st === "requested") {
          if (fx.neverLeft) a.st = "failed";
          else a.orphan = 1;
        }
      });
      if (fx.bootExpiry) {
        s.sig.forEach((g) => {
          if (g.old) g.st = "no_go";
        });
        s.m.forEach((m) => {
          if (m.old) {
            m.entry = 1;
            m.old = 0;
          }
        });
      }
    });

  if (s0.h === "recovering") {
    const unresolved = s0.a.some((a) => a.st === "sent" || a.st === "unknown");
    if (!unresolved || !rules.recoverFirst)
      add("door_opens", "sys", (s) => {
        s.h = "open";
      });
    if (unresolved && !s0.t && fx.orbFence)
      add("fence_orb", "sys", (s) => {
        s.f = 1;
        s.h = "open";
      });
  }

  // ── the thread and its venue ──────────────────────────────────────────────
  if (s0.t && s0.b.down > 0)
    add("thread_hangs", "fault", (s) => {
      s.b.down--;
      s.t = 0;
    });
  if (!s0.t)
    add("thread_back", "env", (s) => {
      s.t = 1;
    });

  // ── the guards ────────────────────────────────────────────────────────────
  if (!s0.halt && s0.b.halt > 0)
    add("halt", "env", (s) => {
      s.b.halt--;
      s.halt = 1;
    });
  if (s0.halt && !s0.breach)
    add("halt_lifts", "env", (s) => {
      s.halt = 0;
    });
  if (!s0.stale && s0.b.stale > 0)
    add("tape_stale", "env", (s) => {
      s.b.stale--;
      s.stale = 1;
    });
  if (s0.stale)
    add("tape_fresh", "env", (s) => {
      s.stale = 0;
    });
  if (s0.h === "open" && s0.b.exit > 0)
    add("force_exit", "env", (s) => {
      s.b.exit--;
      s.breach = 1;
      if (fx.exitHalts) s.halt = 1;
      s.m.forEach((m) => {
        if (m.st === "live" || m.st === "opening") m.st = "closing";
      });
    });

  // ── the deployment ────────────────────────────────────────────────────────
  if (s0.b.dep > 0 && s0.h === "open") {
    if (s0.dep === "deployed")
      add("pause", "env", (s) => {
        s.b.dep--;
        s.dep = "paused";
      });
    if (s0.dep === "paused")
      add("resume", "env", (s) => {
        s.b.dep--;
        s.dep = "deployed";
      });
    if (s0.dep === "deployed" || s0.dep === "paused") {
      add("undeploy_keep", "env", (s) => {
        s.b.dep--;
        s.dep = "winding_down";
      });
      add("undeploy_close", "env", (s) => {
        s.b.dep--;
        s.dep = "winding_down";
        s.m.forEach((m) => {
          if (m.st === "live" || m.st === "opening") m.st = "closing";
        });
      });
    }
  }

  // ── signals ───────────────────────────────────────────────────────────────
  s0.sig.forEach((g0, i) => {
    if (g0.st === "none" && s0.h === "open" && s0.dep === "deployed")
      add(`signal_${i}`, "env", (s) => {
        s.sig[i].st = "fired";
      });

    if (s0.h !== "open") return;

    if (g0.st === "fired")
      add(`pre_check_${i}`, "sys", (s) => {
        const g = s.sig[i];
        const noRoom = cfg.limit !== undefined && committed(s, fx, rules) + cfg.qty > cfg.limit;
        const busy = rules.onePerPair && pairBusy(s, g.p);
        if (s.halt || s.f || busy || noRoom || (fx.staleCheck && s.stale)) g.st = "blocked";
        else if (cfg.scout) g.st = "judging";
        else {
          g.st = "go";
          g.sc = s.stale;
        }
      });

    if (g0.st === "judging") {
      if (!s0.stale)
        add(`scout_go_${i}`, "sys", (s) => {
          s.sig[i].st = "go";
        });
      add(`scout_no_go_${i}`, "sys", (s) => {
        s.sig[i].st = "no_go";
      });
    }

    if (g0.st === "go")
      add(`start_mission_${i}`, "sys", (s) => {
        const g = s.sig[i];
        const busy = rules.onePerPair && pairBusy(s, g.p);
        if (s.halt || s.f || busy || s.dep !== "deployed") {
          g.st = "blocked";
          return;
        }
        if (s.breach) s.g = "S9: mission started behind a flatten";
        if (g.sc) s.g = "S10: mission started on stale tape";
        if (g.old) s.g = "S11: mission started from a signal older than the restart";
        g.st = "started";
        s.m.push({ st: fx.opening ? "opening" : "live", p: g.p, entry: 0, old: 0 });
      });
  });

  // ── missions ──────────────────────────────────────────────────────────────
  s0.m.forEach((m0, mi) => {
    if (s0.h !== "open") return;
    const pos = position(s0, mi);

    const canEnter = m0.st === (fx.opening ? "opening" : "live") && !m0.entry;
    if (canEnter)
      add(`entry_${mi}`, "sys", (s) => {
        const m = s.m[mi];
        if (m.old) s.g = "S11: entry sent from a mission older than the restart";
        m.entry = 1;
        const noRoom =
          rules.checkAtMint &&
          cfg.limit !== undefined &&
          committed(s, fx, rules) + cfg.qty > cfg.limit;
        if (s.halt || s.f || noRoom) return; // refused and journaled
        mint(s, mi, "entry", cfg.qty);
      });

    // A whole close: from the reflex's exit, the manager, you, or a force_exit retry.
    const stop = s0.a.findIndex((a) => a.m === mi && a.k === "stop" && INFLIGHT.has(a.st));
    const cancelling = s0.a.some(
      (a) => a.k === "cancel" && a.target === stop && a.st !== "failed"
    );
    const inClose = s0.a
      .filter((a) => a.m === mi && a.k === "close" && INFLIGHT.has(a.st))
      .reduce((n, a) => n + a.q - a.acc, 0);
    const closable = fx.closableNet ? pos - inClose : pos;
    const canAsk = isOpen(m0) && !s0.f;
    const blockedByHalt = !rules.closeThroughHalt && s0.halt;

    if (canAsk && !blockedByHalt) {
      const moves = m0.st === "live" || m0.st === "opening";
      if (fx.cancelFirst && stop >= 0) {
        if (!cancelling)
          add(`close_${mi}`, "env", (s) => {
            if (moves && fx.opening) s.m[mi].st = "closing";
            if (moves && !fx.opening && pos > 0) s.m[mi].st = "closing";
            mint(s, mi, "cancel", 0, { target: stop });
          });
      } else if (closable > 0) {
        add(`close_${mi}`, "env", (s) => {
          if (moves) s.m[mi].st = "closing";
          mint(s, mi, "close", closable);
        });
      } else if (m0.st === "opening" && fx.opening) {
        add(`close_${mi}`, "env", (s) => {
          s.m[mi].st = "closing";
        });
      }
    }

    if (m0.st === "live" && closable >= 2 && stop < 0 && !s0.f)
      add(`reduce_${mi}`, "env", (s) => {
        mint(s, mi, "close", 1);
      });

    if (m0.st === "live" && pos > 0 && stop < 0 && inClose === 0 && s0.b.stop > 0 && !s0.f)
      add(`arm_stop_${mi}`, "env", (s) => {
        s.b.stop--;
        mint(s, mi, "stop", pos);
      });

    if (!rules.fillsClose && m0.st === "live")
      add(`agent_says_closed_${mi}`, "env", (s) => {
        s.m[mi].st = "closed";
      });
  });

  // ── actions ───────────────────────────────────────────────────────────────
  s0.a.forEach((a0, ai) => {
    if (s0.h === "open" && a0.st === "requested" && !a0.orphan) {
      if (fx.sentFirst) {
        add(`mark_sent_${ai}`, "sys", (s) => {
          s.a[ai].st = "sent";
          s.a[ai].w = 1;
        });
      } else if (!a0.w) {
        add(`send_${ai}`, "sys", (s) => {
          s.out.push(ai);
          s.a[ai].w = 1;
        });
      }
    }
    if (s0.h === "open" && a0.w === 1 && a0.st === "sent")
      add(`send_${ai}`, "sys", (s) => {
        s.out.push(ai);
        s.a[ai].w = 0;
      });
    if (!fx.sentFirst && s0.h === "open" && a0.w === 1 && a0.st === "requested")
      add(`mark_sent_${ai}`, "sys", (s) => {
        s.a[ai].st = "sent";
        s.a[ai].w = 0;
      });

    // Silence always ends in a timeout. Timing out while the message is still moving is a
    // fault with a budget: without one a slow thread could burn ids forever.
    if (s0.h === "open" && a0.st === "sent" && !a0.w) {
      const moving = s0.out.includes(ai) || s0.inb.some((r) => r.a === ai);
      if (!moving)
        add(`timeout_${ai}`, "sys", (s) => {
          s.a[ai].st = "unknown";
        });
      else if (s0.b.slow > 0)
        add(`timeout_${ai}`, "fault", (s) => {
          s.b.slow--;
          s.a[ai].st = "unknown";
        });
    }

    const askable = a0.st === "unknown" || a0.st === "resting";
    if (askable && s0.t && s0.h !== "down")
      add(`status_${ai}`, "sys", (s) => {
        const v = s.v[ai];
        const a = s.a[ai];
        if (v.s === "none") {
          if (fx.fence) v.s = "fenced";
          a.st = "failed";
        } else if (v.s === "resting") {
          a.acc = Math.max(a.acc, v.x);
          a.st = "resting";
        } else if (v.s === "final") {
          a.acc = Math.max(a.acc, v.x);
          a.st = "done";
        } else {
          a.st = "failed";
        }
        a.pb = 0;
      });

    if (!rules.noSquash && a0.st === "unknown")
      add(`give_up_${ai}`, "env", (s) => {
        s.a[ai].st = "failed";
        s.a[ai].pb = 0;
      });

    // A resting order can also be rejected or expire with no fill.
    if (s0.v[ai].s === "resting")
      add(`venue_drops_${ai}`, "env", (s) => {
        s.v[ai] = { s: "final", x: 0 };
        reply(s, ai, "reject", 0);
      });
    // A resting order can trigger at the venue at any moment, online or not.
    if (s0.v[ai].s === "resting")
      add(`stop_triggers_${ai}`, "env", (s) => {
        const v = s.v[ai];
        v.x = s.a[ai].q;
        v.s = "final";
        reply(s, ai, "fill", v.x);
      });
  });

  // ── the wire, both ways ───────────────────────────────────────────────────
  s0.out.forEach((ai, idx) => {
    const take = (s) => s.out.splice(idx, 1);
    if (s0.b.lost > 0)
      add(`request_lost_${ai}`, "fault", (s) => {
        s.b.lost--;
        take(s);
      });
    if (!s0.t) return;

    const a0 = s0.a[ai];
    const v0 = s0.v[ai];
    if (v0.s === "fenced") {
      add(`thread_refuses_${ai}`, "env", (s) => {
        take(s);
        reply(s, ai, "reject", 0);
      });
      return;
    }

    if (a0.k === "entry" || a0.k === "close") {
      add(`venue_fills_${ai}`, "env", (s) => {
        take(s);
        const q = s.a[ai].q;
        s.v[ai] = { s: "final", x: q };
        reply(s, ai, "fill", q);
      });
      if (s0.b.partial > 0 && a0.q >= 2)
        add(`venue_part_fills_${ai}`, "fault", (s) => {
          s.b.partial--;
          take(s);
          s.v[ai] = { s: "final", x: 1 };
          reply(s, ai, "fill", 1);
        });
      if (s0.b.reject > 0)
        add(`venue_rejects_${ai}`, "fault", (s) => {
          s.b.reject--;
          take(s);
          s.v[ai] = { s: "rejected", x: 0 };
          reply(s, ai, "reject", 0);
        });
    } else if (a0.k === "stop") {
      add(`venue_rests_${ai}`, "env", (s) => {
        take(s);
        s.v[ai] = { s: "resting", x: 0 };
        reply(s, ai, "resting", 0);
      });
    } else if (a0.k === "cancel") {
      add(`venue_cancels_${ai}`, "env", (s) => {
        take(s);
        const t = s.a[ai].target;
        const tv = s.v[t];
        if (tv.s === "resting") {
          tv.s = "final";
          reply(s, t, "fill", tv.x);
        } else if (tv.s === "none") {
          tv.s = "fenced";
        }
        s.v[ai] = { s: "final", x: 0 };
        reply(s, ai, "fill", 0);
      });
    }
  });

  s0.inb.forEach((r, idx) => {
    if (s0.b.lost > 0)
      add(`reply_lost_${r.a}`, "fault", (s) => {
        s.b.lost--;
        s.inb.splice(idx, 1);
      });
    if (s0.h !== "down")
      add(`reply_lands_${r.a}`, "sys", (s) => {
        s.inb.splice(idx, 1);
        apply(s, r.a, r.kind, r.x, fx);
      });
  });

  return out;
}

// Every property that must hold in every reachable state.
export function check(s, cfg, fx) {
  if (s.g) return s.g;

  const open = new Map();
  for (const m of s.m) {
    if (!isOpen(m)) continue;
    if (open.has(m.p)) return "S5: two open missions on one orb and pair";
    open.set(m.p, 1);
  }

  let total = 0;
  for (let mi = 0; mi < s.m.length; mi++) {
    const m = s.m[mi];
    const x = exposure(s, mi);
    const pos = position(s, mi);
    const busy = inflightOf(s, mi);
    total += Math.max(x, 0);
    if (x < 0) return "S1: the venue holds the opposite side of what the mission opened";
    if (pos < 0) return "S1: a mission's position went negative";
    if (m.st === "closed") {
      if (pos !== 0) return "S4: mission closed while its fills are not flat";
      if (busy.length) return "S4: mission closed with an action still in flight";
      if (x !== 0) return "S4: mission closed while the venue still holds exposure";
    }
    if (!busy.length && pos !== x)
      return "S13: nothing in flight, yet the mission's fills disagree with the venue";
  }

  if (cfg.limit !== undefined && total > cfg.limit) return "S6: exposure went past the limit";

  for (let ai = 0; ai < s.a.length; ai++) {
    const a = s.a[ai];
    const v = s.v[ai];
    if (a.st === "failed" && v.x !== 0) return "S2: `failed` action, but the venue executed it";
    if (a.st === "done" && a.acc !== v.x)
      return "S3: `done` action, but the venue has executed more than was recorded";
    if (s.h === "open" && a.pb && !s.f) return "S8: the door opened with an action unresolved";
  }

  if (s.dep === "stopped" && s.m.some(isOpen)) return "S12: deployment stopped with a mission open";
  return null;
}

export const isGoal = (s) =>
  s.h === "open" &&
  s.m.every((m) => !isOpen(m)) &&
  s.a.every((a) => !INFLIGHT.has(a.st)) &&
  s.sig.every((g) => ["none", "blocked", "no_go", "started"].includes(g.st));
