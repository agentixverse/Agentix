import { Cpu, Globe, Lock, ShieldCheck, Wrench } from "lucide-react";
import type { ThreadStatus } from "../types";

interface ThreadsPanelProps {
  threads: ThreadStatus[];
}

export function ThreadsPanel({ threads }: ThreadsPanelProps) {
  return (
    <div className="space-y-5 agx-enter">
      <div>
        <h2 className="text-[22px] font-normal tracking-[-0.025em] text-[var(--agx-ink)]">
          Threads &amp; Workerd Sandboxes
        </h2>
        <p className="mt-0.5 text-[13px] text-[var(--agx-ink-2)]">
          Every external data source, paper venue, and TA-Lib indicator binary runs inside its own isolated <span className="font-mono-code text-[12px]">workerd</span> OS process with strict outbound allowlists.
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        {threads.map((t) => (
          <div key={t.name} className="agx-tile flex flex-col justify-between rounded-[16px] p-5">
            <div>
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="flex h-8 w-8 items-center justify-center rounded-[9px] bg-[var(--agx-ink)] text-white">
                    <Cpu className="h-4 w-4" strokeWidth={1.6} />
                  </div>
                  <div>
                    <div className="text-[15px] font-medium text-[var(--agx-ink)]">{t.name}</div>
                    <div className="font-mono-code text-[10.5px] text-[var(--agx-ink-3)]">
                      v{t.version ?? "1.0.0"} · {t.id ?? "bundled"}
                    </div>
                  </div>
                </div>
                <span
                  className="rounded-[6px] px-2 py-0.5 text-[11px] font-medium"
                  style={{
                    background: "var(--agx-positive-soft)",
                    color: "var(--agx-positive)",
                  }}
                >
                  {t.status}
                </span>
              </div>

              <p className="mt-3 text-[12.5px] leading-relaxed text-[var(--agx-ink-2)]">
                {t.description ?? "Isolated Agentix thread runtime."}
              </p>

              {/* Isolation Badges */}
              <div className="mt-4 flex flex-wrap gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-[6px] bg-white/80 px-2 py-0.5 text-[11px] font-medium text-[var(--agx-ink)]">
                  <ShieldCheck className="h-3 w-3 text-[var(--agx-positive)]" />
                  {t.runtime ?? "workerd"}
                </span>
                <span className="inline-flex items-center gap-1 rounded-[6px] bg-white/80 px-2 py-0.5 text-[11px] text-[var(--agx-ink-2)]">
                  {t.offline ? (
                    <>
                      <Lock className="h-3 w-3" />
                      <span>globalOutbound=blocked</span>
                    </>
                  ) : (
                    <>
                      <Globe className="h-3 w-3" />
                      <span>{t.hosts?.length ?? 0} allowed origin(s)</span>
                    </>
                  )}
                </span>
                {t.simulated && (
                  <span className="rounded-[6px] bg-black/[0.06] px-2 py-0.5 text-[11px] text-[var(--agx-ink-2)]">
                    paper-kit wrapped
                  </span>
                )}
              </div>

              {/* Outbound Allowlist */}
              {!t.offline && t.hosts && t.hosts.length > 0 && (
                <div className="mt-4 border-t border-black/[0.06] pt-3">
                  <div className="text-[11px] font-medium text-[var(--agx-ink-3)] mb-1.5">
                    Allowed Egress Origins
                  </div>
                  <div className="space-y-1">
                    {t.hosts.map((h) => (
                      <div key={h} className="font-mono-code truncate text-[11px] text-[var(--agx-ink-2)]">
                        {h}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Declared Tools */}
              {t.tools && t.tools.length > 0 && (
                <div className="mt-4 border-t border-black/[0.06] pt-3">
                  <div className="flex items-center gap-1 text-[11px] font-medium text-[var(--agx-ink-3)] mb-1.5">
                    <Wrench className="h-3 w-3" />
                    <span>Declared Tools ({t.tools.length})</span>
                  </div>
                  <div className="flex flex-wrap gap-1">
                    {t.tools.slice(0, 10).map((tool) => (
                      <span
                        key={tool}
                        className="font-mono-code rounded-[5px] bg-black/[0.05] px-1.5 py-0.5 text-[10.5px] text-[var(--agx-ink-2)]"
                      >
                        {tool}
                      </span>
                    ))}
                    {t.tools.length > 10 && (
                      <span className="text-[10.5px] text-[var(--agx-ink-3)] self-center">
                        +{t.tools.length - 10} more
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>

            <div className="mt-4 border-t border-black/[0.06] pt-3 text-[11px] text-[var(--agx-ink-3)]">
              Kind: <strong className="text-[var(--agx-ink-2)]">{t.kind ?? "thread"}</strong>
              {t.network ? ` · Network: ${t.network}` : ""}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
