/**
 * The studio's test runner (9.2e M2): launch a test of a saved template
 * version (the host's only test input — a draft file is not a version), poll
 * it until it finishes, and read its report: fidelity gaps, fills, signals,
 * realized, cost sources and the sweep table when there is one. Drafts with
 * no version are honestly blocked — the notice says so.
 */
import * as React from "react";

import { cancelTest, launchTest, readTest, type TestView } from "@/api/hooks/use-tests";

const TERMINAL = new Set(["done", "failed", "cancelled"]);

export function TestRunPanel() {
  const [version, setVersion] = React.useState("");
  const [thread, setThread] = React.useState("");
  const [barInterval, setBarInterval] = React.useState("1s");
  const [from, setFrom] = React.useState(() => new Date(Date.now() - 86_400_000).toISOString().slice(0, 16));
  const [to, setTo] = React.useState(() => new Date().toISOString().slice(0, 16));
  const [trade, setTrade] = React.useState("");
  const [view, setView] = React.useState<TestView | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const launch = async () => {
    const versionId = Number(version);
    if (!Number.isInteger(versionId) || versionId <= 0) return;
    const fromMs = Date.parse(from);
    const toMs = Date.parse(to);
    if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) return;
    let tradePayload: unknown;
    try {
      tradePayload = JSON.parse(trade);
    } catch {
      setError('the trade does not parse as JSON — a trade shapes like {"spot":{"assets":["...","..."],"side":"buy","qty":{...}}}');
      return;
    }
    if (!tradePayload || typeof tradePayload !== "object") {
      setError("the trade must be a JSON object.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const created = await launchTest({
        command_id: `studio-test-${Date.now()}`,
        version_id: versionId,
        thread: thread.trim() || "paper-dex",
        trade: tradePayload,
        interval: barInterval || "1s",
        from: fromMs,
        to: toMs,
      });
      setView(created);
    } catch (err) {
      setError(err instanceof Error ? err.message : "could not start the test");
    } finally {
      setBusy(false);
    }
  };

  // Poll until terminal (queued/running → done/failed/cancelled).
  React.useEffect(() => {
    if (!view || TERMINAL.has(view.state)) return;
    const id = view.id;
    const timer = setInterval(async () => {
      try {
        const next = await readTest(id);
        setView(next);
      } catch (err) {
        setError(err instanceof Error ? err.message : "the read failed");
      }
    }, 2000);
    return () => clearInterval(timer);
  }, [view?.id, view?.state]); // eslint-disable-line react-hooks/exhaustive-deps

  const stop = async () => {
    if (!view) return;
    try {
      setView(await cancelTest(view.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "the cancel failed");
    }
  };

  return (
    <section className="rounded-lg border p-3" data-testid="test-run-panel">
      <header className="mb-2 flex items-baseline gap-2">
        <h2 className="text-sm font-medium">Run a test</h2>
        <span className="text-muted-foreground text-xs">
          {view ? <>test #{view.id} · {view.state}</> : "against a saved template version; draft files run their check, not a test"}
        </span>
      </header>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <label className="flex flex-col gap-1 text-xs">
          version_id
          <input
            type="number" min={1}
            className="rounded border bg-background px-2 py-1 text-sm"
            value={version}
            onChange={(e) => setVersion(e.target.value)}
            placeholder="required"
            data-testid="test-version"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          thread
          <input
            className="rounded border bg-background px-2 py-1 text-sm"
            value={thread}
            onChange={(e) => setThread(e.target.value)}
            placeholder="paper-dex"
            data-testid="test-thread"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          interval
          <input className="rounded border bg-background px-2 py-1 text-sm" value={barInterval} onChange={(e) => setBarInterval(e.target.value)} data-testid="test-interval" />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          from
          <input type="datetime-local" className="rounded border bg-background px-2 py-1 text-sm" value={from} onChange={(e) => setFrom(e.target.value)} data-testid="test-from" />
        </label>
        <label className="flex flex-col gap-1 text-xs">
          to
          <input type="datetime-local" className="rounded border bg-background px-2 py-1 text-sm" value={to} onChange={(e) => setTo(e.target.value)} data-testid="test-to" />
        </label>
        <label className="mt-2 flex flex-col gap-1 text-xs">
          trade (JSON)
          <textarea
            rows={3}
            className="rounded border bg-background px-2 py-1 font-mono text-xs"
            value={trade}
            onChange={(e) => setTrade(e.target.value)}
            placeholder='{"spot":{"assets":["asset:base","asset:quote"],"side":"buy","qty":{"amount":"5","asset":"...","decimals":0}}}'
            data-testid="test-trade"
          />
        </label>
      </div>

      {error ? (
        <p className="mt-2 text-xs text-red-600" data-testid="test-error">{error}</p>
      ) : null}

      <div className="mt-2 flex gap-2">
        <button
          type="button"
          className="rounded border px-2 py-1 text-xs disabled:opacity-40"
          disabled={busy || !version || view != null && !TERMINAL.has(view.state)}
          onClick={launch}
          data-testid="test-launch"
        >
          {busy ? "Starting…" : "Run the test"}
        </button>
        {view && !TERMINAL.has(view.state) ? (
          <button type="button" className="rounded border px-2 py-1 text-xs" onClick={stop} data-testid="test-cancel">
            Cancel
          </button>
        ) : null}
      </div>

      {view && view.state === "done" && view.report ? <TestReport report={view.report} /> : null}
      {view && view.state === "failed" ? (
        <p className="mt-2 text-xs text-red-600" data-testid="test-failed">
          Failed: {view.reason}
        </p>
      ) : null}
    </section>
  );
}

function TestReport({ report }: { report: Record<string, unknown> }) {
  const r = report as {
    signals?: number[]; fills?: unknown[]; realized?: Record<string, string>; fees?: Record<string, string>;
    fidelity_gaps?: string[]; cost_sources?: Record<string, string>;
    sweep?: { values: Record<string, number>; realized: string; fills: number }[];
    report_hash?: string;
  };
  return (
    <div className="mt-3 flex flex-col gap-3" data-testid="test-report">
      <dl className="grid grid-cols-2 gap-1 text-xs sm:grid-cols-4">
        <div><dt className="text-muted-foreground">signals</dt><dd className="font-mono">{r.signals?.length ?? 0}</dd></div>
        <div><dt className="text-muted-foreground">fills</dt><dd className="font-mono">{r.fills?.length ?? 0}</dd></div>
        <div><dt className="text-muted-foreground">realized</dt><dd className="font-mono">{JSON.stringify(r.realized ?? {})}</dd></div>
        <div><dt className="text-muted-foreground">fees</dt><dd className="font-mono">{JSON.stringify(r.fees ?? {})}</dd></div>
      </dl>

      {r.fidelity_gaps?.length ? (
        <div>
          <p className="text-muted-foreground mb-1 text-[11px] uppercase">fidelity gaps</p>
          <ul className="flex flex-col gap-1 text-xs">
            {r.fidelity_gaps.map((g, i) => (
              <li key={i} className="rounded bg-amber-50 px-2 py-1 dark:bg-amber-950/30">{g}</li>
            ))}
          </ul>
        </div>
      ) : null}

      {r.cost_sources ? (
        <div>
          <p className="text-muted-foreground mb-1 text-[11px] uppercase">cost sources</p>
          <dl className="grid grid-cols-1 gap-1 text-xs sm:grid-cols-2">
            {Object.entries(r.cost_sources).map(([k, v]) => (
              <div key={k} className="flex justify-between font-mono">
                <dt>{k}</dt><dd>{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : null}

      {r.sweep?.length ? (
        <div>
          <p className="text-muted-foreground mb-1 text-[11px] uppercase">sweep</p>
          <table className="w-full text-left text-xs">
            <thead><tr><th className="font-normal">values</th><th className="font-normal">realized</th><th className="font-normal">fills</th></tr></thead>
            <tbody>
              {r.sweep.slice(0, 8).map((s, i) => (
                <tr key={i} className="font-mono">
                  <td>{JSON.stringify(s.values)}</td><td>{s.realized}</td><td>{s.fills}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
