import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { plainCompanyName } from "../lib/companyName";
import { formatDay, formatFixed } from "../lib/format";
import { Button, EmptyState, Figure, RowHead, Table, type Column } from "../ui";
import { breakReports, closeOn, type BreakPayload, type BreakReport } from "./breakData";
import { BREAK, layoutBreak, type BreakLayout } from "./breakLayout";
import { breakFinding } from "./findings";
import { tickDecimalsOf, tickText, toPoints } from "./geometry";
import { ledgerColumns, ReadoutRow } from "./LedgerStrip";
import { ledgerRows } from "./ledger";
import { ClaimMark, OutcomeBar } from "./marks";
import { HaloText, StableText, TickLabel, sourceNote, useChartLabel } from "./parts";
import { Readout } from "./Readout";
import { useChartWidth } from "./useChartWidth";
import { useMinWidth } from "./useMinWidth";

const dash = "–";
const LANE_STROKE = { B0: "stroke-b0", v0: "stroke-v0", implied: "stroke-implied" } as const;
const LANE_FILL = { B0: "fill-b0", v0: "fill-v0", implied: "fill-implied" } as const;
/** A horizontal swipe on the chart at least this long (px) steps to another report; a vertical one is the page scrolling. */
const SWIPE = 48;

/** What a report's title states: its numbers from the price path, its predictions as locked. */
export function breakStat(r: BreakReport) {
  const before = closeOn(r, -1);
  const after = closeOn(r, 0);
  const move = before !== null && after !== null ? (after / before - 1) * 100 : null;
  const pts = (v: number | null | undefined) => (typeof v === "number" ? toPoints(v) : null);
  return { company: plainCompanyName(r.company) || r.ticker, move, confirmed: r.confirmed, implied: pts(r.implied), b0: pts(r.predictions["B0"]), v0: pts(r.predictions["v0"]) };
}

const closesColumns = (): Column<BreakReport["price_path"][number]>[] => [
  { id: "day", header: "Day", kind: "text", cell: (p) => <RowHead main={p.offset > 0 ? `+${p.offset}` : p.offset < 0 ? `−${Math.abs(p.offset)}` : "0"} sub={[p.date ? formatDay(p.date) : null, p.offset === -1 ? "last close before the report" : p.offset === 0 ? "reaction day" : null]} /> },
  { id: "close", header: "Close", kind: "num", cell: (p) => (p.close === null ? dash : formatFixed(p.close, 1)) },
];

/** One label of the right margin: lines of text in the source's colour, beside its mark. */
function LaneLabel({ lane }: { lane: BreakLayout["lanes"][number] }) {
  return (
    <>
      {lane.label.lines.map((line, i) => (
        <HaloText key={i} x={lane.label.x} y={lane.label.y + i * 15} className={`${lane.label.missing ? "fill-ink-3" : LANE_FILL[lane.key]} font-sans text-12 ${i === 0 ? "font-semibold" : "font-normal"} tnum`}>
          {line}
        </HaloText>
      ))}
    </>
  );
}

function Drawing({ layout, report }: { layout: BreakLayout; report: BreakReport }) {
  const { plot, realized } = layout;
  const decimals = tickDecimalsOf(layout.yTicks.map((t) => t.value));
  const confirmed = report.confirmed;
  return (
    <>
      <TickLabel x={0} y={BREAK.titleY} anchor="start">
        Close, day before the report = 100
      </TickLabel>
      {layout.band ? <rect x={layout.band.x1} y={layout.band.y1} width={layout.band.x2 - layout.band.x1} height={layout.band.y2 - layout.band.y1} className="fill-surface" /> : null}
      {layout.yTicks.map((t) => (
        <line key={t.value} x1={plot.x1} x2={plot.x2} y1={t.y} y2={t.y} className={t.value === 100 ? "stroke-hair-strong" : "stroke-hair"} strokeWidth={1} />
      ))}
      {layout.yTicks.map((t) => (
        <TickLabel key={`t${t.value}`} x={plot.x1 - 6} y={t.y + 4} anchor="end">
          {tickText(t.value, decimals)}
        </TickLabel>
      ))}
      {layout.bandLabel ? (
        <HaloText x={layout.bandLabel.x} y={layout.bandLabel.y} className="fill-ink-3 font-sans text-12">
          {layout.bandLabel.text}
        </HaloText>
      ) : null}
      {/* The axis is broken where the report came out. */}
      <line x1={plot.x1} x2={layout.xBefore} y1={plot.y2} y2={plot.y2} className="stroke-hair-strong" strokeWidth={1} />
      <line x1={layout.xAfter} x2={plot.x2} y1={plot.y2} y2={plot.y2} className="stroke-hair-strong" strokeWidth={1} />
      {layout.xTicks.map((t) => (
        <g key={t.offset}>
          <line x1={t.x} x2={t.x} y1={plot.y2} y2={plot.y2 + 4} className="stroke-hair-strong" strokeWidth={1} />
          <TickLabel x={t.x} y={plot.y2 + 18}>
            {t.text}
          </TickLabel>
        </g>
      ))}
      <TickLabel x={layout.breakLabel.x} y={layout.breakLabel.y}>
        {layout.breakLabel.text}
      </TickLabel>
      {/* Centred under the plot where it is wide; from the left edge where the plot is too narrow to hold it. */}
      <TickLabel x={layout.phone ? 0 : (plot.x1 + plot.x2) / 2} y={plot.y2 + 42} anchor={layout.phone ? "start" : "middle"}>
        Trading days around the reaction day (day 0)
      </TickLabel>

      {/* Leaders first, so every mark and line is drawn over them. */}
      {layout.lanes.map((l) => (l.leader ? <line key={`lead-${l.key}`} x1={l.leader.x1} y1={l.leader.y1} x2={l.leader.x2} y2={l.leader.y2} className="stroke-hair-strong" strokeWidth={1} /> : null))}
      {realized.leader ? <line x1={realized.leader.x1} y1={realized.leader.y1} x2={realized.leader.x2} y2={realized.leader.y2} className="stroke-hair-strong" strokeWidth={1} /> : null}
      {layout.lanes.map((l) => (
        <g key={l.key}>
          {l.y1 !== null && l.y2 !== null ? (
            <>
              <line x1={l.x} x2={l.x} y1={l.y1} y2={l.y2} className={LANE_STROKE[l.key]} strokeWidth={1.5} />
              {[l.y1, l.y2].map((yy) => (
                <line key={yy} x1={l.x - 4} x2={l.x + 4} y1={yy} y2={yy} className={LANE_STROKE[l.key]} strokeWidth={1.5} />
              ))}
              <ClaimMark kind={l.key} x={l.x} y={l.y1} />
              <ClaimMark kind={l.key} x={l.x} y={l.y2} />
            </>
          ) : null}
          <LaneLabel lane={l} />
        </g>
      ))}

      {/* The one orchestrated motion: keyed by the report, so a new report plays it again. */}
      <path d={layout.beforePath} pathLength={1} fill="none" className="break-pre stroke-ink-2" strokeWidth={1.5} strokeLinejoin="round" />
      {layout.before ? <circle cx={layout.before.x} cy={layout.before.y} r={3} className="break-pre fill-ink-2 stroke-bg" strokeWidth={1} /> : null}
      <g className={`break-bar ${realized.up ? "break-bar-up" : "break-bar-down"}`}>
        <OutcomeBar x={realized.x} y1={Math.min(realized.yBase, realized.yEnd)} y2={Math.max(realized.yBase, realized.yEnd)} confirmed={confirmed} />
        {[realized.yBase, realized.yEnd].map((yy) => (
          <line key={yy} x1={realized.x - 5} x2={realized.x + 5} y1={yy} y2={yy} className="stroke-real" strokeWidth={2} />
        ))}
      </g>
      <path d={layout.afterPath} pathLength={1} fill="none" className="break-post stroke-ink-2" strokeWidth={1.5} strokeLinejoin="round" />
      <g className="break-late">
        {realized.label.lines.map((line, i) => {
          // In the margin the first line names the bar ("Realized") and the second carries the value; beside the bar there is only the value.
          const name = realized.label.inMargin && i === 0;
          return (
            <HaloText key={i} x={realized.label.x} y={realized.label.y + (i === 0 ? 0 : realized.label.inMargin ? 20 : 0)} anchor={realized.label.anchor} className={name ? "fill-ink font-sans text-12 font-semibold" : `fill-ink font-serif font-normal tnum ${layout.phone ? "text-20" : "text-24"}`}>
              {line}
            </HaloText>
          );
        })}
      </g>
    </>
  );
}

/**
 * Chart 10, the break: what happened on one company's earnings day, against what each source expected. The line of
 * closes runs to the last close before the report and stops; at the reaction day it resumes at its new level, and the ink
 * bar between the two is the realized move. In the gap, one bracket per source shows how far it expected the price to move,
 * either way. A stepper walks the scored reports; the newest is shown first.
 */
export function TheBreak({ live, sessions = [], headingLevel = 2 }: { live: BreakPayload; sessions?: readonly string[]; headingLevel?: 2 | 3 }) {
  const { shown, skipped } = useMemo(() => breakReports(live), [live]);
  const [chosen, setChosen] = useState<number | null>(null);
  const [ref, width] = useChartWidth<HTMLDivElement>();
  const wide = useMinWidth(BREAK.phoneBelow);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  // The newest scored report unless the reader has stepped; a step past the data (it shrank) is the newest.
  const at = chosen !== null && chosen < shown.length ? chosen : shown.length - 1;
  const report = shown[at];
  const stats = useMemo(() => shown.map(breakStat), [shown]);
  const titles = useMemo(() => stats.map(breakFinding), [stats]);
  const rows = useMemo(() => shown.flatMap((r) => ledgerRows([r])), [shown]);
  const layout = useMemo(() => (report ? layoutBreak(report, width, !wide) : null), [report, width, wide]);
  const label = useChartLabel(titles[at] ?? "", "Closing prices indexed to the last close before the report, with a break at the report. Three brackets show how far each source expected the price to move either way; the ink bar is what happened. The arrow keys step between reports.");
  const readouts = useMemo(() => rows.map((row) => <ReadoutRow key={row.report.ticker + row.report.report_date} row={row} sessions={sessions} />), [rows, sessions]);

  if (!report || !layout) {
    return (
      <Figure
        wide
        state={
          <EmptyState title="No scored report has a price path to show yet.">
            {skipped.length > 0 ? `${skipped.length} scored ${skipped.length === 1 ? "report has" : "reports have"} no usable price path in the data.` : "The first picture appears when the first report has been scored."}
          </EmptyState>
        }
      />
    );
  }

  const step = (to: number) => {
    setChosen(Math.max(0, Math.min(shown.length - 1, to)));
  };
  const onKeyDown = (e: KeyboardEvent<SVGSVGElement>) => {
    const next = e.key === "ArrowLeft" || e.key === "ArrowUp" ? at - 1 : e.key === "ArrowRight" || e.key === "ArrowDown" ? at + 1 : e.key === "Home" ? 0 : e.key === "End" ? shown.length - 1 : null;
    if (next === null) return;
    e.preventDefault();
    step(next);
  };
  const onPointerDown = (e: PointerEvent<SVGSVGElement>) => {
    swipe.current = { x: e.clientX, y: e.clientY };
  };
  const onPointerUp = (e: PointerEvent<SVGSVGElement>) => {
    const from = swipe.current;
    swipe.current = null;
    if (!from) return;
    const dx = e.clientX - from.x;
    const dy = e.clientY - from.y;
    // A swipe left shows the next (later) report, a swipe right the previous one.
    if (Math.abs(dx) >= SWIPE && Math.abs(dx) > 2 * Math.abs(dy)) step(at + (dx < 0 ? 1 : -1));
  };

  const titleNode = <StableText variants={titles} index={at} />;
  const row = rows[at];
  const name = plainCompanyName(report.company) || report.ticker;
  return (
    <Figure
      wide
      title={titleNode}
      headingLevel={headingLevel}
      subtitle="The line stops at the report and resumes at its new level. Each bracket is how far a source expected the price to move, either way. The ink bar is what happened; the grey band is one typical day."
      source={sourceNote(
        `Adjusted closing prices indexed to the last close before the report (100), from ${wide ? 20 : 10} trading days before to 3 after. Predictions are sizes of move, locked before the report; the reaction day is the day the results came, or the earnings calendar's day where no filing was found.`,
        live.data_as_of,
        live.provisional,
      )}
      table={
        <div className="grid gap-8">
          <div>
            {(() => {
              const Sub = headingLevel === 2 ? "h3" : "h4";
              return <Sub className="mb-3 text-15 font-semibold">The report, in percentage points</Sub>;
            })()}
            <Table caption="This report's predictions and outcome, in percentage points" columns={ledgerColumns(sessions, wide)} rows={row ? [row] : []} rowKey={(r) => r.report.ticker + r.report.report_date} fit />
          </div>
          <div>
            {(() => {
              const Sub = headingLevel === 2 ? "h3" : "h4";
              return <Sub className="mb-3 text-15 font-semibold">Closes, day before the report = 100</Sub>;
            })()}
            <Table caption="Closing prices around the earnings day, indexed to the last close before the report" columns={closesColumns()} rows={report.price_path} rowKey={(p) => String(p.offset)} fit numCol="m" />
          </div>
        </div>
      }
    >
      <Readout noun="a report" plural="reports" items={readouts} index={at} />
      <div ref={ref} className="mt-4">
        {label.description}
        <svg
          width={width || "100%"}
          height={layout.height}
          role="group"
          {...label.svg}
          tabIndex={0}
          onKeyDown={onKeyDown}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            swipe.current = null;
          }}
          className="block touch-pan-y select-none"
        >
          {width > 0 ? <Drawing key={report.ticker + report.report_date} layout={layout} report={report} /> : null}
        </svg>
        <div className="mt-4 grid grid-cols-[auto_1fr_auto] items-center gap-3">
          <Button
            aria-label="Previous report"
            disabled={at === 0}
            onClick={() => {
              step(at - 1);
            }}
            className="px-3"
          >
            Previous
          </Button>
          <p className="text-center text-15 text-balance">
            <span className="block font-semibold">{name}</span>
            <span className="block text-13 text-ink-2">
              Report {at + 1} of {shown.length}
            </span>
          </p>
          <Button
            aria-label="Next report"
            disabled={at === shown.length - 1}
            onClick={() => {
              step(at + 1);
            }}
            className="px-3"
          >
            Next
          </Button>
        </div>
        {skipped.length > 0 ? (
          <p className="mt-3 max-w-measure-13 text-13 text-pretty text-ink-2">
            {skipped.length} scored {skipped.length === 1 ? "report is" : "reports are"} not shown: {skipped.map((s) => `${s.ticker} (${s.why})`).join(", ")}.
          </p>
        ) : null}
      </div>
    </Figure>
  );
}

