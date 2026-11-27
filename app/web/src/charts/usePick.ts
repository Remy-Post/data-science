import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";

/** How long a finger must rest before it starts scrubbing, and how far it may drift while resting (past that it is a scroll). */
export const HOLD_MS = 180;
export const SLOP = 8;

type Options = {
  /** How many things can be picked. */
  count: number;
  /** The index under a point in the chart's own coordinates (relative to its svg), or null when no mark is within HIT (24px). */
  locate: (x: number, y: number) => number | null;
  /** The pick the chart opens with (a band is never an empty slot); null for none. */
  initial?: number | null;
  /** Keep a pick once there is one: an empty-room press does not clear it and Escape does not either. */
  keep?: boolean;
};

type Touch = { startX: number; startY: number; x: number; y: number; scrubbing: boolean; timer: ReturnType<typeof setTimeout> | null };

/**
 * Picking for a chart: click or tap a mark, press and move with a mouse, press and HOLD with a finger and then slide
 * (a quick swipe is still a scroll), and arrow keys, Home, End and Escape from the keyboard. Nothing depends on
 * hover. Spread `bind` on the chart's focusable <svg>.
 */
export function usePick({ count, locate, initial = null, keep = false }: Options) {
  const [picked, setPicked] = useState<number | null>(initial);
  const ref = useRef<SVGSVGElement>(null);
  const locateRef = useRef(locate);
  const touch = useRef<Touch | null>(null);
  const mouseDown = useRef(false);
  useEffect(() => {
    locateRef.current = locate;
  });

  // A pick that points past the data (the data shrank) is no pick.
  const index = picked !== null && picked < count ? picked : null;

  // A point on screen in the chart's own units: a chart on a large screen is drawn larger than its viewBox (useChartWidth), so the
  // offset is divided by that scale; at scale 1 the factor is 1.
  const at = useCallback((clientX: number, clientY: number) => {
    const svg = ref.current;
    const rect = svg?.getBoundingClientRect();
    // jsdom has no viewBox on its svg elements, so its presence is checked.
    const box = svg && "viewBox" in svg ? svg.viewBox.baseVal : null;
    const k = rect && box && box.width > 0 && rect.width > 0 ? box.width / rect.width : 1;
    return { x: (clientX - (rect?.left ?? 0)) * k, y: (clientY - (rect?.top ?? 0)) * k };
  }, []);

  // A press or tap on empty room picks nothing and clears the pick; sliding over empty room keeps the last pick.
  const pickAt = useCallback((x: number, y: number, clearOnMiss = false) => {
    const i = locateRef.current(x, y);
    if (i !== null) setPicked(i);
    else if (clearOnMiss && !keep) setPicked(null);
  }, [keep]);

  const endTouch = useCallback(() => {
    if (touch.current?.timer) clearTimeout(touch.current.timer);
    touch.current = null;
  }, []);

  // Once a hold has started scrubbing, the page must not scroll under the finger: React's touch listeners are passive, so this one is native.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const block = (e: TouchEvent) => {
      if (touch.current?.scrubbing && e.cancelable) e.preventDefault();
    };
    el.addEventListener("touchmove", block, { passive: false });
    return () => {
      el.removeEventListener("touchmove", block);
      endTouch();
    };
  }, [endTouch]);

  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    const p = at(e.clientX, e.clientY);
    if (e.pointerType === "touch") {
      endTouch();
      const t: Touch = { startX: p.x, startY: p.y, x: p.x, y: p.y, scrubbing: false, timer: null };
      t.timer = setTimeout(() => {
        t.scrubbing = true;
        t.timer = null;
        pickAt(t.x, t.y);
      }, HOLD_MS);
      touch.current = t;
      return;
    }
    mouseDown.current = true;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Pointer capture is a nicety (not available everywhere).
    }
    pickAt(p.x, p.y, true);
  };

  const onPointerMove = (e: PointerEvent<SVGSVGElement>) => {
    const p = at(e.clientX, e.clientY);
    const t = touch.current;
    if (e.pointerType === "touch" && t) {
      t.x = p.x;
      t.y = p.y;
      if (t.scrubbing) pickAt(p.x, p.y);
      else if (Math.hypot(p.x - t.startX, p.y - t.startY) > SLOP) endTouch();
      return;
    }
    if (mouseDown.current) pickAt(p.x, p.y);
  };

  const onPointerUp = (e: PointerEvent<SVGSVGElement>) => {
    const t = touch.current;
    // A tap (a quick touch that did not move) picks what is under it.
    if (e.pointerType === "touch" && t && !t.scrubbing) pickAt(t.startX, t.startY, true);
    mouseDown.current = false;
    endTouch();
  };

  const onPointerCancel = () => {
    mouseDown.current = false;
    endTouch();
  };

  const onKeyDown = (e: KeyboardEvent<SVGSVGElement>) => {
    if (count === 0) return;
    const last = count - 1;
    const here = index;
    let next: number | null | undefined;
    if (e.key === "ArrowDown" || e.key === "ArrowRight") next = here === null ? 0 : Math.min(last, here + 1);
    else if (e.key === "ArrowUp" || e.key === "ArrowLeft") next = here === null ? last : Math.max(0, here - 1);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = last;
    else if (e.key === "Escape") next = keep ? undefined : null;
    if (next === undefined) return;
    e.preventDefault();
    setPicked(next);
  };

  return { index, setIndex: setPicked, bind: { ref, tabIndex: 0, onKeyDown, onPointerDown, onPointerMove, onPointerUp, onPointerCancel } };
}
