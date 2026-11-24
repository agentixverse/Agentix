import * as React from "react";
import { create } from "zustand";

import { DEFAULT_PARAMS, type BlockId, type Mode, type Params, type SourceId, type Tab } from "./data";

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

type Store = {
  params: Params;
  insight: Insight;
  reviewing: boolean;
  set: <K extends keyof Params>(k: K, v: Params[K]) => void;
  setInsight: (i: Insight) => void;
  setReviewing: (r: boolean) => void;
};

export const useBuilder = create<Store>((set) => ({
  params: DEFAULT_PARAMS,
  insight: "open",
  reviewing: false,
  set: (k, v) => set((s) => ({ params: { ...s.params, [k]: v } })),
  setInsight: (insight) => set({ insight }),
  setReviewing: (reviewing) => set({ reviewing }),
}));
