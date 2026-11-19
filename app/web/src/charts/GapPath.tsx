import { useId, useMemo } from "react";
import type { PayloadOf } from "../api";
import { plainCompanyName } from "../lib/companyName";
import { useCurrentYear } from "../lib/clock";
import { formatDayIn, formatFixed } from "../lib/format";
import { EmptyState, Figure, RowHead, Table, type Column } from "../ui";
import { HIT, tickDecimalsOf, tickText, type Box } from "./geometry";
import { BASE, gapDayAt, gapDomain, gapSeries, gapSymmetricDomain, gapSeriesList, layoutGapPlot, type GapPlot, type GapSeries, type PricePath } from "./gap";
import { gapFinding, gapsFinding } from "./findings";
import { InkDot } from "./marks";
import { HaloText, TickLabel, sessionText, sourceNote, useChartLabel } from "./parts";
import { Readout } from "./Readout";
import { signedPercent } from "./text";
import { useChartWidth } from "./useChartWidth";
import { useMinWidth } from "./useMinWidth";
import { usePick } from "./usePick";

export type CompanyPayload = PayloadOf<"companies/AAPL">;

const dash = "–";

/** Layout of the single gap path. */
export const GAP_SINGLE = { left: 40, right: 8, top: 28, plot: 260, plotPhone: 200, below: 52, gap: 28, gapPhone: 22, titleY: 12 } as const;
/**
 * Layout of the small multiples, read as one figure: one y-axis gutter on the left (its labels once per row of panels), one title above, the
 * day labels once under the bottom row with one caption, and the panels in between. A panel's frame is its own box (the date label inside it,
 * `labelX` from its edge); the plot inside keeps `pad` clear of the frame on every side, and the labels outside the frame never touch it.
 */
export const GAP_PANEL = { axisLeft: 28, top: 22, header: 30, plot: 104, pad: 8, rowGap: 20, colGap: 12, gap: 12, labelX: 6, labelY: 17, dayLabelY: 22, caption: 44 } as const;

const dayName = (offset: number): string => (offset === -1 ? "Day −1, the last close before the report" : offset === 0 ? "Day 0, the reaction day" : `Day ${offset > 0 ? "+" : "−"}${Math.abs(offset)}`);

/** The part of a plot every gap path shares: the typical-day band, the gridlines, the line, the break and the axes. */
function PlotMarks({ plot, series, showTitle, axisTitle, tickDecimals, yLabels = true, dayLabels = true, dayLabelY = 18, clipId }: { plot: GapPlot; series: GapSeries; showTitle: boolean; axisTitle?: string; tickDecimals: number; yLabels?: boolean; dayLabels?: boolean; dayLabelY?: number; clipId?: string }) {
  const { box } = plot;
  return (
    <>
      {plot.band ? <rect x={plot.band.x1} y={plot.band.y1} width={plot.band.x2 - plot.band.x1} height={plot.band.y2 - plot.band.y1} className="fill-hair" /> : null}
      {plot.yTicks.map((t) => (
        <line key={t.value} x1={box.x1} x2={box.x2} y1={t.y} y2={t.y} className={t.value === BASE ? "stroke-hair-strong" : "stroke-hair"} strokeWidth={1} />
      ))}
      {yLabels
        ? plot.yTicks.map((t) => (
            <TickLabel key={`t${t.value}`} x={box.x1 - 6} y={t.y + 4} anchor="end">
              {tickText(t.value, tickDecimals)}
            </TickLabel>
          ))
        : null}
      {/* The axis is broken where the report came out: the two stretches of days, and the break between them. */}
      <line x1={box.x1} x2={plot.xBefore} y1={box.y2} y2={box.y2} className="stroke-hair-strong" strokeWidth={1} />
      <line x1={plot.xAfter} x2={box.x2} y1={box.y2} y2={box.y2} className="stroke-hair-strong" strokeWidth={1} />
      {plot.xTicks.map((t) => (
        <g key={t.offset}>
          <line x1={t.x} x2={t.x} y1={box.y2} y2={box.y2 + 4} className="stroke-hair-strong" strokeWidth={1} />
          {dayLabels ? (
            <TickLabel x={t.x} y={box.y2 + dayLabelY} anchor={t.x - box.x1 < 10 ? "start" : box.x2 - t.x < 10 ? "end" : "middle"}>
              {t.text}
            </TickLabel>
          ) : null}
        </g>
      ))}
      {showTitle && axisTitle ? (
        <TickLabel x={(box.x1 + box.x2) / 2} y={box.y2 + 40}>
          {axisTitle}
        </TickLabel>
      ) : null}
      <path d={plot.beforePath} fill="none" className="stroke-ink-2" strokeWidth={1.5} strokeLinejoin="round" {...(clipId ? { clipPath: `url(#${clipId})` } : {})} />
      <path d={plot.afterPath} fill="none" className="stroke-ink-2" strokeWidth={1.5} strokeLinejoin="round" {...(clipId ? { clipPath: `url(#${clipId})` } : {})} />
      {plot.bracket ? (
        <g>
          <line x1={plot.bracket.x} x2={plot.bracket.x} y1={plot.bracket.y1} y2={plot.bracket.y2} className="stroke-ink" strokeWidth={2} />
          {[plot.bracket.y1, plot.bracket.y2].map((yy) => (
            <line key={yy} x1={plot.bracket ? plot.bracket.x - plot.bracket.tick : 0} x2={plot.bracket ? plot.bracket.x + plot.bracket.tick : 0} y1={yy} y2={yy} className="stroke-ink" strokeWidth={2} />
          ))}
          <HaloText x={plot.bracket.label.x} y={plot.bracket.label.y} anchor={plot.bracket.label.anchor} className="fill-ink font-sans text-13 font-bold tnum">
            {plot.bracket.label.text}
          </HaloText>
        </g>
      ) : null}
      {series.usable && series.move === null ? (
        <HaloText x={(box.x1 + box.x2) / 2} y={(box.y1 + box.y2) / 2} anchor="middle" className="fill-ink-3 font-sans text-12">
          {box.x2 - box.x1 < 200 ? "Not in yet" : "Reaction day not in yet"}
        </HaloText>
      ) : null}
    </>
  );
}

/** "−1.9% against day −1": a close against the base of the index. */
const againstBase = (close: number): string => `${signedPercent(close - BASE)} against day −1`;

function singleReadout(day: GapPlot["points"][number]) {
  return (
    <div className="grid gap-1">
      <p className="text-15 font-semibold">{dayName(day.offset)}</p>
      <p className="text-13 text-ink-2">{day.close === null ? "No close in the data for this day." : `Close ${formatFixed(day.close, 1)}, ${day.offset === -1 ? "the base of the index" : againstBase(day.close)}.`}</p>
    </div>
  );
}

const singleColumns = (): Column<{ offset: number; close: number | null }>[] => [
  { id: "day", header: "Day", kind: "text", cell: (d) => <RowHead main={d.offset > 0 ? `+${d.offset}` : d.offset < 0 ? `−${Math.abs(d.offset)}` : "0"} sub={d.offset === -1 ? ["last close before the report"] : d.offset === 0 ? ["reaction day"] : []} /> },
  { id: "close", header: "Close", kind: "num", cell: (d) => (d.close === null ? dash : formatFixed(d.close, 1)) },
  { id: "against", header: "Against day −1", kind: "num", cell: (d) => (d.close === null ? dash : signedPercent(d.close - BASE)) },
];

/**
 * Chart 4, one report: what an earnings day looks like on a price chart. The line runs to the last close before the report,
 * breaks, and resumes on the reaction day; the vertical bracket across the break is the move, against a band of one typical day.
 */
export function GapPath({ company, days, path, asOf = null, headingLevel = 2 }: { company: string | null; days: readonly number[]; path: PricePath; asOf?: string | null; headingLevel?: 2 | 3 }) {
  const series = useMemo(() => gapSeries(days, path), [days, path]);
  const [ref, width] = useChartWidth();
  const phone = !useMinWidth(480);
  const name = plainCompanyName(company) || "This company";
  const currentYear = useCurrentYear();
  const title = series.usable ? gapFinding(name, series.reactionDay, series.move, series.times, currentYear) : `${name} has no price path for this report.`;
  const domain = useMemo(() => gapDomain([series]), [series]);
  const geometry = phone ? { gap: GAP_SINGLE.gapPhone, plot: GAP_SINGLE.plotPhone } : { gap: GAP_SINGLE.gap, plot: GAP_SINGLE.plot };
  const plot = useMemo(() => {
    const box: Box = { x1: GAP_SINGLE.left, x2: Math.max(GAP_SINGLE.left + 1, width - GAP_SINGLE.right), y1: GAP_SINGLE.top, y2: GAP_SINGLE.top + geometry.plot };
    return layoutGapPlot(series, domain, box, geometry.gap, [-20, -15, -10, -5, 0, 5]);
  }, [series, domain, width, geometry.plot, geometry.gap]);
  // Opens on the reaction day (day 0), the break itself, so the band is never an empty slot.
  const { index, bind } = usePick({ count: plot.points.length, locate: (x, y) => gapDayAt(plot, x, y), initial: Math.max(0, series.days.findIndex((d) => d.offset === 0)), keep: true });
  const label = useChartLabel(title, "A line of closing prices, indexed so the last close before the report is 100, with a break at the report and a bracket for the size of the move. The arrow keys move between days.");
  const readouts = useMemo(() => plot.points.map((p) => <div key={p.offset}>{singleReadout(p)}</div>), [plot.points]);

  if (!series.usable) return <Figure state={<EmptyState title={title}>The price data does not have the last close before this report.</EmptyState>} />;

  const height = GAP_SINGLE.top + geometry.plot + GAP_SINGLE.below;
  const picked = index === null ? null : plot.points[index];
  return (
    <Figure
      title={title}
      headingLevel={headingLevel}
      subtitle="Closing prices around one earnings day, indexed so the last close before the report is 100. The line breaks where the report came out. The shaded band is the size of one typical day."
      source={sourceNote("Adjusted closing prices, in index points (100 is the last close before the report). A typical day is the standard deviation of the daily moves over the 20 trading days before the report. The vertical scale fits this chart\u2019s own range.", asOf, false)}
      table={<Table caption="Closing prices around the earnings day, indexed to the last close before the report" columns={singleColumns()} rows={series.days} rowKey={(d) => String(d.offset)} fit numCol="l" />}
    >
      <Readout noun="a day" plural="days" items={readouts} index={index} />
      <div ref={ref} className="mt-4">
        {label.description}
        <svg width={width || "100%"} height={height} role="group" {...label.svg} className="block select-none" {...bind}>
          {width > 0 ? (
            <>
              <TickLabel x={0} y={GAP_SINGLE.titleY} anchor="start">
                Close, pre-report close = 100
              </TickLabel>
              <PlotMarks plot={plot} series={series} showTitle axisTitle="Trading days from the reaction day (day 0)" tickDecimals={tickDecimalsOf(plot.domain.ticks)} />
              {plot.before ? <InkDot x={plot.before.x} y={plot.before.y} /> : null}
              {plot.after ? <InkDot x={plot.after.x} y={plot.after.y} /> : null}
              {picked ? (
                <>
                  {/* The pick is the ring on its close and a short tick across the axis, never a line through the plot. */}
                  <line x1={picked.x} x2={picked.x} y1={plot.box.y2 - 4} y2={plot.box.y2 + 8} className="stroke-ink" strokeWidth={2} />
                  {picked.y !== null ? <InkDot x={picked.x} y={picked.y} picked /> : null}
                </>
              ) : null}
            </>
          ) : null}
        </svg>
      </div>
    </Figure>
  );
}

/** The panels of the small multiples: how many columns, each panel's rectangle, and the plot inside it. */
export type PanelLayout = {
  cols: number;
  rows: number;
  panelWidth: number;
  panelHeight: number;
  height: number;
  /** The row of panels each of whose plots carries the day labels, and where the caption goes. */
  captionY: number;
  panels: { x: number; y: number; row: number; col: number; series: GapSeries; plot: GapPlot }[];
};

export function layoutPanels(list: readonly GapSeries[], width: number, cols: number): PanelLayout {
  const panelWidth = Math.max(60, (width - GAP_PANEL.axisLeft - (cols - 1) * GAP_PANEL.colGap) / cols);
  const panelHeight = GAP_PANEL.header + GAP_PANEL.plot + GAP_PANEL.pad;
  const domain = gapSymmetricDomain(list);
  const panels = list.map((series, i) => {
    const [col, row] = [i % cols, Math.floor(i / cols)];
    const x = GAP_PANEL.axisLeft + col * (panelWidth + GAP_PANEL.colGap);
    const y = GAP_PANEL.top + row * (panelHeight + GAP_PANEL.rowGap);
    const box: Box = { x1: x + GAP_PANEL.pad, x2: x + panelWidth - GAP_PANEL.pad, y1: y + GAP_PANEL.header, y2: y + GAP_PANEL.header + GAP_PANEL.plot };
    return { x, y, row, col, series, plot: layoutGapPlot(series, domain, box, GAP_PANEL.gap, [-20, 0, 5]) };
  });
  const rows = Math.ceil(list.length / cols);
  const bodyEnd = GAP_PANEL.top + rows * panelHeight + Math.max(0, rows - 1) * GAP_PANEL.rowGap;
  return { cols, rows, panelWidth, panelHeight, height: rows === 0 ? 0 : bodyEnd + GAP_PANEL.caption, captionY: bodyEnd + GAP_PANEL.caption - 6, panels };
}

/** The panel under a point (anywhere inside it, with a thumb's reach), or null. */
export function panelAt(layout: PanelLayout, px: number, py: number): number | null {
  const i = layout.panels.findIndex((p) => px >= p.x - HIT / 4 && px <= p.x + layout.panelWidth + HIT / 4 && py >= p.y - GAP_PANEL.rowGap / 2 && py <= p.y + layout.panelHeight + GAP_PANEL.rowGap / 2);
  return i === -1 ? null : i;
}

const multiplesColumns = (year: number): Column<GapSeries>[] => [
  { id: "day", header: "Reaction day", kind: "text", cell: (s) => <RowHead main={formatDayIn(s.reactionDay, year)} sub={[sessionText(s.session)]} /> },
  { id: "move", header: "Move", kind: "num", strong: true, cell: (s) => (s.move === null ? dash : signedPercent(s.move)) },
  { id: "typical", header: "Typical day", kind: "num", cell: (s) => (s.sigma === null ? dash : `${formatFixed(s.sigma * 100, 1)}%`) },
  { id: "times", header: "Times typical", kind: "num", cell: (s) => (s.times === null ? dash : `${formatFixed(s.times, 1)}×`) },
];

function panelReadout(s: GapSeries, year: number) {
  return (
    <div className="grid gap-1">
      <p className="text-15 font-semibold">{formatDayIn(s.reactionDay, year)}</p>
      <p className="text-13 text-ink-2">
        Reported {formatDayIn(s.reportDate, year)}, {sessionText(s.session)}.
      </p>
      <p className="text-13">{s.move === null ? "The reaction day's close is not in the data yet." : `Moved ${signedPercent(s.move)}${s.times === null ? "" : `, ${formatFixed(s.times, 1)} times a typical day (${formatFixed((s.sigma ?? 0) * 100, 1)}%)`}.`}</p>
    </div>
  );
}

/**
 * Chart 4, small multiples: a company's last reports, one panel each, on one shared index axis so the sizes of the breaks
 * compare. Two columns on a phone, four from 640px.
 */
export function GapPaths({ company, days, paths, asOf = null, headingLevel = 2 }: { company: string | null; days: readonly number[]; paths: readonly PricePath[]; asOf?: string | null; headingLevel?: 2 | 3 }) {
  const list = useMemo(() => gapSeriesList(days, paths), [days, paths]);
  const year = useCurrentYear();
  const [ref, width] = useChartWidth();
  const wide = useMinWidth(640);
  const cols = wide ? 4 : 2;
  const layout = useMemo(() => layoutPanels(list, width, cols), [list, width, cols]);
  // Opens on the newest report.
  const { index, bind } = usePick({ count: list.length, locate: (x, y) => panelAt(layout, x, y), initial: 0, keep: true });
  const name = plainCompanyName(company) || "This company";
  const sizes = list.flatMap((s) => (s.move === null ? [] : [Math.abs(s.move)]));
  const title = gapsFinding(name, sizes, list.length);
  const label = useChartLabel(title, "One small chart per report, newest first, all on the same scale: closing prices indexed to the last close before the report, with the move across the break labelled. The arrow keys move between reports.");
  const readouts = useMemo(() => list.map((s) => <div key={s.reactionDay}>{panelReadout(s, year)}</div>), [list, year]);
  const clipPrefix = useId();

  if (list.length === 0) return <Figure state={<EmptyState title={`${name} has no earlier reports with prices.`}>The history starts when a company's first report is in the data.</EmptyState>} />;

  const domain = layout.panels[0]?.plot.domain;
  const decimals = domain ? tickDecimalsOf(domain.ticks) : 0;
  return (
    <Figure
      title={title}
      headingLevel={headingLevel}
      subtitle="Each small chart is one report, newest first, all on the same scale. The line breaks where the report came out, and the bracket is the move. A line that strays beyond the scale is cut at the edge of its chart."
      source={sourceNote("Adjusted closing prices indexed to the last close before each report (100), from 20 trading days before to 5 after. The shaded band is one typical day: the standard deviation of the daily moves over the 20 trading days before.", asOf, false)}
      table={<Table caption="The size of the move on each earnings day" columns={multiplesColumns(year)} rows={list} rowKey={(s) => s.reactionDay} fit numCol="m" />}
    >
      <Readout noun="a report" plural="reports" items={readouts} index={index} />
      <div ref={ref} className="mt-4">
        {label.description}
        <svg width={width || "100%"} height={layout.height} role="group" {...label.svg} className="block select-none" {...bind}>
          {width > 0 ? (
            <>
              <TickLabel x={0} y={12} anchor="start">
                Close, last close before the report = 100
              </TickLabel>
              {/* The y labels, once for each row of panels: the figure has one vertical scale. */}
              {layout.panels
                .filter((p) => p.col === 0)
                .flatMap((p) =>
                  p.plot.yTicks.map((t) => (
                    <TickLabel key={`${p.row}-${t.value}`} x={GAP_PANEL.axisLeft - 6} y={t.y + 4} anchor="end">
                      {tickText(t.value, decimals)}
                    </TickLabel>
                  )),
                )}
              {layout.panels.map((p, i) => {
                const bottom = p.row === layout.rows - 1;
                const clipId = `${clipPrefix}-${i}`;
                return (
                  <g key={p.series.reactionDay}>
                    <clipPath id={clipId}>
                      <rect x={p.plot.box.x1} y={p.plot.box.y1} width={p.plot.box.x2 - p.plot.box.x1} height={p.plot.box.y2 - p.plot.box.y1} />
                    </clipPath>
                    {index === i ? <rect x={p.x + 0.5} y={p.y + 0.5} width={layout.panelWidth - 1} height={layout.panelHeight - 1} fill="none" className="stroke-ink" strokeWidth={1} /> : null}
                    <text x={p.x + GAP_PANEL.labelX} y={p.y + GAP_PANEL.labelY} className="fill-ink-2 font-sans text-12 font-semibold">
                      {formatDayIn(p.series.reactionDay, year)}
                    </text>
                    {p.series.usable ? (
                      <PlotMarks plot={p.plot} series={p.series} showTitle={false} tickDecimals={decimals} yLabels={false} dayLabels={bottom} dayLabelY={GAP_PANEL.pad + GAP_PANEL.dayLabelY} clipId={clipId} />
                    ) : (
                      <PlotEmpty plot={p.plot} />
                    )}
                  </g>
                );
              })}
              <TickLabel x={GAP_PANEL.axisLeft + (width - GAP_PANEL.axisLeft) / 2} y={layout.captionY}>
                Trading days from the report
              </TickLabel>
            </>
          ) : null}
        </svg>
      </div>
    </Figure>
  );
}

function PlotEmpty({ plot }: { plot: GapPlot }) {
  return (
    <>
      <line x1={plot.box.x1} x2={plot.box.x2} y1={plot.box.y2} y2={plot.box.y2} className="stroke-hair-strong" strokeWidth={1} />
      <HaloText x={(plot.box.x1 + plot.box.x2) / 2} y={(plot.box.y1 + plot.box.y2) / 2} anchor="middle" className="fill-ink-3 font-sans text-12">
        No prices in the data
      </HaloText>
    </>
  );
}
