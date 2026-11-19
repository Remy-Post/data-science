import { useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { plainCompanyName } from "../lib/companyName";
import { MINUS, NBSP, formatDay, formatFixed, nbDay } from "../lib/format";
import { Button, EmptyState, Figure, RowHead, Seal, Table, CompanyLink, type Column } from "../ui";
import { breakReports, closeOn, type BreakReport } from "./breakData";
import { BREAK, layoutBreak, type BreakLayout } from "./breakLayout";
import { breakFinding } from "./findings";
import { tickDecimalsOf, tickText, toPoints } from "./geometry";
import { dayNote, ledgerColumns } from "./LedgerStrip";
import { ledgerRows } from "./ledger";
import { ClaimMark, OutcomeBar } from "./marks";
import { HaloText, StableNodes, StableText, TickLabel, sessionText, useChartLabel } from "./parts";
import { useChartWidth } from "./useChartWidth";
import { useMinWidth } from "./useMinWidth";
import type { LivePayload } from "./types";

const dash = "–";
const SLOT_STROKE = { B0: "stroke-b0", v0: "stroke-v0", implied: "stroke-implied" } as const;
const SLOT_FILL = { B0: "fill-b0", v0: "fill-v0", implied: "fill-implied" } as const;
/** A horizontal swipe on the chart at least this long (px) steps to another report; a vertical one is the page scrolling. */
const SWIPE = 48;

/** What a report's title states: its numbers from the price path, its predictions as locked. */
export function breakStat(r: BreakReport) {
  const before = closeOn(r.price_path, -1);
  const after = closeOn(r.price_path, 0);
  const move = before !== null && after !== null ? (after / before - 1) * 100 : null;
  const pts = (v: number | null | undefined) => (typeof v === "number" ? toPoints(v) : null);
  return { company: plainCompanyName(r.company) || r.ticker, move, confirmed: r.confirmed, implied: pts(r.implied), b0: pts(r.predictions["B0"]), v0: pts(r.predictions["v0"]) };
}

const dayName = (day: number): string => (day > 0 ? `+${day}` : day < 0 ? `${MINUS}${Math.abs(day)}` : "0");

const closesColumns = (): Column<BreakReport["price_path"][number]>[] => [
  { id: "day", header: "Day", kind: "text", cell: (p) => <RowHead main={dayName(p.day)} sub={[formatDay(p.date), p.day === -1 ? "last close before the report" : p.day === 0 ? "reaction day" : null]} /> },
  { id: "close", header: "Close", kind: "num", cell: (p) => (p.close === null ? dash : formatFixed(p.close, 1)) },
];

/**
 * What is known of a report under the stepper, on one line: the day the results came with the session, and the lock seal with its time
 * beside it. A note in words for a results day that is not the report's day goes in the figure's note under the picture. The numbers are
 * the chart's own (the brackets and the stroke), so this does not repeat them.
 */
export function BreakFacts({ report }: { report: BreakReport }) {
  const came = report.results_day ? `Results came ${formatDay(report.results_day)}, ${sessionText(report.results_session ?? report.session)}.` : `Scheduled for ${formatDay(report.report_date)}, ${sessionText(report.session)}.`;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-13">
      <p className="text-ink-2">{came}</p>
      <Seal lockedAt={report.locked_at_utc} />
    </div>
  );
}

/** One bracket, or the dashed empty slot of a source that made no prediction, with its label above. */
function SlotMarks({ slot }: { slot: BreakLayout["slots"][number] }) {
  return (
    <g>
      {slot.empty ? <line x1={slot.x} x2={slot.x} y1={slot.empty.y1} y2={slot.empty.y2} strokeDasharray="3 4" className="stroke-hair-strong" strokeWidth={1.5} /> : null}
      {slot.y1 !== null && slot.y2 !== null ? (
        <>
          <line x1={slot.x} x2={slot.x} y1={slot.y1} y2={slot.y2} className={SLOT_STROKE[slot.key]} strokeWidth={1.5} />
          <ClaimMark kind={slot.key} x={slot.x} y={slot.y1} />
          <ClaimMark kind={slot.key} x={slot.x} y={slot.y2} />
        </>
      ) : null}
      {slot.label.lines.map((line, i) => (
        <HaloText key={i} x={slot.x} y={slot.label.y + i * BREAK.labelLine} anchor="middle" className={`${slot.empty ? "fill-ink-3" : SLOT_FILL[slot.key]} font-sans text-12 ${i === slot.label.lines.length - 1 && slot.empty ? "font-normal" : "font-semibold"} tnum`}>
          {line}
        </HaloText>
      ))}
    </g>
  );
}

function Drawing({ layout, report }: { layout: BreakLayout; report: BreakReport }) {
  const { plot, stroke } = layout;
  const decimals = tickDecimalsOf(layout.yTicks.map((t) => t.value));
  return (
    <>
      <TickLabel x={0} y={BREAK.titleY} anchor="start">
        Close, day before the report = 100
      </TickLabel>
      {layout.band ? <rect x={layout.band.x1} y={layout.band.y1} width={layout.band.x2 - layout.band.x1} height={layout.band.y2 - layout.band.y1} className="fill-hair" /> : null}
      {layout.yTicks.map((t) => (
        <line key={t.value} x1={plot.x1} x2={plot.x2} y1={t.y} y2={t.y} className={t.value === 100 ? "stroke-hair-strong" : "stroke-hair"} strokeWidth={1} />
      ))}
      {layout.yTicks.map((t) => (
        <TickLabel key={`t${t.value}`} x={plot.x1 - 6} y={t.y + 4} anchor="end">
          {tickText(t.value, decimals).replace("-", MINUS)}
        </TickLabel>
      ))}
      {/* The axis is broken where the report came out: the two stretches of days, and nothing between them. */}
      <line x1={plot.x1} x2={layout.xBefore} y1={plot.y2} y2={plot.y2} className="stroke-hair-strong" strokeWidth={1} />
      <line x1={layout.xAfter} x2={plot.x2} y1={plot.y2} y2={plot.y2} className="stroke-hair-strong" strokeWidth={1} />
      {layout.xTicks.map((t) => (
        <g key={t.day}>
          <line x1={t.x} x2={t.x} y1={plot.y2} y2={plot.y2 + 4} className="stroke-hair-strong" strokeWidth={1} />
          <TickLabel x={t.x} y={plot.y2 + 18} anchor={t.anchor}>
            {t.text}
          </TickLabel>
        </g>
      ))}
      {/* Centred under the plot where it is wide; from the left edge where the plot is too narrow to hold it. */}
      <TickLabel x={layout.phone ? 0 : (plot.x1 + plot.x2) / 2} y={plot.y2 + 36} anchor={layout.phone ? "start" : "middle"}>
        Trading days around the reaction day (day 0)
      </TickLabel>

      {/* The landing level, once, in ink, from the landing back across the three slots: inside or outside each bracket is seen at a glance. Then the claims, in their fixed slots. They never move. */}
      <line x1={layout.landingLine.x1} x2={layout.landingLine.x2} y1={layout.landingLine.y} y2={layout.landingLine.y} className="stroke-ink" strokeWidth={BREAK.hairline} />
      {layout.slots.map((s) => (
        <SlotMarks key={s.key} slot={s} />
      ))}

      {/* The one orchestrated motion, keyed by the report so a new report plays it again: the line draws to the release, then the ink stroke falls to the landing. */}
      <path d={layout.beforePath} pathLength={1} fill="none" className="break-pre stroke-ink" strokeWidth={1.5} strokeLinejoin="round" />
      <circle cx={layout.before.x} cy={layout.before.y} r={BREAK.dotBefore} className="break-pre fill-ink" />
      <g className={`break-bar ${stroke.up ? "break-bar-up" : "break-bar-down"}`}>
        {report.confirmed ? (
          <rect x={stroke.x - BREAK.strokeWidth / 2} y={Math.min(stroke.yBase, stroke.yEnd)} width={BREAK.strokeWidth} height={Math.abs(stroke.yEnd - stroke.yBase)} className="fill-ink" />
        ) : (
          <OutcomeBar x={stroke.x} y1={Math.min(stroke.yBase, stroke.yEnd)} y2={Math.max(stroke.yBase, stroke.yEnd)} confirmed={false} />
        )}
      </g>
      <g className="break-late">
        <path d={layout.afterPath} pathLength={1} fill="none" className="stroke-ink" strokeWidth={1.5} strokeLinejoin="round" />
        <circle cx={layout.landing.x} cy={layout.landing.y} r={BREAK.dotLanding} className="fill-ink" />
        <HaloText x={layout.move.x} y={layout.move.y} anchor={layout.move.anchor} className={`fill-ink font-serif font-normal tnum ${layout.move.px >= 32 ? "text-32" : layout.move.px >= 24 ? "text-24" : "text-20"}`}>
          {layout.move.text}
        </HaloText>
      </g>
    </>
  );
}

/**
 * Chart 10, the break: what happened on one company's earnings day, against what each source expected. The ink line of closes
 * stops at the report; the ink stroke falls from 100 to where the price landed, and the line goes on from there. In the gap, a
 * quiet bracket per source (B0, v0, options, always in that order) shows how far it expected the price to move, either way. A
 * stepper walks the scored reports; it opens on the newest.
 */
export function TheBreak({ live, sessions = [], headingLevel = 2 }: { live: LivePayload; sessions?: readonly string[]; headingLevel?: 2 | 3 }) {
  const { shown, skipped } = useMemo(() => breakReports(live), [live]);
  const [chosen, setChosen] = useState<number | null>(null);
  const [ref, width] = useChartWidth();
  const wide = useMinWidth(BREAK.phoneBelow);
  // From 768px how to read it sits under the title, above the picture; on a phone it is the first sentence of the figure's one note, so the picture is higher
  // and nothing stands between the picture and "View as table".
  const from768 = useMinWidth(768);
  const swipe = useRef<{ x: number; y: number } | null>(null);
  // The newest scored report unless the reader has stepped; a step past the data (it shrank) is the newest.
  const at = chosen !== null && chosen < shown.length ? chosen : shown.length - 1;
  const report = shown[at];
  const stats = useMemo(() => shown.map(breakStat), [shown]);
  const titles = useMemo(() => stats.map((s, i) => breakFinding(s, i, stats.length)), [stats]);
  const rows = useMemo(() => shown.flatMap((r) => ledgerRows([r])), [shown]);
  const layout = useMemo(() => (report ? layoutBreak(report, width, !wide) : null), [report, width, wide]);
  const label = useChartLabel(titles[at] ?? "", "Closing prices indexed to the last close before the report, with a break at the report. Three brackets show how far each source expected the price to move either way; the ink stroke is what happened. The arrow keys step between reports.");
  const facts = useMemo(() => shown.map((r) => <BreakFacts key={r.ticker + r.report_date} report={r} />), [shown]);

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

  const row = rows[at];
  const name = plainCompanyName(report.company) || report.ticker;
  const Sub = headingLevel === 2 ? "h3" : "h4";
  const howToRead = "The line stops at the report. Each bracket is the move a source expected, either way; the ink stroke is where the price landed.";
  const notShown = skipped.length > 0 ? ` ${skipped.length} scored ${skipped.length === 1 ? "report is" : "reports are"} not shown: ${skipped.map((x) => `${x.ticker} (${x.why})`).join(", ")}.` : "";
  // The figure's one note, for each report. What it says depends on the report (a late filing, a source with no prediction, a day the calendar
  // supplied), so stepping would change its length and move the page; every variant is laid out in one cell instead, and the note is as tall as
  // the longest, for every report and before the reader has stepped. The figure's height then follows the data's longest note, not the newest report's.
  const notes = shown.map((r, i) => {
    const day = rows[i] ? dayNote(rows[i], sessions) : null;
    const s = stats[i];
    const empty = s ? [s.b0, s.v0, s.implied].some((v) => v === null) : false;
    return `${from768 ? "" : `${howToRead} `}Adjusted closing prices indexed to the last close before the report (100), from ${wide ? 20 : 5} trading days before to 3 after. The shaded band is one typical day: the standard deviation of the 20 daily moves up to that close. Predictions are sizes of move, locked before the report. The price files end at the reaction day for most reports, so later days are mostly absent. The reaction day is the day the results came, or the earnings calendar's day where no filing was found.${day ? ` ${day}` : ""}${empty ? " A dashed bracket is a source that made no prediction." : ""}${r.confirmed ? "" : " An outlined stroke is a report day not confirmed by a filing."}${notShown}${live.data_as_of ? ` Data to ${nbDay(formatDay(live.data_as_of))}.` : ""} Provisional: the official scoring is not final.`;
  });
  return (
    <Figure
      wide
      title={<StableText variants={titles} index={at} />}
      headingLevel={headingLevel}
      {...(from768 ? { subtitle: howToRead } : {})}
      source={<StableText variants={notes} index={at} />}
      table={
        <div className="grid gap-8">
          <div>
            <Sub className="mb-3 text-15 font-semibold">The report, in percentage points</Sub>
            <Table caption="This report's predictions and outcome, in percentage points" columns={ledgerColumns(sessions, wide)} rows={row ? [row] : []} rowKey={(r) => r.report.ticker + r.report.report_date} fit />
          </div>
          <div>
            <Sub className="mb-3 text-15 font-semibold">Closes, day before the report = 100</Sub>
            <Table caption="Closing prices around the earnings day, indexed to the last close before the report" columns={closesColumns()} rows={report.price_path} rowKey={(p) => String(p.day)} fit numCol="m" />
          </div>
        </div>
      }
    >
      <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2">
        <Button
          variant="quiet"
          aria-label="Previous report"
          disabled={at === 0}
          onClick={() => {
            step(at - 1);
          }}
          className="-ml-3 px-3"
        >
          Previous
        </Button>
        <p className="text-center text-15 text-balance">
          <span className="font-semibold">
            <CompanyLink ticker={report.ticker}>{name}</CompanyLink>
          </span>
          <span className="text-ink-2">
            , report{NBSP}{at + 1}{NBSP}of{NBSP}{shown.length}
          </span>
        </p>
        <Button
          variant="quiet"
          aria-label="Next report"
          disabled={at === shown.length - 1}
          onClick={() => {
            step(at + 1);
          }}
          className="-mr-3 px-3"
        >
          Next
        </Button>
      </div>
      <div className="mt-1">
        <StableNodes items={facts} index={at} live />
      </div>
      <div ref={ref} className="mt-3">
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
      </div>
    </Figure>
  );
}
