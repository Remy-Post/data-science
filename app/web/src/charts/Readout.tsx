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
 * The readout band under a chart's title. It has one fixed height at each width, and earns it: at rest it holds the
 * legend (where the chart has one) and a one-line hint that matches the device; when a mark is picked the readout
 * replaces both. The height is the tallest of those contents: all of them are laid out in the same cell, invisible and
 * hidden from assistive technology, and only the current one is visible, in a polite live region. A readout is at most
 * four short lines, so the band stays about 120px at 390px.
 */
export function Readout({
  noun,
  plural,
  action = "read it",
  rest,
  items = [],
  index = null,
  current,
  sizers,
  plain = false,
}: {
  noun: string;
  plural: string;
  action?: string;
  rest?: ReactNode;
  items?: readonly ReactNode[];
  index?: number | null;
  /** For a chart with too many marks to build a readout for each: the picked one's content, and the few worst-case contents that size the band. */
  current?: ReactNode;
  sizers?: readonly ReactNode[];
  /** No hairlines and no padding: the readout reads as lines of text under the title (a phone's break). It keeps its one fixed height. */
  plain?: boolean;
}) {
  const coarse = useCoarsePointer();
  const resting = (
    <div className="grid gap-2">
      {rest}
      <p className="max-w-measure-13 text-13 text-pretty text-ink-3">{pickHint(noun, plural, action, coarse)}</p>
    </div>
  );
  const shown = current !== undefined ? current : index === null ? null : (items[index] ?? null);
  // Where a chart has no legend the hint sits at the bottom of the band, next to the chart.
  const hintAtBottom = shown === null && rest === undefined;
  return (
    <div className={plain ? "readout-band grid grid-cols-[minmax(0,1fr)]" : "readout-band grid grid-cols-[minmax(0,1fr)] border-y border-hair py-1"} data-readout>
      {[resting, ...(sizers ?? items)].map((content, i) => (
        <div key={i} aria-hidden inert className="invisible col-start-1 row-start-1 min-w-0" data-readout-sizer>
          {content}
        </div>
      ))}
      <div role="status" aria-live="polite" className={`col-start-1 row-start-1 min-w-0 ${hintAtBottom ? "self-end" : ""}`}>
        {shown ?? resting}
      </div>
    </div>
  );
}
