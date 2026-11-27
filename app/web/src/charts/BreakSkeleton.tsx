import { useChartWidth } from "./useChartWidth";
import { BREAK } from "./breakLayout";
import { useMinWidth } from "./useMinWidth";

/** The break's plot, its reference line at 100 and a stepper's worth of room. */
export function BreakSkeleton() {
  const [frameRef, , frame] = useChartWidth();
  const phone = !useMinWidth(BREAK.phoneBelow);
  const plot = phone ? BREAK.plotPhone : BREAK.plot;
  const top = phone ? BREAK.topPhone : BREAK.top;
  return (
    <div role="status" ref={frameRef}>
      <span className="sr-only">Loading the break</span>
      <svg aria-hidden {...frame(top + plot + BREAK.below)} className="block">
        {[0, 1, 2, 3, 4].map((i) => (
          <line key={i} x1={BREAK.left} x2="100%" y1={top + (i * plot) / 4} y2={top + (i * plot) / 4} className={i === 2 ? "stroke-hair-strong" : "stroke-hair"} strokeWidth="1" />
        ))}
      </svg>
    </div>
  );
}
