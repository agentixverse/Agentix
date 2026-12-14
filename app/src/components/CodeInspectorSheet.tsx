import { useState } from "react";
import { Check, Copy, Download, X } from "lucide-react";
import type { AgentixStrategyFile, CheckStrategyResult } from "../types";

interface CodeInspectorSheetProps {
  strategy: AgentixStrategyFile;
  check: CheckStrategyResult | null;
  onClose: () => void;
}

export function CodeInspectorSheet({ strategy, check, onClose }: CodeInspectorSheetProps) {
  const [copied, setCopied] = useState(false);
  const formatted = JSON.stringify(strategy, null, 2);

  const copyJson = async () => {
    try {
      await navigator.clipboard.writeText(formatted);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {}
  };

  const downloadJson = () => {
    const blob = new Blob([formatted], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${strategy.name || "strategy"}.agentix.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Inspect Agentix Strategy JSON"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/25 p-4 backdrop-blur-[6px]"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="agx-sheet agx-enter flex max-h-[85vh] w-full max-w-[780px] flex-col rounded-[22px] overflow-hidden">
        <div className="flex items-center justify-between gap-3 border-b border-black/[0.07] px-6 py-4">
          <div>
            <div className="text-[11px] font-medium uppercase tracking-[0.08em] text-[var(--agx-ink-3)]">
              Compiled Specification · agentix: 2
            </div>
            <h2 className="mt-0.5 text-[19px] font-normal tracking-[-0.02em] text-[var(--agx-ink)]">
              {strategy.name}.json
            </h2>
          </div>

          <div className="flex items-center gap-2">
            <span
              className="rounded-[6px] px-2 py-1 text-[11px] font-medium"
              style={{
                background: check?.passed !== false ? "var(--agx-positive-soft)" : "var(--agx-negative-soft)",
                color: check?.passed !== false ? "var(--agx-positive)" : "var(--agx-negative)",
              }}
            >
              {check?.passed !== false ? "composer_check passed" : `${check?.refusals?.length ?? 1} refusal(s)`}
            </span>
            <button
              type="button"
              onClick={copyJson}
              className="agx-pill inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12px] font-medium text-[var(--agx-ink)]"
            >
              {copied ? <Check className="h-3.5 w-3.5 text-[var(--agx-positive)]" /> : <Copy className="h-3.5 w-3.5" />}
              <span>{copied ? "Copied" : "Copy"}</span>
            </button>
            <button
              type="button"
              onClick={downloadJson}
              className="agx-pill inline-flex h-8 items-center gap-1.5 rounded-[8px] px-3 text-[12px] font-medium text-[var(--agx-ink)]"
            >
              <Download className="h-3.5 w-3.5" />
              <span>Export</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Close code inspector"
              className="agx-pill flex h-8 w-8 items-center justify-center rounded-[8px] text-[var(--agx-ink-2)]"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        <div className="flex-1 overflow-auto bg-white/75 p-5">
          <pre className="font-mono-code text-[11.5px] leading-relaxed text-[var(--agx-ink)]">
            {formatted}
          </pre>
        </div>
      </div>
    </div>
  );
}
