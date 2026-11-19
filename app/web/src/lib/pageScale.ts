import { useSyncExternalStore } from "react";

/**
 * The page scale: the root font size over 16px. The root grows with large screens (base.css: from 1440 x 900 up to 1.5
 * at 3840 x 2160) and with a reader's own larger default font, and every rem on the page grows with it. Charts lay out in
 * base units (12px chart text, 720px plate) and are drawn at this scale through their viewBox, so a chart grows in step
 * with the text around it and stays vector-sharp, and what it measured stays true.
 */
export function readPageScale(): number {
  if (typeof window === "undefined" || typeof document === "undefined") return 1;
  const px = Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
  if (!Number.isFinite(px) || px <= 0) return 1;
  // Two decimals: enough for the drawing, and steady across resize events that do not change the root.
  return Math.round((px / 16) * 100) / 100;
}

function subscribe(onChange: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener("resize", onChange);
  return () => {
    window.removeEventListener("resize", onChange);
  };
}

/** The page scale, kept current as the window changes size. */
export function usePageScale(): number {
  return useSyncExternalStore(subscribe, readPageScale, () => 1);
}
