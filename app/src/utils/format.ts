import type { OrbBalance, PaperOrb } from "../types";

export function formatUsd(value: number | undefined | null, digits = 2): string {
  if (value === undefined || value === null || !Number.isFinite(value)) return "—";
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  return `${sign}$${abs.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export function formatSignedUsd(value: number | undefined | null, digits = 2): string {
  if (value === undefined || value === null || !Number.isFinite(value)) return "—";
  const sign = value > 0 ? "+" : value < 0 ? "-" : "";
  const abs = Math.abs(value);
  return `${sign}$${abs.toLocaleString("en-US", {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export function formatPrice(price: number | undefined | null): string {
  if (price === undefined || price === null || !Number.isFinite(price)) return "—";
  if (price === 0) return "$0.00";
  const abs = Math.abs(price);
  if (abs >= 1000) {
    return `$${price.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (abs >= 1) return `$${price.toFixed(4)}`;
  if (abs >= 0.01) return `$${price.toFixed(5)}`;
  if (abs >= 0.0001) return `$${price.toFixed(6)}`;
  return `$${price.toFixed(8)}`;
}

export function formatPct(value: number | undefined | null, signed = true, digits = 2): string {
  if (value === undefined || value === null || !Number.isFinite(value)) return "—";
  const sign = signed && value > 0 ? "+" : "";
  return `${sign}${value.toFixed(digits)}%`;
}

export function formatShortDate(ts: number | string | undefined): string {
  if (ts === undefined || ts === null) return "—";
  const d = typeof ts === "number" ? new Date(ts) : new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

export function formatDateTime(ts: number | string | undefined): string {
  if (ts === undefined || ts === null) return "—";
  const d = typeof ts === "number" ? new Date(ts) : new Date(ts);
  if (Number.isNaN(d.getTime())) return String(ts);
  return d.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function formatHoldMs(ms: number | undefined): string {
  if (ms === undefined || !Number.isFinite(ms)) return "—";
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `${mins}m`;
  const hrs = mins / 60;
  if (hrs < 48) return `${hrs.toFixed(1)}h`;
  return `${(hrs / 24).toFixed(1)}d`;
}

export function normalizeOrbBalances(orb: PaperOrb | null | undefined): OrbBalance[] {
  const raw = orb?.statement?.balances;
  if (!raw) return [];
  if (Array.isArray(raw)) {
    return raw.map((b) => ({
      ...b,
      symbol: b.symbol ?? (b.asset.includes(":") ? b.asset.split(":")[1]!.toUpperCase() : b.asset.toUpperCase()),
    }));
  }
  return Object.entries(raw).map(([asset, val]) => {
    const symbol = asset.includes(":") ? asset.split(":")[1]!.toUpperCase() : asset.toUpperCase();
    if (typeof val === "number") {
      return { asset, symbol, total: val, free: val };
    }
    return {
      asset,
      symbol,
      free: val.free,
      locked: val.locked,
      total: val.total ?? (val.free ?? 0) + (val.locked ?? 0),
      usdValue: val.usdValue,
    };
  });
}

export function getOrbUsdcBalance(orb: PaperOrb | null | undefined): number {
  if (!orb) return 10_000;
  if (typeof orb.statement?.cashUsdc === "number") return orb.statement.cashUsdc;
  const balances = normalizeOrbBalances(orb);
  const usdc = balances.find((b) => (b.symbol ?? "").toUpperCase() === "USDC");
  if (usdc) return usdc.total;
  if (typeof orb.statement?.equityUsd === "number") return orb.statement.equityUsd;
  return orb.startingUsdc ?? 10_000;
}
