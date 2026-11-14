// Spike 1 (build plan 6.6a): does a merged message really carry everything the older ones did?
//
// Model: a room serves its newest `length` items with each message (decision 4: the longest ask among its
// listeners). A listener has last seen bar 0. A slow cycle lets `waiting` messages pile up, one per bar, and
// the mailbox keeps only the newest (runtime rule 13). Compared on the items the listener has not seen: bars
// 1..waiting. A gap: the list must reach back to the last item seen (runtime rule 12; connection.rs room_names,
// `first > seen`), so a list whose first bar is after bar 0 can't say.
//
// Run: bun run spike1-merge.ts

const LAST_SEEN = 0;

/** The newest `length` bars, up to and including `at`. Bars below 1 were seen before the cycle began. */
function serve(at: number, length: number): number[] {
  return Array.from({ length }, (_, i) => at - length + 1 + i);
}

function run(waiting: number, length: number) {
  const messages = Array.from({ length: waiting }, (_, j) => serve(j + 1, length));
  const newest = messages[messages.length - 1]!;
  const unseen = Array.from({ length: waiting }, (_, j) => j + 1);
  const unionOfAll = new Set(messages.flat());
  const lost = unseen.filter((bar) => !newest.includes(bar));
  const unionLost = unseen.filter((bar) => !unionOfAll.has(bar));
  const gap = newest[0]! > LAST_SEEN;
  return { waiting, length, newest, lost, unionLost, gap };
}

const show = (r: ReturnType<typeof run>) =>
  `waiting ${r.waiting}, list ${r.length}: newest holds [${r.newest.join(", ")}]; lost [${r.lost.join(", ")}]; ` +
  `lost even from all messages [${r.unionLost.join(", ")}]; gap ${r.gap ? "yes (can't say)" : "no"}`;

console.log("== As specified: three messages, last 5 (the list is the listener's last)");
const spec = run(3, 5);
console.log(show(spec));
console.log(`all three messages hold bars [${[...new Set(Array.from({ length: 3 }, (_, j) => serve(j + 1, 5)).flat())].filter((b) => b >= 1).join(", ")}]`);
console.log(`items the listener hasn't seen that the merged message drops: ${spec.lost.length}`);

console.log("\n== Sweep: a list of 5 (as built), waiting 1 to 8");
for (let waiting = 1; waiting <= 8; waiting++) console.log(show(run(waiting, 5)));

console.log("\n== The rule the manager named: list of last + waiting (5 + waiting)");
for (let waiting = 1; waiting <= 8; waiting++) console.log(show(run(waiting, 5 + waiting)));

console.log("\n== Threshold, list of 5: the first waiting count with a gap, and with a loss");
const firstGap = Array.from({ length: 20 }, (_, i) => i + 1).find((w) => run(w, 5).gap);
const firstLoss = Array.from({ length: 20 }, (_, i) => i + 1).find((w) => run(w, 5).lost.length > 0);
console.log(`gap from ${firstGap} waiting; loss from ${firstLoss} waiting`);
