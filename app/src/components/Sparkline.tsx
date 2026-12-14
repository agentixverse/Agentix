/** Tiny inline price line; draws nothing until there are at least two points. */
export function Sparkline({ values, height = 32, color = "#3f6fd8" }: { values: number[]; height?: number; color?: string }) {
  if (values.length < 2) {
    return <div style={{ height }} className="flex items-center text-[10.5px] text-[var(--agx-ink-3)]">Loading prices…</div>;
  }
  const w = 240;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min || 1;
  const step = w / (values.length - 1);
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(height - 2 - ((v - min) / span) * (height - 4)).toFixed(1)}`);
  return (
    <svg viewBox={`0 0 ${w} ${height}`} preserveAspectRatio="none" className="block w-full" style={{ height }} aria-hidden>
      <polyline points={pts.join(" ")} fill="none" stroke={color} strokeWidth={1.3} vectorEffect="non-scaling-stroke" strokeLinejoin="round" />
    </svg>
  );
}
