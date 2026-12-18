import { timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { join, normalize } from "node:path";
import { Refusal, Refused } from "@agentix/kernel";
import { KillRefused } from "@agentix/tradespace";
import {
  ConversationBusyError,
  NothingToAnswerError,
  SubmissionConflictError,
  type AgentixStrategyFile,
  type RunKind,
  type SubmissionMode,
  type TradeExplainContext,
  type TradeFill,
} from "@agentix/harness";
import { ScopeMismatchError } from "../agent-harness-store";
import type { AgentixHost } from "../composition";

function authorized(req: Request, expectedToken: string): boolean {
  const header = req.headers.get("authorization") ?? "";
  if (!header.startsWith("Bearer ")) return false;
  const provided = header.slice("Bearer ".length).trim();
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expectedToken, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

function errorResponse(err: unknown): Response {
  if (err instanceof Refusal) {
    return json({ error: err.message }, err.status);
  }
  if (err instanceof Refused) {
    return json({ error: err.message, step: err.step }, 409);
  }
  if (err instanceof KillRefused) {
    return json({ error: err.message }, 409);
  }
  if (err instanceof ScopeMismatchError) {
    return json({ error: err.message }, 403);
  }
  if (err instanceof ConversationBusyError || err instanceof SubmissionConflictError) {
    return json({ error: err.message }, 409);
  }
  if (err instanceof NothingToAnswerError) {
    return json({ error: err.message }, 400);
  }
  const msg = err instanceof Error ? err.message : String(err);
  return json({ error: msg || "request failed" }, 400);
}

async function readJson<T>(req: Request): Promise<T> {
  const text = await req.text();
  if (!text.trim()) return {} as T;
  return JSON.parse(text) as T;
}

export function serveHost(opts: {
  host: AgentixHost;
  hostname: string;
  port: number;
  appDistDir: string;
  apiToken?: string;
}) {
  const { host, hostname, port, appDistDir, apiToken } = opts;
  const hasAppDist = existsSync(join(appDistDir, "index.html"));

  const server = Bun.serve({
    hostname,
    port,
    idleTimeout: 120,
    async fetch(req) {
      const url = new URL(req.url);
      const path = url.pathname;
      const method = req.method.toUpperCase();

      // CORS preflight for local dev
      if (method === "OPTIONS") {
        return new Response(null, {
          status: 204,
          headers: {
            "access-control-allow-origin": "*",
            "access-control-allow-methods": "GET,POST,PUT,PATCH,DELETE,OPTIONS",
            "access-control-allow-headers": "content-type,authorization",
          },
        });
      }

      try {
        if (method === "GET" && (path === "/health" || path === "/api/health")) {
          return json({ ok: host.status().state === "open", ...host.status() });
        }

        if (apiToken && !authorized(req, apiToken)) {
          return json({ error: "a valid token is required" }, 401);
        }

        if (method === "GET" && path === "/api/lifecycle/readiness") {
          return json(host.lifecycleReadiness());
        }

        if (method === "GET" && path === "/api/bootstrap") {
          return json(host.bootstrap());
        }

        if (method === "GET" && path === "/api/sectors") {
          return json({ sectors: host.listHostSectors() });
        }

        if (method === "POST" && path === "/api/sectors") {
          const body = await readJson<{ name?: string }>(req);
          return json(host.createPaperSector(body), 201);
        }

        const sectorSelect = /^\/api\/sectors\/([^/]+)\/select$/.exec(path);
        if (method === "POST" && sectorSelect) {
          const id = Number(decodeURIComponent(sectorSelect[1]!));
          if (!Number.isInteger(id) || id <= 0) throw new Refusal(400, "invalid sector id");
          return json(await host.selectSector(id));
        }

        if (method === "GET" && path === "/api/templates") {
          return json({ templates: host.listStarterTemplates() });
        }

        // Saved strategy history / revisions (separate from execution journal)
        if (method === "GET" && path === "/api/strategies") {
          return json({ strategies: host.listSavedStrategies() });
        }

        if (method === "POST" && path === "/api/strategies") {
          const body = await readJson<{
            id?: string | number;
            name?: string;
            strategy: AgentixStrategyFile;
            commandId?: string;
            draftId?: string;
          }>(req);
          return json(host.saveStrategyRevision(body), 201);
        }

        const strategyMatch = /^\/api\/strategies\/([^/]+)$/.exec(path);
        if (strategyMatch) {
          const id = Number(decodeURIComponent(strategyMatch[1]!));
          if (!Number.isInteger(id) || id <= 0) throw new Refusal(400, "invalid strategy id");
          if (method === "GET") return json(host.getSavedStrategy(id));
          if (method === "DELETE") return json(host.deleteSavedStrategy(id));
        }

        if (method === "GET" && path === "/api/journal") {
          const limit = Number(url.searchParams.get("limit") ?? 60);
          const beforeRaw = url.searchParams.get("before");
          let beforeSeq: number | undefined;
          if (beforeRaw !== null && beforeRaw.trim() !== "") {
            beforeSeq = Number(beforeRaw);
            if (!Number.isInteger(beforeSeq) || beforeSeq <= 0) {
              throw new Refusal(400, "invalid before cursor");
            }
          }
          return json(host.readRecentJournal(Number.isFinite(limit) ? limit : 60, beforeSeq));
        }

        if (method === "GET" && path === "/api/stream") {
          const encoder = new TextEncoder();
          let unsub: (() => void) | null = null;
          let heartbeat: ReturnType<typeof setInterval> | null = null;
          const stream = new ReadableStream({
            start(controller) {
              const send = (payload: unknown) => {
                try {
                  controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
                } catch {
                  cleanup();
                }
              };
              const cleanup = () => {
                unsub?.();
                unsub = null;
                if (heartbeat) clearInterval(heartbeat);
                heartbeat = null;
              };
              unsub = host.subscribeSse((ev) => send(ev));
              send({ type: "ping", data: { at: Date.now() } });
              heartbeat = setInterval(() => send({ type: "ping", data: { at: Date.now() } }), 25_000);
              req.signal.addEventListener("abort", cleanup, { once: true });
            },
            cancel() {
              unsub?.();
              unsub = null;
              if (heartbeat) clearInterval(heartbeat);
              heartbeat = null;
            },
          });
          return new Response(stream, {
            headers: {
              "content-type": "text/event-stream; charset=utf-8",
              "cache-control": "no-cache",
              connection: "keep-alive",
            },
          });
        }

        // Studio check, inline patching, drafts, durable agent conversations, backtest, and trade explanation
        if (method === "POST" && path === "/api/studio/check") {
          return json(host.checkStudioStrategy(await readJson<{ strategy: AgentixStrategyFile }>(req)));
        }

        if (method === "POST" && path === "/api/studio/patch") {
          const body = await readJson<{
            strategy: AgentixStrategyFile;
            inputKey: string;
            value: number | string;
            meta?: { latestPrice?: number; priceChangePct?: number };
          }>(req);
          return json(host.patchStudioStrategy(body));
        }

        // Unified versioned studio draft revisions & grouped Undo
        const draftMatch = /^\/api\/studio\/drafts\/([^/]+)\/(state|commit|undo)$/.exec(path);
        if (draftMatch) {
          const draftId = decodeURIComponent(draftMatch[1]!);
          const action = draftMatch[2]!;
          if (method === "GET" && action === "state") {
            return json(host.getStudioDraftState(draftId));
          }
          if (method === "POST" && action === "commit") {
            const body = await readJson<{
              expectedHead: string | null;
              operationId: string;
              sourceGroup?: string | null;
              strategy: AgentixStrategyFile;
            }>(req);
            const res = host.commitStudioDraft(draftId, body);
            return json(res.body, res.status);
          }
          if (method === "POST" && action === "undo") {
            const body = await readJson<{
              expectedHead: string;
              operationId: string;
            }>(req);
            const res = host.undoStudioDraft(draftId, body);
            return json(res.body, res.status);
          }
        }

        // Scoped agent user preferences
        if (path === "/api/agent/preferences") {
          if (method === "GET") {
            return json(host.getAgentPreferences());
          }
          if (method === "PUT") {
            const body = await readJson<{ autoBacktestOnEdit?: unknown; notes?: unknown }>(req);
            return json(host.putAgentPreferences(body));
          }
        }

        // Durable agent conversation endpoints (studio, mission, sector)
        const agentConvActionMatch = /^\/api\/agent\/conversations\/([^/]+)\/([^/]+)\/(submit|abort)$/.exec(path);
        if (method === "POST" && agentConvActionMatch) {
          const role = decodeURIComponent(agentConvActionMatch[1]!);
          const targetId = decodeURIComponent(agentConvActionMatch[2]!);
          const action = agentConvActionMatch[3]!;
          if (action === "submit") {
            const body = await readJson<{
              requestId?: string;
              mode?: SubmissionMode;
              text?: string;
              metadata?: Record<string, unknown>;
              onAbort?: "withdraw" | "keep";
              runKind?: RunKind;
            }>(req);
            return json(host.submitAgentConversation(role, targetId, body));
          }
          if (action === "abort") {
            const body = await readJson<{ runId?: string }>(req);
            return json(await host.abortAgentConversation(role, targetId, body.runId));
          }
        }

        const agentConvGetMatch = /^\/api\/agent\/conversations\/([^/]+)\/([^/]+)$/.exec(path);
        if (method === "GET" && agentConvGetMatch) {
          const role = decodeURIComponent(agentConvGetMatch[1]!);
          const targetId = decodeURIComponent(agentConvGetMatch[2]!);
          return json(host.getAgentConversation(role, targetId));
        }

        if (method === "POST" && path === "/api/studio/backtest") {
          const body = await readJson<{
            strategy: AgentixStrategyFile;
            days?: number;
            capitalUsdc?: number;
            feeBps?: number;
            slippageBps?: number;
            delayMs?: number;
            volumeShareBps?: number;
            poolAddress?: string;
            sweep?: boolean;
          }>(req);
          return json(await host.runStudioBacktest(body));
        }

        if (method === "POST" && path === "/api/studio/replay/saved") {
          const body = await readJson<Parameters<typeof host.savedStudioReplay>[0]>(req);
          return json(host.savedStudioReplay(body));
        }

        if (method === "POST" && path === "/api/studio/sweep") {
          const body = await readJson<Parameters<typeof host.runStudioSweep>[0]>(req);
          return json(await host.runStudioSweep(body));
        }

        if (method === "POST" && path === "/api/studio/explain") {
          const body = await readJson<{
            strategy: AgentixStrategyFile;
            fill: TradeFill;
            context?: TradeExplainContext;
          }>(req);
          return json(await host.explainStudioTrade(body));
        }

        // Paper trading deployments
        if (method === "POST" && path === "/api/deployments/deploy") {
          const body = await readJson<{
            strategy: AgentixStrategyFile;
            strategyId?: string | number;
            orbId?: string;
            name?: string;
            review?: boolean;
            draftId?: string;
          }>(req);
          return json(await host.deployStrategyToPaperOrb(body), 201);
        }

        const depMatch = /^\/api\/deployments\/([^/]+)\/(approve|pause|resume|undeploy)$/.exec(path);
        if (method === "POST" && depMatch) {
          const depId = Number(decodeURIComponent(depMatch[1]!));
          const action = depMatch[2]!;
          if (!Number.isInteger(depId)) throw new Refusal(400, "invalid deployment id");
          if (action === "approve") {
            const body = await readJson<{ valuesHash: string }>(req);
            return json(await host.approvePaperDeployment(depId, body.valuesHash));
          }
          if (action === "pause") return json(await host.pausePaperDeployment(depId));
          if (action === "resume") return json(await host.resumePaperDeployment(depId));
          const body = await readJson<{ close?: boolean }>(req);
          return json(await host.undeployPaperDeployment(depId, body.close ?? false));
        }

        // Paper Orbs & Manual Door trades
        if (method === "POST" && path === "/api/orbs") {
          const body = await readJson<{ name?: string; thread?: string; startingUsdc?: number; fresh?: boolean }>(req);
          return json(await host.createFreshPaperOrb(body), 201);
        }

        const orbPatchMatch = /^\/api\/orbs\/([^/]+)$/.exec(path);
        if (method === "PATCH" && orbPatchMatch) {
          const orbId = Number(decodeURIComponent(orbPatchMatch[1]!));
          if (!Number.isInteger(orbId)) throw new Refusal(400, "invalid orb id");
          const body = await readJson<{ name?: string }>(req);
          return json(host.renameOrb(orbId, body.name));
        }

        const orbReconcileMatch = /^\/api\/orbs\/([^/]+)\/reconcile$/.exec(path);
        if (method === "POST" && orbReconcileMatch) {
          const orbId = Number(decodeURIComponent(orbReconcileMatch[1]!));
          if (!Number.isInteger(orbId)) throw new Refusal(400, "invalid orb id");
          if (!host.bootstrap().orbs.some((o) => o.id === String(orbId))) {
            throw new Refusal(404, `no orb ${orbId} in this sector`);
          }
          await host.refreshOrbStatement(orbId);
          return json({ ok: true, orb: host.bootstrap().orbs.find((o) => o.id === String(orbId)) });
        }

        const orbTradeMatch = /^\/api\/orbs\/([^/]+)\/trade$/.exec(path);
        if (method === "POST" && orbTradeMatch) {
          const orbId = Number(decodeURIComponent(orbTradeMatch[1]!));
          if (!Number.isInteger(orbId)) throw new Refusal(400, "invalid orb id");
          const body = await readJson<{
            assets: [string, string];
            side: "buy" | "sell";
            quoteUsd?: number;
            qty?: number;
            stopLossPct?: number;
            missionId?: number;
            commandId?: string;
          }>(req);
          return json(await host.executePaperOrder(orbId, body));
        }

        const trustMatch = /^\/api\/threads\/([0-9a-f]{64})\/trust$/.exec(path);
        if (method === "POST" && trustMatch) {
          return json(host.trustThreadRelease(trustMatch[1]!));
        }

        const threadUiMatch = /^\/api\/threads\/([a-z0-9-]+)\/ui\/(main|orb|card|connect)$/.exec(path);
        if (method === "GET" && threadUiMatch) {
          return json(host.threadPanel(threadUiMatch[1]!, threadUiMatch[2]!));
        }

        // a panel's tool ask: one of the thread's own tools, on an orb's instance when the body names one
        const threadToolMatch = /^\/api\/threads\/([a-z0-9-]+)\/tools\/([a-zA-Z0-9_-]+)$/.exec(path);
        if (method === "POST" && threadToolMatch) {
          const body = await readJson<{ input?: unknown; orbId?: number | string }>(req);
          const orbId = body.orbId === undefined ? undefined : Number(body.orbId);
          if (orbId !== undefined && !Number.isInteger(orbId)) throw new Refusal(400, "invalid orb id");
          return json(await host.threadTool(threadToolMatch[1]!, threadToolMatch[2]!, body.input ?? {}, orbId));
        }

        const runsMatch = /^\/api\/strategies\/(\d+)\/runs$/.exec(path);
        if (method === "GET" && runsMatch) {
          return json(await host.strategyRuns(Number(runsMatch[1])));
        }

        if (method === "GET" && path === "/api/missions/results") return json(await host.boardResults());

        const missionMatch = /^\/api\/missions\/(\d+)$/.exec(path);
        if (method === "GET" && missionMatch) {
          return json(await host.missionDetail(Number(missionMatch[1])));
        }

        const missionChatMatch = /^\/api\/missions\/(\d+)\/chat$/.exec(path);
        if (method === "POST" && missionChatMatch) {
          const body = await readJson<{ text?: string; requestId?: string }>(req);
          return json(await host.chatMission(Number(missionChatMatch[1]), body.text ?? "", body.requestId));
        }

        const orbMissionsMatch = /^\/api\/orbs\/([^/]+)\/missions$/.exec(path);
        if (method === "GET" && orbMissionsMatch) {
          const orbId = Number(decodeURIComponent(orbMissionsMatch[1]!));
          if (!Number.isInteger(orbId)) throw new Refusal(400, "invalid orb id");
          return json(await host.orbMissions(orbId));
        }

        // Limits (policy) on the sector and on one orb
        if (method === "PUT" && path === "/api/sector/policy") {
          return json(host.setSectorLimits(await readJson<unknown>(req)));
        }
        const orbPolicyMatch = /^\/api\/orbs\/([^/]+)\/policy$/.exec(path);
        if (method === "PUT" && orbPolicyMatch) {
          const orbId = Number(decodeURIComponent(orbPolicyMatch[1]!));
          if (!Number.isInteger(orbId)) throw new Refusal(400, "invalid orb id");
          return json(host.setOrbLimits(orbId, await readJson<unknown>(req)));
        }

        // Kill switches
        if (method === "POST" && path === "/api/kills") {
          const body = await readJson<{
            level: "reduce" | "flatten";
            reason: string;
            scope?: "sector" | "orb";
            orbId?: string;
          }>(req);
          return json(await host.raiseKillSwitch(body), 201);
        }

        const killDeleteMatch = /^\/api\/kills\/([^/]+)$/.exec(path);
        if (method === "DELETE" && killDeleteMatch) {
          const id = decodeURIComponent(killDeleteMatch[1]!);
          return json(host.liftKillSwitch(id));
        }

        if (path.startsWith("/api/")) {
          return json({ error: `unknown route ${method} ${path}` }, 404);
        }

        // Static UI files from app/dist
        if (method === "GET" && hasAppDist) {
          const rel = path === "/" ? "index.html" : normalize(path).replace(/^\/+/, "");
          if (!rel.startsWith("..")) {
            const candidate = join(appDistDir, rel);
            if (existsSync(candidate)) {
              return new Response(Bun.file(candidate));
            }
          }
          if (!path.startsWith("/assets/")) {
            return new Response(Bun.file(join(appDistDir, "index.html")));
          }
        }

        return new Response("Not found", { status: 404 });
      } catch (err) {
        return errorResponse(err);
      }
    },
  });

  return server;
}
