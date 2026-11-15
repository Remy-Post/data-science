import { useMemo } from "react";
import { formatCount, formatFixed, formatPercent } from "../lib/format";
import { EmptyState, Figure, Table, type Column } from "../ui";
import { baselineRows, type BaselineRow } from "./baseline";
import { BASELINE, FOREST_FROM, baselineHit, layoutBaseline, tickDecimals } from "./baselineLayout";
import { baselineFinding, formatP } from "./findings";
import { InkDot } from "./marks";
import { TickLabel, VGrid, sourceNote, useChartLabel } from "./parts";
import { Readout } from "./Readout";
import type { ValidationPayload } from "./types";
import { usePick } from "./usePick";
import { useChartWidth } from "./useChartWidth";
import { useMinWidth } from "./useMinWidth";

const dash = "–";

/** A signed difference in points with a true minus: "−0.03". */
const signed = (v: number | null, decimals = 2) => (v === null ? dash : `${v > 0 ? "+" : ""}${formatFixed(v, decimals)}`);

export function baselineColumns(): Column<BaselineRow>[] {
  return [
    {
      id: "model",
      header: "Model",
      kind: "text",
      nowrap: true,
      sample: "Nearest neighbours",
      // Two lines for every row (the family, then the features), so all rows share one height; the frozen model carries a short marker.
      cell: (r) => (
        <span className="block">
          <span className="block">
            {r.family}
            {r.frozen ? (
              <>
                {" "}
                <span aria-hidden className="text-12 text-ink-3">
                  frozen
                </span>
                <span className="sr-only"> (frozen for the live test)</span>
              </>
            ) : null}
          </span>
          <span className="block text-ink-2">{r.features}</span>
        </span>
      ),
    },
    { id: "diff", header: "Difference, points", kind: "num", strong: true, sample: "−0.03", cell: (r) => signed(r.diff, 3) },
    { id: "low", header: "Interval low", kind: "num", sample: "−0.12", cell: (r) => signed(r.low, 3) },
    { id: "high", header: "Interval high", kind: "num", sample: "+0.05", cell: (r) => signed(r.high, 3) },
    { id: "p", header: "p (unadjusted)", kind: "num", sample: "0.43", cell: (r) => (r.p === null ? dash : formatFixed(r.p, 3)) },
    { id: "holm", header: "p (Holm-adjusted)", kind: "num", sample: "1.00", cell: (r) => (r.pHolm === null ? dash : formatFixed(r.pHolm, 3)) },
    { id: "n", header: "Reports", kind: "num", sample: "735", cell: (r) => formatCount(r.n) },
  ];
}

/** The p-value column in the forest form: the figure alone, its header says what it is. */
function pFigure(p: number | null): string {
  if (p === null) return dash;
  if (p < 0.001) return "<\u00A00.001";
  return formatFixed(p, p < 0.01 ? 3 : 2);
}

/**
 * Chart 7, error against the baseline: did any model beat the stock's own history? A forest plot: one row per model on a
 * diverging axis around a labelled zero line; left of it is better. A dot at the difference, a 95% interval where the
 * API gives one, the p-value at the right. From 768px the names are a column; below, each name sits above its dot.
 */
export function BaselineChart({ validation, headingLevel = 2 }: { validation: ValidationPayload; headingLevel?: 2 | 3 }) {
  const rows = useMemo(() => baselineRows(validation), [validation]);
  const [ref, width] = useChartWidth<HTMLDivElement>();
  const forest = useMinWidth(FOREST_FROM);
  const layout = useMemo(() => layoutBaseline(rows, width, forest), [rows, width, forest]);
  const { index, bind } = usePick({ count: rows.length, locate: (x, y) => baselineHit(layout, x, y) });
  const title = baselineFinding(rows);
  const readouts = useMemo(
    () =>
      rows.map((r) => (
        <div key={r.model} className="grid gap-1">
          <p className="text-15 font-semibold">{r.label}</p>
          <p className="max-w-measure-13 text-13 text-pretty text-ink-2 tnum">
            Average miss {r.mae === null ? dash : formatFixed(r.mae, 2)} points, {signed(r.diff, 3)} against the baseline
            {r.low !== null && r.high !== null ? `, 95% interval ${signed(r.low, 3)} to ${signed(r.high, 3)}` : ""}, {formatP(r.p)}
            {r.pHolm === null ? "" : `, Holm-adjusted ${formatFixed(r.pHolm, 2)}`}, {formatCount(r.n)} reports.
          </p>
          {r.frozen ? <p className="max-w-measure-13 text-13 text-pretty text-ink-2">This is the model frozen for the live test.</p> : null}
        </div>
      )),
    [rows],
  );
  const label = useChartLabel(title, "One row per model: a dot at its average miss minus the baseline's, in percentage points, and a line for its 95% interval. Left of the zero line is better than the baseline. The arrow keys move between models.");

  if (rows.length === 0) return <Figure state={<EmptyState title={title}>Validation results appear once a model has been scored against the baseline.</EmptyState>} />;

  const picked = index === null ? null : rows[index];
  const nModels = rows.length;
  const decimals = tickDecimals(layout.bound);
  const { plot } = layout;
  const withInterval = rows.filter((r) => r.low !== null && r.high !== null).length;
  const closest = rows[0];
  const relative = closest?.pctVsB0 == null ? "" : ` The closest model has a ${formatPercent(Math.abs(closest.pctVsB0), 1)} ${closest.pctVsB0 < 0 ? "lower" : "higher"} average miss than the baseline.`;
  const subtitle = `Each dot is a model’s average miss minus the baseline’s, in percentage points${withInterval > 0 ? "; the line is its 95% interval" : ""}. Left of zero is better than the baseline.${relative}${withInterval === 0 ? " 95% interval not available for these models." : ""}`;
  return (
    <Figure
      title={title}
      headingLevel={headingLevel}
      subtitle={subtitle}
      source={sourceNote(`Mean absolute error on the validation years, 2022 to 2023; the test years are never read here. Paired t-test against the baseline, exploratory; ${nModels} models are compared at once, so a model beats the baseline only if its interval is left of zero and its Holm-adjusted p-value is under 0.05.`, null, false)}
      table={<Table caption="Each model’s average miss minus the baseline’s, with its 95% interval, in percentage points" columns={baselineColumns()} rows={rows} rowKey={(r) => r.model} dense />}
    >
      <Readout noun="a model" plural="models" action="read its difference and interval" items={readouts} index={index} />
      <div ref={ref} className="mt-4">
        {label.description}
        <svg width={width || "100%"} height={layout.height} role="group" {...label.svg} className="block select-none" {...bind}>
          {width > 0 ? (
            <>
              <TickLabel x={plot.left} y={BASELINE.headerY} anchor="start">
                Better
              </TickLabel>
              <TickLabel x={layout.zero} y={BASELINE.headerY}>
                Same as baseline
              </TickLabel>
              <TickLabel x={plot.right} y={BASELINE.headerY} anchor="end">
                Worse
              </TickLabel>
              {layout.forest ? (
                <TickLabel x={layout.width} y={BASELINE.headerY} anchor="end">
                  p (unadjusted)
                </TickLabel>
              ) : null}
              {layout.forest ? (
                <>
                  {/* The forest form: gridlines and the zero line run the full height of the plot. */}
                  <VGrid xs={layout.ticks.filter((t) => t !== 0).map((t) => layout.x(t))} top={plot.top} bottom={plot.bottom} />
                  <line x1={layout.zero} x2={layout.zero} y1={plot.top - 6} y2={plot.bottom} className="stroke-hair-strong" strokeWidth={1} />
                </>
              ) : null}
              {layout.rows.map((r) => (
                <g key={r.row.model}>
                  {picked === r.row ? <rect x={0} y={r.top} width={layout.width} height={r.height} className="fill-surface" /> : null}
                  {!layout.forest && r.index > 0 ? <line x1={0} x2={layout.width} y1={r.top + 0.5} y2={r.top + 0.5} className="stroke-hair" strokeWidth={1} /> : null}
                  <text x={layout.forest ? 0 : plot.left - BASELINE.inset} y={r.nameY} dy={layout.forest ? "0.32em" : 0} className={`fill-ink font-sans text-13 ${picked === r.row ? "font-semibold" : "font-medium"}`}>
                    {r.row.label}
                  </text>
                  {r.noteY !== null ? (
                    <text x={layout.forest ? 0 : plot.left - BASELINE.inset} y={r.noteY} dy={layout.forest ? "0.32em" : 0} className="fill-ink-3 font-sans text-12">
                      frozen for the live test
                    </text>
                  ) : null}
                  <text x={r.p.x} y={r.p.y} dy={layout.forest ? "0.32em" : 0} textAnchor="end" className="fill-ink-2 font-sans text-12 tnum">
                    {layout.forest ? pFigure(r.row.p) : formatP(r.row.p)}
                  </text>
                  {!layout.forest ? (
                    <>
                      {/* The stacked form: gridlines run through each row's strip only, never through its name above. */}
                      <VGrid xs={layout.ticks.filter((t) => t !== 0).map((t) => layout.x(t))} top={r.cy - BASELINE.strip} bottom={r.cy + BASELINE.strip} />
                      <line x1={layout.zero} x2={layout.zero} y1={r.cy - BASELINE.strip} y2={r.cy + BASELINE.strip} className="stroke-hair-strong" strokeWidth={1} />
                    </>
                  ) : null}
                  {r.interval ? (
                    <g className="stroke-ink" strokeWidth={1}>
                      <line x1={r.interval.x1} x2={r.interval.x2} y1={r.interval.y} y2={r.interval.y} />
                      <line x1={r.interval.x1} x2={r.interval.x1} y1={r.interval.y - 4} y2={r.interval.y + 4} />
                      <line x1={r.interval.x2} x2={r.interval.x2} y1={r.interval.y - 4} y2={r.interval.y + 4} />
                    </g>
                  ) : null}
                  <InkDot x={r.dot.x} y={r.dot.y} picked={picked === r.row} />
                </g>
              ))}
              <line x1={plot.left} x2={plot.right} y1={plot.bottom} y2={plot.bottom} className="stroke-hair-strong" strokeWidth={1} />
              {layout.ticks.map((t) => (
                <TickLabel key={t} x={layout.x(t)} y={plot.bottom + 18}>
                  {t === 0 ? "0" : `${t < 0 ? "−" : "+"}${formatFixed(Math.abs(t), decimals)}`}
                </TickLabel>
              ))}
              <TickLabel x={layout.zero} y={plot.bottom + 38}>
                Difference in average miss, points
              </TickLabel>
            </>
          ) : null}
        </svg>
      </div>
    </Figure>
  );
}
