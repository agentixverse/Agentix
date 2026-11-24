import * as React from "react";
import { create } from "zustand";

import { DEFAULT_PARAMS, INITIAL_ISSUES, type BlockId, type LiveIssue, type Mode, type Params, type SourceId, type Tab } from "./data";

// The view's address: every view has one, so the agent can point you at it (?block=stop&tab=reads).
export type BuilderSearch = {
  mode?: Mode;
  block?: BlockId;
  source?: SourceId;
  mission?: number;
  tab?: Tab;
  dev?: boolean;
};

export type Nav = { search: BuilderSearch; go: (next: Partial<BuilderSearch>) => void };

export const NavContext = React.createContext<Nav>({ search: {}, go: () => {} });
export const useNav = () => React.useContext(NavContext);

type Insight = "open" | "later" | "applied";
export type DrawerKind = null | "checks" | "fidelity" | "sweep" | "compare" | "issues" | "kill" | "undeploy" | "upgrade";
export type DeploymentStatus = "live" | "paused" | "fitting" | "undeployed";
export type KillItem = { id: string; scope: "deployment" | "orb" | "sector"; mode: "reduce" | "flatten"; reason: string; at: string };
export type TestRunState = {
  status: "idle" | "queued" | "running" | "done" | "cancelled";
  from: string;
  to: string;
  interval: string;
  capital: string;
  feeIn: "received" | "quote";
  activeTestId: string;
};

type Store = {
  params: Params;
  insight: Insight;
  reviewing: boolean;
  drawer: DrawerKind;
  templateVersion: number;
  liveVersion: number;
  deploymentStatus: DeploymentStatus;
  kills: KillItem[];
  issues: LiveIssue[];
  inactiveBlocks: Partial<Record<BlockId, boolean>>;
  missionAnswers: Record<number, string>;
  testRun: TestRunState;
  set: <K extends keyof Params>(k: K, v: Params[K]) => void;
  setInsight: (i: Insight) => void;
  setReviewing: (r: boolean) => void;
  setDrawer: (d: DrawerKind) => void;
  approveTemplateProposal: () => void;
  upgradeLiveDeployment: () => void;
  setDeploymentStatus: (s: DeploymentStatus) => void;
  raiseKill: (k: Omit<KillItem, "id" | "at">) => void;
  liftKill: (id: string) => void;
  resolveIssue: (id: number, resolution: string) => void;
  toggleBlockActive: (id: BlockId) => void;
  answerMission: (missionId: number, choice: string) => void;
  setTestRun: (patch: Partial<TestRunState>) => void;
};

export const useBuilder = create<Store>((set) => ({
  params: DEFAULT_PARAMS,
  insight: "open",
  reviewing: false,
  drawer: null,
  templateVersion: 7,
  liveVersion: 7,
  deploymentStatus: "live",
  kills: [],
  issues: INITIAL_ISSUES,
  inactiveBlocks: {},
  missionAnswers: {},
  testRun: {
    status: "done",
    from: "2026-05-24",
    to: "2026-11-24",
    interval: "1h",
    capital: "1,240 USDT (orb Main)",
    feeIn: "received",
    activeTestId: "test-109",
  },
  set: (k, v) => set((s) => ({ params: { ...s.params, [k]: v } })),
  setInsight: (insight) => set({ insight }),
  setReviewing: (reviewing) => set({ reviewing }),
  setDrawer: (drawer) => set({ drawer }),
  approveTemplateProposal: () =>
    set((s) => ({
      params: { ...s.params, stopAtr: 2.5 },
      templateVersion: s.templateVersion + 1,
      reviewing: false,
      insight: "applied",
    })),
  upgradeLiveDeployment: () => set((s) => ({ liveVersion: s.templateVersion, drawer: null })),
  setDeploymentStatus: (deploymentStatus) => set({ deploymentStatus }),
  raiseKill: (k) =>
    set((s) => ({
      kills: [{ ...k, id: `kill-${Date.now()}`, at: "just now" }, ...s.kills],
      drawer: null,
    })),
  liftKill: (id) => set((s) => ({ kills: s.kills.filter((k) => k.id !== id) })),
  resolveIssue: (id, resolution) =>
    set((s) => ({
      issues: s.issues.map((it) => (it.id === id ? { ...it, resolved: resolution } : it)),
    })),
  toggleBlockActive: (id) =>
    set((s) => ({
      inactiveBlocks: { ...s.inactiveBlocks, [id]: !s.inactiveBlocks[id] },
    })),
  answerMission: (missionId, choice) =>
    set((s) => ({
      missionAnswers: { ...s.missionAnswers, [missionId]: choice },
    })),
  setTestRun: (patch) => set((s) => ({ testRun: { ...s.testRun, ...patch } })),
}));
