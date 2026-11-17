import { useSyncExternalStore } from "react";

/** A custom property of the page as it is now (a token such as `--ink`; "black" only where the page has no tokens, as in a test), kept current when the theme changes: for a canvas, which cannot read a class. */
export function useCssVar(name: string, fallback = "black"): string {
  const subscribe = (notify: () => void) => {
    if (typeof document === "undefined") return () => undefined;
    // The theme is a data-theme attribute on <html> (the toggle) or the system's colour scheme.
    const observer = new MutationObserver(notify);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme", "class"] });
    const query = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    query?.addEventListener("change", notify);
    return () => {
      observer.disconnect();
      query?.removeEventListener("change", notify);
    };
  };
  const snapshot = () => (typeof document === "undefined" ? fallback : getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback);
  return useSyncExternalStore(subscribe, snapshot, () => fallback);
}
