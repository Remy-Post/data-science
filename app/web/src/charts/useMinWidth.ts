import { useSyncExternalStore } from "react";

/**
 * Whether the viewport is at least `px` wide (a media query, kept current). Charts whose form changes at a breakpoint
 * (the forest plot from 768px) use this rather than their own width, so the form follows the page. False without
 * matchMedia.
 */
export function useMinWidth(px: number): boolean {
  const query = `(min-width: ${px}px)`;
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
