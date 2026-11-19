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
  return px / 16;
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

/**
 * The screen's density (devicePixelRatio), kept current: it changes with browser zoom and when the window moves to another
 * screen, and a canvas must then be backed again. A resolution media query for the current density fires when it changes.
 */
export function useDevicePixelRatio(): number {
  return useSyncExternalStore(subscribeDensity, readDensity, () => 1);
}

function readDensity(): number {
  return typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
}

function subscribeDensity(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
  let mq: MediaQueryList | null = null;
  const listen = () => {
    mq?.removeEventListener("change", fire);
    mq = window.matchMedia(`(resolution: ${readDensity()}dppx)`);
    mq.addEventListener("change", fire);
  };
  const fire = () => {
    listen();
    onChange();
  };
  listen();
  return () => {
    mq?.removeEventListener("change", fire);
  };
}
