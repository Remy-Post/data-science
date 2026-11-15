import { useSyncExternalStore, type ReactNode } from "react";

/** True on a device whose main pointer is a finger: the hint then says "Tap", not "Select ... arrow keys". */
function subscribe(notify: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => undefined;
  const query = window.matchMedia("(pointer: coarse)");
  query.addEventListener("change", notify);
  return () => {
    query.removeEventListener("change", notify);
  };
}
const snapshot = (): boolean => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;

export function useCoarsePointer(): boolean {
  return useSyncExternalStore(subscribe, snapshot, () => false);
}

/** How a readout tells the reader to pick: "Tap a row to read it." on a touch device, the keyboard sentence elsewhere. */
export function pickHint(noun: string, plural: string, action: string, coarse: boolean): string {
  return coarse ? `Tap ${noun} to ${action}.` : `Select ${noun} to ${action}. The arrow keys move between ${plural}.`;
}

/**
 * The readout band under a chart's title: it shows the picked row, and says how to pick one until then (the hint
 * matches the device). It is a fixed band, not a floating tooltip, and its height is one fixed height at each width:
 * every possible content (the hint and the readout of every row) is laid out in the same cell, invisible and hidden
 * from assistive technology, so the cell is as tall as the longest of them and picking never moves the chart.
 * Only the picked content is visible, in a polite live region.
 */
export function Readout({ noun, plural, action = "read it", items, index }: { noun: string; plural: string; action?: string; items: readonly ReactNode[]; index: number | null }) {
  const coarse = useCoarsePointer();
  const hint = <p className="max-w-measure-13 text-13 text-pretty text-ink-3">{pickHint(noun, plural, action, coarse)}</p>;
  const shown = index === null ? null : (items[index] ?? null);
  return (
    <div className="grid border-y border-hair py-3" data-readout>
      {[hint, ...items].map((content, i) => (
        <div key={i} aria-hidden inert className="invisible col-start-1 row-start-1" data-readout-sizer>
          {content}
        </div>
      ))}
      <div role="status" aria-live="polite" className="col-start-1 row-start-1">
        {shown ?? hint}
      </div>
    </div>
  );
}
