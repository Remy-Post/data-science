import { useSyncExternalStore } from "react";

/**
 * Whether the viewport is at least `px` wide (a media query, kept current). Charts whose form changes at a breakpoint
 * (the forest plot from 768px) use this rather than their own width, so the form follows the page. False without
 * matchMedia.
 */
export function useMinWidth(px: number): boolean {
  // In rem (px / 16), as the stylesheet's breakpoints are: a media query's rem is the reader's default font size, so with a
  // larger default the charts change form where the page does.
  const query = `(min-width: ${px / 16}rem)`;
  const subscribe = (notify: () => void) => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
    const mq = window.matchMedia(query);
    mq.addEventListener("change", notify);
    return () => {
      mq.removeEventListener("change", notify);
    };
  };
  const snapshot = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(query).matches;
  return useSyncExternalStore(subscribe, snapshot, () => false);
}
