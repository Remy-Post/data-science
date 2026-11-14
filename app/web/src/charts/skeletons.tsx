import { BASELINE } from "./baselineLayout";
import { RUNNING } from "./running";
import { SCORE_AXIS } from "./scores";

// Skeletons that show each chart's real structure (its axis, its rows, its plot) in hairlines and flat bars, at the
// height the finished chart will have, so nothing moves when the data arrives. SVG attributes only, no style strings.

export function ScoreboardSkeleton() {
  return (
    <div role="status">
      <span className="sr-only">Loading the scoreboard</span>
      <div aria-hidden>
        <div className="grid grid-cols-3 gap-x-4 md:gap-x-8">
          {[0, 1, 2].map((i) => (
            <div key={i}>
              <span className="skeleton-bar text-24 md:text-44">0.00</span>
              <p className="mt-2 text-13">
                <span className="skeleton-bar">Model v0</span>
              </p>
            </div>
          ))}
        </div>
        <svg width="100%" height={SCORE_AXIS.height} className="mt-6 block">
          <line x1="0" x2="100%" y1={SCORE_AXIS.axisBottom} y2={SCORE_AXIS.axisBottom} className="stroke-hair-strong" strokeWidth="1" />
          {[0.12, 0.5, 0.86].map((f) => (
            <rect key={f} x={`${f * 100}%`} y={SCORE_AXIS.markY - 4} width="8" height="8" className="fill-hair-strong" />
          ))}
        </svg>
      </div>
    </div>
  );
}

export function RunningSkeleton() {
  const bottom = RUNNING.height - RUNNING.bottom;
  return (
    <div role="status">
      <span className="sr-only">Loading the running error</span>
      <svg aria-hidden width="100%" height={RUNNING.height} className="block">
        {[1, 2, 3, 4].map((i) => {
          const y = bottom - (i * (bottom - RUNNING.top)) / 4;
          return <line key={i} x1="0" x2="100%" y1={y} y2={y} className="stroke-hair" strokeWidth="1" />;
        })}
        <line x1="0" x2="100%" y1={bottom} y2={bottom} className="stroke-hair-strong" strokeWidth="1" />
        {[0.1, 0.35, 0.6, 0.85].map((f) => (
          <rect key={f} x={`${f * 100}%`} y={bottom + 10} width="28" height="10" className="fill-hair" />
        ))}
      </svg>
    </div>
  );
}

export function BaselineSkeleton({ rows = 7 }: { rows?: number }) {
  const height = BASELINE.top + rows * BASELINE.row + BASELINE.bottom;
  return (
    <div role="status">
      <span className="sr-only">Loading the comparison with the baseline</span>
      <svg aria-hidden width="100%" height={height} className="block">
        <line x1="50%" x2="50%" y1={BASELINE.top} y2={BASELINE.top + rows * BASELINE.row} className="stroke-hair-strong" strokeWidth="1" />
        {Array.from({ length: rows }, (_, i) => {
          const top = BASELINE.top + i * BASELINE.row;
          return (
            <g key={i}>
              <rect x="0" y={top + 6} width="120" height="10" className="fill-hair" />
              <line x1="0" x2="100%" y1={top + BASELINE.row - BASELINE.strip / 2} y2={top + BASELINE.row - BASELINE.strip / 2} className="stroke-hair" strokeWidth="1" />
            </g>
          );
        })}
      </svg>
    </div>
  );
}
