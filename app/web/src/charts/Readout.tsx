import type { ReactNode } from "react";

/**
 * The readout band under a chart's title: the picked row's values, on one fixed height at each width. The band is never an
 * empty slot: a chart opens with a default pick (the newest report, the latest day, the closest model; see usePick's
 * `fallback`), so `index` is a real row on first load. The keyboard instructions are in the chart's accessible description
 * (parts.tsx), not in the visible flow. `rest` (a legend) shows only where nothing can be picked. The height is the tallest of
 * the contents: all of them are laid out in the same cell, invisible and hidden from assistive technology, and only the
 * current one is visible, in a polite live region. A readout is at most four short lines, so the band stays about 120px at 390px.
 */
export function Readout({ rest, items, index }: { rest?: ReactNode; items: readonly ReactNode[]; index: number | null }) {
  const shown = index === null ? null : (items[index] ?? null);
  const contents = rest === undefined ? items : [rest, ...items];
  return (
    <div className="readout-band grid border-y border-hair py-1" data-readout>
      {contents.map((content, i) => (
        <div key={i} aria-hidden inert className="invisible col-start-1 row-start-1" data-readout-sizer>
          {content}
        </div>
      ))}
      <div role="status" aria-live="polite" className="col-start-1 row-start-1">
        {shown ?? rest ?? null}
      </div>
    </div>
  );
}
