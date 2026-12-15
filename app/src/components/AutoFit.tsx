import { useCallback, useEffect, useRef } from "react";
import { useReactFlow } from "@xyflow/react";
import { fitIntoSpot, fitWhenMeasured, type Frame } from "../lib/frame";

/**
 * Who owns the view. The canvas fits itself until you move it (drag, scroll, pinch, or the + / − buttons);
 * from then on a panel opening or closing, or the window resizing, leaves your view where it is.
 * The fit button gives the view back to the canvas.
 */
export function useViewOwner() {
  const touched = useRef(false);
  return {
    touched,
    /** for ReactFlow `onMoveStart`: an event means a person did it; null means code did */
    onMoveStart: useCallback((e: unknown) => {
      if (e) touched.current = true;
    }, []),
    /** for Controls `onZoomIn` / `onZoomOut` */
    onZoom: useCallback(() => {
      touched.current = true;
    }, []),
    /** for Controls `onFitView` */
    onFit: useCallback(() => {
      touched.current = false;
      requestAnimationFrame(() => window.dispatchEvent(new Event("agx-refit")));
    }, []),
  };
}

/** Fit the cards into the spot once they are measured; again when the spot or canvas changes, unless you own the view. */
export function AutoFit({
  box,
  frame,
  inited,
  onPlaced,
  gap,
  touched,
}: {
  box: React.RefObject<HTMLDivElement | null>;
  frame?: Frame | null;
  inited: boolean;
  onPlaced: () => void;
  gap: number;
  touched: React.RefObject<boolean>;
}) {
  const flow = useReactFlow();
  const frameRef = useRef(frame);
  frameRef.current = frame;

  const fit = useCallback(() => {
    const f = frameRef.current;
    const done = f ? fitIntoSpot(flow, f, gap, 0.6, 1) : (void flow.fitView({ padding: 0.08, maxZoom: 1 }), true);
    if (done) onPlaced();
    return done;
  }, [flow, gap, onPlaced]);

  useEffect(() => {
    if (!inited) return;
    const stops: (() => void)[] = [fitWhenMeasured(fit)];
    const asked = () => stops.push(fitWhenMeasured(fit));
    const auto = () => {
      if (!touched.current) stops.push(fitWhenMeasured(fit));
    };
    window.addEventListener("agx-refit", asked);
    const ro = box.current ? new ResizeObserver(auto) : null;
    if (box.current) ro?.observe(box.current);
    return () => {
      stops.forEach((stop) => stop());
      ro?.disconnect();
      window.removeEventListener("agx-refit", asked);
    };
  }, [inited, fit, box, touched]);

  // the spot moved (a panel opened or closed): refit only while the canvas still owns the view
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (!inited || touched.current) return;
    return fitWhenMeasured(fit);
  }, [frame, inited, fit, touched]);

  return null;
}
