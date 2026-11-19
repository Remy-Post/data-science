import { useCallback } from "react";
import { usePageScale } from "../lib/pageScale";
import { useElementWidth } from "../lib/useElementWidth";

/** The props that size a chart's <svg>: its box on the page, and the viewBox in the chart's own units. */
export type ChartFrame = {
  width: number | string;
  height: number;
  viewBox?: string;
  "data-chart": "";
};

/**
 * A chart's width in its own units, kept current by a ResizeObserver (the ref goes on the container), and `frame(height)`,
 * the props for its <svg>. The units are base CSS pixels: the container's width over the page scale. Every chart lays out
 * in them (its text 12 to 15px, its marks, its 720px plate), so a layout measured at 1440px is the same layout at 3840px,
 * drawn larger. At scale 1 the viewBox is the box itself and nothing is scaled; on a large screen the viewBox scales it up
 * as vectors, sharp at any density. The svg's text is pinned to base px by `[data-chart]` in charts.css, so it is not
 * scaled twice.
 */
export function useChartWidth() {
  const [ref, measured] = useElementWidth<HTMLDivElement>();
  const scale = usePageScale();
  const width = measured > 0 ? Math.round(measured / scale) : 0;
  const frame = useCallback(
    (height: number): ChartFrame =>
      width > 0
        ? { width: measured, height: Math.round(height * scale * 100) / 100, viewBox: `0 0 ${width} ${height}`, "data-chart": "" }
        : { width: "100%", height: Math.round(height * scale * 100) / 100, "data-chart": "" },
    [width, measured, scale],
  );
  return [ref, width, frame] as const;
}
