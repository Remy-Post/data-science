import { useElementWidth } from "../lib/useElementWidth";

/** The chart container's real width in CSS pixels, kept current by a ResizeObserver; the ref goes on the container. Charts draw at this width and never scale a fixed viewBox. */
export function useChartWidth() {
  return useElementWidth<HTMLDivElement>();
}
