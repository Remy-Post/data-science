import { useMemo } from "react";
import { formatCount, formatFixed, formatPercent } from "../lib/format";
import { EmptyState, Figure, RowHead, Table, type Column } from "../ui";
import { baselineRows, beatsBaseline, type BaselineRow } from "./baseline";
import { BASELINE, FOREST_FROM, baselineHit, layoutBaseline, tickDecimals } from "./baselineLayout";
import { baselineFinding, formatP, pNumber } from "./findings";
import { InkDot } from "./marks";
import { TickLabel, VGrid, sourceNote, useChartLabel } from "./parts";
import { Readout } from "./Readout";
import type { ValidationPayload } from "./types";
import { usePick } from "./usePick";
import { useChartWidth } from "./useChartWidth";
import { useMinWidth } from "./useMinWidth";

const dash = "–";

/** A signed difference in points with a true minus: "−0.03". */
/** One decimal convention everywhere (title, readout, table): two places. */
const signed = (v: number | null, decimals = 2) => (v === null ? dash : `${v > 0 ? "+" : ""}${formatFixed(v, decimals)}`);

/** "−0.115 to +0.049": the 95% interval as one piece of text, or null with none. */
const intervalText = (r: BaselineRow): string | null => (r.low !== null && r.high !== null ? `${signed(r.low)} to ${signed(r.high)}` : null);

/** What the table says once, under it, because it is the same on every row: the report count and the Holm-adjusted p-value. */
export function tableShared(rows: readonly BaselineRow[]): { sameN: boolean; sameHolm: boolean; note: string } {
  const first = rows[0];
  const sameN = first !== undefined && rows.every((r) => r.n === first.n);
  const sameHolm = first?.pHolm != null && rows.every((r) => r.pHolm === first.pHolm);
  const parts: string[] = [];
  if (sameN) parts.push(`Every model is scored on the same ${formatCount(first.n)} reports.`);
  const holm = first?.pHolm;
  if (sameHolm && holm !== null && holm !== undefined) parts.push(`The Holm\u2011adjusted p\u2011value is ${pNumber(holm)} for every model.`);
  return { sameN, sameHolm, note: parts.join(" ") };
}

/**
 * The baseline's table view. It never scrolls sideways. Essential columns: model, difference, interval (one column),
 * p (unadjusted); below 480px the interval is a second line in the difference cell. Under the model's name a 12px line
 * carries the flag ("frozen for the live test", and the report count if it differs); a Holm-adjusted p that differs
 * between rows is a sub-line in the p cell, and one that is the same on every row is in the note under the table.
 */
export function baselineColumns(rows: readonly BaselineRow[], intervalColumn: boolean): Column<BaselineRow>[] {
  const { sameN, sameHolm } = tableShared(rows);
  const cols: Column<BaselineRow>[] = [
    {
      id: "model",
      header: "Model",
      kind: "text",
      cell: (r) => <RowHead main={r.label} sub={[[r.frozen ? "frozen for the live test" : null, sameN ? null : `${formatCount(r.n)} reports`].filter(Boolean).join(", ") || null]} />,
    },
    {
      id: "diff",
      header: "Difference, points",
      kind: "num",
      strong: true,
      // Below 480px the interval is a second line under the difference: that cell is as wide as the interval.
      wide: !intervalColumn,
      cell: (r) => (intervalColumn ? signed(r.diff) : <RowHead main={signed(r.diff)} sub={[intervalText(r)]} />),
    },
  ];
  if (intervalColumn) cols.push({ id: "interval", header: "95% interval", kind: "num", wide: true, nowrap: true, cell: (r) => intervalText(r) ?? dash });
  cols.push({
    id: "p",
    // Two lines, "p-value" and "(unadjusted)", never a lone "p" (the hyphen does not break).
    header: "p\u2011value (unadjusted)",
    kind: "num",
    cell: (r) => (sameHolm ? pNumberOrDash(r.p) : <RowHead main={pNumberOrDash(r.p)} sub={[r.pHolm === null ? null : `adjusted ${pNumber(r.pHolm)}`]} />),
  });
  return cols;
}

const pNumberOrDash = (p: number | null): string => (p === null ? dash : pNumber(p));

/**
 * Chart 7, error against the baseline: did any model beat the stock's own history? A forest plot: one row per model on a
 * diverging axis around a labelled zero line; left of it is better. A dot at the difference, a 95% interval where the
 * API gives one, the p-value at the right. From 768px the names are a column; below, each name sits above its dot.
 */
export function BaselineChart({ validation, headingLevel = 2 }: { validation: ValidationPayload; headingLevel?: 2 | 3 }) {
  const rows = useMemo(() => baselineRows(validation), [validation]);
  const [ref, width] = useChartWidth();
  const forest = useMinWidth(FOREST_FROM);
  const intervalColumn = useMinWidth(480);
  const shared = useMemo(() => tableShared(rows), [rows]);
  const layout = useMemo(() => layoutBaseline(rows, width, forest), [rows, width, forest]);
  const { index, bind } = usePick({ count: rows.length, locate: (x, y) => baselineHit(layout, x, y), initial: 0, keep: true });
  const title = baselineFinding(rows);
  const readouts = useMemo(
    () =>
      rows.map((r) => (
        <div key={r.model} className="grid gap-1">
          <p className="text-15 font-semibold">{r.label}</p>
          <p className="max-w-measure-13 text-13 text-pretty text-ink-2 tnum">
            {signed(r.diff)} points{intervalText(r) ? `; 95% interval ${intervalText(r)}` : ""}.
          </p>
          <p className="max-w-measure-13 text-13 text-pretty text-ink-2 tnum">
            {formatP(r.p)}
            {r.pHolm === null ? "" : `; Holm\u2011adjusted ${formatP(r.pHolm)}`}; {formatCount(r.n)} reports{r.frozen ? "; frozen for the live test" : ""}.
          </p>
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
  const winners = rows.filter(beatsBaseline).length;
  const subject = winners === 0 ? "The closest model" : winners === 1 ? "That model" : "The best of them";
  const relative = closest?.pctVsB0 == null ? "" : ` ${subject} has a ${formatPercent(Math.abs(closest.pctVsB0), 1)} ${closest.pctVsB0 < 0 ? "lower" : "higher"} average miss than the baseline.`;
  const subtitle = `Each dot is a model’s average miss minus the baseline’s, in percentage points${withInterval > 0 ? "; the line is its 95% interval" : ""}. Left of zero is better than the baseline.${relative}${withInterval === 0 ? " 95% interval not available for these models." : ""}`;
  return (
    <Figure
      title={title}
      headingLevel={headingLevel}
      subtitle={subtitle}
      source={sourceNote(`Mean absolute error on the validation years, 2022 to 2023; the test years are never read here. Paired t\u2011test against the baseline, exploratory; ${nModels} models are compared at once, so a model beats the baseline only if its interval is left of zero and its Holm\u2011adjusted p\u2011value is under 0.05.`, null, false)}
      table={
        <>
          <Table caption="Each model’s average miss minus the baseline’s, with its 95% interval, in percentage points" columns={baselineColumns(rows, intervalColumn)} rows={rows} rowKey={(r) => r.model} fit numCol="l" />
          {shared.note ? <p className="mt-3 max-w-measure-13 text-13 text-pretty text-ink-2">{shared.note}</p> : null}
        </>
      }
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
              {/* The header of the p column at every width: beside the others in the forest form, on a line of its own when stacked. */}
              <TickLabel x={layout.forest ? layout.width : layout.width - BASELINE.inset} y={layout.forest ? BASELINE.headerY : BASELINE.headerY + BASELINE.stackedHeader} anchor="end">
                p (unadjusted)
              </TickLabel>
              {/* The picked row's band is under everything, so the gridlines and the zero line run through it. */}
              {layout.rows.map((r) => (picked === r.row ? <rect key={`band${r.row.model}`} x={0} y={r.top} width={layout.width} height={r.height} className="fill-surface" /> : null))}
              {layout.forest ? (
                <>
                  {/* The forest form: gridlines and the zero line run the full height of the plot. */}
                  <VGrid xs={layout.ticks.filter((t) => t !== 0).map((t) => layout.x(t))} top={plot.top} bottom={plot.bottom} />
                  <line x1={layout.zero} x2={layout.zero} y1={plot.top - 6} y2={plot.bottom} className="stroke-hair-strong" strokeWidth={1.5} />
                </>
              ) : null}
              {layout.rows.map((r) => (
                <g key={r.row.model}>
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
                    {pNumberOrDash(r.row.p)}
                  </text>
                  {!layout.forest ? (
                    <>
                      {/* The stacked form: gridlines run through each row's strip only, never through its name above. */}
                      <VGrid xs={layout.ticks.filter((t) => t !== 0).map((t) => layout.x(t))} top={r.cy - BASELINE.strip} bottom={r.cy + BASELINE.strip} />
                      <line x1={layout.zero} x2={layout.zero} y1={r.cy - BASELINE.strip} y2={r.cy + BASELINE.strip} className="stroke-hair-strong" strokeWidth={1.5} />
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
