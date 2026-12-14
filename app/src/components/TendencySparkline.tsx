import { useMemo } from "react";

interface TendencySparklineProps {
  values: number[];
  width?: number;
  height?: number;
  stroke?: string;
  dotFill?: string;
  showDot?: boolean;
  className?: string;
}

/**
 * Tufte-grade hairline tendency curve with a single terminal dot,
 * matching the editorial precision of the reference metrics deck.
 */
export function TendencySparkline({
  values,
  width = 88,
  height = 24,
  stroke = "#3F3B3D",
  dotFill = "#191718",
  showDot = true,
  className = "",
}: TendencySparklineProps) {
  const geometry = useMemo(() => {
    const clean = values.filter((v) => Number.isFinite(v));
    if (clean.length < 2) return null;

    // Downsample gently to ~24 points for crisp smooth curves without jagged noise
    const targetPts = 22;
    const pts: number[] = [];
    if (clean.length <= targetPts) {
      pts.push(...clean);
    } else {
      const step = (clean.length - 1) / (targetPts - 1);
      for (let i = 0; i < targetPts; i++) {
        pts.push(clean[Math.round(i * step)]!);
      }
    }

    const padX = 4;
    const padY = 4;
    const innerW = width - padX * 2;
    const innerH = height - padY * 2;
    const min = Math.min(...pts);
    const max = Math.max(...pts);
    const span = max - min || 1;

    const coords = pts.map((v, i) => ({
      x: padX + (i / (pts.length - 1)) * innerW,
      y: padY + (1 - (v - min) / span) * innerH,
    }));

    // Smooth cubic Bezier path
    let d = `M ${coords[0]!.x.toFixed(1)} ${coords[0]!.y.toFixed(1)}`;
    for (let i = 0; i < coords.length - 1; i++) {
      const p0 = coords[Math.max(0, i - 1)]!;
      const p1 = coords[i]!;
      const p2 = coords[i + 1]!;
      const p3 = coords[Math.min(coords.length - 1, i + 2)]!;
      const cp1x = p1.x + (p2.x - p0.x) / 6;
      const cp1y = p1.y + (p2.y - p0.y) / 6;
      const cp2x = p2.x - (p3.x - p1.x) / 6;
      const cp2y = p2.y - (p3.y - p1.y) / 6;
      d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
    }

    const last = coords[coords.length - 1]!;
    return { d, last };
  }, [values, width, height]);

  if (!geometry) {
    return (
      <svg
        width={width}
        height={height}
        viewBox={`0 0 ${width} ${height}`}
        className={className}
        aria-hidden="true"
      >
        <line
          x1={4}
          y1={height / 2}
          x2={width - 4}
          y2={height / 2}
          stroke={stroke}
          strokeOpacity={0.25}
          strokeWidth={1.25}
          strokeDasharray="2 3"
        />
      </svg>
    );
  }

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      className={className}
      aria-hidden="true"
    >
      <path
        d={geometry.d}
        fill="none"
        stroke={stroke}
        strokeWidth={1.3}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {showDot && (
        <circle
          cx={geometry.last.x}
          cy={geometry.last.y}
          r={2.3}
          fill={dotFill}
        />
      )}
    </svg>
  );
}
