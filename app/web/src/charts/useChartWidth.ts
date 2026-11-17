import { useElementWidth } from "../lib/useElementWidth";

/** The container's real width in CSS pixels, kept current by a ResizeObserver. Charts draw at this width and never scale a fixed viewBox. */
export function useChartWidth<T extends HTMLElement>() {
  return useElementWidth<T>();
}
