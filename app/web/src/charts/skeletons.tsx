import { BASELINE } from "./baselineLayout";
import { RUNNING, RUNNING_HEIGHT } from "./running";
import { SCORE } from "./scores";

// Skeletons that show each chart's real structure (its axis, its rows, its plot) in hairlines and flat bars, at the
// height the finished chart will have, so nothing moves when the data arrives. SVG attributes only, no style strings.

export function ScoreboardSkeleton() {
  const axisY = SCORE.top + 3 * SCORE.row;
  return (
    <div role="status">
      <span className="sr-only">Loading the scoreboard</span>
      <svg aria-hidden width="100%" height={axisY + SCORE.below} className="block">
        {[0, 1, 2].map((i) => {
          const top = SCORE.top + i * SCORE.row;
          const cy = top + SCORE.cy;
          return (
            <g key={i}>
              <rect x="0" y={top + 6} width="150" height="12" className="fill-hair" />
              <line x1="8" x2="70%" y1={cy} y2={cy} className="stroke-hair" strokeWidth="1" />
              <line x1="8" x2="8" y1={cy - SCORE.strip / 2} y2={cy + SCORE.strip / 2} className="stroke-hair-strong" strokeWidth="1" />
              <rect x="100%" y={cy - 14} width="72" height="28" className="fill-hair" transform="translate(-72 0)" />
            </g>
          );
        })}
        <line x1="8" x2="100%" y1={axisY} y2={axisY} className="stroke-hair-strong" strokeWidth="1" />
      </svg>
    </div>
  );
}

export function RunningSkeleton() {
  const top = RUNNING.top;
  const bottom = top + RUNNING.plot;
  return (
    <div role="status">
      <span className="sr-only">Loading the running error</span>
      <svg aria-hidden width="100%" height={RUNNING_HEIGHT} className="block">
        {[1, 2, 3, 4].map((i) => {
          const y = bottom - (i * (bottom - top)) / 4;
          return <line key={i} x1="0" x2="100%" y1={y} y2={y} className="stroke-hair" strokeWidth="1" />;
        })}
        <line x1="0" x2="100%" y1={bottom} y2={bottom} className="stroke-hair-strong" strokeWidth="1" />
        {[0.1, 0.35, 0.6, 0.85].map((f) => (
          <rect key={f} x={`${f * 100}%`} y={bottom + 12} width="28" height="10" className="fill-hair" />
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
