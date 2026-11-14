import { useMemo } from "react";
import { formatCount, formatFixed } from "../lib/format";
import { EmptyState, Figure, Table, type Column } from "../ui";
import { baselineRows, type BaselineRow } from "./baseline";
import { BASELINE, baselineRowAt, layoutBaseline, tickDecimals } from "./baselineLayout";
import { baselineFinding, formatP } from "./findings";
import { ROW_CHART_MAX, capWidth } from "./geometry";
import { InkDot } from "./marks";
import { TickLabel, VGrid, sourceNote } from "./parts";
import { Readout } from "./Readout";
import type { ValidationPayload } from "./types";
import { usePick } from "./usePick";
import { useChartWidth } from "./useChartWidth";

const HINT = "Select a model to read its difference and interval. The arrow keys move between models.";
const dash = "–";

/** A signed difference in points with a true minus: "−0.03". */
const signed = (v: number | null, decimals = 2) => (v === null ? dash : `${v > 0 ? "+" : ""}${formatFixed(v, decimals)}`);

export function baselineColumns(): Column<BaselineRow>[] {
  return [
    { id: "model", header: "Model", kind: "text", sample: "Nearest neighbours, all features", cell: (r) => r.label },
    { id: "diff", header: <>Difference,<br />points</>, kind: "num", strong: true, sample: "−0.03", cell: (r) => signed(r.diff, 3) },
    { id: "low", header: <>Interval<br />low</>, kind: "num", sample: "−0.12", cell: (r) => signed(r.low, 3) },
    { id: "high", header: <>Interval<br />high</>, kind: "num", sample: "+0.05", cell: (r) => signed(r.high, 3) },
    { id: "p", header: "p", kind: "num", sample: "0.43", cell: (r) => (r.p === null ? dash : formatFixed(r.p, 3)) },
    { id: "n", header: "Reports", kind: "num", sample: "735", cell: (r) => formatCount(r.n) },
    { id: "frozen", header: "Live test", kind: "text", sample: "frozen for the live test", cell: (r) => (r.frozen ? "frozen for the live test" : "") },
  ];
}

/**
 * Chart 7, error against the baseline: did any model beat the stock's own history? One row per model on a diverging
 * axis around a labelled zero line; left of it is better. A dot at the difference, a 95% interval where the API gives
 * one, the p-value at the right.
 */
export function BaselineChart({ validation, headingLevel = 2 }: { validation: ValidationPayload; headingLevel?: 2 | 3 }) {
  const rows = useMemo(() => baselineRows(validation), [validation]);
  const [ref, measured] = useChartWidth<HTMLDivElement>();
  const width = capWidth(measured, ROW_CHART_MAX);
  const layout = useMemo(() => layoutBaseline(rows, width), [rows, width]);
  const { index, bind } = usePick({ count: rows.length, locate: (_x, y) => baselineRowAt(layout, y) });
  const title = baselineFinding(rows);

  if (rows.length === 0) return <Figure state={<EmptyState title={title}>Validation results appear once a model has been scored against the baseline.</EmptyState>} />;

  const picked = index === null ? null : rows[index];
  const decimals = tickDecimals(layout.bound);
  const { plot } = layout;
  return (
    <Figure
      title={title}
      headingLevel={headingLevel}
      subtitle="Each dot is a model’s average miss minus the baseline’s, in percentage points; the line is its 95% interval. Left of zero is better than the baseline."
      source={sourceNote("Mean absolute error on the validation years, 2022 to 2023; the test years are never read here. Paired t-test against the baseline, exploratory.", null, false)}
      table={<Table caption="Each model’s average miss minus the baseline’s, with its 95% interval, in percentage points" columns={baselineColumns()} rows={rows} rowKey={(r) => r.model} />}
    >
      <div className="max-w-chart">
        <Readout hint={HINT}>
          {picked ? (
            <div className="grid gap-1">
              <p className="text-15 font-semibold">
                {picked.label}
                {picked.frozen ? <span className="font-normal text-ink-2">, frozen for the live test</span> : null}
              </p>
              <p className="text-13 text-ink-2 tnum">
                Average miss {picked.mae === null ? dash : formatFixed(picked.mae, 2)} points, {signed(picked.diff, 3)} against the baseline
                {picked.low !== null && picked.high !== null ? `, 95% interval ${signed(picked.low, 3)} to ${signed(picked.high, 3)}` : ""}, {formatP(picked.p)}, {formatCount(picked.n)} reports.
              </p>
            </div>
          ) : null}
        </Readout>
        <div ref={ref} className="mt-4">
          <svg width={width || "100%"} height={layout.height} role="group" aria-label="Each model’s difference from the baseline with its 95% interval. The arrow keys move between models." className="block select-none" {...bind}>
            {width > 0 ? (
              <>
                <TickLabel x={plot.left} y={12} anchor="start">
                  Better
                </TickLabel>
                <TickLabel x={layout.zero} y={12}>
                  Same as baseline
                </TickLabel>
                <TickLabel x={plot.right} y={12} anchor="end">
                  Worse
                </TickLabel>
                <line x1={layout.zero} x2={layout.zero} y1={plot.top - 14} y2={plot.top + 4} className="stroke-ink-3" strokeWidth={1} />
                {layout.rows.map((r) => (
                  <g key={r.row.model}>
                    {picked === r.row ? <rect x={0} y={r.top} width="100%" height={BASELINE.row} className="fill-surface" /> : null}
                    <text x={plot.left} y={r.labelY} className={`fill-ink font-sans text-13 ${picked === r.row ? "font-semibold" : "font-medium"}`}>
                      {r.row.label}
                    </text>
                    {r.row.frozen ? (
                      <text x={plot.left} y={r.labelY + 14} className="fill-ink-3 font-sans text-12">
                        frozen for the live test
                      </text>
                    ) : null}
                    <text x={plot.right} y={r.labelY} textAnchor="end" className="fill-ink-2 font-sans text-12 tnum">
                      {formatP(r.row.p)}
                    </text>
                    {/* Gridlines and the zero line run through the strip only, never through the label above it. */}
                    <VGrid xs={layout.ticks.filter((t) => t !== 0).map((t) => layout.x(t))} top={r.cy - BASELINE.strip / 2} bottom={r.cy + BASELINE.strip / 2} />
                    <line x1={layout.zero} x2={layout.zero} y1={r.cy - BASELINE.strip / 2} y2={r.cy + BASELINE.strip / 2} className="stroke-ink-3" strokeWidth={1} />
                    {r.interval ? (
                      <g className="stroke-ink" strokeWidth={1}>
                        <line x1={r.interval.x1} x2={r.interval.x2} y1={r.interval.y} y2={r.interval.y} />
                        <line x1={r.interval.x1} x2={r.interval.x1} y1={r.interval.y - 4} y2={r.interval.y + 4} />
                        <line x1={r.interval.x2} x2={r.interval.x2} y1={r.interval.y - 4} y2={r.interval.y + 4} />
                      </g>
                    ) : null}
                    <InkDot x={r.dot.x} y={r.dot.y} />
                  </g>
                ))}
                <line x1={plot.left} x2={plot.right} y1={plot.bottom} y2={plot.bottom} className="stroke-hair-strong" strokeWidth={1} />
                {layout.ticks.map((t, i) => (
                  <TickLabel key={t} x={layout.x(t)} y={plot.bottom + 16} anchor={i === 0 ? "start" : i === layout.ticks.length - 1 ? "end" : "middle"}>
                    {t === 0 ? "0" : `${t < 0 ? "−" : "+"}${formatFixed(Math.abs(t), decimals)}`}
                  </TickLabel>
                ))}
                <TickLabel x={layout.zero} y={plot.bottom + 34}>
                  Difference in average miss, points
                </TickLabel>
              </>
            ) : null}
          </svg>
        </div>
      </div>
    </Figure>
  );
}
