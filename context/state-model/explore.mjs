// Walks every reachable state of the model, breadth first, so the first violation found
// has the shortest possible trace.
import { events, check, isGoal, initial } from "./model.mjs";

export function explore(cfg, fx, rules, { stopAtViolation = true, maxStates = 3_000_000 } = {}) {
  const init = initial(cfg);
  const index = new Map([[JSON.stringify(init), 0]]);
  const states = [init];
  const parent = [-1];
  const via = [""];
  const edges = []; // [from, to, tag, name]
  const seen = { action: new Set(), mission: new Set(), signal: new Set(), deployment: new Set(), host: new Set() };
  let truncated = false;

  const trace = (i) => {
    const out = [];
    for (let n = i; n > 0; n = parent[n]) out.unshift(via[n]);
    return out;
  };

  for (let i = 0; i < states.length; i++) {
    const s = states[i];
    const bad = check(s, cfg, fx);
    if (bad) {
      if (stopAtViolation) return { violation: bad, trace: trace(i), states: states.length };
    }
    const evs = events(s, cfg, fx, rules);
    if (evs.truncated) truncated = true;
    for (const e of evs) {
      recordMoves(seen, s, e.next);
      const key = JSON.stringify(e.next);
      let j = index.get(key);
      if (j === undefined) {
        j = states.length;
        if (j >= maxStates) throw new Error(`state limit hit (${maxStates}); shrink the config`);
        index.set(key, j);
        states.push(e.next);
        parent.push(i);
        via.push(e.name);
      }
      edges.push([i, j, e.tag, e.name]);
    }
  }

  // Liveness. Faults stop, the thread comes back: can every state still reach "all settled"?
  const stuck = cantReach(states.length, edges, (i) => isGoal(states[i]), (tag) => tag !== "fault");
  if (stuck >= 0)
    return {
      violation: "L1: stuck. From here no path settles every mission, signal and action",
      trace: trace(stuck),
      at: states[stuck],
      states: states.length,
    };

  // A hung thread must not keep the door shut: reach `open` while the thread stays down.
  const shut = cantReach(
    states.length,
    edges,
    (i) => states[i].h === "open" || states[i].t === 1,
    (tag, name) => tag !== "fault" && name !== "thread_back",
    (i) => states[i].h === "recovering" && states[i].t === 0
  );
  if (shut >= 0)
    return {
      violation: "L2: a hung thread keeps the door shut for the whole tradespace",
      trace: trace(shut),
      at: states[shut],
      states: states.length,
    };

  // Closes must not depend on a kill lifting.
  const held = cantReach(
    states.length,
    edges,
    (i) => isGoal(states[i]),
    (tag, name) => tag !== "fault" && name !== "halt_lifts",
    (i) => states[i].h === "open" && states[i].halt
  );
  if (held >= 0)
    return {
      violation: "L3: a reduce kill stops an open mission from closing",
      trace: trace(held),
      at: states[held],
      states: states.length,
    };

  return { violation: null, states: states.length, edges: edges.length, seen, truncated };
}

// Index of a state in `from` that can't reach `goal` over the allowed edges, or -1.
function cantReach(n, edges, goal, allowed, from = () => true) {
  const back = new Array(n);
  for (const [a, b, tag, name] of edges) {
    if (!allowed(tag, name)) continue;
    (back[b] ??= []).push(a);
  }
  const ok = new Uint8Array(n);
  const stack = [];
  for (let i = 0; i < n; i++) if (goal(i)) ((ok[i] = 1), stack.push(i));
  while (stack.length) {
    for (const p of back[stack.pop()] ?? []) if (!ok[p]) ((ok[p] = 1), stack.push(p));
  }
  for (let i = 0; i < n; i++) if (!ok[i] && from(i)) return i;
  return -1;
}

function recordMoves(seen, a, b) {
  // Flips that settle in one commit still pass through the state between them.
  const THROUGH = { "live>closed": "closing", "deployed>stopped": "winding_down", "paused>stopped": "winding_down" };
  const move = (set, x, y) => {
    if (x === y) return;
    const via = THROUGH[`${x}>${y}`];
    if (via) {
      set.add(`${x}>${via}`);
      set.add(`${via}>${y}`);
    } else set.add(`${x}>${y}`);
  };
  move(seen.host, a.h, b.h);
  move(seen.deployment, a.dep, b.dep);
  b.a.forEach((x, i) => {
    if (a.a[i]) move(seen.action, a.a[i].st, x.st);
    else seen.action.add(`[*]>${x.st}`);
  });
  b.m.forEach((x, i) => {
    if (a.m[i]) move(seen.mission, a.m[i].st, x.st);
    else seen.mission.add(`[*]>${x.st}`);
  });
  b.sig.forEach((x, i) => {
    if (a.sig[i].st === "none" && x.st !== "none") seen.signal.add(`[*]>${x.st}`);
    else move(seen.signal, a.sig[i].st, x.st);
  });
}

// Runs named events one at a time, for scripted scenarios.
export function replay(cfg, fx, rules, script) {
  let s = initial(cfg);
  for (const step of script) {
    const evs = events(s, cfg, fx, rules);
    const e = evs.find((x) => x.name === step);
    if (!e) throw new Error(`"${step}" is not possible here; possible: ${evs.map((x) => x.name).join(", ")}`);
    s = e.next;
    const bad = check(s, cfg, fx);
    if (bad) throw new Error(`after "${step}": ${bad}`);
  }
  return s;
}
