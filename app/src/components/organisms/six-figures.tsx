/**
 * The dashboard's six figures (9.2e M3). Each is wired to
 * `GET /sectors/:id/figures` and displayed with its value, its source, and
 * (where the figure carries one) the configured inflation rate (decision 36:
 * every value carries its source and the number it came from). A figure the
 * books cannot work out says why, never fakes a value — the host writes the
 * `why` for those.
 */

export interface FigureCard {
  key: string;
  label: string;
  value: string;
  source: string;
  asOf?: number;
  inflationAnnualPct?: number;
  why?: string;
}

const LABELS: Record<string, string> = {
  against_inflation: "against inflation",
  win_rate: "win rate",
  deepest_loss: "deepest loss",
  results_per_coin: "results per coin",
  at_risk: "at risk",
  deployed: "deployed",
};

const usdOf = (view: { usd?: { amount: string; asset: string; decimals: number } } | undefined): string | null => {
  const usd = view?.usd;
  if (!usd) return null;
  const amount = Number(BigInt(usd.amount)) / 10 ** usd.decimals;
  if (!Number.isFinite(amount)) return null;
  return `${amount.toFixed(2)} ${usd.asset}`;
};

/** One figure → one card's value + source (+ inflation), pure and honest. */
export function figureCards(figureSet: Record<string, any>): FigureCard[] {
  const sourceOf = (f: any): string =>
    typeof f?.source === "string" ? f.source
    : typeof f?.view?.source === "string" ? f.view.source
    : typeof f?.windows?.[0]?.source === "string" ? f.windows[0].source
    : "no source recorded";

  const valueOf = (key: string, f: any): string => {
    switch (key) {
      case "against_inflation": {
        // realized_usd is a MoneyWire (fiat:usd); its own decimals set the
        // scale — never a hardcoded divisor. inflation_pct is the host's raw
        // float. Formatted, never dumped verbatim.
        const windows = (f?.windows ?? []).map((w: any) => {
          const wire = w.realized_usd as { amount: string; asset: string; decimals: number } | undefined;
          const realized = wire && typeof wire.amount === "string" && typeof wire.decimals === "number" ? Number(BigInt(wire.amount)) / 10 ** wire.decimals : null;
          const inflation = typeof w.inflation_pct === "number" ? `${w.inflation_pct.toFixed(2)}%` : "—";
          return [realized != null && Number.isFinite(realized) ? `$${realized.toFixed(2)}` : "pending",
            `over ${w.window_days}d`, `inflation ${inflation}`].join(" ");
        });
        return windows.join("; ") || "pending";
      }
      case "win_rate": {
        const decided = typeof f?.decided === "number" ? f.decided : (f?.wins ?? 0) + (f?.losses ?? 0);
        const rate = typeof f?.rate === "number" ? `${(f.rate * 100).toFixed(1)}%` : "undecided";
        return `${rate} (${f?.wins ?? 0}W / ${f?.losses ?? 0}L / ${f?.breakeven ?? 0} flat — ${decided} decided over ${f?.window_days ?? 90}d)`;
      }
      case "deployed":
        return usdOf(f?.view) ?? "pending";
      case "at_risk":
        // The host returns a `why` when at-risk can't be worked out (no resting
        // stops in the books); the holdings value must never back-fill that.
        return typeof f?.why === "string" ? f.why : usdOf(f?.view) ?? "pending";
      case "deepest_loss":
        // Likewise: the report says no value history is recorded. Show the why.
        return typeof f?.why === "string" ? f.why : (f?.windows ?? []).map((w: any) => usdOf(w.view) ?? "?").join("; ") || "pending";
      case "results_per_coin": {
        const coins = Object.entries(f?.coins ?? {}) as [string, number][];
        return coins.length ? coins.map(([c, v]) => `${c}: ${v}`).join("; ") : "pending";
      }
      default:
        return "pending";
    }
  };

  return Object.keys(LABELS).map((key) => {
    const f = figureSet[key] ?? {};
    const card: FigureCard = {
      key,
      label: LABELS[key]!,
      value: valueOf(key, f),
      source: sourceOf(f),
    };
    if (typeof f?.annual_pct === "number") card.inflationAnnualPct = f.annual_pct;
    if (typeof f?.why === "string") card.why = f.why;
    const asOf = typeof f?.as_of === "number" ? f.as_of : typeof f?.view?.as_of === "number" ? f.view.as_of : typeof f?.windows?.[0]?.as_of === "number" ? f.windows[0].as_of : undefined;
    if (asOf !== undefined) card.asOf = asOf;
    return card;
  });
}

export function SixFigures({ figures }: { figures: Record<string, any> }) {
  const cards = figureCards(figures);
  return (
    <section className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3" data-testid="six-figures">
      {cards.map((card) => (
        <article key={card.key} className="rounded-lg border p-3" data-testid={`figure-${card.key}`}>
          <h3 className="text-muted-foreground text-[11px] uppercase">{card.label}</h3>
          <p className="mt-1 text-sm font-medium">{card.value}</p>
          <p className="mt-1 font-mono text-[11px]">{card.source}</p>
          {card.asOf != null ? (
            <p className="mt-1 text-[11px]" data-testid={`figure-${card.key}-as-of`}>
              as of {new Date(card.asOf).toLocaleString()}
            </p>
          ) : null}
          {card.inflationAnnualPct != null ? (
            <p className="mt-1 font-mono text-[11px]" data-testid={`figure-${card.key}-inflation`}>
              inflation: {card.inflationAnnualPct}% annual (configured constant, not a live index)
            </p>
          ) : null}
          {card.why ? (
            <p className="mt-1 text-xs italic">{card.why}</p>
          ) : null}
        </article>
      ))}
    </section>
  );
}
