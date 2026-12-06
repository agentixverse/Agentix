import * as React from "react";
import { Tabs, TabsList, TabsTrigger } from "@/components/atoms/tabs";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/atoms/dropdown-menu";
import { PairPicker } from "./asset-picker";
import { CHOICE } from "./test-panel";
import { Link } from "@tanstack/react-router";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  MessageSquare,
  Wrench,
  ArrowRight,
  OctagonX,
  Plus,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  X,
  XCircle,
} from "lucide-react";

import { useAssetDisplayOptions } from "@/api/hooks/use-asset-metadata";
import { getApiErrorMessage } from "@/api/client";
import type { HostDeployment } from "@/api/hooks/use-deployments";
import type { MissionRow } from "@/api/hooks/use-trades";
import {
  templateChatRequest,
  useOrderSchema,
  type CheckAnswer,
} from "@/api/hooks/use-templates";
import type { JournalRow } from "@/api/hooks/use-tests";
import { closeRequest, killRequest, stopRequest } from "@/api/hooks/use-trades";
import type { Orb } from "@/types/orb";
import type { ThreadRelease } from "@/api/hooks/use-thread-registry";
import { describeProtectionPosture } from "@/strategies/strategy-metrics";
import { formatPairDisplay, type AssetDisplayOptions } from "@/utils/asset-display";
import { cn } from "@/utils";

import { deploymentChatRequest } from "./api-extra";
import { orbFitsThread } from "./orb-fit";
import {
  SPOT_ORDER_TYPES,
  decodeSourceRef,
  defaultPairForNetwork,
  describeNode,
  encodeSourceRef,
  extractSpotInput,
  isCombinator,
  isMoneyTool,
  isPairCompatibleWithNetwork,
  nodeReferences,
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
  orbThreadOf,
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
  onDeploy,
  onLoadStarter,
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
  /** Opens the deploy dialog: Build's next step once the strategy isn't running. */
  onDeploy: () => void;
  /** Optional 1-click starter template loader shown on blank draft strategies. */
  onLoadStarter?: () => void;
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
            orbs={orbs}
            nav={nav}
          />
        ) : search.block ? (
          <LiveBlockPanel
            blockId={search.block}
            orbs={orbs}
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
            onDeploy={onDeploy}
            onLoadStarter={onLoadStarter}
          />
        )}
      </motion.div>
    </AnimatePresence>
  );
}

/**
 * The orbs a strategy trades through, one per orb handle in its `uses`, each with the markets it trades there.
 * Markets come from the rooms that read from that handle (`market.{pair}.bar.1m` → the `pair` input), so two orbs,
 * two pairs, or a spot pair beside a perp each land on their own orb. The orb shown is the deployment's for the
 * first handle, else the page's chosen orb, else the first orb in the sector that carries that handle's network.
 */
function strategyOrbs(
  doc: StrategyDoc,
  orbs: Orb[],
  deployment: HostDeployment | null,
  selectedOrbId?: number,
  assetOpts?: AssetDisplayOptions,
) {
  const inputs = doc.inputs ?? {};
  const asMarket = (key: string) => {
    const inp = inputs[key];
    if (!inp || inp.schema?.type !== "assets") return null;
    const pair = Array.isArray(inp.default)
      ? formatPairDisplay(inp.default.map(String), { ...assetOpts, showNetwork: true }) || key
      : key;
    return { key, pair, mode: typeof inp.schema?.mode === "string" ? inp.schema.mode : "" };
  };
  const handles = Object.entries(doc.uses).flatMap(([k, u]) => ("orb" in u ? [{ handle: k, network: u.orb }] : []));
  const allMarkets = Object.keys(inputs).map(asMarket).filter((m) => m !== null);
  return handles.map(({ handle, network }, i) => {
    const keys = new Set<string>();
    for (const r of Object.values(doc.rooms ?? {})) {
      if (r.from !== handle) continue;
      for (const a of r.assets ?? []) if (typeof a === "string") keys.add(a);
      for (const m of r.room.matchAll(/\{([a-zA-Z_][\w]*)\}/g)) keys.add(m[1]!);
    }
    let markets = [...keys].map(asMarket).filter((m) => m !== null);
    if (!markets.length && handles.length === 1) markets = allMarkets;
    // Named by id: that orb, and only that one. The network form: only match an orb that actually runs that network.
    const pinned = typeof network === "number" ? network : i === 0 ? (deployment?.orb_id ?? selectedOrbId) : undefined;
    const orb =
      (pinned !== undefined
        ? orbs.find((o) => o.id === pinned && (typeof network !== "string" || orbFitsThread(o, network)))
        : undefined) ??
      (typeof network === "string" ? orbs.find((o) => orbFitsThread(o, network)) : undefined);
    return { handle, ref: network, orb, markets };
  });
}

/**
 * When a strategy's orb handle switches to a different network thread (e.g. `paper-net` → `uniswap`),
 * update any incompatible foreign-venue pair defaults attached to that handle so `bars` and `trade`
 * immediately have a valid pair on the new network.
 */
function syncInputsForOrbNetwork(
  doc: StrategyDoc,
  handle: string,
  network: string,
): StrategyDoc["inputs"] {
  const inputs = doc.inputs;
  if (!inputs) return inputs;
  const orbHandles = Object.entries(doc.uses).filter(([, u]) => "orb" in u);
  const targetKeys = new Set<string>();
  for (const r of Object.values(doc.rooms ?? {})) {
    if (r.from !== handle) continue;
    for (const a of r.assets ?? []) if (typeof a === "string") targetKeys.add(a);
    for (const m of r.room.matchAll(/\{([a-zA-Z_][\w]*)\}/g)) targetKeys.add(m[1]!);
  }
  if (targetKeys.size === 0 && orbHandles.length <= 1) {
    for (const [k, inp] of Object.entries(inputs)) {
      if (inp?.schema?.type === "assets") targetKeys.add(k);
    }
  }
  let changed = false;
  const nextInputs = { ...inputs };
  const fallback = defaultPairForNetwork(network);
  for (const k of targetKeys) {
    const inp = nextInputs[k];
    if (!inp || inp.schema?.type !== "assets") continue;
    if (!isPairCompatibleWithNetwork(inp.default, network)) {
      nextInputs[k] = { ...inp, default: fallback };
      changed = true;
    }
  }
  return changed ? nextInputs : inputs;
}

/** One row of the property sheet: a muted label on the left, its value on the right, 32px tall like a sidebar row. */
function PropRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-8 items-center gap-3 px-4">
      <dt className="w-[76px] shrink-0 text-xs text-muted-foreground">{label}</dt>
      <dd className="min-w-0 flex-1 truncate text-[13px] text-foreground">{children}</dd>
    </div>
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
      <div className="text-xs font-medium text-muted-foreground">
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
  orbs,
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
  orbs: Orb[];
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
  // The order schema is the venue's: an orb handle names its network thread directly.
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
            className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground transition-colors hover:text-foreground"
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
              className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:scale-[0.96] relative after:absolute after:-inset-2 after:content-['']"
              aria-label="close"
            >
              <X className="size-4" />
            </button>
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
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

      {/* The shadcn Tabs atom, line variant (as on the orb page) */}
      <Tabs value={tab} onValueChange={(v) => nav.go({ tab: v as BuilderTab })}>
        <TabsList variant="line" className="w-full justify-start border-b border-border/60 bg-muted/35 px-5 dark:bg-black/20">
          {TABS.map((t) => (
            <TabsTrigger key={t.id} value={t.id} className="text-xs">
              {t.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>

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
              <span className="text-xs font-medium text-muted-foreground">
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
                <span className="text-xs font-medium text-muted-foreground">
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
                <span className="text-xs font-medium text-muted-foreground">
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
                  <span className="text-xs font-medium text-muted-foreground">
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
                    <span className="text-xs font-medium text-muted-foreground">
                      Tool
                    </span>
                    <input
                      value={n.tool ?? ""}
                      onChange={(e) => patchNode({ tool: e.target.value })}
                      className="w-full rounded-lg border bg-background px-2 py-1 font-mono text-[11.5px] outline-none focus:border-primary"
                    />
                  </label>
                  <label className="space-y-1">
                    <span className="text-xs font-medium text-muted-foreground">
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
                    <span className="text-xs font-medium text-muted-foreground">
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
                    <span className="text-xs font-medium text-muted-foreground">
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
                      <span className="text-xs font-medium text-muted-foreground">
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
                        This venue does not support resting stop-losses — exits only run while Agentix is online.
                      </p>
                    ) : null}

                    {protectionForNode ? (
                      <div className="space-y-1 rounded-lg border bg-background/70 px-2.5 py-2 text-[11px]">
                        <div className="font-medium text-muted-foreground">Protection</div>
                        <p
                          className={cn(
                            "leading-snug",
                            protectionForNode.posture === "none"
                              ? "text-red-500"
                              : protectionForNode.survives_offline
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-amber-600 dark:text-amber-400",
                          )}
                        >
                          {describeProtectionPosture(protectionForNode.posture)}
                        </p>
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
                    <div className="text-xs font-medium text-muted-foreground">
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
                  <span className="text-xs font-medium text-muted-foreground">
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
                    <div className="text-xs font-medium text-muted-foreground">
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
                <div className="text-xs font-medium text-muted-foreground">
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
                <div className="text-xs font-medium text-muted-foreground">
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
                <div className="text-xs font-medium text-muted-foreground">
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

    </div>
  );
}

export function LiveChatTab({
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
  orbs,
  nav,
}: {
  sourceKey: string;
  doc: StrategyDoc;
  onChangeDoc: (next: StrategyDoc) => void;
  threads: ThreadRelease[];
  orbs: Orb[];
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
  const installedThreads = threads.filter((t) => t.state === "installed");

  if (section === "uses") {
    const use = doc.uses[key]!;
    const isOrb = "orb" in use;
    const inTest = use.in_test ?? "pass";
    const patchUse = (next: StrategyUse) => onChangeDoc({ ...doc, uses: { ...doc.uses, [key]: next } });
    const keepTest = (u: StrategyUse): StrategyUse => (use.in_test ? { ...u, in_test: use.in_test } : u);
    // One choice for what the handle points at: a network thread (bound to an orb at deploy) or a data/tool thread.
    const target = isOrb ? `orb:${use.orb}` : `thread:${use.thread}`;
    const pickTarget = (v: string) => {
      if (v.startsWith("orb:")) {
        const nextNetwork = v.slice(4);
        const nextUses = { ...doc.uses, [key]: keepTest({ orb: nextNetwork }) };
        const nextInputs = syncInputsForOrbNetwork({ ...doc, uses: nextUses }, key, nextNetwork);
        onChangeDoc({ ...doc, uses: nextUses, ...(nextInputs ? { inputs: nextInputs } : {}) });
      } else {
        patchUse(keepTest({ thread: v.slice(7) }));
      }
    };
    const targetLabel = isOrb ? use.orb : use.thread;
    const networkThreads = installedThreads.filter(
      (t) => t.kind === "network" || Boolean((t.capabilities as Record<string, unknown> | undefined)?.trade),
    );
    const dataThreads = installedThreads.filter(
      (t) => t.kind !== "network" && !(t.capabilities as Record<string, unknown> | undefined)?.trade,
    );
    const TESTS = [
      { value: "pass", label: "Runs as usual" },
      { value: "skip", label: "Skipped" },
      { value: "block", label: "Stops the test" },
    ] as const;

    return (
      <div className="flex h-full flex-col text-[13px]" data-testid="live-source-panel">
        <div className="flex h-10 shrink-0 items-center gap-1 border-b border-sidebar-border px-2">
          <button
            type="button"
            onClick={() => nav.go({ source: undefined, page: "tools" })}
            aria-label="Back to the tool surface"
            className="relative grid size-7 cursor-pointer place-items-center rounded-md text-muted-foreground transition-[background-color,color,scale] after:absolute after:-inset-1.5 hover:bg-sidebar-accent/60 hover:text-foreground active:scale-[0.96]"
          >
            <ArrowLeft className="size-3.5" />
          </button>
          <span className="truncate font-medium text-foreground">{key}</span>
        </div>
        <dl className="py-2">
          <PropRow label="Points at">
            <DropdownMenu>
              <DropdownMenuTrigger className={CHOICE} data-testid="use-target">
                <span className="truncate">{targetLabel}</span>
                <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-60">
                <DropdownMenuRadioGroup value={target} onValueChange={pickTarget}>
                  <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">Networks (orb at deploy)</DropdownMenuLabel>
                  {networkThreads.length === 0 ? (
                    <DropdownMenuItem disabled className="text-xs">No network threads installed</DropdownMenuItem>
                  ) : (
                    networkThreads.map((t) => (
                      <DropdownMenuRadioItem key={t.hash} value={`orb:${t.name}`} className="text-xs">
                        {t.name}
                      </DropdownMenuRadioItem>
                    ))
                  )}
                  <DropdownMenuSeparator />
                  <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">Threads</DropdownMenuLabel>
                  {dataThreads.map((t) => (
                    <DropdownMenuRadioItem key={t.hash} value={`thread:${t.name}`} className="text-xs">
                      {t.name}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </PropRow>
          <PropRow label="In tests">
            <DropdownMenu>
              <DropdownMenuTrigger className={CHOICE} data-testid="use-in-test">
                {TESTS.find((t) => t.value === inTest)?.label}
                <ChevronDown className="size-3.5 text-muted-foreground" />
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-56">
                <DropdownMenuRadioGroup
                  value={inTest}
                  onValueChange={(v) => {
                    const base: StrategyUse = isOrb ? { orb: use.orb } : { thread: use.thread };
                    patchUse(v === "pass" ? base : { ...base, in_test: v as "skip" | "block" });
                  }}
                >
                  {TESTS.map((t) => (
                    <DropdownMenuRadioItem key={t.value} value={t.value} className="text-xs">
                      {t.label}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </PropRow>
        </dl>
        <p className="px-4 text-xs leading-relaxed text-pretty text-muted-foreground">
          {isOrb
            ? "An orb handle trades through that one account: its network, its rooms and its tools. Calls on it run on that orb, in tests and live."
            : inTest === "skip"
              ? "In a backtest, its calls answer “skipped in test” and the strategy carries on."
              : inTest === "block"
                ? "A backtest that reaches one of its calls stops there."
                : "In a backtest, its pure tools compute as usual and its other calls replay what it answered live."}
        </p>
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

    const isAssetsInput =
      typeof inp.schema === "object" &&
      inp.schema !== null &&
      (inp.schema as Record<string, unknown>).type === "assets";
    const primaryOrbUse = Object.values(doc.uses).find((u): u is { orb: string } => "orb" in u);
    const primaryThreadUse = Object.values(doc.uses).find((u): u is { thread: string } => "thread" in u);
    const matchedOrb = primaryOrbUse
      ? orbs.find((o) => orbFitsThread(o, primaryOrbUse.orb) || String(o.id) === String(primaryOrbUse.orb) || o.name === primaryOrbUse.orb)
      : orbs[0];
    const assetThreadName = matchedOrb?.network ?? (primaryOrbUse ? String(primaryOrbUse.orb) : undefined) ?? primaryThreadUse?.thread;
    const currentPair: [string, string] =
      Array.isArray(inp.default) && inp.default.length >= 2
        ? [String(inp.default[0] ?? ""), String(inp.default[1] ?? "")]
        : ["", ""];
    const assetsInputCount = Object.values(doc.inputs ?? {}).filter(
      (x) => x && typeof x.schema === "object" && (x.schema as Record<string, unknown>).type === "assets",
    ).length;
    const handleRemoveInput = () => {
      const nextInputs = { ...(doc.inputs ?? {}) };
      delete nextInputs[key];
      onChangeDoc({ ...doc, inputs: Object.keys(nextInputs).length > 0 ? nextInputs : undefined });
      nav.go({ source: undefined });
    };

    return (
      <div className="flex h-full flex-col" data-testid="live-source-panel">
        <div className="border-b border-border/60 px-5 py-4">
          <div className="flex items-center text-xs font-medium text-muted-foreground">
            Input (`inputs`) · {inp.by}
            {isAssetsInput && assetsInputCount > 1 ? (
              <button
                type="button"
                onClick={handleRemoveInput}
                title={`Remove ${key}`}
                aria-label={`Remove ${key}`}
                className="ml-auto mr-1 rounded-md p-1 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
              >
                <Trash2 className="size-3.5" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => nav.go({ source: undefined })}
              className={cn(
                "rounded-md p-1 transition-colors hover:bg-muted active:scale-[0.96] relative after:absolute after:-inset-2 after:content-['']",
                !(isAssetsInput && assetsInputCount > 1) && "ml-auto",
              )}
              aria-label="close"
            >
              <X className="size-4" />
            </button>
          </div>
          <div className="mt-1 font-mono text-lg font-semibold">{key}</div>
        </div>

        <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4 text-[12.5px]">
          <label className="block space-y-1">
            <span className="text-xs font-medium text-muted-foreground">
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

          {isAssetsInput ? (
            <div className="space-y-1.5">
              <span className="text-xs font-medium text-muted-foreground">Pair</span>
              <PairPicker
                threadName={assetThreadName}
                orbId={matchedOrb?.id}
                value={currentPair}
                onChange={(nextPair) => {
                  setDefaultDraft(JSON.stringify(nextPair));
                  patchInput({ default: nextPair });
                }}
              />
            </div>
          ) : null}

          <label className="block space-y-1">
            <span className="text-xs font-medium text-muted-foreground">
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
            <div className="mb-1 text-xs font-medium text-muted-foreground">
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
        <div className="flex items-center text-xs font-medium text-muted-foreground">
          Room (`rooms`) · from {room.from}
          <button
            type="button"
            onClick={() => nav.go({ source: undefined })}
            className="ml-auto rounded-md p-1 transition-colors hover:bg-muted active:scale-[0.96] relative after:absolute after:-inset-2 after:content-['']"
            aria-label="close"
          >
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-1 font-mono text-lg font-semibold">{key}</div>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4 text-[12.5px]">
        <label className="block space-y-1">
          <span className="text-xs font-medium text-muted-foreground">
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
          <span className="text-xs font-medium text-muted-foreground">
            Relative room pattern
          </span>
          <input
            value={room.room}
            onChange={(e) => patchRoom({ room: e.target.value })}
            className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-mono text-[11.5px] outline-none focus:border-primary"
          />
        </label>

        <label className="block space-y-1">
          <span className="text-xs font-medium text-muted-foreground">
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
          <span className="text-xs font-medium text-muted-foreground">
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
        <div className="flex items-center text-xs font-medium text-muted-foreground">
          Live Mission
          <button
            type="button"
            onClick={() => nav.go({ mission: undefined })}
            className="ml-auto rounded-md p-1 transition-colors hover:bg-muted active:scale-[0.96] relative after:absolute after:-inset-2 after:content-['']"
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
              runAction("Drain", () =>
                killRequest(sectorId, missionId, "drained from the Strategy Builder"),
              )
            }
            className="flex items-center justify-center gap-1 rounded-xl border border-destructive/40 px-1.5 py-2 text-[11.5px] font-semibold whitespace-nowrap text-destructive transition-[background-color,transform] duration-150 hover:bg-destructive/10 active:scale-[0.96] disabled:opacity-40"
          >
            <OctagonX className="size-3.5 shrink-0" /> Drain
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
        <div className="mb-2 text-xs font-medium text-muted-foreground">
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
  onDeploy,
  onLoadStarter,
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
  onDeploy: () => void;
  onLoadStarter?: () => void;
}) {

  const usesEntries = Object.entries(doc.uses);
  const roomEntries = Object.entries(doc.rooms ?? {});
  const inputEntries = Object.entries(doc.inputs ?? {});
  const surfaceCount = usesEntries.length + roomEntries.length + inputEntries.length;
  const activeOrbs = React.useMemo(() => orbs.filter((o) => o.state !== "archived"), [orbs]);

  const handleAddOrb = (orb: Orb) => {
    // If an existing orb handle has no matching orb in this sector (e.g. a paper-net template opened
    // in a Uniswap sector), rebind that handle to the chosen orb and align its stale pair defaults.
    const unmatchedEntry = Object.entries(doc.uses).find(
      ([, u]) =>
        "orb" in u &&
        !activeOrbs.some((o) =>
          typeof u.orb === "number" ? o.id === u.orb : orbFitsThread(o, String(u.orb)),
        ),
    );
    let handle: string;
    if (unmatchedEntry) {
      handle = unmatchedEntry[0];
    } else {
      handle = "main";
      let n = 2;
      while (doc.uses[handle]) handle = `orb_${n++}`;
    }
    const nextUses = { ...doc.uses, [handle]: { orb: orb.network } };
    const nextInputs = syncInputsForOrbNetwork({ ...doc, uses: nextUses }, handle, orb.network);
    onChangeDoc({
      ...doc,
      uses: nextUses,
      ...(nextInputs ? { inputs: nextInputs } : {}),
    });
    onSelectOrb(orb.id);
  };

  const handleAddPair = () => {
    const emptyExisting = Object.entries(doc.inputs ?? {}).find(
      ([, inp]) =>
        inp &&
        typeof inp.schema === "object" &&
        (inp.schema as Record<string, unknown>).type === "assets" &&
        (!Array.isArray(inp.default) || inp.default.length < 2),
    );
    if (emptyExisting) {
      nav.go({ page: undefined, source: encodeSourceRef("inputs", emptyExisting[0]), block: undefined, mission: undefined });
      return;
    }
    let key = "pair";
    let n = 2;
    while (doc.inputs?.[key]) key = `pair_${n++}`;
    onChangeDoc({
      ...doc,
      inputs: {
        ...(doc.inputs ?? {}),
        [key]: {
          schema: { type: "assets", mode: "spot" },
          by: "fixed",
          default: [],
        },
      },
    });
    nav.go({ page: undefined, source: encodeSourceRef("inputs", key), block: undefined, mission: undefined });
  };
  const overviewAssets = React.useMemo(() => {
    const out: string[] = [];
    for (const inp of Object.values(doc.inputs ?? {})) {
      if (Array.isArray(inp?.default)) out.push(...inp.default.map(String));
    }
    return out;
  }, [doc.inputs]);
  const overviewThreads = React.useMemo(
    () => [
      ...Object.values(doc.uses).map((u) => ("orb" in u ? String(u.orb) : u.thread)),
      ...orbs.map((o) => o.network),
    ],
    [doc.uses, orbs],
  );
  const overviewAssetOpts = useAssetDisplayOptions(overviewThreads, overviewAssets);
  // Every orb the strategy trades through, and every market it is given (an `assets` input), so two orbs, two
  // pairs or a spot pair beside a perp all list here; nothing assumes one venue or one pair.
  const orbRows = strategyOrbs(doc, orbs, deployment, selectedOrbId, overviewAssetOpts);
  const pairInputs = React.useMemo(
    () =>
      Object.entries(doc.inputs ?? {}).filter(
        ([, inp]) => inp && typeof inp.schema === "object" && (inp.schema as Record<string, unknown>).type === "assets",
      ),
    [doc.inputs],
  );


  return (
    <div className="flex h-full flex-col text-[13px]" data-testid="live-overview-panel">

      {/* Tab Body */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="flex min-h-full flex-col pb-3">
            {/* The orbs it trades through, each with the markets it trades there. */}
            <section className="pt-2 pb-1" data-testid="strategy-orbs">
              <div className="flex h-7 items-center justify-between gap-2 px-4 text-xs text-muted-foreground">
                <span>{orbRows.length === 1 ? "Orb" : "Orbs"}</span>
                <div className="flex items-center gap-1">
                  {activeOrbs.length > 0 ? (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          data-testid="strategy-add-orb"
                          className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
                        >
                          <Plus className="size-3" /> Add orb
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end" className="w-56">
                        <DropdownMenuLabel className="text-[11px]">Connect an orb</DropdownMenuLabel>
                        <DropdownMenuSeparator />
                        {activeOrbs.map((orb) => (
                          <DropdownMenuItem
                            key={orb.id}
                            onSelect={() => handleAddOrb(orb)}
                            className="flex items-center justify-between gap-2 text-xs cursor-pointer"
                          >
                            <span className="truncate font-medium">{orb.name}</span>
                            <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                              {orb.network}
                            </span>
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  ) : (
                    <Link
                      to="/observatory/orbs"
                      className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
                    >
                      <Plus className="size-3" /> New orb
                    </Link>
                  )}
                  <button
                    type="button"
                    data-testid="strategy-add-pair"
                    onClick={handleAddPair}
                    className="inline-flex cursor-pointer items-center gap-0.5 rounded px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-sidebar-accent hover:text-foreground"
                  >
                    <Plus className="size-3" /> Add pair
                  </button>
                </div>
              </div>
              {orbRows.length === 0 ? (
                <div className="space-y-2 px-4 pb-2.5">
                  <p className="text-xs text-muted-foreground">
                    Add an orb and pairs when you&apos;re ready, or start adding steps on the canvas.
                  </p>
                  {pairInputs.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                      {pairInputs.map(([k, inp]) => {
                        const label = Array.isArray(inp.default) && inp.default.length >= 2
                          ? formatPairDisplay(inp.default.map(String), { ...overviewAssetOpts, showNetwork: true }) || k
                          : `${k} (pick pair)`;
                        return (
                          <button
                            key={k}
                            type="button"
                            onClick={() => nav.go({ page: undefined, source: encodeSourceRef("inputs", k), block: undefined, mission: undefined })}
                            className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md bg-sidebar-accent px-2 text-[11px] text-sidebar-accent-foreground hover:bg-sidebar-accent/80"
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                  )}
                  {usesEntries.length === 0 && onLoadStarter ? (
                    <button
                      type="button"
                      onClick={onLoadStarter}
                      data-testid="load-starter-template-button"
                      className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border/70 bg-muted/35 px-2.5 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                    >
                      <Sparkles className="size-3" /> Load starter template (Spot Pullback)
                    </button>
                  ) : null}
                </div>
              ) : (
                orbRows.map((r) => {
                  const cls = "flex w-full items-start gap-2.5 px-4 py-2 text-left text-[13px] transition-colors";
                  return (
                    <div key={r.handle} className={cls}>
                      <span
                        className={cn(
                          "mt-[7px] size-1.5 shrink-0 rounded-full",
                          !r.orb ? "bg-muted-foreground/40" : r.orb.state === "connected" && !r.orb.last_error ? "bg-emerald-500" : "bg-amber-500",
                        )}
                      />
                      <span className="flex min-w-0 flex-1 flex-col gap-1">
                        {r.orb ? (
                          <Link
                            to="/observatory/orbs/$orbId"
                            params={{ orbId: String(r.orb.id) }}
                            className="flex items-center gap-1.5 rounded-md hover:underline"
                          >
                            <span className="truncate font-medium text-foreground">{r.orb.name}</span>
                            <span className="text-xs text-muted-foreground tabular-nums">#{r.orb.id}</span>
                            <ChevronRight className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
                          </Link>
                        ) : (
                          <button
                            type="button"
                            onClick={() => nav.go({ page: undefined, source: encodeSourceRef("uses", r.handle), block: undefined, mission: undefined })}
                            className="flex cursor-pointer items-center gap-1.5 text-left hover:underline"
                          >
                            <span className="truncate font-medium text-amber-600 dark:text-amber-400">
                              {typeof r.ref === "number" ? `Orb #${r.ref} isn't in this sector` : `No ${r.ref} orb in sector`}
                            </span>
                            <ChevronRight className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
                          </button>
                        )}
                        {r.markets.length ? (
                          <span className="flex flex-wrap gap-1">
                            {r.markets.map((m) => (
                              <button
                                key={m.key}
                                type="button"
                                title={`Edit ${m.key}`}
                                onClick={() =>
                                  nav.go({
                                    page: undefined,
                                    source: encodeSourceRef("inputs", m.key),
                                    block: undefined,
                                    mission: undefined,
                                  })
                                }
                                className="inline-flex h-5 cursor-pointer items-center gap-1 rounded-md bg-sidebar-accent px-1.5 text-[11px] text-sidebar-accent-foreground transition-colors hover:bg-sidebar-accent/75 hover:ring-1 hover:ring-border"
                              >
                                {m.pair}
                                {m.mode ? <span className="text-muted-foreground">{m.mode}</span> : null}
                              </button>
                            ))}
                          </span>
                        ) : null}
                      </span>
                    </div>
                  );
                })
              )}
            </section>
            <dl className="pb-2">
              <PropRow label="Running">
                {deployment ? (
                  <button
                    type="button"
                    onClick={() => nav.go({ mode: "live", block: undefined, source: undefined, mission: undefined })}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded text-foreground hover:underline"
                  >
                    <span className={cn("size-1.5 rounded-full", deployment.state === "deployed" ? "bg-emerald-500" : "bg-amber-500")} />
                    Deployment #{deployment.id}, {deployment.state.replaceAll("_", " ")}
                  </button>
                ) : (
                  <span className="text-muted-foreground">Not deployed</span>
                )}
              </PropRow>
            </dl>

            <label className="block px-4 pt-1 pb-3">
              <span className="mb-1 block text-xs text-muted-foreground">Directions for the Scout</span>
              <textarea
                rows={4}
                ref={(el) => {
                  if (el) fitTextarea(el);
                }}
                onInput={(e) => fitTextarea(e.currentTarget)}
                value={doc.directions ?? ""}
                onChange={(e) => onChangeDoc({ ...doc, directions: e.target.value || undefined })}
                placeholder="The trading idea, in plain words. The Scout reads this before it answers."
                className="-mx-2 block max-h-80 w-[calc(100%+1rem)] resize-none rounded-lg bg-transparent px-2 py-1.5 text-[13px] leading-relaxed text-pretty outline-none ring-1 ring-transparent transition-[box-shadow,background-color] hover:bg-sidebar-accent/40 focus:bg-sidebar-accent/40 focus:ring-sidebar-ring"
              />
            </label>

            <div className="border-t border-sidebar-border" />

            {(
              [
                { page: "tools", icon: Wrench, label: "Tool surface", count: surfaceCount },
                { page: "chat", icon: MessageSquare, label: "Chat with the agent", count: null },
              ] as const
            ).map((r) => (
              <button
                key={r.page}
                type="button"
                onClick={() => nav.go({ page: r.page })}
                data-testid={`open-page-${r.page}`}
                className="flex h-10 w-full cursor-pointer items-center gap-2 border-b border-sidebar-border px-4 text-left text-[13px] transition-colors hover:bg-sidebar-accent/50"
              >
                <r.icon className="size-3.5 text-muted-foreground" />
                {r.label}
                {r.count !== null ? <span className="text-muted-foreground tabular-nums">{r.count}</span> : null}
                <ChevronRight className="ml-auto size-3.5 text-muted-foreground" />
              </button>
            ))}

        </div>





      </div>

    </div>
  );
}

/** Grows a textarea to fit its text (capped by its max-height), so long directions read in full. */
function fitTextarea(el: HTMLTextAreaElement) {
  el.style.height = "auto";
  el.style.height = `${el.scrollHeight + 2}px`;
}
