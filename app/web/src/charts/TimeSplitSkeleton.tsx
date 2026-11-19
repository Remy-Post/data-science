import { useChartWidth } from "./useChartWidth";
import { SPLIT } from "./splitParts";

/** The time split's bar and axis in flat bars, then three rows for the parts, at about the height of the finished chart. */
export function TimeSplitSkeleton() {
  const [frameRef, , frame] = useChartWidth();
  return (
    <div role="status" ref={frameRef}>
      <span className="sr-only">Loading the split of the reports</span>
      <svg aria-hidden {...frame(SPLIT.top + SPLIT.bar + SPLIT.tick + SPLIT.below)} className="block">
        <rect x="0" y={SPLIT.top} width="100%" height={SPLIT.bar} className="fill-surface" />
        <line x1="0" x2="100%" y1={SPLIT.top + SPLIT.bar + 0.5} y2={SPLIT.top + SPLIT.bar + 0.5} className="stroke-hair-strong" strokeWidth="1" />
        {[0.05, 0.28, 0.5, 0.72].map((f) => (
          <rect key={f} x={`${f * 100}%`} y={SPLIT.top + SPLIT.bar + SPLIT.tick + 8} width="28" height="10" className="fill-hair" />
        ))}
      </svg>
      <div aria-hidden className="mt-4 grid gap-3">
        {[0, 1, 2].map((i) => (
          <div key={i} className="flex items-start gap-3">
            <span className="mt-1 block h-3 w-4 shrink-0 bg-hair" />
            <span className="block">
              <span className="block text-15">
                <span className="skeleton-bar w-24">&nbsp;</span>
              </span>
              <span className="block text-13">
                <span className="skeleton-bar w-40">&nbsp;</span>
              </span>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
