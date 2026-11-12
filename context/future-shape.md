# The future shape

One binary that runs as a desktop app or boots as its own VM, one tradespace per VM in 500 MB, and what that costs and earns.

> **An exploration, not a plan.** Nothing here is built or settled, and nothing in phases 6 to 9 waits on it. It decides how phase 10 moves the code, through decision 47 in [the build plan](build-plan.md). Every number is a target or an assumption to measure, and says which.

## The idea

Agentix becomes one binary. It runs in two modes, and in the second it is the whole machine.

| Mode | Where | What you use | How the app reaches the host |
|---|---|---|---|
| **Local** | your own computer | the desktop app, drawn with GPUI. Thread panels are drawn with Blitz, as [the thread UI plan](../docs/project/thread-ui-plan.mdx) says | in the same process. Nothing listens on a port |
| **Remote** | a VM: ours, in the cloud, or your own VPS | the web app, the same Vite app as today, in a browser. Panels are drawn by the browser | over HTTPS, to the VM |

In remote mode the binary isn't a program running on a server. It is booted as the VM's only program, so the VM is the tradespace.

**One tradespace is one VM, with its own disk.** Nothing in Agentix is shared between two people: no tenant ids, no shared database, no query that could show one person another's data. People are kept apart by the hypervisor, the same wall that keeps two VPS customers apart. That's the point. Code written to share one database safely between many customers is where a business like this gets hurt, and this design never writes it.

## Why the same panels work in both

A thread's panel is HTML and CSS, with optional logic in WebAssembly, written to one small API. The browser draws it in the web app. Blitz draws the same files in the desktop app, with no browser inside. So a thread author writes one panel, and it behaves the same in both. [The thread UI plan](../docs/project/thread-ui-plan.mdx) has the details and what is still unproven (its step 13.1).

## What it forces on the host

A unikernel runs one program and can't start another. Building for that now costs little. Discovering it in phase 10 would cost a rewrite.

1. **The host is one process, and never starts another.** No workerd beside it, no Bun beside Rust, no helper programs.
2. **Threads run inside the host, in a WebAssembly runtime** such as wasmtime. Each thread keeps its own sandbox and its own memory limit.
3. **A thread written in JavaScript runs on an engine inside that process.** This choice sets most of the memory budget:

   | Engine | Memory per thread | Note |
   |---|---|---|
   | QuickJS, through `rquickjs` | about 1 to 2 MB | small and slow. Enough for a thread that mostly waits on a venue |
   | SpiderMonkey compiled to Wasm (StarlingMonkey, `jco`) | about 10 to 30 MB | fast, and close to a browser's JavaScript |
   | A thread written in Rust, compiled to Wasm | under 1 MB | the least, but asks more of authors |

   Which one is a spike: run one real thread on each and measure.
4. **The host is Rust from end to end.** The composer already is. Bun alone takes 50 to 100 MB, and would be a second runtime.
5. **Nothing from the operating system.** No cron, no systemd, no config files outside the data folder. One data folder on one disk; SQLite works on a virtual disk. Time comes from the hypervisor's clock. Outgoing HTTPS, for venues and models, uses `rustls` with its certificates built in.

## How it boots

The binary doesn't change between these. Only what it boots on does.

| | First: Firecracker with a minimal Linux | Later: a unikernel |
|---|---|---|
| What runs | a small Linux kernel, with our binary as its only process | Nanos runs the same Linux binary unchanged; Unikraft mostly; HermitOS needs its own build target |
| Memory the system takes | about 10 to 20 MB | about 5 to 10 MB |
| Boot | well under a second | the same, or faster |
| Risk | ordinary: AWS Lambda and Fly.io run on Firecracker | debugging, TLS and disks each need proving |

Starting on Firecracker gets "the binary is the VM" at once. Moving to a unikernel is then a measured choice about the last few megabytes, not a rewrite.

## The memory budget

**Each tradespace gets at most 500 MB.** What it really uses when idle is the number that sets how many fit on a server. These are targets, tuned hard, not measurements:

| Part | Target |
|---|---|
| The kernel or unikernel, plus Firecracker's own process for this VM | 8 to 12 MB |
| The host and the composer, in Rust | 8 to 15 MB |
| SQLite's cache, for the journal | 2 to 4 MB |
| Three threads, on QuickJS or compiled Wasm | 3 to 10 MB |
| Room buffers, holding only what a strategy reads | 2 to 5 MB |
| **An idle tradespace** | **about 25 to 45 MB** |

A test, the shadow catching up, or a long backtest can use far more, up to the 500 MB ceiling. So:

- **Each limit is a rule with a number,** per thread, per room and per test, and the host refuses work beyond it, the way the door refuses an order.
- **Bursts wait in a queue on each server.** A server promises more memory than it has, which works only while bursts don't all land at once. Firecracker's balloon device takes memory back afterwards.
- **A tradespace with nothing open can sleep.** With no mission running, every stop already rests at the venue. The VM's whole state is saved to disk and woken on the next bar or the next sign-in.

| Server | Idle tradespaces at about 35 MB |
|---|---|
| 8 GB | about 200 |
| 32 GB | about 900 |
| 64 GB | about 1,800 |

CPU is the next limit to measure. 800 composers reacting to each new bar is light, and model calls happen elsewhere. But the shadow doubles the composer's work, and tests are heavy.

## Running in one place only

**A tradespace must never run in two places at once.** Two copies would both send orders, and the journal would split in two. So redundancy around the world means copies of the disk, not running copies:

1. One live copy at a time.
2. Its journal copied continuously, to object storage or to a second server, as Litestream does for SQLite.
3. A **lease**: a copy may trade only while it holds the lease, so a server that comes back after a failure can't send orders.
4. On failure, the VM boots elsewhere from the copied disk, and [reconciliation](../docs/reference/laws/reconciliation.mdx) checks its record against each venue before the door opens.

It's the rule Agentix uses everywhere: one door, one record, and the venues as the source of truth when something is in doubt.

## What the operator can see

**"As safe as your own VPS" holds between customers, not against us.** We run the hypervisor, so we could read a VM's memory and disk, venue keys included. The fix is confidential VMs, AMD SEV-SNP or Intel TDX, with keys sealed inside them. Until then, we say so plainly. A user who won't accept that runs the same binary on their own VPS.

## Pricing

| | |
|---|---|
| **Smallest plan** | $5 a month |
| **Trying it** | by invitation only. Each user can invite up to 3 people, and each invitation gives one week. There is no free plan |
| **By region** | prices follow where you live, so the plan is more than $10 a month in richer regions |
| **AI included** | the scout on Haiku, with a daily cap on calls. A bigger model needs your own key, or a higher plan |
| **Billing** | yearly by default, since a fee on every $5 payment is 9% of it |

## What it costs

Assumptions, each to check before planning on it:
- a 64 GB dedicated server costs about $70 a month and holds 800 tradespaces, below the 1,800 above, to leave room for bursts and CPU
- the scout makes 30 calls a day, each about 6,000 tokens in and 600 out
- Haiku 5.5 costs $0.10 per million tokens read and $0.50 per million written
- card payments cost 2.9% plus $0.30

### Per user, per month

| Cost | Per user |
|---|---|
| Payment fee, paid monthly | $0.45 |
| Payment fee, paid yearly at $50 | $0.15 |
| AI, Haiku, about 900 calls | $0.65 |
| Server share | $0.09 |
| Redundancy: copied journal and spare servers | $0.04 |
| **Total, paid monthly** | **about $1.23** |

**That leaves about $3.77 of each $5.** The servers are the smallest cost. Payment fees and AI make up nine tenths of it.

### At different sizes

At least 3 servers in different places, about $300 a month of tools, and our own time not counted:

| Users | Revenue | Per-user costs | Servers | Tools | Profit |
|---|---|---|---|---|---|
| 100 | $500 | $123 | $210 | $300 | −$133 |
| about 140 | $700 | $172 | $210 | $300 | break-even |
| 1,000 | $5,000 | $1,230 | $210 | $300 | $3,260 |
| 10,000 | $50,000 | $12,300 | $1,120 | $1,500 | $35,080 |

The business can stand without outside funding. A few hundred users cover the costs, and after that most of each new $5 is profit.

### What could break it

1. **AI.** Sonnet 5.5 costs twenty times Haiku: 900 calls a month on Sonnet is $6 to $16, more than the plan. So the included AI is Haiku with a cap, well below the default model budget of 200 calls a day for each role in a sector ([agents](../docs/concepts/agents.mdx)).
2. **Too few per server.** At 200 tradespaces a server, not 800, the server share is $0.35. Still fine.
3. **Heavy users.** Large tests use CPU, so they queue, and the smallest plan has a test budget.
4. **Disputes.** A trading product will get "the bot lost my money". The journal is the evidence, which is one more reason it is the one record.

## What to find out

| Question | How | Decides |
|---|---|---|
| How much memory does one real thread take on each engine? | run `paper-dex` on QuickJS, StarlingMonkey and as Rust compiled to Wasm | the engine, and the per-thread limit |
| What does an idle tradespace really use? | boot one with three threads under Firecracker and read its memory after an hour | how many fit on a server |
| Does the binary run on Nanos unchanged? | boot it, trade on paper, restart, and reconcile | when the unikernel replaces Linux |
| How many tradespaces can one server's CPU carry? | 800 on one server, all on 1-minute bars, half with a shadow | the real number per server |
| Can a sleeping tradespace wake in time for its next bar? | save one with Firecracker's snapshot, and wake it on a timer | whether sleeping is safe |
| Do Blitz and GPUI work together? | build plan 13.1 | whether panels look the same in the desktop app |

## Sources

- [Firecracker](https://firecracker-microvm.github.io/): the VMs behind AWS Lambda, with snapshots and a balloon device.
- [Nanos](https://nanos.org/) and [Unikraft](https://unikraft.org/): unikernels that run ordinary programs.
- [HermitOS](https://hermit-os.org/): a unikernel written in Rust.
- [wasmtime](https://wasmtime.dev/) and [QuickJS](https://bellard.org/quickjs/): a WebAssembly runtime and a small JavaScript engine to embed.
- [Litestream](https://litestream.io/): SQLite copied continuously to object storage.
- [The thread UI plan](../docs/project/thread-ui-plan.mdx): how one panel runs on the web and in GPUI.
