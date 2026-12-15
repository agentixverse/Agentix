import { useLayoutEffect, useState } from "react";

/**
 * The canvas layer spans the whole window, edge to edge, so it feathers out at the screen's edges.
 * The "spot" is where the tree should sit when it fits: the same box the canvas used to have.
 * A Frame is that spot's distance from each window edge, in px.
 */
export type Frame = { top: number; right: number; bottom: number; left: number; width: number; height: number };

export function useSpotFrame(spot: React.RefObject<HTMLElement | null>, deps: unknown[] = []): Frame | null {
  const [frame, setFrame] = useState<Frame | null>(null);
  useLayoutEffect(() => {
    // Always read the live element: the spot can be swapped for a new one without these deps changing,
    // and a removed element measures as zero, which would throw everything to the window's corner.
    const measure = () => {
      const el = spot.current;
      if (!el || !el.isConnected) return;
      const r = el.getBoundingClientRect();
      if (r.width === 0) return;
      const width = document.documentElement.clientWidth;
      const height = document.documentElement.clientHeight;
      const next = { top: r.top, left: r.left, right: width - r.right, bottom: height - r.bottom, width, height };
      setFrame((prev) =>
        prev && (Object.keys(next) as (keyof Frame)[]).every((k) => Math.round(prev[k]) === Math.round(next[k])) ? prev : next,
      );
    };
    measure();
    // the body's size follows the window and any layout shift above the spot
    const ro = new ResizeObserver(measure);
    if (spot.current) ro.observe(spot.current);
    ro.observe(document.body);
    window.addEventListener("resize", measure);
    window.addEventListener("scroll", measure, { passive: true });
    return () => {
      ro.disconnect();
      window.removeEventListener("resize", measure);
      window.removeEventListener("scroll", measure);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [spot, ...deps]);
  return frame;
}

/** Zoom buttons sit flush with the spot's left and bottom edges, so they line up with the side panel's bottom. */
export function controlsStyle(frame: Frame | null | undefined): React.CSSProperties | undefined {
  if (!frame) return undefined;
  return { margin: 0, left: frame.left, bottom: frame.bottom };
}

type Rect = { x: number; y: number; width: number; height: number };
type Flow = { getNodes: () => unknown[]; getNodesBounds: (nodes: never[]) => Rect; setViewport: (v: { x: number; y: number; zoom: number }) => unknown };

/**
 * Centre the cards in the spot. Never shrink them below `minZoom` so they stay readable;
 * a tree taller than the spot starts at its top and feathers out below.
 */
/** The canvas's tab row (Rules · Backtest · Runs, and the view switch) runs along the spot's top: fits start below it. */
const TOOLBAR = 40;

export function fitIntoSpot(flow: Flow, frame: Frame, gap: number, minZoom: number, maxZoom: number) {
  const nodes = flow.getNodes();
  if (nodes.length === 0) return false;
  const b = flow.getNodesBounds(nodes as never[]);
  const left = frame.left + gap;
  const top = frame.top + TOOLBAR + gap;
  const w = frame.width - frame.left - frame.right - gap * 2;
  const h = frame.height - frame.top - frame.bottom - TOOLBAR - gap * 2;
  if (w <= 0 || h <= 0 || b.width <= 0 || b.height <= 0) return false;
  const zoom = Math.min(maxZoom, Math.max(minZoom, Math.min(w / b.width, h / b.height)));
  const x = left + Math.max(0, (w - b.width * zoom) / 2) - b.x * zoom;
  const y = top + Math.max(0, (h - b.height * zoom) / 2) - b.y * zoom;
  void flow.setViewport({ x, y, zoom });
  return true;
}

/** Fit as soon as the cards have a size: try each frame, for up to half a second. */
export function fitWhenMeasured(fit: () => boolean | void): () => void {
  let tries = 0;
  let id = 0;
  const step = () => {
    if (fit() === false && tries++ < 30) id = requestAnimationFrame(step);
  };
  id = requestAnimationFrame(step);
  return () => cancelAnimationFrame(id);
}

/**
 * When the dock floats along the bottom (phones), `--agx-dock-space` on <html> is how much of the
 * window's bottom it covers, plus a gap. It is measured, not guessed: a bigger font or zoom makes the
 * dock taller and the space follows. With the dock on the side it is 0.
 * Use as a callback ref on the dock; React 19 runs the returned cleanup.
 */
export function trackDockSpace(dock: HTMLElement | null) {
  if (!dock) return;
  const root = document.documentElement;
  const measure = () => {
    const r = dock.getBoundingClientRect();
    const h = root.clientHeight;
    const atBottom = r.top > h / 2;
    root.style.setProperty("--agx-dock-space", atBottom ? `${Math.ceil(h - r.top + 12)}px` : "0px");
  };
  measure();
  const ro = new ResizeObserver(measure);
  ro.observe(dock);
  window.addEventListener("resize", measure);
  return () => {
    ro.disconnect();
    window.removeEventListener("resize", measure);
    root.style.removeProperty("--agx-dock-space");
  };
}
