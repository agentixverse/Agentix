import * as React from "react";
import { Link } from "@tanstack/react-router";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Code2,
  ExternalLink,
  Layers,
  OctagonX,
  Plus,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from "lucide-react";

import { getApiErrorMessage } from "@/api/client";
import type { HostDeployment } from "@/api/hooks/use-deployments";
import type { MissionRow } from "@/api/hooks/use-trades";
import {
  saveGroupRequest,
  templateChatRequest,
  useOrderSchema,
  type CheckAnswer,
} from "@/api/hooks/use-templates";
import type { JournalRow } from "@/api/hooks/use-tests";
import { closeRequest, killRequest, stopRequest } from "@/api/hooks/use-trades";
import type { Orb } from "@/types/orb";
import type { ThreadRelease } from "@/api/hooks/use-thread-registry";
import { cn } from "@/utils";

import { deploymentChatRequest } from "./api-extra";
import {
  SPOT_ORDER_TYPES,
  decodeSourceRef,
  describeNode,
  encodeSourceRef,
  extractSpotInput,
  isCombinator,
  isMoneyTool,
  nodeReferences,
  primaryOrbCapability,
  removeNodeFromDoc,
  updateNodeInDoc,
  walkStrategyTree,
  type BuilderMode,
  type BuilderNav,
  type BuilderTab,
  type SpotOrderType,
  type StrategyDoc,
  type StrategyNode,
  type StrategyRoom,
  type StrategyUse,
  type TimeInForce,
} from "./types";

const TABS: { id: BuilderTab; label: string }[] = [
  { id: "details", label: "Details" },
  { id: "reads", label: "Reads" },
  { id: "affects", label: "Affects" },
  { id: "activity", label: "Activity" },
  { id: "chat", label: "Chat" },
];

const PANEL_EASE = [0.23, 1, 0.32, 1] as const;

export function LiveDetailsPanel({
  doc,
  onChangeDoc,
  mode,
  nav,
  check,
  sectorId,
  templateId,
  deployment,
  orbs,
  selectedOrbId,
  onSelectOrb,
  threads,
  missions,
  journal,
  onRefreshLive,
}: {
  doc: StrategyDoc;
  onChangeDoc: (next: StrategyDoc) => void;
  mode: BuilderMode;
  nav: BuilderNav;
  check: CheckAnswer | null;
  sectorId?: number;
  templateId?: number;
  deployment: HostDeployment | null;
  orbs: Orb[];
  selectedOrbId?: number;
  onSelectOrb: (orbId: number) => void;
  threads: ThreadRelease[];
  missions: MissionRow[];
  journal: JournalRow[];
  onRefreshLive: () => void;
}) {
  const { search } = nav;
  const panelKey =
    search.mission != null
      ? `mission-${search.mission}`
      : search.source
        ? `source-${search.source}`
        : search.block
          ? `block-${search.block}`
          : "overview";

  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.div
        key={panelKey}
        initial={{ opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -4 }}
        transition={{ duration: 0.14, ease: PANEL_EASE }}
        className="h-full"
      >
        {search.mission != null ? (
          <LiveMissionPanel
            missionId={search.mission}
            missions={missions}
            sectorId={sectorId}
            journal={journal}
            nav={nav}
            onRefreshLive={onRefreshLive}
          />
        ) : search.source ? (
          <LiveSourcePanel
            sourceKey={search.source}
            doc={doc}
            onChangeDoc={onChangeDoc}
            threads={threads}
            nav={nav}
          />
        ) : search.block ? (
          <LiveBlockPanel
            blockId={search.block}
            doc={doc}
            onChangeDoc={onChangeDoc}
            mode={mode}
            nav={nav}
            check={check}
            sectorId={sectorId}
            templateId={templateId}
            deployment={deployment}
            journal={journal}
          />
        ) : (
          <LiveOverviewPanel
            doc={doc}
            onChangeDoc={onChangeDoc}
            orbs={orbs}
            selectedOrbId={selectedOrbId}
            onSelectOrb={onSelectOrb}
            sectorId={sectorId}
            templateId={templateId}
            deployment={deployment}
            journal={journal}
            nav={nav}
          />
        )}
      </motion.div>
    </AnimatePresence>
  );
}

// ── Key-Value CEL Map Editor (`let.values`, `set.values`, `state`) ──────────────────────────────

function CelMapEditor({
  label,
  prefix = "",
  map,
  onChange,
  placeholderKey = "name",
  placeholderExpr = "0.0",
}: {
  label: string;
  prefix?: string;
  map: Record<string, string>;
  onChange: (next: Record<string, string> | undefined) => void;
  placeholderKey?: string;
  placeholderExpr?: string;
}) {
  const [newKey, setNewKey] = React.useState("");
  const [newExpr, setNewExpr] = React.useState("");
  const entries = Object.entries(map);

  const updateKey = (k: string, expr: string) => {
    onChange({ ...map, [k]: expr });
  };

  const removeKey = (k: string) => {
    const next = { ...map };
    delete next[k];
    onChange(Object.keys(next).length > 0 ? next : undefined);
  };

  const addEntry = () => {
    const k = newKey.trim();
    if (!k) return;
    onChange({ ...map, [k]: newExpr.trim() || placeholderExpr });
    setNewKey("");
    setNewExpr("");
  };

  return (
    <div className="space-y-2.5 rounded-xl bg-muted/30 p-3.5 ring-1 ring-inset ring-border/70 dark:bg-black/20">
      <div className="font-mono text-[10px] font-semibold tracking-[0.12em] text-muted-foreground/85 uppercase">
        {label}
      </div>
      {entries.length === 0 ? (
        <div className="text-[11.5px] text-muted-foreground">None declared.</div>
      ) : (
        <div className="space-y-2">
          {entries.map(([k, expr]) => (
            <div key={k} className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] font-semibold text-foreground">
                  {prefix}
                  {k}
                </span>
                <button
                  type="button"
                  onClick={() => removeKey(k)}
                  className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-destructive active:scale-[0.95]"
                  aria-label={`Remove ${k}`}
                >
                  <Trash2 className="size-3" />
                </button>
              </div>
              <input
                value={expr}
                onChange={(e) => updateKey(k, e.target.value)}
                className="w-full rounded-lg border border-border/80 bg-background px-2.5 py-1.5 font-mono text-[11px] outline-none transition-colors focus:border-primary"
              />
            </div>
          ))}
        </div>
      )}
      <div className="flex items-center gap-1.5 pt-1">
        <input
          value={newKey}
          onChange={(e) => setNewKey(e.target.value)}
          placeholder={placeholderKey}
          className="w-24 rounded-lg border border-border/80 bg-background px-2 py-1 font-mono text-[11px] outline-none transition-colors focus:border-primary"
        />
        <input
          value={newExpr}
          onChange={(e) => setNewExpr(e.target.value)}
          placeholder={placeholderExpr}
          className="min-w-0 flex-1 rounded-lg border border-border/80 bg-background px-2 py-1 font-mono text-[11px] outline-none transition-colors focus:border-primary"
        />
        <button
          type="button"
          onClick={addEntry}
          disabled={!newKey.trim()}
          className="grid size-7 shrink-0 place-items-center rounded-lg border border-border/80 bg-card transition-[background-color,transform] duration-150 hover:bg-muted active:scale-[0.95] disabled:opacity-40"
          aria-label="Add entry"
        >
          <Plus className="size-3.5" />
        </button>
      </div>
    </div>
  );
}

// ── Node Inspector (`agentix: 2` 9-primitive editor) ────────────────────────────────────────────

function LiveBlockPanel({
  blockId,
  doc,
  onChangeDoc,
  nav,
  check,
  sectorId,
  templateId,
  deployment,
  journal,
}: {
  blockId: string;
  doc: StrategyDoc;
  onChangeDoc: (next: StrategyDoc) => void;
  mode: BuilderMode;
  nav: BuilderNav;
  check: CheckAnswer | null;
  sectorId?: number;
  templateId?: number;
  deployment: HostDeployment | null;
  journal: JournalRow[];
}) {
  const flat = React.useMemo(() => walkStrategyTree(doc.tree), [doc.tree]);
  const parsed = flat.find((p) => p.id === blockId);
  const tab = nav.search.tab ?? "details";

  const n = parsed?.node;
  const isTradeCall = n?.kind === "call" && Boolean(n.tool?.endsWith(".trade"));
  const isCloseCall = n?.kind === "call" && Boolean(n.tool?.endsWith(".close"));
  const toolHandle = n?.tool?.split(".")[0];
  const toolUse = toolHandle ? doc.uses[toolHandle] : undefined;
  const orbName = toolUse && "orb" in toolUse ? toolUse.orb : undefined;
  const spotInput = n ? extractSpotInput(n) : undefined;
  const orderTypeNow = isTradeCall && spotInput ? String(spotInput.type ?? "market") : undefined;
  const orderSchemaQuery = useOrderSchema(orbName, "spot", orderTypeNow);
  const orderSchema = orderSchemaQuery.data;

  const [rawInputText, setRawInputText] = React.useState("");
  const [rawInputError, setRawInputError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (n?.kind === "call") {
      setRawInputText(JSON.stringify(n.input ?? {}, null, 2));
      setRawInputError(null);
    }
  }, [parsed?.id, n?.kind, n?.input]);

  if (!parsed || !n) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-[13px] text-muted-foreground">
        <div>Node &ldquo;{blockId}&rdquo; not found in this strategy.</div>
        <button
          type="button"
          onClick={() => nav.go({ block: undefined })}
          className="rounded-lg border px-3 py-1 text-xs font-semibold text-foreground hover:bg-muted"
        >
          Back to overview
        </button>
      </div>
    );
  }

  const refusals = (check?.refusals ?? []).filter(
    (r) =>
      r.block === parsed.number ||
      r.block === parsed.id ||
      r.pointer === parsed.pointer ||
      r.pointer.startsWith(`${parsed.pointer}/`),
  );
  const refs = nodeReferences(n, doc);
  const totalRefs = refs.uses.length + refs.inputs.length + refs.rooms.length;
  const blockJournal = journal
    .filter((j) => j.content.block === parsed.number || j.content.id === parsed.id)
    .slice(-20)
    .reverse();

  const roomKeys = Object.keys(doc.rooms ?? {});
  const moneyCall = n.kind === "call" && isMoneyTool(n.tool);

  const patchNode = (patch: Partial<StrategyNode>) => {
    onChangeDoc(updateNodeInDoc(doc, parsed.id, (cur) => ({ ...cur, ...patch })));
  };

  const patchSpotField = (fieldPatch: Record<string, unknown>) => {
    onChangeDoc(
      updateNodeInDoc(doc, parsed.id, (cur) => {
        const curInput = cur.input ?? {};
        const curSpot =
          curInput.spot && typeof curInput.spot === "object"
            ? (curInput.spot as Record<string, unknown>)
            : {};
        const nextSpot: Record<string, unknown> = { ...curSpot, ...fieldPatch };
        for (const [k, v] of Object.entries(nextSpot)) {
          if (v === undefined) delete nextSpot[k];
        }
        return { ...cur, input: { ...curInput, spot: nextSpot } };
      }),
    );
  };

  const protectionForNode = (check?.protection ?? []).find(
    (p) => p.entry_block === parsed.number || p.entry_block === parsed.id,
  );

  return (
    <div className="flex h-full flex-col" data-testid="live-details-panel">
      <div className="border-b border-border/60 px-4 pt-3 pb-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => nav.go({ block: undefined })}
            className="inline-flex cursor-pointer items-center gap-1 font-mono text-[10.5px] text-muted-foreground transition-colors hover:text-foreground"
            aria-label="Back to strategy"
          >
            <ArrowLeft className="size-3" /> Strategy
          </button>
          <div className="flex items-center gap-1">
            {doc.tree.id !== parsed.id ? (
              <button
                type="button"
                onClick={() => {
                  onChangeDoc(removeNodeFromDoc(doc, parsed.id));
                  nav.go({ block: undefined });
                }}
                title="Delete node"
                aria-label="Delete node"
                data-testid="delete-node-button"
                className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive active:scale-[0.95]"
              >
                <Trash2 className="size-3.5" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => nav.go({ block: undefined })}
              className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:scale-[0.95]"
              aria-label="close"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>
        <div className="flex items-center gap-2 font-mono text-[10.5px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-foreground tabular-nums">
            {parsed.number}
          </span>
          <span className="text-primary">{n.kind}</span>
          <span className="text-muted-foreground/40">·</span>
          <span className="truncate text-[10.5px] tracking-normal normal-case">{parsed.id}</span>
        </div>
        <div className="mt-1.5 font-outfit text-[15px] leading-snug font-medium text-foreground">
          {describeNode(n)}
        </div>
      </div>

      {/* Recessed tab bar matching orbs/$orbId.tsx */}
      <div
        className="flex items-center gap-4 border-b border-border/60 bg-muted/35 px-5 dark:bg-black/20"
        role="tablist"
      >
        {TABS.map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => nav.go({ tab: t.id })}
              className={cn(
                "relative -mb-px cursor-pointer py-2.5 text-[12px] transition-colors",
                active
                  ? "font-semibold text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-primary"
                  : "font-medium text-muted-foreground/80 hover:text-foreground",
              )}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-[12.5px]">
        {tab === "details" ? (
          <div className="space-y-3">
            {refusals.map((r, idx) => (
              <div
                key={`${r.code}-${idx}`}
                className="flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-500/[0.06] px-3 py-2.5 text-[12px] text-red-700 dark:text-red-300"
              >
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <div>
                  <div className="font-mono text-[10.5px] font-semibold">{r.code}</div>
                  <div className="mt-0.5 leading-snug">{r.reason}</div>
                </div>
              </div>
            ))}

            <label className="block space-y-1">
              <span className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">
                Title
              </span>
              <input
                value={n.title ?? ""}
                onChange={(e) => patchNode({ title: e.target.value || undefined })}
                className="w-full rounded-lg border bg-background px-2.5 py-1.5 text-[12.5px] outline-none focus:border-primary"
              />
            </label>

            {/* `watch` room trigger */}
            {n.kind === "watch" ? (
              <label className="block space-y-1">
                <span className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">
                  On room (`on`)
                </span>
                <select
                  value={n.on ?? ""}
                  onChange={(e) => patchNode({ on: e.target.value })}
                  className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-mono text-[12px] outline-none focus:border-primary"
                >
                  {roomKeys.length === 0 ? <option value={n.on ?? ""}>{n.on ?? "—"}</option> : null}
                  {roomKeys.map((rk) => (
                    <option key={rk} value={rk}>
                      {rk}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            {/* Condition (`if`) on `wait`, `if`, and `watch` */}
            {n.kind === "wait" || n.kind === "if" || n.kind === "watch" ? (
              <label className="block space-y-1">
                <span className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">
                  Condition (`if` CEL){n.kind === "watch" ? " — optional" : ""}
                </span>
                <textarea
                  rows={3}
                  value={n.if ?? ""}
                  onChange={(e) => patchNode({ if: e.target.value || undefined })}
                  placeholder={n.kind === "watch" ? "Run on every message if blank…" : "bars.body[0].close > target"}
                  className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-mono text-[11.5px] outline-none focus:border-primary"
                />
              </label>
            ) : null}

            {/* `wait` optional commit */}
            {n.kind === "wait" ? (
              <label className="flex cursor-pointer items-center gap-2 text-[12px]">
                <input
                  type="checkbox"
                  checked={!!n.commit}
                  onChange={(e) => patchNode({ commit: e.target.checked || undefined })}
                  className="accent-primary"
                />
                <span>Explicit commit barrier (`commit: true`)</span>
              </label>
            ) : null}

            {/* `let` lexical bindings */}
            {n.kind === "let" ? (
              <CelMapEditor
                label="Lexical bindings (`values`)"
                map={n.values ?? {}}
                onChange={(next) => patchNode({ values: next ?? {} })}
                placeholderKey="risk"
                placeholderExpr="risk_atr * atr"
              />
            ) : null}

            {/* `set` state mutations */}
            {n.kind === "set" ? (
              <CelMapEditor
                label="State mutations (`values`)"
                prefix="state."
                map={n.values ?? {}}
                onChange={(next) => patchNode({ values: next ?? {} })}
                placeholderKey="high_water"
                placeholderExpr="max(state.high_water, bars.body[0].close)"
              />
            ) : null}

            {/* Combinator `each` & `state` */}
            {isCombinator(n.kind) ? (
              <>
                <label className="block space-y-1">
                  <span className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">
                    Per-asset loop (`each`)
                  </span>
                  <select
                    value={n.each ?? ""}
                    onChange={(e) => patchNode({ each: e.target.value || undefined })}
                    className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-mono text-[12px] outline-none focus:border-primary"
                  >
                    <option value="">None (single instance)</option>
                    {roomKeys.map((rk) => (
                      <option key={rk} value={rk}>
                        {rk}
                      </option>
                    ))}
                  </select>
                </label>

                <CelMapEditor
                  label="Scoped mutable accumulators (`state`)"
                  prefix="state."
                  map={n.state ?? {}}
                  onChange={(next) => patchNode({ state: next })}
                  placeholderKey="high_water"
                  placeholderExpr="entry.price"
                />
              </>
            ) : null}

            {/* `call` leaf inspector */}
            {n.kind === "call" ? (
              <div className="space-y-3">
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-[10.5px] font-semibold text-muted-foreground uppercase">
                      Tool
                    </span>
                    <input
                      value={n.tool ?? ""}
                      onChange={(e) => patchNode({ tool: e.target.value })}
                      className="w-full rounded-lg border bg-background px-2 py-1 font-mono text-[11.5px] outline-none focus:border-primary"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10.5px] font-semibold text-muted-foreground uppercase">
                      Bind output (`as`)
                    </span>
                    <input
                      value={n.as ?? ""}
                      onChange={(e) => patchNode({ as: e.target.value || undefined })}
                      placeholder="optional"
                      className="w-full rounded-lg border bg-background px-2 py-1 font-mono text-[11.5px] outline-none focus:border-primary"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1">
                    <span className="text-[10.5px] font-semibold text-muted-foreground uppercase">
                      Deadline
                    </span>
                    <input
                      value={n.deadline ?? ""}
                      onChange={(e) => patchNode({ deadline: e.target.value || undefined })}
                      placeholder="e.g. 30s"
                      className="w-full rounded-lg border bg-background px-2 py-1 font-mono text-[11.5px] outline-none focus:border-primary"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10.5px] font-semibold text-muted-foreground uppercase">
                      Retries
                    </span>
                    <input
                      type="number"
                      min={0}
                      max={10}
                      value={n.retries ?? ""}
                      onChange={(e) => {
                        const v = e.target.value;
                        patchNode({ retries: v === "" ? undefined : Math.max(0, Number(v)) });
                      }}
                      placeholder="0"
                      className="w-full rounded-lg border bg-background px-2 py-1 font-mono text-[11.5px] outline-none focus:border-primary"
                    />
                  </label>
                </div>

                <div className="flex flex-wrap items-center gap-4 text-[11.5px]">
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={!!n.try}
                      onChange={(e) => patchNode({ try: e.target.checked || undefined })}
                      className="accent-primary"
                    />
                    <span>`try: true` (return `TryResult`)</span>
                  </label>
                  {!moneyCall ? (
                    <label className="flex cursor-pointer items-center gap-1.5">
                      <input
                        type="checkbox"
                        checked={!!n.commit}
                        onChange={(e) => patchNode({ commit: e.target.checked || undefined })}
                        className="accent-primary"
                      />
                      <span>`commit: true`</span>
                    </label>
                  ) : (
                    <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-600 dark:text-emerald-400">
                      Auto-commits mission
                    </span>
                  )}
                </div>

                {/* Structured Spot trade editor when calling `<orb>.trade` */}
                {isTradeCall && spotInput ? (
                  <div className="space-y-2.5 rounded-xl border bg-muted/30 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">
                        Spot order (`input.spot`)
                      </span>
                      {orbName ? (
                        <span className="rounded border bg-background/80 px-1.5 py-0.5 font-mono text-[10px] text-foreground/80">
                          {toolHandle} → {orbName}
                        </span>
                      ) : null}
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <label className="space-y-1">
                        <span className="text-[10.5px] text-muted-foreground">Side</span>
                        <select
                          value={String(spotInput.side ?? "buy")}
                          onChange={(e) => patchSpotField({ side: e.target.value })}
                          className="w-full rounded-lg border bg-background px-2 py-1 font-medium outline-none"
                        >
                          <option value="buy">buy</option>
                          <option value="sell">sell</option>
                        </select>
                      </label>

                      <label className="space-y-1">
                        <span className="text-[10.5px] text-muted-foreground">Order type</span>
                        <select
                          value={String(spotInput.type ?? "market")}
                          onChange={(e) => {
                            const nextType = e.target.value as SpotOrderType;
                            const extra: Record<string, unknown> = { type: nextType };
                            if (
                              nextType === "stop_loss" ||
                              nextType === "stop_loss_limit" ||
                              nextType === "take_profit" ||
                              nextType === "take_profit_limit"
                            ) {
                              if (!spotInput.trigger_price) {
                                extra.trigger_price = { cel: "stop" };
                              }
                            } else {
                              extra.trigger_price = undefined;
                            }
                            if (
                              nextType === "limit" ||
                              nextType === "stop_loss_limit" ||
                              nextType === "take_profit_limit"
                            ) {
                              if (!spotInput.price) extra.price = { cel: "bars.body[0].close" };
                              if (!spotInput.time_in_force) extra.time_in_force = "gtc";
                            } else {
                              extra.price = undefined;
                              extra.post_only = undefined;
                            }
                            patchSpotField(extra);
                          }}
                          className="w-full rounded-lg border bg-background px-2 py-1 font-medium outline-none"
                        >
                          {SPOT_ORDER_TYPES.map((o) => (
                            <option key={o.id} value={o.id}>
                              {o.label} {o.qualifiesStop ? "✓" : ""}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    {orderSchema && !orderSchema.venue_supports_stops ? (
                      <p className="text-[11px] leading-snug text-amber-600 dark:text-amber-400">
                        Venue does not declare resting stops — exits will be harness-managed.
                      </p>
                    ) : null}

                    {protectionForNode ? (
                      <div className="flex items-center justify-between gap-2 rounded-lg border bg-background/70 px-2.5 py-1.5 text-[11px]">
                        <span className="text-muted-foreground">Protection</span>
                        <span
                          className={cn(
                            "font-medium",
                            protectionForNode.posture === "none"
                              ? "text-red-500"
                              : protectionForNode.survives_offline
                                ? "text-emerald-500"
                                : "text-amber-500",
                          )}
                        >
                          {protectionForNode.posture.replace(/_/g, " ")}
                          {protectionForNode.survives_offline ? " · survives offline" : " · online required"}
                        </span>
                      </div>
                    ) : null}

                    <label className="block space-y-1">
                      <span className="text-[10.5px] text-muted-foreground">Quantity (CEL)</span>
                      <input
                        value={
                          spotInput.qty && typeof spotInput.qty === "object" && "cel" in spotInput.qty
                            ? String((spotInput.qty as { cel: string }).cel)
                            : String(spotInput.qty ?? "")
                        }
                        onChange={(e) => {
                          const v = e.target.value.trim();
                          const num = Number(v);
                          patchSpotField({
                            qty: v !== "" && Number.isFinite(num) && /^\d+(\.\d+)?$/.test(v) ? num : { cel: v || "1.0" },
                          });
                        }}
                        className="w-full rounded-lg border bg-background px-2.5 py-1 font-mono text-[11.5px] outline-none focus:border-primary"
                      />
                    </label>

                    {spotInput.trigger_price !== undefined ? (
                      <label className="block space-y-1">
                        <span className="text-[10.5px] text-muted-foreground">Trigger price (CEL)</span>
                        <input
                          value={
                            spotInput.trigger_price &&
                            typeof spotInput.trigger_price === "object" &&
                            "cel" in spotInput.trigger_price
                              ? String((spotInput.trigger_price as { cel: string }).cel)
                              : String(spotInput.trigger_price ?? "")
                          }
                          onChange={(e) => patchSpotField({ trigger_price: { cel: e.target.value } })}
                          className="w-full rounded-lg border bg-background px-2.5 py-1 font-mono text-[11.5px] outline-none focus:border-primary"
                        />
                      </label>
                    ) : null}

                    {spotInput.type === "limit" ||
                    spotInput.type === "stop_loss_limit" ||
                    spotInput.type === "take_profit_limit" ? (
                      <div className="flex items-center gap-3">
                        <label className="flex items-center gap-1.5 text-[11.5px]">
                          <span className="text-muted-foreground">TIF</span>
                          <select
                            value={String(spotInput.time_in_force ?? "gtc")}
                            onChange={(e) => patchSpotField({ time_in_force: e.target.value as TimeInForce })}
                            className="rounded border bg-background px-1.5 py-0.5 uppercase outline-none"
                          >
                            <option value="gtc">GTC</option>
                            <option value="ioc">IOC</option>
                            <option value="fok">FOK</option>
                          </select>
                        </label>
                        {spotInput.type === "limit" ? (
                          <label className="flex cursor-pointer items-center gap-1.5 text-[11.5px]">
                            <input
                              type="checkbox"
                              checked={!!spotInput.post_only}
                              onChange={(e) => patchSpotField({ post_only: e.target.checked || undefined })}
                              className="accent-primary"
                            />
                            <span>post_only</span>
                          </label>
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {/* Structured Spot close editor when calling `<orb>.close` */}
                {isCloseCall && spotInput ? (
                  <div className="space-y-2 rounded-xl border bg-muted/30 p-3">
                    <div className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">
                      Spot close (`input.spot`)
                    </div>
                    <label className="block space-y-1">
                      <span className="text-[10.5px] text-muted-foreground">
                        Fraction (`0 &lt; fraction &lt;= 1.0`)
                      </span>
                      <input
                        type="number"
                        min={0.01}
                        max={1}
                        step={0.05}
                        value={Number(spotInput.fraction ?? 1.0)}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          if (Number.isFinite(v) && v > 0 && v <= 1) {
                            patchSpotField({ fraction: v });
                          }
                        }}
                        className="w-full rounded-lg border bg-background px-2.5 py-1 font-mono text-[11.5px] outline-none focus:border-primary"
                      />
                    </label>
                  </div>
                ) : null}

                {/* Raw `call.input` JSON editor (supports `{ "cel": "..." }` leaves) */}
                <label className="block space-y-1">
                  <span className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">
                    Input payload (`call.input` JSON)
                  </span>
                  <textarea
                    rows={6}
                    value={rawInputText}
                    onChange={(e) => {
                      const nextText = e.target.value;
                      setRawInputText(nextText);
                      try {
                        const parsedJson = JSON.parse(nextText);
                        if (parsedJson && typeof parsedJson === "object" && !Array.isArray(parsedJson)) {
                          setRawInputError(null);
                          patchNode({ input: parsedJson as Record<string, unknown> });
                        } else {
                          setRawInputError("Input must be a JSON object.");
                        }
                      } catch {
                        setRawInputError("Invalid JSON.");
                      }
                    }}
                    className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-mono text-[11px] outline-none focus:border-primary"
                  />
                  {rawInputError ? <span className="text-[11px] text-red-500">{rawInputError}</span> : null}
                </label>
              </div>
            ) : null}
          </div>
        ) : null}

        {tab === "reads" ? (
          totalRefs === 0 ? (
            <p className="text-muted-foreground">
              This node does not directly reference a capability, input, or room.
            </p>
          ) : (
            <div className="space-y-4">
              {(
                [
                  { section: "uses" as const, label: "Capabilities (`uses`)", keys: refs.uses },
                  { section: "rooms" as const, label: "Rooms (`rooms`)", keys: refs.rooms },
                  { section: "inputs" as const, label: "Inputs (`inputs`)", keys: refs.inputs },
                ] as const
              )
                .filter((g) => g.keys.length > 0)
                .map((group) => (
                  <div key={group.section} className="space-y-1.5">
                    <div className="font-mono text-[10px] font-semibold tracking-[0.12em] text-muted-foreground/85 uppercase">
                      {group.label}
                    </div>
                    {group.keys.map((k) => (
                      <button
                        key={`${group.section}-${k}`}
                        type="button"
                        onClick={() =>
                          nav.go({
                            source: encodeSourceRef(group.section, k),
                            block: undefined,
                            mission: undefined,
                          })
                        }
                        className="flex w-full items-center justify-between rounded-xl bg-muted/25 px-3 py-2 text-left ring-1 ring-inset ring-border/70 transition-colors hover:bg-sidebar-accent/40 hover:ring-primary/50"
                      >
                        <span className="font-mono text-[12px] font-semibold">{k}</span>
                        <ArrowRight className="size-3.5 text-muted-foreground" />
                      </button>
                    ))}
                  </div>
                ))}
            </div>
          )
        ) : null}

        {tab === "affects" ? (
          <div className="space-y-2 text-[12px]">
            {n.kind === "let" && n.values && Object.keys(n.values).length > 0 ? (
              <div className="rounded-xl border bg-muted/40 p-3">
                <div className="text-[10.5px] font-semibold text-muted-foreground uppercase">
                  Binds lexical variables
                </div>
                <ul className="mt-1.5 space-y-1 font-mono text-[11.5px]">
                  {Object.keys(n.values).map((k) => (
                    <li key={k}>{k}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {n.kind === "set" && n.values && Object.keys(n.values).length > 0 ? (
              <div className="rounded-xl border bg-muted/40 p-3">
                <div className="text-[10.5px] font-semibold text-muted-foreground uppercase">
                  Mutates combinator state
                </div>
                <ul className="mt-1.5 space-y-1 font-mono text-[11.5px]">
                  {Object.keys(n.values).map((k) => (
                    <li key={k}>state.{k}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {n.kind === "call" && n.as ? (
              <div className="rounded-xl border bg-muted/40 p-3">
                <div className="text-[10.5px] font-semibold text-muted-foreground uppercase">
                  Binds tool output
                </div>
                <div className="mt-1 font-mono text-[11.5px]">
                  {n.as} ({n.try ? "TryResult<T>" : "T"})
                </div>
              </div>
            ) : null}
            {moneyCall ? (
              <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/[0.06] p-3 text-emerald-700 dark:text-emerald-300">
                Money call via Door — automatically commits the mission and locks prior steps.
              </div>
            ) : null}
            {n.commit ? (
              <div className="rounded-xl border border-primary/30 bg-primary/[0.06] p-3 text-primary">
                Explicit commit barrier (`commit: true`).
              </div>
            ) : null}
            {!(
              (n.kind === "let" && n.values && Object.keys(n.values).length > 0) ||
              (n.kind === "set" && n.values && Object.keys(n.values).length > 0) ||
              (n.kind === "call" && n.as) ||
              moneyCall ||
              n.commit
            ) ? (
              <p className="text-muted-foreground">No bindings, state mutations, or commit effects on this node.</p>
            ) : null}
          </div>
        ) : null}

        {tab === "activity" ? (
          blockJournal.length === 0 ? (
            <p className="text-muted-foreground">
              No durable journal entries recorded for node {parsed.id} yet.
            </p>
          ) : (
            <ol className="relative space-y-3 border-l pl-4">
              {blockJournal.map((row) => (
                <li key={row.id} className="relative">
                  <span className="absolute top-1 -left-[21px] size-2.5 rounded-full border-2 border-background bg-primary" />
                  <div className="text-[11px] text-muted-foreground tabular-nums">
                    {new Date(row.at).toLocaleTimeString()} ·{" "}
                    <b className="font-mono text-foreground">{row.type}</b>
                  </div>
                  <div className="mt-0.5 break-all font-mono text-[11px] text-muted-foreground">
                    {JSON.stringify(row.content)}
                  </div>
                </li>
              ))}
            </ol>
          )
        ) : null}

        {tab === "chat" ? (
          <LiveChatTab
            sectorId={sectorId}
            templateId={templateId}
            deploymentId={deployment?.id}
            label={n.title || parsed.id}
          />
        ) : null}
      </div>

      <AnimatePresence initial={false}>
        {nav.search.dev ? <DevJsonDrawer pointer={parsed.pointer} node={n} doc={doc} /> : null}
      </AnimatePresence>
    </div>
  );
}

function DevJsonDrawer({
  pointer,
  node,
  doc,
}: {
  pointer: string;
  node: StrategyNode;
  doc: StrategyDoc;
}) {
  const [scope, setScope] = React.useState<"block" | "strategy">("block");
  return (
    <motion.div
      key="live-dev-json"
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: "38%" }}
      exit={{ opacity: 0, height: 0 }}
      transition={{ duration: 0.18, ease: PANEL_EASE }}
      className="overflow-hidden border-t"
    >
      <div className="h-full overflow-auto bg-zinc-950 px-4 py-3 font-mono text-[11px] leading-relaxed text-zinc-300">
        <div className="mb-1.5 flex items-center justify-between gap-2 font-sans text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
          <span className="flex items-center gap-1.5">
            <Code2 className="size-3" />{" "}
            {scope === "block" ? `Node JSON (${pointer})` : `Full Strategy JSON (${doc.name})`}
          </span>
          <div className="inline-flex rounded-md border border-zinc-800 bg-zinc-900 p-0.5 text-[10px] normal-case">
            <button
              type="button"
              onClick={() => setScope("block")}
              className={cn(
                "rounded px-2 py-0.5 font-medium transition-colors",
                scope === "block" ? "bg-zinc-700 text-zinc-100" : "text-zinc-400 hover:text-zinc-200",
              )}
            >
              Node JSON
            </button>
            <button
              type="button"
              onClick={() => setScope("strategy")}
              className={cn(
                "rounded px-2 py-0.5 font-medium transition-colors",
                scope === "strategy" ? "bg-zinc-700 text-zinc-100" : "text-zinc-400 hover:text-zinc-200",
              )}
            >
              Full Strategy JSON
            </button>
          </div>
        </div>
        <pre>{JSON.stringify(scope === "block" ? node : doc, null, 2)}</pre>
      </div>
    </motion.div>
  );
}

function LiveChatTab({
  sectorId,
  templateId,
  deploymentId,
  label,
}: {
  sectorId?: number;
  templateId?: number;
  deploymentId?: number;
  label: string;
}) {
  const [text, setText] = React.useState("");
  const [messages, setMessages] = React.useState<{ role: "user" | "system"; text: string }[]>([]);
  const [sending, setSending] = React.useState(false);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    setMessages((m) => [...m, { role: "user", text: trimmed }]);
    setText("");
    setSending(true);
    try {
      if (deploymentId) {
        await deploymentChatRequest(deploymentId, trimmed);
        setMessages((m) => [...m, { role: "system", text: `Sent to deployment #${deploymentId} journal.` }]);
      } else if (templateId && sectorId) {
        const res = await templateChatRequest(templateId, sectorId, trimmed);
        setMessages((m) => [...m, { role: "system", text: `Sent to template #${templateId} (seq #${res.seq}).` }]);
      } else {
        setMessages((m) => [
          ...m,
          { role: "system", text: "Save the strategy as a template first to chat with the scout." },
        ]);
      }
    } catch (err) {
      setMessages((m) => [...m, { role: "system", text: getApiErrorMessage(err, "Request failed") }]);
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex h-full flex-col gap-3">
      {messages.length === 0 ? (
        <p className="text-[12px] text-muted-foreground">
          Send instructions or questions about <b>{label}</b> directly to the host journal (`POST
          /templates/:id/chat` or `/deployments/:id/chat`).
        </p>
      ) : (
        <div className="space-y-2">
          {messages.map((m, i) => (
            <div
              key={i}
              className={cn(
                "rounded-xl px-3 py-2 text-[12px]",
                m.role === "user"
                  ? "ml-auto max-w-[85%] bg-primary text-primary-foreground"
                  : "max-w-[92%] bg-muted text-muted-foreground",
              )}
            >
              {m.text}
            </div>
          ))}
        </div>
      )}
      <form
        onSubmit={send}
        className="mt-auto flex items-center gap-1.5 rounded-xl border bg-background py-1.5 pr-1.5 pl-3 focus-within:border-primary/60"
      >
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={sending}
          className="flex-1 bg-transparent text-[12.5px] outline-none"
          placeholder={`Message scout about ${label}…`}
        />
        <button
          type="submit"
          disabled={sending || !text.trim()}
          aria-label="Send message"
          className="grid size-7 place-items-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
        >
          <Send className="size-3.5" />
        </button>
      </form>
    </div>
  );
}

// ── Capabilities (`uses`), Inputs (`inputs`), and Rooms (`rooms`) Inspector ──────────────────────

function LiveSourcePanel({
  sourceKey,
  doc,
  onChangeDoc,
  threads,
  nav,
}: {
  sourceKey: string;
  doc: StrategyDoc;
  onChangeDoc: (next: StrategyDoc) => void;
  threads: ThreadRelease[];
  nav: BuilderNav;
}) {
  const decoded = decodeSourceRef(sourceKey, doc);
  const [defaultDraft, setDefaultDraft] = React.useState("");

  React.useEffect(() => {
    if (decoded?.section === "inputs") {
      const inp = doc.inputs?.[decoded.key];
      setDefaultDraft(inp?.default !== undefined ? JSON.stringify(inp.default) : "");
    }
  }, [decoded?.section, decoded?.key, doc.inputs]);

  if (!decoded) return null;
  const { section, key } = decoded;
  const installedNetworks = threads.filter((t) => t.kind === "network" && t.state === "installed");
  const installedThreads = threads.filter((t) => t.state === "installed");

  if (section === "uses") {
    const use = doc.uses[key]!;
    const isOrb = "orb" in use;
    const targetName = isOrb ? use.orb : use.thread;

    const patchUse = (next: StrategyUse) => {
      onChangeDoc({ ...doc, uses: { ...doc.uses, [key]: next } });
    };

    return (
      <div className="flex h-full flex-col" data-testid="live-source-panel">
        <div className="border-b border-border/60 px-5 py-4">
          <div className="flex items-center font-mono text-[10.5px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
            Capability (`uses`) · {isOrb ? "orb" : "thread"}
            <button
              type="button"
              onClick={() => nav.go({ source: undefined })}
              className="ml-auto rounded-md p-1 transition-colors hover:bg-muted active:scale-[0.95]"
              aria-label="close"
            >
              <X className="size-4" />
            </button>
          </div>
          <div className="mt-1 font-mono text-lg font-semibold">{key}</div>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4 text-[12.5px]">
          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() =>
                patchUse({
                  orb: targetName || installedNetworks[0]?.name || "paper-net",
                  ...(use.in_test ? { in_test: use.in_test } : {}),
                })
              }
              className={cn(
                "rounded-lg border px-2.5 py-1.5 text-[12px] font-semibold",
                isOrb ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted",
              )}
            >
              Orb scope
            </button>
            <button
              type="button"
              onClick={() =>
                patchUse({
                  thread: targetName || "indicators",
                  ...(use.in_test ? { in_test: use.in_test } : {}),
                })
              }
              className={cn(
                "rounded-lg border px-2.5 py-1.5 text-[12px] font-semibold",
                !isOrb ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground hover:bg-muted",
              )}
            >
              Thread scope
            </button>
          </div>

          <label className="block space-y-1">
            <span className="text-[10.5px] font-semibold text-muted-foreground uppercase">
              {isOrb ? "Orb network" : "Thread name"}
            </span>
            <select
              value={targetName}
              onChange={(e) => {
                const v = e.target.value;
                patchUse(
                  isOrb
                    ? { orb: v, ...(use.in_test ? { in_test: use.in_test } : {}) }
                    : { thread: v, ...(use.in_test ? { in_test: use.in_test } : {}) },
                );
              }}
              className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-mono text-[12px] outline-none focus:border-primary"
            >
              <option value={targetName}>{targetName}</option>
              {(isOrb ? installedNetworks : installedThreads)
                .filter((t) => t.name !== targetName)
                .map((t) => (
                  <option key={t.hash} value={t.name}>
                    {t.name} (v{t.version})
                  </option>
                ))}
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-[10.5px] font-semibold text-muted-foreground uppercase">
              In test (`in_test`)
            </span>
            <select
              value={use.in_test ?? ""}
              onChange={(e) => {
                const v = e.target.value as "" | "pass" | "block" | "skip";
                patchUse(
                  isOrb
                    ? { orb: use.orb, ...(v ? { in_test: v } : {}) }
                    : { thread: use.thread, ...(v ? { in_test: v } : {}) },
                );
              }}
              className="w-full rounded-lg border bg-background px-2.5 py-1.5 outline-none"
            >
              <option value="">Default (run normally)</option>
              <option value="skip">skip (return skipped_in_test)</option>
              <option value="pass">pass</option>
              <option value="block">block</option>
            </select>
          </label>

          <div className="rounded-xl border bg-zinc-950 p-3 font-mono text-[11px] text-zinc-300">
            <pre className="overflow-x-auto">{JSON.stringify(use, null, 2)}</pre>
          </div>
        </div>
      </div>
    );
  }

  if (section === "inputs") {
    const inp = doc.inputs?.[key];
    if (!inp) return null;

    const patchInput = (patch: Partial<typeof inp>) => {
      onChangeDoc({
        ...doc,
        inputs: { ...(doc.inputs ?? {}), [key]: { ...inp, ...patch } },
      });
    };

    return (
      <div className="flex h-full flex-col" data-testid="live-source-panel">
        <div className="border-b border-border/60 px-5 py-4">
          <div className="flex items-center font-mono text-[10.5px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
            Input (`inputs`) · {inp.by}
            <button
              type="button"
              onClick={() => nav.go({ source: undefined })}
              className="ml-auto rounded-md p-1 transition-colors hover:bg-muted active:scale-[0.95]"
              aria-label="close"
            >
              <X className="size-4" />
            </button>
          </div>
          <div className="mt-1 font-mono text-lg font-semibold">{key}</div>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4 text-[12.5px]">
          <label className="block space-y-1">
            <span className="text-[10.5px] font-semibold text-muted-foreground uppercase">
              Supplied by (`by`)
            </span>
            <select
              value={inp.by}
              onChange={(e) => patchInput({ by: e.target.value as "fixed" | "deploy" })}
              className="w-full rounded-lg border bg-background px-2.5 py-1.5 outline-none"
            >
              <option value="fixed">fixed (written in strategy)</option>
              <option value="deploy">deploy (set at deploy time)</option>
            </select>
          </label>

          <label className="block space-y-1">
            <span className="text-[10.5px] font-semibold text-muted-foreground uppercase">
              Default value (JSON)
            </span>
            <input
              value={defaultDraft}
              onChange={(e) => {
                const raw = e.target.value;
                setDefaultDraft(raw);
                if (!raw.trim()) {
                  patchInput({ default: undefined });
                  return;
                }
                try {
                  patchInput({ default: JSON.parse(raw) });
                } catch {
                  // wait for valid JSON
                }
              }}
              className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-mono text-[11.5px] outline-none focus:border-primary"
            />
          </label>

          <div className="rounded-xl border bg-zinc-950 p-3 font-mono text-[11px] text-zinc-300">
            <div className="mb-1 font-sans text-[10px] font-semibold text-zinc-500 uppercase">
              JSON Schema
            </div>
            <pre className="overflow-x-auto">{JSON.stringify(inp.schema, null, 2)}</pre>
          </div>
        </div>
      </div>
    );
  }

  // `rooms`
  const room = doc.rooms?.[key];
  if (!room) return null;

  const patchRoom = (patch: Partial<StrategyRoom>) => {
    onChangeDoc({
      ...doc,
      rooms: { ...(doc.rooms ?? {}), [key]: { ...room, ...patch } },
    });
  };

  return (
    <div className="flex h-full flex-col" data-testid="live-source-panel">
      <div className="border-b border-border/60 px-5 py-4">
        <div className="flex items-center font-mono text-[10.5px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
          Room (`rooms`) · from {room.from}
          <button
            type="button"
            onClick={() => nav.go({ source: undefined })}
            className="ml-auto rounded-md p-1 transition-colors hover:bg-muted active:scale-[0.95]"
            aria-label="close"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-1 font-mono text-lg font-semibold">{key}</div>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4 text-[12.5px]">
        <label className="block space-y-1">
          <span className="text-[10.5px] font-semibold text-muted-foreground uppercase">
            From capability (`from`)
          </span>
          <select
            value={room.from}
            onChange={(e) => patchRoom({ from: e.target.value })}
            className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-mono text-[12px] outline-none"
          >
            {Object.keys(doc.uses).map((u) => (
              <option key={u} value={u}>
                {u}
              </option>
            ))}
          </select>
        </label>

        <label className="block space-y-1">
          <span className="text-[10.5px] font-semibold text-muted-foreground uppercase">
            Relative room pattern
          </span>
          <input
            value={room.room}
            onChange={(e) => patchRoom({ room: e.target.value })}
            className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-mono text-[11.5px] outline-none focus:border-primary"
          />
        </label>

        <label className="block space-y-1">
          <span className="text-[10.5px] font-semibold text-muted-foreground uppercase">
            Window size (`last`)
          </span>
          <input
            type="number"
            min={1}
            value={room.last}
            onChange={(e) => {
              const v = Math.max(1, Number(e.target.value) || 1);
              patchRoom({ last: v });
            }}
            className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-mono text-[11.5px] outline-none focus:border-primary"
          />
        </label>

        <label className="block space-y-1">
          <span className="text-[10.5px] font-semibold text-muted-foreground uppercase">
            In test (`in_test`)
          </span>
          <select
            value={room.in_test ?? ""}
            onChange={(e) => {
              const v = e.target.value as "" | "pass" | "block";
              patchRoom({ in_test: v || undefined });
            }}
            className="w-full rounded-lg border bg-background px-2.5 py-1.5 outline-none"
          >
            <option value="">Default (require in test)</option>
            <option value="pass">pass</option>
            <option value="block">block (disarm in backtest)</option>
          </select>
        </label>

        <div className="rounded-xl border bg-zinc-950 p-3 font-mono text-[11px] text-zinc-300">
          <pre className="overflow-x-auto">{JSON.stringify(room, null, 2)}</pre>
        </div>
      </div>
    </div>
  );
}

// ── Live Mission Inspector ──────────────────────────────────────────────────────────────────────

function LiveMissionPanel({
  missionId,
  missions,
  sectorId,
  journal,
  nav,
  onRefreshLive,
}: {
  missionId: number;
  missions: MissionRow[];
  sectorId?: number;
  journal: JournalRow[];
  nav: BuilderNav;
  onRefreshLive: () => void;
}) {
  const m = missions.find((x) => x.id === missionId);
  const [stopInput, setStopInput] = React.useState("");
  const [movingStop, setMovingStop] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [feedback, setFeedback] = React.useState<string | null>(null);
  const missionEvents = journal.filter((j) => j.mission_id === missionId).slice(-25).reverse();

  const runAction = async (label: string, fn: () => Promise<unknown>) => {
    setBusy(true);
    setFeedback(null);
    try {
      await fn();
      setFeedback(`${label} sent.`);
      onRefreshLive();
    } catch (err) {
      setFeedback(getApiErrorMessage(err, "Request failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col" data-testid="live-mission-panel">
      <div className="border-b border-border/60 px-5 py-4">
        <div className="flex items-center font-mono text-[10.5px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
          Live Mission
          <button
            type="button"
            onClick={() => nav.go({ mission: undefined })}
            className="ml-auto rounded-md p-1 transition-colors hover:bg-muted active:scale-[0.95]"
            aria-label="close"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-1.5 flex items-baseline gap-2.5">
          <span className="font-outfit text-2xl font-semibold tracking-tight tabular-nums">#{missionId}</span>
          <span className="rounded-full bg-primary/12 px-2 py-0.5 font-mono text-[10.5px] font-semibold text-primary">
            {m?.state ?? "unknown"}
          </span>
        </div>

        <div className="mt-3.5 grid grid-cols-3 gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => runAction("Close mission", () => closeRequest(missionId, 1))}
            className="flex items-center justify-center gap-1 rounded-xl bg-foreground px-1.5 py-2 text-[11.5px] font-semibold whitespace-nowrap text-background transition-[opacity,transform] duration-150 hover:opacity-90 active:scale-[0.96] disabled:opacity-40"
          >
            <XCircle className="size-3.5 shrink-0" /> Close
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => setMovingStop((v) => !v)}
            className="flex items-center justify-center gap-1 rounded-xl border border-border/80 bg-card px-1.5 py-2 text-[11.5px] font-semibold whitespace-nowrap transition-[background-color,transform] duration-150 hover:bg-muted/60 active:scale-[0.96] disabled:opacity-40"
          >
            <ShieldAlert className="size-3.5 shrink-0" /> Move stop
          </button>
          <button
            type="button"
            disabled={busy || !sectorId}
            onClick={() =>
              sectorId &&
              runAction("Mission kill", () =>
                killRequest(sectorId, missionId, "Operator halt from Strategy Builder"),
              )
            }
            className="flex items-center justify-center gap-1 rounded-xl border border-destructive/40 px-1.5 py-2 text-[11.5px] font-semibold whitespace-nowrap text-destructive transition-[background-color,transform] duration-150 hover:bg-destructive/10 active:scale-[0.96] disabled:opacity-40"
          >
            <OctagonX className="size-3.5 shrink-0" /> Halt
          </button>
        </div>

        {movingStop ? (
          <div className="mt-2.5 flex items-center gap-2 rounded-xl border bg-muted/40 p-2">
            <input
              value={stopInput}
              onChange={(e) => setStopInput(e.target.value)}
              placeholder="Trigger price (e.g. 21.40)"
              className="flex-1 rounded-md border bg-background px-2 py-1 font-mono text-[11.5px] outline-none focus:border-primary"
            />
            <button
              type="button"
              disabled={busy || !stopInput.trim()}
              onClick={() => runAction("Arm/move stop", () => stopRequest(missionId, stopInput.trim()))}
              className="rounded-md bg-primary px-2.5 py-1 text-[11.5px] font-semibold text-primary-foreground disabled:opacity-40"
            >
              Send
            </button>
          </div>
        ) : null}

        {feedback ? <div className="mt-2 text-[11.5px] text-muted-foreground">{feedback}</div> : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-[12px]">
        <div className="mb-2 text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">
          Journal events ({missionEvents.length})
        </div>
        {missionEvents.length === 0 ? (
          <p className="text-muted-foreground">No journal entries recorded for mission #{missionId} yet.</p>
        ) : (
          <ol className="relative space-y-3 border-l pl-4">
            {missionEvents.map((e) => (
              <li key={e.id} className="relative">
                <span className="absolute top-1 -left-[21px] size-2.5 rounded-full border-2 border-background bg-primary" />
                <div className="text-[11px] text-muted-foreground tabular-nums">
                  {new Date(e.at).toLocaleTimeString()} ·{" "}
                  <b className="font-mono text-foreground">{e.type}</b>
                </div>
                <div className="mt-0.5 break-all font-mono text-[10.5px] text-muted-foreground">
                  {JSON.stringify(e.content)}
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

// ── Strategy Overview Panel ─────────────────────────────────────────────────────────────────────

function LiveOverviewPanel({
  doc,
  onChangeDoc,
  orbs,
  selectedOrbId,
  onSelectOrb,
  sectorId,
  templateId,
  deployment,
  journal,
  nav,
}: {
  doc: StrategyDoc;
  onChangeDoc: (next: StrategyDoc) => void;
  orbs: Orb[];
  selectedOrbId?: number;
  onSelectOrb: (orbId: number) => void;
  sectorId?: number;
  templateId?: number;
  deployment: HostDeployment | null;
  journal: JournalRow[];
  nav: BuilderNav;
}) {
  const [overviewTab, setOverviewTab] = React.useState<"inspector" | "surface" | "activity" | "chat">("inspector");
  const trade = primaryOrbCapability(doc);
  const selectedOrb = orbs.find((o) => o.id === selectedOrbId) ?? orbs[0];
  const orbDisconnected = selectedOrb && (selectedOrb.state !== "connected" || !!selectedOrb.last_error);
  const [groupMsg, setGroupMsg] = React.useState<string | null>(null);

  const usesEntries = Object.entries(doc.uses);
  const roomEntries = Object.entries(doc.rooms ?? {});
  const inputEntries = Object.entries(doc.inputs ?? {});
  const surfaceCount = usesEntries.length + roomEntries.length + inputEntries.length;
  const recentJournal = journal.slice(-25).reverse();

  const handleSaveRootGroup = async () => {
    setGroupMsg(null);
    try {
      await saveGroupRequest({
        name: `${doc.name}-group`,
        group: doc.tree,
        uses: doc.uses,
        inputs: doc.inputs,
        rooms: doc.rooms,
      });
      setGroupMsg("Saved root tree as reusable template.");
    } catch (err) {
      setGroupMsg(getApiErrorMessage(err, "Request failed"));
    }
  };

  return (
    <div className="flex h-full flex-col text-[12.5px]" data-testid="live-overview-panel">
      {/* 36px Flush Tab Header */}
      <div
        className="flex h-9 shrink-0 items-center gap-4 border-b border-border/60 px-4"
        role="tablist"
        aria-label="Inspector sections"
      >
        {(
          [
            { id: "inspector", label: "Inspector" },
            { id: "surface", label: `Surface${surfaceCount ? ` (${surfaceCount})` : ""}` },
            { id: "activity", label: "Activity" },
            { id: "chat", label: "Chat" },
          ] as const
        ).map((t) => {
          const active = overviewTab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setOverviewTab(t.id)}
              className={cn(
                "relative -mb-px flex h-full cursor-pointer items-center text-[11.5px] transition-colors",
                active
                  ? "font-semibold text-foreground after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-primary"
                  : "font-medium text-muted-foreground/80 hover:text-foreground",
              )}
            >
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Tab Body */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {overviewTab === "inspector" ? (
          <div className="divide-y divide-border/60">
            <div className="space-y-3 px-4 py-3.5">
              <div className="flex items-center justify-between">
                <span className="font-mono text-[10px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
                  Strategy
                </span>
                <span className="font-mono text-[10px] text-muted-foreground/75">agentix: 2</span>
              </div>

              <label className="block space-y-1">
                <span className="font-mono text-[10px] tracking-[0.08em] text-muted-foreground/80 uppercase">
                  Name
                </span>
                <input
                  value={doc.name}
                  onChange={(e) => onChangeDoc({ ...doc, name: e.target.value })}
                  className="w-full rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5 font-mono text-[12px] outline-none transition-colors focus:border-primary focus:bg-background"
                />
              </label>

              <label className="block space-y-1">
                <span className="font-mono text-[10px] tracking-[0.08em] text-muted-foreground/80 uppercase">
                  Directions
                </span>
                <textarea
                  rows={3}
                  value={doc.directions ?? ""}
                  onChange={(e) => onChangeDoc({ ...doc, directions: e.target.value || undefined })}
                  placeholder="Scout guidance & trading thesis…"
                  className="w-full resize-none rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5 text-[12px] leading-relaxed outline-none transition-colors focus:border-primary focus:bg-background"
                />
              </label>
            </div>

            <div className="space-y-2.5 px-4 py-3.5">
              <div className="font-mono text-[10px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
                Target Orb &amp; Venue
              </div>
              {orbs.length > 0 ? (
                <select
                  value={selectedOrb?.id ?? ""}
                  onChange={(e) => onSelectOrb(Number(e.target.value))}
                  className="w-full rounded-lg border border-border/60 bg-muted/30 px-2.5 py-1.5 text-[12px] font-medium outline-none transition-colors focus:border-primary focus:bg-background"
                >
                  {orbs.map((o) => (
                    <option key={o.id} value={o.id}>
                      {o.name} ({o.network} · {o.state})
                    </option>
                  ))}
                </select>
              ) : (
                <div className="text-[11.5px] text-muted-foreground">
                  No orbs in this sector yet.{" "}
                  <Link to="/observatory/orbs" className="font-semibold text-primary underline underline-offset-2">
                    Create an orb →
                  </Link>
                </div>
              )}

              {orbDisconnected && selectedOrb ? (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/[0.08] px-2.5 py-2 text-[11.5px] text-amber-700 dark:text-amber-300">
                  <div className="font-medium">
                    {selectedOrb.name} is {selectedOrb.state}
                  </div>
                  {selectedOrb.last_error ? (
                    <div className="mt-0.5 text-[11px] opacity-85">{selectedOrb.last_error}</div>
                  ) : null}
                  <Link
                    to="/observatory/orbs/$orbId"
                    params={{ orbId: String(selectedOrb.id) }}
                    className="mt-1 inline-flex items-center gap-1 font-medium text-primary underline underline-offset-2"
                  >
                    Connect orb <ExternalLink className="size-3" />
                  </Link>
                </div>
              ) : null}

              <div className="flex items-center justify-between font-mono text-[10.5px] text-muted-foreground">
                <span>{trade ? `${trade.key} → ${trade.thread}` : "no venue capability"}</span>
                <span>{trade?.mode ?? "spot"}</span>
              </div>
            </div>

            {deployment ? (
              <div className="space-y-1.5 px-4 py-3.5">
                <div className="font-mono text-[10px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
                  Active Deployment
                </div>
                <div className="flex items-center justify-between text-[12px]">
                  <span className="font-mono font-semibold tabular-nums">
                    #{deployment.id} · {deployment.state}
                  </span>
                  <span className="font-mono text-[11px] text-muted-foreground">v{deployment.version_id}</span>
                </div>
              </div>
            ) : null}

            <div className="space-y-2 px-4 py-3.5">
              <button
                type="button"
                onClick={handleSaveRootGroup}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-muted/30 px-2.5 py-1.5 text-[11.5px] font-medium text-foreground transition-colors hover:bg-muted/70 active:scale-[0.97]"
              >
                <Layers className="size-3.5 text-muted-foreground" /> Save tree as reusable group
              </button>
              {groupMsg ? <div className="font-mono text-[11px] text-muted-foreground">{groupMsg}</div> : null}
              <p className="text-[11px] leading-relaxed text-muted-foreground/80">
                Click any node on the canvas to edit its parameters, conditions, or order details.
              </p>
            </div>
          </div>
        ) : null}

        {overviewTab === "surface" ? (
          <div className="divide-y divide-border/60">
            <div className="py-2.5">
              <div className="flex items-center justify-between px-4 pb-1.5">
                <span className="font-mono text-[10px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
                  Capabilities ({usesEntries.length})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    let k = "tool";
                    let n = 2;
                    while (doc.uses[k]) k = `tool_${n++}`;
                    onChangeDoc({ ...doc, uses: { ...doc.uses, [k]: { thread: "indicators" } } });
                    nav.go({ source: encodeSourceRef("uses", k), block: undefined, mission: undefined });
                  }}
                  className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <Plus className="size-3" /> Add
                </button>
              </div>
              {usesEntries.length === 0 ? (
                <p className="px-4 py-1 text-[11.5px] text-muted-foreground">None declared.</p>
              ) : (
                usesEntries.map(([k, u]) => (
                  <button
                    key={`u-${k}`}
                    type="button"
                    onClick={() => nav.go({ source: encodeSourceRef("uses", k), block: undefined, mission: undefined })}
                    className="flex w-full items-center gap-2 px-4 py-2 text-left transition-colors hover:bg-muted/40"
                  >
                    <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
                    <span className="font-mono text-[12px] font-medium text-foreground">{k}</span>
                    <span className="ml-auto truncate font-mono text-[11px] text-muted-foreground">
                      {"orb" in u ? u.orb : u.thread}
                    </span>
                    <ArrowRight className="size-3 shrink-0 text-muted-foreground/60" />
                  </button>
                ))
              )}
            </div>

            <div className="py-2.5">
              <div className="flex items-center justify-between px-4 pb-1.5">
                <span className="font-mono text-[10px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
                  Rooms ({roomEntries.length})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    let k = "feed";
                    let n = 2;
                    while (doc.rooms?.[k]) k = `feed_${n++}`;
                    const fromHandle = Object.keys(doc.uses)[0] ?? "main";
                    onChangeDoc({
                      ...doc,
                      rooms: {
                        ...(doc.rooms ?? {}),
                        [k]: { from: fromHandle, room: "market.{pair}.bar.5m", last: 50, wake: "each" },
                      },
                    });
                    nav.go({ source: encodeSourceRef("rooms", k), block: undefined, mission: undefined });
                  }}
                  className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <Plus className="size-3" /> Add
                </button>
              </div>
              {roomEntries.length === 0 ? (
                <p className="px-4 py-1 text-[11.5px] text-muted-foreground">None declared.</p>
              ) : (
                roomEntries.map(([k, r]) => (
                  <button
                    key={`r-${k}`}
                    type="button"
                    onClick={() => nav.go({ source: encodeSourceRef("rooms", k), block: undefined, mission: undefined })}
                    className="flex w-full items-center gap-2 px-4 py-2 text-left transition-colors hover:bg-muted/40"
                  >
                    <span className="size-1.5 shrink-0 rounded-full bg-sky-500" />
                    <span className="font-mono text-[12px] font-medium text-foreground">{k}</span>
                    <span className="ml-auto truncate font-mono text-[11px] text-muted-foreground">
                      {r.from} · last {r.last}
                    </span>
                    <ArrowRight className="size-3 shrink-0 text-muted-foreground/60" />
                  </button>
                ))
              )}
            </div>

            <div className="py-2.5">
              <div className="flex items-center justify-between px-4 pb-1.5">
                <span className="font-mono text-[10px] font-semibold tracking-[0.12em] text-muted-foreground uppercase">
                  Inputs ({inputEntries.length})
                </span>
                <button
                  type="button"
                  onClick={() => {
                    let k = "param";
                    let n = 2;
                    while (doc.inputs?.[k]) k = `param_${n++}`;
                    onChangeDoc({
                      ...doc,
                      inputs: {
                        ...(doc.inputs ?? {}),
                        [k]: { schema: { type: "number" }, by: "fixed", default: 1 },
                      },
                    });
                    nav.go({ source: encodeSourceRef("inputs", k), block: undefined, mission: undefined });
                  }}
                  className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                  <Plus className="size-3" /> Add
                </button>
              </div>
              {inputEntries.length === 0 ? (
                <p className="px-4 py-1 text-[11.5px] text-muted-foreground">None declared.</p>
              ) : (
                inputEntries.map(([k, inp]) => (
                  <button
                    key={`i-${k}`}
                    type="button"
                    onClick={() => nav.go({ source: encodeSourceRef("inputs", k), block: undefined, mission: undefined })}
                    className="flex w-full items-center gap-2 px-4 py-2 text-left transition-colors hover:bg-muted/40"
                  >
                    <span className="size-1.5 shrink-0 rounded-full bg-muted-foreground/60" />
                    <span className="font-mono text-[12px] font-medium text-foreground">{k}</span>
                    <span className="ml-auto truncate font-mono text-[11px] text-muted-foreground">
                      {inp.default !== undefined ? String(inp.default) : inp.by}
                    </span>
                    <ArrowRight className="size-3 shrink-0 text-muted-foreground/60" />
                  </button>
                ))
              )}
            </div>
          </div>
        ) : null}

        {overviewTab === "activity" ? (
          <div className="px-4 py-3.5">
            {recentJournal.length === 0 ? (
              <p className="text-[12px] text-muted-foreground">No durable journal entries recorded yet.</p>
            ) : (
              <ol className="relative space-y-3 border-l border-border/70 pl-4">
                {recentJournal.map((row) => (
                  <li key={row.id} className="relative">
                    <span className="absolute top-1 -left-[21px] size-2 rounded-full border border-background bg-primary" />
                    <div className="text-[11px] text-muted-foreground tabular-nums">
                      {new Date(row.at).toLocaleTimeString()} ·{" "}
                      <b className="font-mono text-foreground">{row.type}</b>
                    </div>
                    <div className="mt-0.5 break-all font-mono text-[10.5px] text-muted-foreground">
                      {JSON.stringify(row.content)}
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </div>
        ) : null}

        {overviewTab === "chat" ? (
          <div className="h-full px-4 py-3.5">
            <LiveChatTab
              sectorId={sectorId}
              templateId={templateId}
              deploymentId={deployment?.id}
              label={doc.name}
            />
          </div>
        ) : null}
      </div>

      <AnimatePresence initial={false}>
        {nav.search.dev ? (
          <motion.div
            key="full-doc-json"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 200 }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.16, ease: PANEL_EASE }}
            className="shrink-0 overflow-hidden border-t border-border/60 bg-zinc-950"
          >
            <div className="h-full overflow-auto p-3 font-mono text-[10.5px] leading-relaxed text-zinc-300">
              <div className="mb-1 flex items-center gap-1 font-sans text-[10px] font-semibold text-zinc-500 uppercase">
                <Check className="size-3" /> Full Strategy JSON
              </div>
              <pre>{JSON.stringify(doc, null, 2)}</pre>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
  );
}
