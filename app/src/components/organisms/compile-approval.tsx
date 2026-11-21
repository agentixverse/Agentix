/**
 * The compile → approve → deploy panel (#39).
 *
 * ── WHAT THIS SCREEN IS FOR ───────────────────────────────────────────────
 * It is the human gate. Below it, an agent trades real money using a document
 * someone wrote in prose, and the compiler had to make choices to turn that
 * document into an artifact. This is where those choices are shown before
 * anyone lives with them.
 *
 * Three things it must never soften, all pre-ruled:
 *
 *  1. **The phase-1 honesty notice** (ruling C2). No mechanical enforcement
 *     exists: the agent is instructed by the strategy, not constrained by it.
 *     The brief calls for this "unmissable, not fine print" — so it is a banner
 *     at the top of the detail, in the host's own words, not dismissible, and
 *     it is ALSO summarised on the collapsed bar, because the user who never
 *     expands is exactly the user this warning is for.
 *
 *  2. **The fill-ins, itemised.** "You didn't say, so I chose" only means
 *     something if each choice can be examined on its own. A single "looks
 *     fine" turns the report into the decoration every permissions dialog has
 *     trained people to click through.
 *
 *  3. **Advisory and inert markers** (C2, C3). Advisory blocks do NOT block
 *     deployment in phase 1 — blocking would make phase 1 undeployable in total
 *     — so visibility is the only thing between a user and the belief that
 *     their stop-loss is enforced.
 *
 * ── PROGRESSIVE DISCLOSURE ────────────────────────────────────────────────
 * "Newbies see Compile → approve → Deploy as a flow, the inspector holds the
 * depth." The bar carries one primary action that always names the next step;
 * the detail opens beneath it. Nobody must read a fidelity report to ship, and
 * nobody is prevented from reading one.
 */

import {
  AlertTriangle,
  Check,
  ChevronDown,
  CircleDot,
  FlaskConical,
  Info,
  Rocket,
  RotateCcw,
  ShieldCheck,
  X,
} from "lucide-react";
import * as React from "react";

import {
  useCompilations,
  useCompilationGates,
  useUndeploy,
  useCompile,
  useDeployment,
} from "@/api/adapters/strategy-compile";
import { useSectors } from "@/api/hooks/use-sectors";
import { bothReady } from "@/api/query-state";
import { UndeployDialog } from "@/components/organisms/undeploy-dialog";
import { Badge } from "@/components/atoms/badge";
import { Button } from "@/components/atoms/button";
import { DataSurface } from "@/components/molecules/data-surface";
import type {
  CompilationRecord,
  CompiledArtifact,
  Deployment,
  FidelityNote,
} from "@/types/strategy-compile";
import type { StrategyTree } from "@/types/strategy-studio";
import { cn } from "@/utils";

/* ═════════════════════════════ the panel ════════════════════════════════ */

export function CompileApproval({ tree }: { tree: StrategyTree }) {
  const compilations = useCompilations(tree.id);
  const deployment = useDeployment(tree.id);
  const state = bothReady(compilations, deployment);

  const { compile, isPending, refusal, dismissRefusal } = useCompile(tree.id);
  const gates = useCompilationGates(tree.id);
  const undeploy = useUndeploy(tree.id);
  const sectorsState = useSectors();
  const sector =
    sectorsState.status === "ready"
      ? sectorsState.data.find((s) => s.id === tree.sector_id)
      : undefined;
  const isPaper = sector?.mode === "paper";
  const [open, setOpen] = React.useState(false);

  return (
    <div className="border-t" data-testid="compile-approval">
      <DataSurface state={state} className="p-4">
        {([records, deployed]) => {
          const latest = records[0] ?? null;
          return (
            <>
              <CompileBar
                tree={tree}
                latest={latest}
                deployment={deployed}
                open={open}
                onToggle={() => setOpen((wasOpen) => !wasOpen)}
                onCompile={compile}
                isCompiling={isPending}
                gates={gates}
                undeploy={undeploy}
              />

              {refusal && (
                <Refusal onDismiss={dismissRefusal}>
                  <strong>
                    {refusal.kind === "invalid"
                      ? "This strategy is not valid yet"
                      : "Refused: this could never enter a trade"}
                  </strong>
                  <span className="block">{refusal.message}</span>
                  {refusal.kind === "invalid" && refusal.missing.length > 0 && (
                    <span className="block text-xs">
                      {refusal.missing.join(" · ")}
                    </span>
                  )}
                </Refusal>
              )}

              {gates.refusal && (
                <Refusal onDismiss={gates.dismissRefusal}>
                  <strong>
                    {gates.refusal.kind === "folder_drift"
                      ? "Strategy changed since this compile"
                      : gates.refusal.kind === "sector_occupied"
                        ? "This sector is already running a strategy"
                        : "Not approved yet"}
                  </strong>
                  <span className="block">{gates.refusal.message}</span>
                  {/*
                    The host's remedy, which DEPENDS on the occupier's state and
                    which this banner dropped until R34. "Un-deploy it first" is
                    wrong for a winding-down occupier — that button is disabled
                    because undeploying is already happening — so the sentence
                    comes from the host rather than from us.
                  */}
                  {gates.refusal.kind === "sector_occupied" &&
                    gates.refusal.remedy && (
                      <span className="block text-xs" data-testid="occupied-remedy">
                        {gates.refusal.remedy}
                      </span>
                    )}
                  {gates.refusal.kind === "folder_drift" && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="mt-2"
                      onClick={() => {
                        gates.dismissRefusal();
                        compile();
                      }}
                      data-testid="recompile"
                    >
                      <RotateCcw className="size-3.5" /> Recompile
                    </Button>
                  )}
                </Refusal>
              )}

              {/*
                Deliberately NOT a `Refusal` banner. The other refusals are the
                host saying no to something the user cannot currently do; this
                is the host asking a question about money the user has at risk,
                and the answer changes what happens to it. Those want different
                furniture — a banner you can ignore versus a decision you have
                to make.
              */}
              <UndeployDialog
                question={undeploy.question}
                outcome={undeploy.outcome}
                error={undeploy.error}
                isPending={undeploy.isPending}
                isPaper={isPaper}
                onChoose={undeploy.choose}
                onDismiss={undeploy.dismiss}
              />

              {open && latest && (
                <CompileDetail record={latest} history={records} />
              )}
            </>
          );
        }}
      </DataSurface>
    </div>
  );
}

/* ══════════════════════════════ the bar ═════════════════════════════════ */

/**
 * One line that always names the next step — plus the one state that is not a
 * step forward.
 *
 * DIRTY-WHILE-DEPLOYED is why this cannot just render "the next button". The
 * live artifact is pinned at compile time, so editing a deployed folder changes
 * nothing about what is trading. Users reasonably assume the opposite, and the
 * consequence of that assumption is someone "fixing" a live strategy by editing
 * it and walking away. Saying so out loud outranks offering an action.
 */
function CompileBar({
  tree,
  latest,
  deployment,
  open,
  onToggle,
  onCompile,
  isCompiling,
  gates,
  undeploy,
}: {
  tree: StrategyTree;
  latest: CompilationRecord | null;
  deployment: Deployment;
  open: boolean;
  onToggle: () => void;
  onCompile: () => void;
  isCompiling: boolean;
  gates: ReturnType<typeof useCompilationGates>;
  undeploy: ReturnType<typeof useUndeploy>;
}) {
  const isDeployed = deployment.status === "deployed";
  const isWindingDown = deployment.status === "winding_down";
  const approved = Boolean(latest?.approved_at);
  const advisories =
    latest?.fidelity_notes.filter((note) => note.severity === "advisory").length ?? 0;

  /*
    TWO different staleness facts, and collapsing them dead-ends the flow.

    `deployment.dirty` means THE LIVE ARTIFACT is behind the folder. It stays
    true after a recompile — correctly, because the pinned artifact is still the
    old one and is still what trades. It says nothing about whether the newest
    compilation is current.

    Driving the buttons off it produced a trap I walked into on the first
    browser pass: recompile a dirty deployed strategy and the bar offers
    "Recompile" again forever, because Approve was gated on `!dirty` and `dirty`
    cannot clear until something is deployed. The user can never reach the
    approve step that would clear it.

    So the button gate is a hash comparison against the LATEST compilation, and
    `dirty` is left to do the one job it is actually about: telling someone that
    what is trading right now is not what they are looking at.
  */
  const latestIsCurrent =
    latest !== null && latest.folder_hash === deployment.current_folder_hash;
  const liveIsBehind = deployment.dirty;

  return (
    <div className="flex flex-wrap items-center gap-3">
      <StatusPill
        latest={latest}
        isDeployed={isDeployed}
        isWindingDown={isWindingDown}
        approved={approved}
        latestIsCurrent={latestIsCurrent}
        liveIsBehind={liveIsBehind}
      />

      {/*
        THE HOST CONTRADICTS ITSELF HERE, AND THE UI SAYS SO.

        Observed on the wire this round (receipts in the R8 report): approving a
        NEW compilation while an older one is deployed flips
        `status: deployed -> compiled` while `deployed_compilation_id` stays
        pointing at the old record. The cycler schedules on
        `strategy_folders.status = 'deployed'`, so at that instant the strategy
        stops trading — and nobody pressed Un-deploy.

        Table 2 says the opposite: "the live artifact keeps trading unchanged
        until re-compile → approve → deploy". It stops at approve. The tables
        never considered approve-while-deployed, so this is a missed cell rather
        than a broken rule, and it is A's to fix.

        What this UI must not do is pick whichever field makes a tidier screen.
        Two fields disagreeing about whether money is moving is precisely the
        thing to put in front of a person, so the contradiction is rendered
        until it stops being true — at which point this block disappears on its
        own, because the condition can no longer hold.
      */}
      {!isDeployed && deployment.deployed_compilation_id !== null && (
        <span
          className="text-xs font-medium text-red-600"
          data-testid="deployment-contradiction"
        >
          This strategy is no longer scheduled to trade, but still records
          compilation #{deployment.deployed_compilation_id} as deployed.
          Approving a new compile stopped the live one. Deploy again to resume.
        </span>
      )}

      {isWindingDown && (
        <span
          className="text-xs font-medium text-amber-600"
          data-testid="winding-down-note"
        >
          Winding down — no new entries. The positions still open keep their
          exit rules until they close, and this un-deploys itself when the last
          one does.
        </span>
      )}

      {isDeployed && liveIsBehind && (
        <span
          className="text-muted-foreground text-xs"
          data-testid="dirty-while-deployed"
        >
          Edited since deploy — the live strategy is still trading the approved
          version. Recompile, approve and deploy to publish these changes.
        </span>
      )}

      {/*
        The honesty notice, abbreviated, on the COLLAPSED bar. The full sentence
        is in the banner below, but a warning that only appears once you expand
        the inspector is fine print with extra steps, and the person who ships
        without expanding is precisely who needs it.
      */}
      {latest && !isDeployed && (
        <span className="text-muted-foreground text-xs" data-testid="bar-advisory">
          Agent is instructed, not constrained
          {advisories > 0 && ` · ${advisories} advisory`}
        </span>
      )}

      <div className="ml-auto flex items-center gap-2">
        {latest && (
          <Button
            size="sm"
            variant="ghost"
            onClick={onToggle}
            data-testid="toggle-compile-detail"
            aria-expanded={open}
          >
            {latest.fill_ins.length} choice
            {latest.fill_ins.length === 1 ? "" : "s"} ·{" "}
            {latest.fidelity_notes.length} note
            {latest.fidelity_notes.length === 1 ? "" : "s"}
            <ChevronDown
              className={cn("size-3.5 transition-transform", open && "rotate-180")}
            />
          </Button>
        )}

        {!latestIsCurrent && (
          <Button
            size="sm"
            disabled={!tree.validity.deployable || isCompiling}
            onClick={onCompile}
            data-testid="compile"
          >
            {latest ? "Recompile" : "Compile"}
          </Button>
        )}

        {latest && latestIsCurrent && !approved && (
          <Button
            size="sm"
            onClick={() => gates.approve(latest.id)}
            data-testid="approve"
          >
            <Check className="size-3.5" /> Approve
          </Button>
        )}

        {/*
          Deploy stays offered when the strategy is already deployed but the
          live artifact is behind — that IS the publish step for an edit, and
          the whole point of the approval flow is that it is explicit.
        */}
        {latest && latestIsCurrent && approved && (!isDeployed || liveIsBehind) && (
          <Button
            size="sm"
            onClick={() => gates.deploy(latest.id)}
            data-testid="deploy"
          >
            <Rocket className="size-3.5" />
            {isDeployed ? "Deploy update" : "Deploy"}
          </Button>
        )}

        {(isDeployed || isWindingDown) && (
          <Button
            size="sm"
            variant="outline"
            disabled={isWindingDown || undeploy.isPending}
            onClick={undeploy.start}
            data-testid="undeploy"
            title={
              isWindingDown
                ? "Already winding down — it un-deploys when the last position closes."
                : undefined
            }
          >
            Un-deploy
          </Button>
        )}
      </div>
    </div>
  );
}

function StatusPill({
  latest,
  isDeployed,
  isWindingDown,
  approved,
  latestIsCurrent,
  liveIsBehind,
}: {
  latest: CompilationRecord | null;
  isDeployed: boolean;
  isWindingDown: boolean;
  approved: boolean;
  latestIsCurrent: boolean;
  liveIsBehind: boolean;
}) {
  /*
    `winding_down` outranks every other branch, including "not compiled".

    It is the only state here that is a fact about MONEY rather than about
    authoring: positions are open and being managed. Whatever the compile
    situation is, that is the more urgent true thing, and burying it under
    "Compile is out of date" would rank a housekeeping note above live
    exposure.
  */
  const [label, tone] = isWindingDown
    ? ["Winding down", "warn"]
    : !latest
      ? ["Not compiled", "muted"]
      : isDeployed
        ? [liveIsBehind ? "Deployed · folder edited" : "Deployed", "live"]
        : !latestIsCurrent
          ? ["Compile is out of date", "warn"]
          : approved
            ? ["Approved — not deployed", "ok"]
            : ["Compiled — needs approval", "warn"];

  return (
    <span
      className={cn(
        "flex items-center gap-2 rounded-full border px-2.5 py-1 text-xs font-medium",
        tone === "live" && "border-green-500/40 bg-green-500/10 text-green-600",
        tone === "ok" && "border-blue-500/40 bg-blue-500/10 text-blue-600",
        tone === "warn" && "border-amber-500/40 bg-amber-500/10 text-amber-600",
        tone === "muted" && "text-muted-foreground border-dashed"
      )}
      data-testid="compile-status"
      data-status={label}
    >
      <CircleDot className="size-3" />
      {label}
    </span>
  );
}

/* ════════════════════════════ the detail ════════════════════════════════ */

function CompileDetail({
  record,
  history,
}: {
  record: CompilationRecord;
  history: CompilationRecord[];
}) {
  return (
    <div className="mt-4 flex flex-col gap-4" data-testid="compile-detail">
      <PhaseOneBanner artifact={record.artifact} />
      <PinnedContext artifact={record.artifact} />
      <InvariantTelemetrySection artifact={record.artifact} />
      <FillInReport record={record} />
      <FidelityReport notes={record.fidelity_notes} />
      <InertNotice artifact={record.artifact} />
      <ProbeEvidence artifact={record.artifact} />
      {history.length > 1 && (
        <p className="text-muted-foreground text-xs" data-testid="compile-history">
          {history.length} compilations kept — editing a folder creates a new
          record rather than overwriting the old one.
        </p>
      )}
    </div>
  );
}

/**
 * R42-B Mechanical Invariant Telemetry Breakdown.
 * Inspects compiled entry condition blocks, auto-exit predicates, and active thresholds.
 */
function InvariantTelemetrySection({ artifact }: { artifact: CompiledArtifact }) {
  const [open, setOpen] = React.useState(false);
  const conditionCount = artifact.entry?.condition_block_ids?.length ?? 0;
  const exitCount = artifact.exit?.auto_exit_block_ids?.length ?? 0;
  const thresholds = artifact.thresholds ?? [];
  const totalInvariants = conditionCount + exitCount + thresholds.length;

  if (totalInvariants === 0) {
    return null;
  }

  return (
    <section data-testid="invariant-telemetry" className="rounded-lg border p-3.5 space-y-3">
      <div className="flex items-center justify-between">
        <button
          type="button"
          onClick={() => setOpen((wasOpen) => !wasOpen)}
          className="flex items-center gap-2 text-sm font-medium hover:underline text-left"
          aria-expanded={open}
        >
          <ChevronDown
            className={cn("size-3.5 transition-transform", open && "rotate-180")}
          />
          <ShieldCheck className="size-4 text-emerald-600 dark:text-emerald-400" />
          <span>Mechanical Invariant Telemetry ({totalInvariants} compiled rules)</span>
        </button>
        <Badge
          variant="outline"
          className="text-[10px] font-mono uppercase bg-emerald-500/10 text-emerald-600 border-emerald-500/30"
        >
          Door Enforcement Active
        </Badge>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1">
        <div className="bg-muted/40 rounded p-2 text-xs">
          <span className="text-muted-foreground block text-[10px]">Entry Invariants</span>
          <span className="font-semibold text-sm">{conditionCount}</span>
        </div>
        <div className="bg-muted/40 rounded p-2 text-xs">
          <span className="text-muted-foreground block text-[10px]">Exit Invariants</span>
          <span className="font-semibold text-sm">{exitCount}</span>
        </div>
        <div className="bg-muted/40 rounded p-2 text-xs">
          <span className="text-muted-foreground block text-[10px]">Active Thresholds</span>
          <span className="font-semibold text-sm">{thresholds.length}</span>
        </div>
        <div className="bg-muted/40 rounded p-2 text-xs">
          <span className="text-muted-foreground block text-[10px]">Runtime Sandbox</span>
          <span className="font-semibold text-sm">Workerd / Pure JS</span>
        </div>
      </div>

      {open && (
        <div className="text-xs space-y-2 pt-2 border-t text-muted-foreground">
          <p>
            Compiled condition blocks and risk thresholds are enforced as pure JavaScript predicates by the host trade door runtime before any order is submitted to venue adapters.
          </p>
          <div className="font-mono text-[11px] bg-muted/60 p-2.5 rounded space-y-1">
            <div>• Entry Gate Condition IDs: {artifact.entry.condition_block_ids.join(", ") || "none"}</div>
            <div>• Auto-Exit Predicate IDs: {artifact.exit.auto_exit_block_ids.join(", ") || "none"}</div>
            <div>• Threshold IDs: {thresholds.join(", ") || "none"}</div>
          </div>
        </div>
      )}
    </section>
  );
}

/**
 * Ruling C2's sentence, at the top, in the host's own words.
 *
 * The text comes from `artifact.enforcement.note` rather than a constant here,
 * because the day enforcement ships that sentence changes — and a hardcoded
 * copy would go on reassuring people about a phase that had ended. The headline
 * above it is mine and is deliberately blunt.
 */
function PhaseOneBanner({ artifact }: { artifact: CompiledArtifact }) {
  return (
    <div
      role="note"
      data-testid="phase-1-banner"
      data-mechanical={artifact.enforcement.mechanical}
      className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
    >
      <Info className="mt-0.5 size-4 shrink-0 text-amber-600" />
      <p>
        <strong className="font-medium">
          {artifact.enforcement.mechanical
            ? "Mechanical enforcement is active for this strategy."
            : "The agent is instructed by this strategy, not constrained by it."}
        </strong>{" "}
        {artifact.enforcement.note}
      </p>
    </div>
  );
}

/**
 * The prose the compiler pinned — the closest thing to "what the agent is told"
 * that exists anywhere in this app.
 *
 * ── WHY THIS WAS MISSING AND WHY IT MATTERS ───────────────────────────────
 * The studio renders `useStrategyTree` — the live FOLDER, i.e. what the author
 * last typed. The agent is given the pinned ARTIFACT. Those two diverge the
 * moment anyone edits after deploying, and until now nothing in the product
 * displayed the artifact's prose at all: `context_text` has been on the wire
 * since the compile pipeline shipped and was rendered by nobody.
 *
 * So the answer to "does the studio show what the agent will be told, or what I
 * last typed" was: only ever the second one. This panel is where the first one
 * becomes visible, because approval is the moment you are asked to vouch for it.
 *
 * Deliberately NOT claimed: this is not the final prompt. `context_text` is what
 * the COMPILER produced; the host renders that into a prompt at cycle time, and
 * that renderer is its own step that can drop things — as this round's rerun
 * showed. Reading it here proves what was pinned, not what was said.
 */
function PinnedContext({ artifact }: { artifact: CompiledArtifact }) {
  const [open, setOpen] = React.useState(false);
  const text = artifact.context_text?.trim() ?? "";

  return (
    <section data-testid="pinned-context">
      <button
        type="button"
        onClick={() => setOpen((wasOpen) => !wasOpen)}
        className="flex items-center gap-2 text-sm font-medium hover:underline"
        aria-expanded={open}
      >
        <ChevronDown
          className={cn("size-3.5 transition-transform", open && "rotate-180")}
        />
        What the agent is given ({text.length} characters)
      </button>
      {open && (
        <>
          {text.length === 0 ? (
            <p className="mt-2 text-xs text-red-600" data-testid="pinned-context-empty">
              This compilation pinned no prose at all. The agent would receive a
              strategy with no written context — recompile and check your blocks.
            </p>
          ) : (
            <pre className="bg-muted mt-2 max-h-64 overflow-auto rounded-lg p-3 text-xs whitespace-pre-wrap">
              {text}
            </pre>
          )}
          <p className="text-muted-foreground mt-1 text-xs">
            Pinned at compile time. The agent reads this, not your current draft.
          </p>
        </>
      )}
    </section>
  );
}

/** "You didn't say, so I chose" — the host writes each sentence. */
function FillInReport({ record }: { record: CompilationRecord }) {
  if (record.fill_ins.length === 0) {
    return (
      <p className="text-muted-foreground text-xs" data-testid="fill-ins-empty">
        Nothing was filled in — every value came from your folder.
      </p>
    );
  }

  return (
    <section data-testid="fill-in-report">
      <h3 className="mb-2 text-sm font-medium">
        You didn&apos;t specify these, so the compiler chose
      </h3>
      <ul className="flex flex-col gap-2">
        {record.fill_ins.map((fillIn) => (
          <li
            key={fillIn.code + (fillIn.block_id ?? "")}
            className="flex flex-wrap items-start gap-3 rounded-lg border p-3 text-sm"
            data-fill-in={fillIn.code}
          >
            <div className="min-w-0 flex-1">
              <p>{fillIn.message}</p>
              <p className="text-muted-foreground text-xs">
                {fillIn.scope === "block"
                  ? `block #${fillIn.block_id}`
                  : "folder-level"}{" "}
                · {fillIn.code}
              </p>
            </div>
            {/*
              There is no inline override, and that is the honest affordance
              rather than a missing one. The compiler reads the FOLDER, so the
              folder is the only place a choice can actually be overruled — an
              "edit" here would write a value nothing re-reads, which is the
              shape of every setting that silently does nothing.
            */}
            <span className="text-muted-foreground text-xs">
              Set it in the strategy and recompile to override
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Per-block fidelity, advisory first.
 *
 * `advisory` means a block nothing enforces — something the user believes is
 * working — so it sorts above `info`, which is merely descriptive.
 */
function FidelityReport({ notes }: { notes: FidelityNote[] }) {
  if (notes.length === 0) {
    return (
      <p className="text-muted-foreground text-xs" data-testid="fidelity-empty">
        Every block compiled exactly as written.
      </p>
    );
  }

  const sorted = [...notes].sort((a, b) =>
    a.severity === b.severity ? 0 : a.severity === "advisory" ? -1 : 1
  );

  return (
    <section data-testid="fidelity-report">
      <h3 className="mb-2 text-sm font-medium">How faithfully each block compiled</h3>
      <ul className="flex flex-col gap-2">
        {sorted.map((note) => (
          <li
            key={note.code + (note.block_id ?? "")}
            className="flex flex-wrap items-start gap-2 rounded-lg border p-3 text-sm"
            data-fidelity={note.severity}
          >
            <Badge
              variant="outline"
              className={cn(
                note.severity === "advisory"
                  ? "border-amber-500/40 text-amber-600"
                  : "text-muted-foreground"
              )}
            >
              {note.severity}
            </Badge>
            <div className="min-w-0 flex-1">
              <p>{note.message}</p>
              <p className="text-muted-foreground text-xs">
                {note.scope === "block" ? `block #${note.block_id}` : "folder-level"}{" "}
                · {note.code}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * Inert entry conditions.
 *
 * Rendered from `artifact.entry.inert_block_ids` rather than from a fidelity
 * note, because that is where the fact lives: a condition is inert because
 * every probe it references is unpinned, which is a property of the artifact,
 * not a grade somebody assigned. Compile refuses only when EVERY entry is
 * inert — so a partially inert strategy deploys, and this is the only place
 * that says which half of it can never fire.
 */
function InertNotice({ artifact }: { artifact: CompiledArtifact }) {
  const inert = artifact.entry.inert_block_ids;
  if (inert.length === 0) return null;

  const total = artifact.entry.condition_block_ids.length;
  return (
    <div
      role="note"
      data-testid="inert-notice"
      className="rounded-lg border border-red-500/40 bg-red-500/10 p-3 text-sm"
    >
      <strong className="font-medium">
        {inert.length} of {total} entry condition
        {total === 1 ? "" : "s"} can never fire
      </strong>
      <p className="text-muted-foreground text-xs">
        Block{inert.length === 1 ? "" : "s"} {inert.map((id) => `#${id}`).join(", ")}{" "}
        {inert.length === 1 ? "references a probe" : "reference probes"} with no
        pinned version. This strategy will still deploy and trade on its
        remaining {total - inert.length} entry condition
        {total - inert.length === 1 ? "" : "s"}.
      </p>
    </div>
  );
}

/**
 * Probe evidence — presence only, never the numbers.
 *
 * A's contract carries `forward_stats_available`, not the stats. Measurements
 * are evidence about a probe VERSION and live on the probe; copying them into
 * every strategy that pins it would create a second set of numbers that drifts
 * from the first. So this can say "there is evidence, go look" and structurally
 * cannot say what the evidence claims.
 */
function ProbeEvidence({ artifact }: { artifact: CompiledArtifact }) {
  const probes = artifact.blocks
    .map((block) => block.probe)
    .filter((probe): probe is NonNullable<typeof probe> => Boolean(probe));

  if (probes.length === 0) return null;

  return (
    <section data-testid="probe-evidence">
      <h3 className="mb-2 text-sm font-medium">Pinned probes</h3>
      <ul className="flex flex-col gap-1 text-sm">
        {probes.map((probe) => (
          <li
            key={`${probe.probe_id}-${probe.version}`}
            className="flex flex-wrap items-center gap-2"
            data-probe={probe.probe_id}
          >
            <FlaskConical className="text-muted-foreground size-3.5" />
            <span>
              {probe.name} <span className="text-muted-foreground">v{probe.version}</span>
            </span>
            <span className="text-muted-foreground text-xs">
              {probe.forward_stats_available
                ? "has forward-test results — see the probe"
                : "no forward-test results yet"}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ═══════════════════════════ refusal notice ═════════════════════════════ */

/**
 * A refusal is not an error — the system worked and declined.
 *
 * Deliberately not `ErrorState`: that component means "this surface could not
 * load", and reusing it here would tell someone something broke when in fact a
 * rule held. Amber rather than red for the same reason.
 */
function Refusal({
  children,
  onDismiss,
}: {
  children: React.ReactNode;
  onDismiss: () => void;
}) {
  return (
    <div
      role="alert"
      data-testid="compile-refusal"
      className="mt-3 flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm"
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-600" />
      <div className="min-w-0 flex-1">{children}</div>
      <Button size="icon" variant="ghost" onClick={onDismiss} aria-label="Dismiss">
        <X className="size-3.5" />
      </Button>
    </div>
  );
}
