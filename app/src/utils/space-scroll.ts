/**
 * The maths of the sector carousel, as pure functions. The gesture itself is Embla Carousel's; these only read
 * where its motion is. `position` is in sectors: 0 is the first, 1.5 is halfway from the second to the third.
 */
export type RgbTuple = [number, number, number];

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Linearly interpolate between two RGB colours (`t` clamped to [0, 1]). */
export function lerpRgb(a: RgbTuple, b: RgbTuple, t: number): RgbTuple {
  const k = clamp(t, 0, 1);
  return [
    Math.round(a[0] + (b[0] - a[0]) * k),
    Math.round(a[1] + (b[1] - a[1]) * k),
    Math.round(a[2] + (b[2] - a[2]) * k),
  ];
}

/**
 * The position in sectors from the carousel's progress (0 at the first, 1 at the last). Past an edge the progress
 * runs out of [0, 1] while it bounces; that is clamped, never read as another sector.
 */
export function positionFromProgress(progress: number, count: number): number {
  if (count <= 1) return 0;
  return clamp(progress, 0, 1) * (count - 1);
}

/** The tint at a position: each sector's own when resting on it, blended while between two. */
export function tintAt(
  position: number,
  tints: readonly RgbTuple[],
): RgbTuple | null {
  if (tints.length === 0) return null;
  const p = clamp(position, 0, tints.length - 1);
  const from = Math.floor(p);
  const to = Math.min(from + 1, tints.length - 1);
  return lerpRgb(tints[from]!, tints[to]!, p - from);
}

/** A pane's opacity at a position: full when centred, easing to 0.65 a pane away (tabs.html's fade). */
export function paneFade(position: number, index: number): number {
  return 1 - Math.min(Math.abs(position - index), 1) * 0.35;
}

/**
 * How to bring a sector into view when it is picked (a dot, a new sector), not swiped: a neighbour slides, a
 * jump further lands at once, so it never sweeps through the sectors in between; reduced motion never slides.
 */
export function scrollBehaviorFor(
  from: number,
  to: number,
  reducedMotion: boolean,
): "smooth" | "instant" {
  return !reducedMotion && Math.abs(to - from) === 1 ? "smooth" : "instant";
}
