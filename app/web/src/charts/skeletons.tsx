import { BASELINE, FOREST_FROM } from "./baselineLayout";
import { BREAK } from "./breakLayout";
import { FIELD } from "./events";
import { GAP_PANEL, GAP_SINGLE } from "./GapPath";
import { HEAT } from "./heatmap";
import { HISTORY } from "./history";
import { TECH, TECH_ROW } from "./tech";
import { RUNNING, RUNNING_HEIGHT } from "./running";
import { SCORE } from "./scores";
import { useMinWidth } from "./useMinWidth";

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
  const forest = useMinWidth(FOREST_FROM);
  const row = forest ? BASELINE.row : BASELINE.stackedRow;
  const height = BASELINE.top + rows * row + BASELINE.bottom;
  return (
    <div role="status">
      <span className="sr-only">Loading the comparison with the baseline</span>
      <svg aria-hidden width="100%" height={height} className="block">
        {forest ? <line x1="60%" x2="60%" y1={BASELINE.top} y2={BASELINE.top + rows * row} className="stroke-hair-strong" strokeWidth="1" /> : <line x1="50%" x2="50%" y1={BASELINE.top} y2={BASELINE.top + rows * row} className="stroke-hair-strong" strokeWidth="1" />}
        {Array.from({ length: rows }, (_, i) => {
          const top = BASELINE.top + i * row;
          return (
            <g key={i}>
              <rect x="0" y={forest ? top + row / 2 - 5 : top + 8} width="150" height="10" className="fill-hair" />
              {!forest && i > 0 ? <line x1="0" x2="100%" y1={top + 0.5} y2={top + 0.5} className="stroke-hair" strokeWidth="1" /> : null}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// ---- Part B

/** The event field: its rail, gridlines and year axis in hairlines, at about the height of the finished chart. */
export function EventFieldSkeleton() {
  const narrow = !useMinWidth(FIELD.wideFrom);
  const top = FIELD.titleRow + (narrow ? 2 : 1) * FIELD.spanRow + 4;
  const plotTop = top + FIELD.rail + FIELD.railGap;
  const bottom = plotTop + (narrow ? FIELD.plotPhone : FIELD.plot);
  return (
    <div role="status">
      <span className="sr-only">Loading the event field</span>
      <svg aria-hidden width="100%" height={bottom + FIELD.below} className="block">
        <rect x={FIELD.left} y={top} width="100%" height={FIELD.rail} className="fill-surface" />
        {[1, 2, 3].map((i) => {
          const y = bottom - (i * (bottom - plotTop)) / 3;
          return <line key={i} x1={FIELD.left} x2="100%" y1={y} y2={y} className="stroke-hair" strokeWidth="1" />;
        })}
        <line x1={FIELD.left} x2="100%" y1={bottom} y2={bottom} className="stroke-hair-strong" strokeWidth="1" />
        {[0.1, 0.3, 0.5, 0.7].map((f) => (
          <rect key={f} x={`${f * 100}%`} y={bottom + 12} width="28" height="10" className="fill-hair" />
        ))}
      </svg>
    </div>
  );
}

/** Two rows of bars on one axis. */
export function TechSplitSkeleton() {
  return (
    <div role="status">
      <span className="sr-only">Loading the comparison of technology and the rest</span>
      <svg aria-hidden width="100%" height={TECH.top + 2 * TECH_ROW + TECH.gap + TECH.axis} className="block">
        {[0, 1].map((r) => {
          const top = TECH.top + r * (TECH_ROW + TECH.gap);
          const bottom = top + TECH.name + TECH.band + TECH.bars;
          return (
            <g key={r}>
              <rect x={TECH.left} y={top + 4} width="160" height="12" className="fill-hair" />
              {[0.15, 0.3, 0.45, 0.6].map((f) => (
                <rect key={f} x={`${f * 100}%`} y={bottom - 40 * (1 - f)} width="3%" height={40 * (1 - f)} className="fill-hair" />
              ))}
              <line x1={TECH.left} x2="100%" y1={bottom} y2={bottom} className="stroke-hair-strong" strokeWidth="1" />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** Rows of cells in group blocks, in flat bars. */
export function HeatmapSkeleton({ rows = 14 }: { rows?: number }) {
  return (
    <div role="status">
      <span className="sr-only">Loading the implied-move heatmap</span>
      <svg aria-hidden width="100%" height={HEAT.top + rows * HEAT.rowHeight + HEAT.headingHeight + HEAT.below} className="block">
        <rect x="0" y={HEAT.top + 8} width="120" height="12" className="fill-hair" />
        {Array.from({ length: rows }, (_, i) => (
          <g key={i}>
            <rect x="0" y={HEAT.top + HEAT.headingHeight + i * HEAT.rowHeight + 4} width="36" height="10" className="fill-hair" />
            <rect x={HEAT.tickerWidth + HEAT.tickerGap} y={HEAT.top + HEAT.headingHeight + i * HEAT.rowHeight} width="min(80%, 512px)" height={HEAT.rowHeight - 1} className="fill-surface" />
          </g>
        ))}
      </svg>
    </div>
  );
}

/** The small multiples' frame: panels with a baseline each. */
export function GapPathsSkeleton() {
  const cols = useMinWidth(640) ? 4 : 2;
  const rows = 8 / cols;
  const height = GAP_PANEL.header + GAP_PANEL.plot + GAP_PANEL.pad;
  return (
    <div role="status">
      <span className="sr-only">Loading the price paths</span>
      <svg aria-hidden width="100%" height={GAP_PANEL.top + rows * height + (rows - 1) * GAP_PANEL.rowGap + GAP_PANEL.caption} className="block">
        {Array.from({ length: 8 }, (_, i) => {
          const y = GAP_PANEL.top + Math.floor(i / cols) * (height + GAP_PANEL.rowGap);
          const x = `${((i % cols) * 100) / cols}%`;
          return (
            <g key={i}>
              <rect x={x} y={y + 2} width="60" height="10" className="fill-hair" />
              <line x1={x} x2={`${((i % cols) * 100) / cols + 100 / cols - 3}%`} y1={y + GAP_PANEL.header + GAP_PANEL.plot} y2={y + GAP_PANEL.header + GAP_PANEL.plot} className="stroke-hair-strong" strokeWidth="1" />
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/** One plot with its gridlines. */
export function GapPathSkeleton() {
  const phone = !useMinWidth(480);
  const plot = phone ? GAP_SINGLE.plotPhone : GAP_SINGLE.plot;
  return (
    <div role="status">
      <span className="sr-only">Loading the price path</span>
      <svg aria-hidden width="100%" height={GAP_SINGLE.top + plot + GAP_SINGLE.below} className="block">
        {[0, 1, 2, 3, 4].map((i) => (
          <line key={i} x1={GAP_SINGLE.left} x2="100%" y1={GAP_SINGLE.top + (i * plot) / 4} y2={GAP_SINGLE.top + (i * plot) / 4} className={i === 4 ? "stroke-hair-strong" : "stroke-hair"} strokeWidth="1" />
        ))}
      </svg>
    </div>
  );
}

/** The implied history's frame. */
export function ImpliedHistorySkeleton() {
  const phone = !useMinWidth(480);
  const plot = phone ? HISTORY.plotPhone : HISTORY.plot;
  return (
    <div role="status">
      <span className="sr-only">Loading the implied history</span>
      <svg aria-hidden width="100%" height={HISTORY.top + plot + HISTORY.below} className="block">
        {[1, 2, 3, 4].map((i) => (
          <line key={i} x1={HISTORY.left} x2="100%" y1={HISTORY.top + plot - (i * plot) / 4} y2={HISTORY.top + plot - (i * plot) / 4} className="stroke-hair" strokeWidth="1" />
        ))}
        <line x1={HISTORY.left} x2="100%" y1={HISTORY.top + plot} y2={HISTORY.top + plot} className="stroke-hair-strong" strokeWidth="1" />
      </svg>
    </div>
  );
}

/** The break's plot, its reference line at 100 and a stepper's worth of room. */
export function BreakSkeleton() {
  const phone = !useMinWidth(BREAK.phoneBelow);
  const plot = phone ? BREAK.plotPhone : BREAK.plot;
  return (
    <div role="status">
      <span className="sr-only">Loading the break</span>
      <svg aria-hidden width="100%" height={BREAK.top + plot + BREAK.below} className="block">
        {[0, 1, 2, 3, 4].map((i) => (
          <line key={i} x1={BREAK.left} x2="100%" y1={BREAK.top + (i * plot) / 4} y2={BREAK.top + (i * plot) / 4} className={i === 2 ? "stroke-hair-strong" : "stroke-hair"} strokeWidth="1" />
        ))}
      </svg>
    </div>
  );
}
