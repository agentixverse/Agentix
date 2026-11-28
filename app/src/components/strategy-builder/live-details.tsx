import * as React from "react";
import { Link } from "@tanstack/react-router";
import { AnimatePresence, motion } from "framer-motion";
import { AlertTriangle, ArrowRight, Check, Code2, ExternalLink, Layers, OctagonX, Send, ShieldAlert, Sparkles, X, XCircle } from "lucide-react";

import { getApiErrorMessage } from "@/api/client";
import type { HostDeployment } from "@/api/hooks/use-deployments";
import type { MissionRow } from "@/api/hooks/use-trades";
import { saveGroupRequest, templateChatRequest, useOrderSchema, type CheckAnswer } from "@/api/hooks/use-templates";
import type { JournalRow } from "@/api/hooks/use-tests";
import { closeRequest, killRequest, stopRequest } from "@/api/hooks/use-trades";
import type { Orb } from "@/types/orb";
import type { ThreadRelease } from "@/api/hooks/use-thread-registry";
import { cn } from "@/utils";

import { deploymentChatRequest } from "./api-extra";
import {
  SPOT_ORDER_TYPES,
  connectionKind,
  describeNode,
  nodeConnections,
  primaryTradeConnection,
  updateNodeInDoc,
  walkStrategyTree,
  type BuilderMode,
  type BuilderNav,
  type BuilderTab,
  type SpotOrderType,
  type StrategyDoc,
  type StrategyNode,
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
  const panelKey = search.mission != null ? `mission-${search.mission}` : search.source ? `source-${search.source}` : search.block ? `block-${search.block}` : "overview";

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
          <LiveSourcePanel sourceKey={search.source} doc={doc} onChangeDoc={onChangeDoc} threads={threads} nav={nav} />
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
            deployment={deployment}
            nav={nav}
          />
        )}
      </motion.div>
    </AnimatePresence>
  );
}

// ── Block Inspector ─────────────────────────────────────────────────────────────────────────────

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
  const orderVia = parsed?.node.type === "order" ? parsed.node.via : undefined;
  const viaConn = orderVia ? (doc.connections[orderVia] as { trade?: string; mode?: string } | undefined) : undefined;
  const orderTypeNow = parsed?.node.type === "order" ? String(parsed.node.fields?.type ?? "market") : undefined;
  const orderSchemaQuery = useOrderSchema(viaConn?.trade, viaConn?.mode ?? "spot", orderTypeNow);
  const orderSchema = orderSchemaQuery.data;

  if (!parsed) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-[13px] text-muted-foreground">
        <div>Block &ldquo;{blockId}&rdquo; not found in this strategy.</div>
        <button type="button" onClick={() => nav.go({ block: undefined })} className="rounded-lg border px-3 py-1 text-xs font-semibold text-foreground hover:bg-muted">
          Back to overview
        </button>
      </div>
    );
  }

  const n = parsed.node;
  const refusals = (check?.refusals ?? []).filter(
    (r) => r.block === parsed.number || r.pointer === parsed.pointer || r.pointer.startsWith(`${parsed.pointer}/`),
  );
  const connKeys = Object.keys(doc.connections);
  const reads = nodeConnections(n, connKeys);
  const blockJournal = journal.filter((j) => j.content.block === parsed.number || j.content.id === parsed.id).slice(-20).reverse();

  const patchNode = (patch: Partial<StrategyNode>) => {
    onChangeDoc(updateNodeInDoc(doc, parsed.id, (cur) => ({ ...cur, ...patch })));
  };

  const patchOrderField = (fieldPatch: Record<string, unknown>) => {
    onChangeDoc(
      updateNodeInDoc(doc, parsed.id, (cur) => {
        const nextFields: Record<string, unknown> = { ...(cur.fields ?? {}), ...fieldPatch };
        for (const [k, v] of Object.entries(nextFields)) {
          if (v === undefined) delete nextFields[k];
        }
        return { ...cur, fields: nextFields };
      }),
    );
  };

  return (
    <div className="flex h-full flex-col" data-testid="live-details-panel">
      <div className="border-b px-5 pt-4 pb-3.5">
        <div className="flex items-center gap-2 text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
          <span className="rounded bg-muted px-1 py-0.5 font-mono text-[10px] text-foreground">{parsed.number}</span>
          <span>{n.type ?? "branch"}</span>
          <span className="text-muted-foreground/40">·</span>
          <span className="truncate">{n.title || parsed.id}</span>
          <button type="button" onClick={() => nav.go({ block: undefined })} className="ml-auto rounded-md p-1 transition-colors hover:bg-muted active:scale-[0.95]" aria-label="close">
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-2 text-[14px] leading-snug font-medium">{describeNode(n)}</div>
      </div>

      <div className="flex gap-1 border-b px-3" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => nav.go({ tab: t.id })}
            className={cn(
              "relative px-2.5 py-2 text-[12px] font-medium transition-colors duration-150",
              tab === t.id ? "text-foreground" : "text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
            {tab === t.id ? (
              <motion.span
                layoutId="live-details-tab"
                transition={{ type: "spring", visualDuration: 0.2, bounce: 0.1 }}
                className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-primary"
              />
            ) : null}
          </button>
        ))}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4 text-[12.5px]">
        {tab === "details" ? (
          <div className="space-y-3">
            {refusals.map((r, idx) => (
              <div key={`${r.code}-${idx}`} className="flex items-start gap-2 rounded-xl border border-red-500/40 bg-red-500/[0.06] px-3 py-2.5 text-[12px] text-red-700 dark:text-red-300">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
                <div>
                  <div className="font-mono text-[10.5px] font-semibold">{r.code}</div>
                  <div className="mt-0.5 leading-snug">{r.reason}</div>
                </div>
              </div>
            ))}

            <label className="block space-y-1">
              <span className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">Title</span>
              <input
                value={n.title ?? ""}
                onChange={(e) => patchNode({ title: e.target.value || undefined })}
                className="w-full rounded-lg border bg-background px-2.5 py-1.5 text-[12.5px] outline-none focus:border-primary"
              />
            </label>

            {n.type === "listen" ? (
              <div className="space-y-2 rounded-xl border bg-muted/30 p-3">
                <div className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">Listener</div>
                <div className="flex items-center justify-between gap-2 text-[12px]">
                  <span className="text-muted-foreground">Room connection</span>
                  <span className="rounded bg-background px-2 py-0.5 font-mono text-[11.5px]">{n.on ?? "—"}</span>
                </div>
                <label className="flex cursor-pointer items-center gap-1.5 text-[12px]">
                  <input
                    type="checkbox"
                    checked={!!n.notify}
                    onChange={(e) => patchNode({ notify: e.target.checked || undefined })}
                    className="accent-primary"
                  />
                  <span>Notify scout when triggered</span>
                </label>
              </div>
            ) : null}

            {n.type === "logic" && (n.asks_scout || n.asks_user) ? (
              <div className="space-y-1.5 rounded-xl border bg-muted/30 p-3 text-[12px]">
                <div className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">
                  {n.asks_scout ? "Scout gate" : "User approval gate"}
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">Asks for</span>
                  <span className="rounded bg-background px-2 py-0.5 font-mono text-[11.5px]">{n.asks_scout ?? n.asks_user}</span>
                </div>
                {n.ask?.deadline ? (
                  <div className="flex items-center justify-between">
                    <span className="text-muted-foreground">Deadline</span>
                    <span className="font-mono text-[11.5px]">{n.ask.deadline}</span>
                  </div>
                ) : null}
              </div>
            ) : null}

            {n.keep && Object.keys(n.keep).length > 0 ? (
              <div className="space-y-1.5 rounded-xl border bg-muted/30 p-3">
                <div className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">Saved store (`keep`)</div>
                {Object.entries(n.keep).map(([k, expr]) => (
                  <div key={k} className="flex items-center justify-between gap-2 text-[11.5px]">
                    <span className="font-mono font-semibold">{k}</span>
                    <span className="truncate font-mono text-muted-foreground">{expr}</span>
                  </div>
                ))}
              </div>
            ) : null}

            {n.type === "logic" || n.type === "listen" ? (
              <label className="block space-y-1">
                <span className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">Pass (CEL formula)</span>
                <input
                  value={n.pass ?? ""}
                  onChange={(e) => patchNode({ pass: e.target.value || undefined })}
                  className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-mono text-[11.5px] outline-none focus:border-primary"
                />
              </label>
            ) : null}

            {parsed.isBranch ? (
              <label className="block space-y-1">
                <span className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">Branch guard (CEL)</span>
                <input
                  value={n.guard ?? ""}
                  onChange={(e) => patchNode({ guard: e.target.value || undefined })}
                  placeholder="Leave blank for fallback branch"
                  className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-mono text-[11.5px] outline-none focus:border-primary"
                />
              </label>
            ) : null}

            {n.type === "order" ? (
              <div className="space-y-2.5 rounded-xl border bg-muted/30 p-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">
                    {(orderSchema?.mode ?? viaConn?.mode ?? "spot").toUpperCase()} order fields
                  </div>
                  {orderSchema && !orderSchema.venue_supports_stops ? (
                    <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-[10px] font-medium text-amber-600 dark:text-amber-400">
                      Harness-managed exits
                    </span>
                  ) : null}
                </div>
                {orderSchema && !orderSchema.venue_supports_stops ? (
                  <p className="text-[11px] leading-snug text-muted-foreground">
                    This venue does not support native resting stops. Exits are harness-managed — Agentix must stay online to exit.
                  </p>
                ) : null}
                <div className="grid grid-cols-2 gap-2">
                  {String(n.fields?.type ?? "market") !== "close" ? (
                    <label className="space-y-1">
                      <span className="text-[10.5px] text-muted-foreground">Side</span>
                      <select
                        value={String(n.fields?.side ?? "buy")}
                        onChange={(e) => patchOrderField({ side: e.target.value })}
                        className="w-full rounded-lg border bg-background px-2 py-1 font-medium outline-none"
                      >
                        <option value="buy">buy</option>
                        <option value="sell">sell</option>
                      </select>
                    </label>
                  ) : (
                    <div className="space-y-1">
                      <span className="text-[10.5px] text-muted-foreground">Action</span>
                      <div className="rounded-lg border bg-muted/40 px-2 py-1 text-[11.5px] font-medium text-muted-foreground">
                        Mode-agnostic close
                      </div>
                    </div>
                  )}
                  <label className="space-y-1">
                    <span className="text-[10.5px] text-muted-foreground">Order type</span>
                    <select
                      value={String(n.fields?.type ?? "market")}
                      onChange={(e) => {
                        const nextType = e.target.value as SpotOrderType | "close";
                        const extra: Record<string, unknown> = { type: nextType };
                        if (nextType === "close") {
                          extra.side = undefined;
                          if (!n.fields?.qty) extra.qty = "held";
                        } else if (!n.fields?.side) {
                          extra.side = "buy";
                        }
                        if (nextType === "stop_loss" || nextType === "stop_loss_limit" || nextType === "take_profit" || nextType === "take_profit_limit") {
                          if (!n.fields?.trigger_price) extra.trigger_price = { cel: "bars.body[0].close * 0.95" };
                        } else {
                          extra.trigger_price = undefined;
                        }
                        if (nextType === "limit" || nextType === "stop_loss_limit" || nextType === "take_profit_limit") {
                          if (!n.fields?.price) extra.price = { cel: "bars.body[0].close" };
                          if (!n.fields?.time_in_force) extra.time_in_force = "gtc";
                        } else {
                          extra.price = undefined;
                          extra.post_only = undefined;
                        }
                        if (nextType === "oco") {
                          extra.stop_loss = { trigger_price: { cel: "bars.body[0].close * 0.95" } };
                          extra.take_profit = { trigger_price: { cel: "bars.body[0].close * 1.08" } };
                        } else if (!orderSchema?.brackets) {
                          extra.stop_loss = undefined;
                          extra.take_profit = undefined;
                        }
                        patchOrderField(extra);
                      }}
                      className="w-full rounded-lg border bg-background px-2 py-1 font-medium outline-none"
                    >
                      {orderSchema?.subtypes?.length ? (
                        <>
                          <optgroup label="Execution">
                            {orderSchema.subtypes
                              .filter((s) => s.category === "execution")
                              .map((s) => (
                                <option key={s.type} value={s.type}>
                                  {s.type === "close" ? "Close (mode-agnostic)" : s.type}
                                </option>
                              ))}
                          </optgroup>
                          {orderSchema.subtypes.some((s) => s.category === "venue_protection") ? (
                            <optgroup label="Venue Protection (survives offline)">
                              {orderSchema.subtypes
                                .filter((s) => s.category === "venue_protection")
                                .map((s) => (
                                  <option key={s.type} value={s.type}>
                                    {s.type.replaceAll("_", " ")} ✓
                                  </option>
                                ))}
                            </optgroup>
                          ) : null}
                        </>
                      ) : (
                        <>
                          <optgroup label="Execution">
                            <option value="market">Market</option>
                            <option value="limit">Limit</option>
                            <option value="close">Close (mode-agnostic)</option>
                          </optgroup>
                          <optgroup label="Venue Protection (survives offline)">
                            {SPOT_ORDER_TYPES.filter((o) => o.id !== "market" && o.id !== "limit").map((o) => (
                              <option key={o.id} value={o.id}>
                                {o.label} {o.qualifiesStop ? "✓" : ""}
                              </option>
                            ))}
                          </optgroup>
                        </>
                      )}
                    </select>
                  </label>
                </div>

                {/* Sparse optional Venue Protection brackets (only shown when venue declares brackets: true) */}
                {orderSchema?.brackets && (n.fields?.type === "market" || n.fields?.type === "limit") && n.fields?.side === "buy" ? (
                  <div className="space-y-1.5 rounded-lg border border-dashed bg-background/60 p-2">
                    <div className="text-[10px] font-semibold tracking-wider text-muted-foreground uppercase">
                      Venue Protection Brackets (survives offline)
                    </div>
                    {(["stop_loss", "take_profit"] as const).map((bk) => {
                      const val = n.fields?.[bk] as { trigger_price?: unknown } | undefined;
                      return (
                        <div key={bk} className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="font-mono text-muted-foreground">{bk}</span>
                          {val ? (
                            <div className="flex items-center gap-1.5">
                              <input
                                value={
                                  typeof val.trigger_price === "object" && val.trigger_price && "cel" in val.trigger_price
                                    ? String((val.trigger_price as { cel: string }).cel)
                                    : String(val.trigger_price ?? "")
                                }
                                onChange={(e) => patchOrderField({ [bk]: { trigger_price: { cel: e.target.value } } })}
                                className="w-36 rounded border bg-background px-1.5 py-0.5 font-mono text-[10.5px] outline-none focus:border-primary"
                              />
                              <button
                                type="button"
                                onClick={() => patchOrderField({ [bk]: undefined })}
                                className="text-[10px] text-muted-foreground hover:text-foreground"
                              >
                                Clear
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              onClick={() =>
                                patchOrderField({
                                  [bk]: { trigger_price: { cel: bk === "stop_loss" ? "bars.body[0].close * 0.95" : "bars.body[0].close * 1.05" } },
                                })
                              }
                              className="rounded border border-dashed px-2 py-0.5 text-[10px] text-muted-foreground hover:border-foreground/40 hover:text-foreground"
                            >
                              Empty · + Set
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                ) : null}

                {/* Protection Posture summary for this entry block from `composer check` */}
                {(() => {
                  const prot = (check?.protection ?? []).find((p) => p.entry_block === parsed.number);
                  if (!prot) return null;
                  return (
                    <div className="flex items-center justify-between gap-2 rounded-lg border bg-background/70 px-2.5 py-1.5 text-[11px]">
                      <span className="text-muted-foreground">Protection</span>
                      {prot.survives_offline ? (
                        <span className="font-medium text-emerald-500">
                          Venue-held stop · survives offline{prot.venue_stop_updates_on ? " (trailing needs online)" : ""}
                        </span>
                      ) : (
                        <span className="font-medium text-amber-500">
                          Harness-managed exit only · Agentix must stay online
                        </span>
                      )}
                    </div>
                  );
                })()}

                <label className="block space-y-1">
                  <span className="text-[10.5px] text-muted-foreground">Quantity (`held` or CEL expression)</span>
                  <input
                    value={
                      n.fields?.qty === "held"
                        ? "held"
                        : typeof n.fields?.qty === "object" && n.fields?.qty && "cel" in n.fields.qty
                          ? String((n.fields.qty as { cel: string }).cel)
                          : String(n.fields?.qty ?? "")
                    }
                    onChange={(e) => {
                      const v = e.target.value.trim();
                      patchOrderField({ qty: v === "held" ? "held" : { cel: v || "0.1" }, quote_qty: undefined });
                    }}
                    className="w-full rounded-lg border bg-background px-2.5 py-1 font-mono text-[11.5px] outline-none focus:border-primary"
                  />
                </label>

                {n.fields?.trigger_price !== undefined ? (
                  <label className="block space-y-1">
                    <span className="text-[10.5px] text-muted-foreground">Trigger price (CEL)</span>
                    <input
                      value={
                        typeof n.fields.trigger_price === "object" && n.fields.trigger_price && "cel" in n.fields.trigger_price
                          ? String((n.fields.trigger_price as { cel: string }).cel)
                          : String(n.fields.trigger_price ?? "")
                      }
                      onChange={(e) => patchOrderField({ trigger_price: { cel: e.target.value } })}
                      className="w-full rounded-lg border bg-background px-2.5 py-1 font-mono text-[11.5px] outline-none focus:border-primary"
                    />
                  </label>
                ) : null}

                {n.fields?.type === "limit" || n.fields?.type === "stop_loss_limit" || n.fields?.type === "take_profit_limit" ? (
                  <div className="flex items-center gap-3">
                    <label className="flex items-center gap-1.5 text-[11.5px]">
                      <span className="text-muted-foreground">TIF</span>
                      <select
                        value={String(n.fields?.time_in_force ?? "gtc")}
                        onChange={(e) => patchOrderField({ time_in_force: e.target.value as TimeInForce })}
                        className="rounded border bg-background px-1.5 py-0.5 uppercase outline-none"
                      >
                        <option value="gtc">GTC</option>
                        <option value="ioc">IOC</option>
                        <option value="fok">FOK</option>
                      </select>
                    </label>
                    {n.fields?.type === "limit" ? (
                      <label className="flex cursor-pointer items-center gap-1.5 text-[11.5px]">
                        <input
                          type="checkbox"
                          checked={!!n.fields?.post_only}
                          onChange={(e) => patchOrderField({ post_only: e.target.checked || undefined })}
                          className="accent-primary"
                        />
                        <span>post_only</span>
                      </label>
                    ) : null}
                  </div>
                ) : null}

                <div className="flex flex-wrap items-center gap-3 pt-1 text-[11.5px]">
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={!!n.no_return}
                      onChange={(e) => patchNode({ no_return: e.target.checked || undefined })}
                      className="accent-primary"
                    />
                    <span>no_return</span>
                  </label>
                  <label className="flex items-center gap-1.5">
                    <span className="text-muted-foreground">bound</span>
                    <select
                      value={typeof n.bound === "string" ? n.bound : ""}
                      onChange={(e) => patchNode({ bound: e.target.value || undefined })}
                      className="rounded border bg-background px-1.5 py-0.5 text-[11px] outline-none"
                    >
                      <option value="">none</option>
                      <option value="once">once</option>
                    </select>
                  </label>
                </div>
              </div>
            ) : null}

            <label className="block space-y-1">
              <span className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">Directions (for scout)</span>
              <textarea
                rows={2}
                value={n.directions ?? ""}
                onChange={(e) => patchNode({ directions: e.target.value || undefined })}
                placeholder="Plain-language guidance for the scout…"
                className="w-full rounded-lg border bg-background px-2.5 py-1.5 text-[12px] outline-none focus:border-primary"
              />
            </label>
          </div>
        ) : null}

        {tab === "reads" ? (
          reads.length === 0 ? (
            <p className="text-muted-foreground">This node does not directly reference a named connection.</p>
          ) : (
            <div className="space-y-2">
              {reads.map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => nav.go({ source: k, block: undefined, mission: undefined })}
                  className="flex w-full items-center justify-between rounded-xl border px-3 py-2.5 text-left transition-colors hover:border-primary hover:bg-muted/40"
                >
                  <div>
                    <div className="font-mono text-[12px] font-semibold">{k}</div>
                    <div className="text-[11px] text-muted-foreground">{connectionKind(doc.connections[k]!)}</div>
                  </div>
                  <ArrowRight className="size-3.5 text-muted-foreground" />
                </button>
              ))}
            </div>
          )
        ) : null}

        {tab === "affects" ? (
          n.on_pass?.length ? (
            <ul className="space-y-2">
              {n.on_pass.map((rule, idx) => (
                <li key={idx} className="flex items-center gap-2 rounded-xl border bg-muted/40 px-3 py-2 font-mono text-[11.5px]">
                  <ArrowRight className="size-3.5 shrink-0 text-primary" />
                  set({JSON.stringify(rule[0])}, {JSON.stringify(rule[1])}, {JSON.stringify(rule[2])})
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-foreground">No `on_pass` rules on this node.</p>
          )
        ) : null}

        {tab === "activity" ? (
          blockJournal.length === 0 ? (
            <p className="text-muted-foreground">No durable journal entries recorded for block {parsed.number} yet.</p>
          ) : (
            <ol className="relative space-y-3 border-l pl-4">
              {blockJournal.map((row) => (
                <li key={row.id} className="relative">
                  <span className="absolute top-1 -left-[21px] size-2.5 rounded-full border-2 border-background bg-primary" />
                  <div className="text-[11px] text-muted-foreground tabular-nums">
                    {new Date(row.at).toLocaleTimeString()} · <b className="font-mono text-foreground">{row.type}</b>
                  </div>
                  <div className="mt-0.5 break-all font-mono text-[11px] text-muted-foreground">{JSON.stringify(row.content)}</div>
                </li>
              ))}
            </ol>
          )
        ) : null}

        {tab === "chat" ? (
          <LiveChatTab sectorId={sectorId} templateId={templateId} deploymentId={deployment?.id} label={n.title || parsed.id} />
        ) : null}
      </div>

      <AnimatePresence initial={false}>
        {nav.search.dev ? (
          <motion.div
            key="live-dev-json"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: "38%" }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.18, ease: PANEL_EASE }}
            className="overflow-hidden border-t"
          >
            <div className="h-full overflow-auto bg-zinc-950 px-4 py-3 font-mono text-[11px] leading-relaxed text-zinc-300">
              <div className="mb-1.5 flex items-center gap-1.5 font-sans text-[10px] font-semibold tracking-wider text-zinc-500 uppercase">
                <Code2 className="size-3" /> Block JSON ({parsed.pointer})
              </div>
              <pre>{JSON.stringify(n, null, 2)}</pre>
            </div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </div>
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
        setMessages((m) => [...m, { role: "system", text: "Save the strategy as a template first to chat with the scout." }]);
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
          Send instructions or questions about <b>{label}</b> directly to the host journal (`POST /templates/:id/chat` or `/deployments/:id/chat`).
        </p>
      ) : (
        <div className="space-y-2">
          {messages.map((m, i) => (
            <div
              key={i}
              className={cn(
                "rounded-xl px-3 py-2 text-[12px]",
                m.role === "user" ? "ml-auto max-w-[85%] bg-primary text-primary-foreground" : "max-w-[92%] bg-muted text-muted-foreground",
              )}
            >
              {m.text}
            </div>
          ))}
        </div>
      )}
      <form onSubmit={send} className="mt-auto flex items-center gap-1.5 rounded-xl border bg-background py-1.5 pr-1.5 pl-3 focus-within:border-primary/60">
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

// ── Source / Connection Inspector ───────────────────────────────────────────────────────────────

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
  const conn = doc.connections[sourceKey];
  if (!conn) return null;
  const kind = connectionKind(conn);
  const tradingThreads = threads.filter((t) => t.state === "installed" && Boolean((t.capabilities as Record<string, unknown> | undefined)?.trading));

  const patchConn = (patch: Record<string, unknown>) => {
    onChangeDoc({
      ...doc,
      connections: {
        ...doc.connections,
        [sourceKey]: { ...conn, ...patch },
      },
    });
  };

  return (
    <div className="flex h-full flex-col" data-testid="live-source-panel">
      <div className="border-b px-5 py-4">
        <div className="flex items-center text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
          {kind} connection
          <button type="button" onClick={() => nav.go({ source: undefined })} className="ml-auto rounded-md p-1 hover:bg-muted" aria-label="close">
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-1 font-mono text-lg font-semibold">{sourceKey}</div>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-5 py-4 text-[12.5px]">
        {kind === "trade" ? (
          <>
            <label className="block space-y-1">
              <span className="text-[10.5px] font-semibold text-muted-foreground uppercase">Trading thread</span>
              <select
                value={String(conn.trade ?? "")}
                onChange={(e) => patchConn({ trade: e.target.value })}
                className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-medium outline-none focus:border-primary"
              >
                {tradingThreads.length === 0 ? <option value={String(conn.trade ?? "")}>{String(conn.trade ?? "paper-dex")}</option> : null}
                {tradingThreads.map((t) => (
                  <option key={t.hash} value={t.name}>
                    {t.name} (v{t.version})
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-[10.5px] font-semibold text-muted-foreground uppercase">Mode</span>
              <input
                value={String(conn.mode ?? "spot")}
                onChange={(e) => patchConn({ mode: e.target.value })}
                className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-mono text-[12px] outline-none"
              />
            </label>
          </>
        ) : null}

        {kind === "room" ? (
          <>
            <label className="block space-y-1">
              <span className="text-[10.5px] font-semibold text-muted-foreground uppercase">Room pattern</span>
              <input
                value={String(conn.room ?? "")}
                onChange={(e) => patchConn({ room: e.target.value })}
                className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-mono text-[11.5px] outline-none"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[10.5px] font-semibold text-muted-foreground uppercase">In test (`in_test`)</span>
              <select
                value={String(conn.in_test ?? "")}
                onChange={(e) => patchConn({ in_test: e.target.value || undefined })}
                className="w-full rounded-lg border bg-background px-2.5 py-1.5 outline-none"
              >
                <option value="">refuse test if unsupplied (default)</option>
                <option value="pass">pass (disarm as pass)</option>
                <option value="block">block (disarm as block)</option>
              </select>
            </label>
          </>
        ) : null}

        <div className="rounded-xl border bg-zinc-950 p-3 font-mono text-[11px] text-zinc-300">
          <pre className="overflow-x-auto">{JSON.stringify(conn, null, 2)}</pre>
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
      <div className="border-b px-5 py-4">
        <div className="flex items-center text-[11px] font-semibold tracking-wider text-muted-foreground uppercase">
          Live Mission
          <button type="button" onClick={() => nav.go({ mission: undefined })} className="ml-auto rounded-md p-1 hover:bg-muted" aria-label="close">
            <X className="size-4" />
          </button>
        </div>
        <div className="mt-1 flex items-baseline gap-2.5">
          <span className="font-outfit text-2xl font-semibold tabular-nums">#{missionId}</span>
          <span className="rounded-full bg-primary/12 px-2 py-0.5 text-[11px] font-semibold text-primary">{m?.state ?? "unknown"}</span>
        </div>

        <div className="mt-3 grid grid-cols-3 gap-1.5">
          <button
            type="button"
            disabled={busy}
            onClick={() => runAction("Close mission", () => closeRequest(missionId, 1))}
            className="flex items-center justify-center gap-1 rounded-lg bg-foreground px-1.5 py-2 text-[11.5px] font-semibold whitespace-nowrap text-background transition-opacity hover:opacity-90 disabled:opacity-40"
          >
            <XCircle className="size-3.5 shrink-0" /> Close
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => setMovingStop((v) => !v)}
            className="flex items-center justify-center gap-1 rounded-lg border px-1.5 py-2 text-[11.5px] font-semibold whitespace-nowrap hover:bg-muted disabled:opacity-40"
          >
            <ShieldAlert className="size-3.5 shrink-0" /> Move stop
          </button>
          <button
            type="button"
            disabled={busy || !sectorId}
            onClick={() => sectorId && runAction("Mission kill", () => killRequest(sectorId, missionId, "Operator halt from Strategy Builder"))}
            className="flex items-center justify-center gap-1 rounded-lg border border-red-500/40 px-1.5 py-2 text-[11.5px] font-semibold whitespace-nowrap text-red-600 hover:bg-red-500/10 disabled:opacity-40"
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
        <div className="mb-2 text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">Journal events ({missionEvents.length})</div>
        {missionEvents.length === 0 ? (
          <p className="text-muted-foreground">No journal entries recorded for mission #{missionId} yet.</p>
        ) : (
          <ol className="relative space-y-3 border-l pl-4">
            {missionEvents.map((e) => (
              <li key={e.id} className="relative">
                <span className="absolute top-1 -left-[21px] size-2.5 rounded-full border-2 border-background bg-primary" />
                <div className="text-[11px] text-muted-foreground tabular-nums">
                  {new Date(e.at).toLocaleTimeString()} · <b className="font-mono text-foreground">{e.type}</b>
                </div>
                <div className="mt-0.5 break-all font-mono text-[10.5px] text-muted-foreground">{JSON.stringify(e.content)}</div>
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
  deployment,
  nav,
}: {
  doc: StrategyDoc;
  onChangeDoc: (next: StrategyDoc) => void;
  orbs: Orb[];
  selectedOrbId?: number;
  onSelectOrb: (orbId: number) => void;
  deployment: HostDeployment | null;
  nav: BuilderNav;
}) {
  const trade = primaryTradeConnection(doc);
  const selectedOrb = orbs.find((o) => o.id === selectedOrbId) ?? orbs[0];
  const orbDisconnected = selectedOrb && (selectedOrb.state !== "connected" || !!selectedOrb.last_error);
  const [groupMsg, setGroupMsg] = React.useState<string | null>(null);

  const handleSaveRootGroup = async () => {
    setGroupMsg(null);
    try {
      await saveGroupRequest({
        name: `${doc.name}-group`,
        group: doc.tree,
        connections: doc.connections,
      });
      setGroupMsg("Saved root group as reusable template.");
    } catch (err) {
      setGroupMsg(getApiErrorMessage(err, "Request failed"));
    }
  };

  return (
    <div className="flex h-full flex-col overflow-y-auto px-5 py-4 text-[12.5px]" data-testid="live-overview-panel">
      <div className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">Strategy file</div>

      <label className="mt-2 block space-y-1">
        <span className="text-[10.5px] text-muted-foreground">Name (slug)</span>
        <input
          value={doc.name}
          onChange={(e) => onChangeDoc({ ...doc, name: e.target.value })}
          className="w-full rounded-lg border bg-background px-2.5 py-1.5 font-mono text-[12px] outline-none focus:border-primary"
        />
      </label>

      <label className="mt-2.5 block space-y-1">
        <span className="text-[10.5px] text-muted-foreground">Directions (scout prose)</span>
        <textarea
          rows={2}
          value={doc.directions ?? ""}
          onChange={(e) => onChangeDoc({ ...doc, directions: e.target.value || undefined })}
          className="w-full rounded-lg border bg-background px-2.5 py-1.5 text-[12px] outline-none focus:border-primary"
        />
      </label>

      <div className="mt-3 space-y-2 rounded-xl border bg-muted/30 p-3">
        <div className="text-[10.5px] font-semibold tracking-wider text-muted-foreground uppercase">Target orb & venue</div>
        {orbs.length > 0 ? (
          <select
            value={selectedOrb?.id ?? ""}
            onChange={(e) => onSelectOrb(Number(e.target.value))}
            className="w-full rounded-lg border bg-background px-2.5 py-1.5 text-[12px] font-medium outline-none focus:border-primary"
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
          <div className="rounded-lg border border-amber-500/40 bg-amber-500/10 p-2.5 text-[11.5px] text-amber-800 dark:text-amber-200">
            <div className="font-semibold">Orb &ldquo;{selectedOrb.name}&rdquo; is {selectedOrb.state}</div>
            {selectedOrb.last_error ? <div className="mt-0.5 text-[11px] opacity-85">{selectedOrb.last_error}</div> : null}
            <Link
              to="/observatory/orbs/$orbId"
              params={{ orbId: String(selectedOrb.id) }}
              className="mt-1.5 inline-flex items-center gap-1 font-semibold text-primary underline underline-offset-2"
            >
              Connect orb & add API keys <ExternalLink className="size-3" />
            </Link>
          </div>
        ) : null}

        <div className="text-[11px] text-muted-foreground">
          Trade thread: <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10.5px]">{trade?.thread ?? "none"}</code> · Mode:{" "}
          <code className="rounded bg-muted px-1 py-0.5 font-mono text-[10.5px]">{trade?.mode ?? "spot"}</code>
        </div>
      </div>

      {deployment ? (
        <div className="mt-3 rounded-xl border px-3 py-2.5 text-[12px]">
          <div className="text-[10.5px] font-semibold text-muted-foreground uppercase">Active deployment</div>
          <div className="mt-1 flex items-center justify-between">
            <span className="font-semibold tabular-nums">#{deployment.id} · {deployment.state}</span>
            <span className="font-mono text-[11px] text-muted-foreground">v{deployment.version_id}</span>
          </div>
        </div>
      ) : null}

      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          onClick={handleSaveRootGroup}
          className="inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11.5px] font-semibold transition-colors hover:bg-muted active:scale-[0.97]"
        >
          <Layers className="size-3.5" /> Save group as template
        </button>
      </div>
      {groupMsg ? <div className="mt-1.5 text-[11px] text-muted-foreground">{groupMsg}</div> : null}

      <AnimatePresence initial={false}>
        {nav.search.dev ? (
          <motion.div
            key="full-doc-json"
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 220 }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.18, ease: PANEL_EASE }}
            className="mt-3 overflow-hidden rounded-xl border bg-zinc-950"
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

      <div className="mt-auto pt-4">
        <div className="rounded-xl border border-dashed p-3 text-[11.5px] text-muted-foreground">
          <Sparkles className="mr-1 inline size-3.5 text-primary" />
          Click any card, connection chip, or live mission to inspect and edit it.
        </div>
      </div>
    </div>
  );
}
