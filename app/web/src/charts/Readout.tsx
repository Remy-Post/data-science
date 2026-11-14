import type { ReactNode } from "react";

/**
 * The readout line under a chart's title: it shows the picked row, and says how to pick one until then. It is a fixed
 * band (no floating tooltip), polite for screen readers, and keeps its height so picking never moves the chart.
 */
export function Readout({ hint, children }: { hint: string; children?: ReactNode }) {
  return (
    <div role="status" aria-live="polite" className="min-h-20 border-y border-hair py-3">
      {children ?? <p className="max-w-measure-13 text-13 text-pretty text-ink-3">{hint}</p>}
    </div>
  );
}
