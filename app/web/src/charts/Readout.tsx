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
 * The readout line under a chart's title: it shows the picked row, and says how to pick one until then (the hint
 * matches the device). It is a fixed band (no floating tooltip), polite for screen readers, and keeps its height so
 * picking never moves the chart.
 */
export function Readout({ noun, plural, action = "read it", children }: { noun: string; plural: string; action?: string; children?: ReactNode }) {
  const coarse = useCoarsePointer();
  return (
    <div role="status" aria-live="polite" className="min-h-20 border-y border-hair py-3">
      {children ?? <p className="max-w-measure-13 text-13 text-pretty text-ink-3">{pickHint(noun, plural, action, coarse)}</p>}
    </div>
  );
}
