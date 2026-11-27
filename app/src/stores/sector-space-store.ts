import {
  Compass,
  Cpu,
  Flame,
  FlaskConical,
  Globe,
  Layers,
  Rocket,
  Shield,
  type LucideIcon,
} from "lucide-react";
import { create } from "zustand";
import { persist } from "zustand/middleware";

export type SpaceIconKey =
  | "flask"
  | "rocket"
  | "compass"
  | "layers"
  | "flame"
  | "shield"
  | "cpu"
  | "globe";

export type SpaceTintKey = "slate" | "emerald" | "indigo" | "amber" | "rose" | "teal";

export const SPACE_ICONS: { key: SpaceIconKey; label: string; Icon: LucideIcon }[] = [
  { key: "flask", label: "Lab", Icon: FlaskConical },
  { key: "rocket", label: "Launch", Icon: Rocket },
  { key: "compass", label: "Explore", Icon: Compass },
  { key: "layers", label: "Desk", Icon: Layers },
  { key: "flame", label: "Momentum", Icon: Flame },
  { key: "shield", label: "Vault", Icon: Shield },
  { key: "cpu", label: "Engine", Icon: Cpu },
  { key: "globe", label: "Global", Icon: Globe },
];

export type SpaceTintPreset = {
  key: SpaceTintKey;
  label: string;
  rgb: [number, number, number];
  swatch: string;
  headerBg: string;
  ambientBg: string;
  pillBg: string;
  pillText: string;
  ring: string;
};

export const SPACE_TINTS: Record<SpaceTintKey, SpaceTintPreset> = {
  slate: {
    key: "slate",
    label: "Slate",
    rgb: [100, 116, 139],
    swatch: "bg-slate-400 dark:bg-slate-400",
    headerBg: "bg-gradient-to-r from-slate-500/[0.10] via-slate-500/[0.05] to-transparent",
    ambientBg: "bg-slate-500/[0.03]",
    pillBg: "bg-slate-500/15 dark:bg-slate-400/15",
    pillText: "text-slate-700 dark:text-slate-200",
    ring: "ring-slate-500/25",
  },
  emerald: {
    key: "emerald",
    label: "Emerald",
    rgb: [16, 185, 129],
    swatch: "bg-emerald-500",
    headerBg: "bg-gradient-to-r from-emerald-500/[0.12] via-emerald-500/[0.05] to-transparent",
    ambientBg: "bg-emerald-500/[0.035]",
    pillBg: "bg-emerald-500/15",
    pillText: "text-emerald-700 dark:text-emerald-300",
    ring: "ring-emerald-500/30",
  },
  indigo: {
    key: "indigo",
    label: "Indigo",
    rgb: [99, 102, 241],
    swatch: "bg-indigo-500",
    headerBg: "bg-gradient-to-r from-indigo-500/[0.12] via-indigo-500/[0.05] to-transparent",
    ambientBg: "bg-indigo-500/[0.035]",
    pillBg: "bg-indigo-500/15",
    pillText: "text-indigo-700 dark:text-indigo-300",
    ring: "ring-indigo-500/30",
  },
  amber: {
    key: "amber",
    label: "Amber",
    rgb: [245, 158, 11],
    swatch: "bg-amber-500",
    headerBg: "bg-gradient-to-r from-amber-500/[0.12] via-amber-500/[0.05] to-transparent",
    ambientBg: "bg-amber-500/[0.035]",
    pillBg: "bg-amber-500/15",
    pillText: "text-amber-700 dark:text-amber-300",
    ring: "ring-amber-500/30",
  },
  rose: {
    key: "rose",
    label: "Rose",
    rgb: [244, 63, 94],
    swatch: "bg-rose-500",
    headerBg: "bg-gradient-to-r from-rose-500/[0.12] via-rose-500/[0.05] to-transparent",
    ambientBg: "bg-rose-500/[0.035]",
    pillBg: "bg-rose-500/15",
    pillText: "text-rose-700 dark:text-rose-300",
    ring: "ring-rose-500/30",
  },
  teal: {
    key: "teal",
    label: "Teal",
    rgb: [20, 184, 166],
    swatch: "bg-teal-500",
    headerBg: "bg-gradient-to-r from-teal-500/[0.12] via-teal-500/[0.05] to-transparent",
    ambientBg: "bg-teal-500/[0.035]",
    pillBg: "bg-teal-500/15",
    pillText: "text-teal-700 dark:text-teal-300",
    ring: "ring-teal-500/30",
  },
};

export const SPACE_TINT_LIST: SpaceTintPreset[] = Object.values(SPACE_TINTS);

type SectorPref = {
  icon?: SpaceIconKey;
  tint?: SpaceTintKey;
};

interface SectorSpaceState {
  lastRouteBySector: Record<number, string>;
  setLastRoute: (sectorId: number, route: string) => void;
  prefs: Record<number, SectorPref>;
  pinnedMissionIds: Record<number, number[]>;
  settledMissionIds: Record<number, number[]>;
  setSectorIcon: (sectorId: number, icon: SpaceIconKey) => void;
  setSectorTint: (sectorId: number, tint: SpaceTintKey) => void;
  togglePinMission: (sectorId: number, missionId: number) => void;
  settleMission: (sectorId: number, missionId: number) => void;
  unsettleMission: (sectorId: number, missionId: number) => void;
}

export const useSectorSpaceStore = create<SectorSpaceState>()(
  persist(
    (set) => ({
      lastRouteBySector: {},
      setLastRoute: (sectorId, route) => set((s) => s.lastRouteBySector[sectorId] === route ? s : ({ lastRouteBySector: { ...s.lastRouteBySector, [sectorId]: route } })),
      prefs: {},
      pinnedMissionIds: {},
      settledMissionIds: {},
      setSectorIcon: (sectorId, icon) =>
        set((s) => ({
          prefs: {
            ...s.prefs,
            [sectorId]: { ...s.prefs[sectorId], icon },
          },
        })),
      setSectorTint: (sectorId, tint) =>
        set((s) => ({
          prefs: {
            ...s.prefs,
            [sectorId]: { ...s.prefs[sectorId], tint },
          },
        })),
      togglePinMission: (sectorId, missionId) =>
        set((s) => {
          const cur = s.pinnedMissionIds[sectorId] ?? [];
          const exists = cur.includes(missionId);
          const nextPinned = exists ? cur.filter((id) => id !== missionId) : [missionId, ...cur];
          const curSettled = s.settledMissionIds[sectorId] ?? [];
          const nextSettled = exists ? curSettled : curSettled.filter((id) => id !== missionId);
          return {
            pinnedMissionIds: { ...s.pinnedMissionIds, [sectorId]: nextPinned },
            settledMissionIds: { ...s.settledMissionIds, [sectorId]: nextSettled },
          };
        }),
      settleMission: (sectorId, missionId) =>
        set((s) => {
          const curSettled = s.settledMissionIds[sectorId] ?? [];
          const nextSettled = curSettled.includes(missionId) ? curSettled : [missionId, ...curSettled];
          const curPinned = s.pinnedMissionIds[sectorId] ?? [];
          return {
            settledMissionIds: { ...s.settledMissionIds, [sectorId]: nextSettled },
            pinnedMissionIds: { ...s.pinnedMissionIds, [sectorId]: curPinned.filter((id) => id !== missionId) },
          };
        }),
      unsettleMission: (sectorId, missionId) =>
        set((s) => {
          const curSettled = s.settledMissionIds[sectorId] ?? [];
          return {
            settledMissionIds: {
              ...s.settledMissionIds,
              [sectorId]: curSettled.filter((id) => id !== missionId),
            },
          };
        }),
    }),
    {
      name: "agentix-sector-space-prefs",
    },
  ),
);

export function getSectorIconKey(
  prefs: Record<number, SectorPref>,
  sectorId: number | undefined,
  mode?: string,
): SpaceIconKey {
  if (sectorId !== undefined && prefs[sectorId]?.icon) {
    return prefs[sectorId]!.icon!;
  }
  return mode === "live" ? "rocket" : "flask";
}

export function getSectorIconComponent(key: SpaceIconKey): LucideIcon {
  return SPACE_ICONS.find((i) => i.key === key)?.Icon ?? FlaskConical;
}

const DEFAULT_PAPER_TINTS: SpaceTintKey[] = ["slate", "indigo", "amber", "teal", "rose"];

export function getSectorTint(
  prefs: Record<number, SectorPref>,
  sectorId: number | undefined,
  mode?: string,
  index = 0,
): SpaceTintPreset {
  const key: SpaceTintKey =
    sectorId !== undefined && prefs[sectorId]?.tint
      ? prefs[sectorId]!.tint!
      : mode === "live"
        ? "emerald"
        : DEFAULT_PAPER_TINTS[Math.abs(index) % DEFAULT_PAPER_TINTS.length] ?? "slate";
  return SPACE_TINTS[key] ?? SPACE_TINTS.slate;
}
