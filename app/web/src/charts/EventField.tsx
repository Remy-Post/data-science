import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { formatCount, formatDayYear, formatFixed } from "../lib/format";
import { EmptyState, Figure, RowHead, Table, TickerLink, type Column } from "../ui";
import { FIELD, MarkGrid, defaultYear, eventRows, inLens, layoutField, moveStats, yearStats, type EventRow, type EventsPayload, type Lens, type YearStat } from "./events";
import { eventFinding } from "./findings";
import { HGrid, HaloText, Segmented, TickLabel, sessionText, sourceNote, useChartLabel } from "./parts";
import { Readout } from "./Readout";
import { useChartWidth } from "./useChartWidth";
import { useDevicePixelRatio } from "../lib/pageScale";
import { useCssVar } from "./useCssVar";
import { useMinWidth } from "./useMinWidth";
import { usePick } from "./usePick";

const LENSES = [
  { id: "all", label: "All" },
  { id: "tech", label: "Tech" },
  { id: "non-tech", label: "Non-tech" },
] as const;

/** How a report's split reads in a sentence. */
const SPLIT_YEARS = { train: "training years", val: "validation years", test: "test years" } as const;
const LENS_WORD: Record<Lens, string> = { all: "", tech: "technology ", "non-tech": "non-technology " };
/** A mark within this many px of the picked one is "under" it: the readout lists it too. */
const SHARED = 2;

const points = (v: number): string => formatFixed(v, 1);
const ordinal = (n: number): string => {
  const mod = n % 100;
  const suffix = mod >= 11 && mod <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${suffix}`;
};

export function yearColumns(withLargest: boolean): Column<YearStat>[] {
  const cols: Column<YearStat>[] = [
    { id: "year", header: "Year", kind: "text", cell: (y) => <RowHead main={String(y.year)} sub={[`${formatCount(y.n)} ${y.n === 1 ? "report" : "reports"}`]} /> },
    { id: "median", header: "Median", kind: "num", strong: true, cell: (y) => points(y.median) },
    { id: "p90", header: "90th percentile", kind: "num", cell: (y) => points(y.p90) },
  ];
  if (withLargest) cols.push({ id: "max", header: "Largest", kind: "num", cell: (y) => points(y.max) });
  return cols;
}

/** What the readout says of one year: how many reports, and the median and the 90th percentile of their moves. */
function YearLines({ stat }: { stat: YearStat }) {
  return (
    <div className="grid">
      <p className="text-13 font-semibold">{stat.year}</p>
      <p className="text-13 text-ink-2">{formatCount(stat.n)} {stat.n === 1 ? "report" : "reports"}</p>
      <p className="text-13">
        Median {points(stat.median)}%, 90th percentile {points(stat.p90)}%
      </p>
    </div>
  );
}

/** What the readout says of one report: its size, its day, its group. */
function ReportLines({ row, also, more, rank }: { row: EventRow; also: EventRow[]; more: number; rank?: { place: number; of: number } }) {
  return (
    <div className="grid">
      <p className="text-13">
        <TickerLink ticker={row.ticker} />
        <span className="font-semibold"> moved {points(row.move)}%</span>
        {rank ? <span className="text-ink-2">, {rank.place === 1 ? "the largest" : `${ordinal(rank.place)} largest`} of {row.year}</span> : null}
      </p>
      <p className="text-13 text-ink-2">
        {formatDayYear(row.date)}, {sessionText(row.session)}
      </p>
      <p className="text-13 text-ink-2">
        {row.tech ? "A technology company" : "Not a technology company"}, {SPLIT_YEARS[row.split]}.
      </p>
      {also.length > 0 ? (
        <p className="text-12 text-ink-3">
          Also here:{" "}
          {also.map((a, i) => (
            <span key={a.ticker + a.date}>
              {i > 0 ? ", " : ""}
              <TickerLink ticker={a.ticker} /> {points(a.move)}%
            </span>
          ))}
          {more > 0 ? `, and ${more} more` : ""}.
        </p>
      ) : null}
    </div>
  );
}

/**
 * Chart 5, the event field: what does the whole history look like? One dot per earnings report (about 7,000), year across,
 * size of the move up, drawn on a canvas. The median and the 90th percentile of each year run over them. A choice of group
 * fades the others to a sixth of their strength; no dot moves.
 */
export function EventField({ events, headingLevel = 2 }: { events: EventsPayload; headingLevel?: 2 | 3 }) {
  const rows = useMemo(() => eventRows(events), [events]);
  const [lens, setLens] = useState<Lens>("all");
  const [ref, width, frame, scale] = useChartWidth();
  const narrow = !useMinWidth(FIELD.wideFrom);
  const stats = useMemo(() => moveStats(rows), [rows]);
  const title = eventFinding(stats);
  const small = !useMinWidth(FIELD.smallBelow);
  const layout = useMemo(() => layoutField(rows, width, narrow, small), [rows, width, narrow, small]);
  const visible = useMemo(() => rows.filter((r) => inLens(r, lens)).map((r) => r.i), [rows, lens]);
  const grid = useMemo(() => new MarkGrid(layout.marks, visible, Math.max(width, 1)), [layout.marks, visible, width]);
  const positionOf = useMemo(() => {
    const map = new Map<number, number>();
    visible.forEach((rowIndex, pos) => map.set(rowIndex, pos));
    return map;
  }, [visible]);
  const byYear = useMemo(() => yearStats(rows), [rows]);
  const years = useMemo(() => byYear.map((y) => y.year), [byYear]);
  // A pick is a year (the keyboard's first level, opening on the newest) or one report (a press on a dot, or Enter on a year).
  // It opens on the newest full calendar year: the data's own year is partial.
  const [year, setYear] = useState(() => defaultYear(years, events.data_as_of));
  const { index, setIndex, bind } = usePick({
    count: visible.length,
    keep: true,
    locate: (x, y) => {
      const nearest = grid.near(x, y)[0];
      return nearest === undefined ? null : (positionOf.get(nearest) ?? null);
    },
  });
  const ink = useCssVar("--ink");
  const density = useDevicePixelRatio();
  // A callback ref counts the canvas elements mounted, so the dots are drawn again on a canvas that has been mounted anew (after the table view).
  const canvas = useRef<HTMLCanvasElement | null>(null);
  const [mounts, setMounts] = useState(0);
  const seen = useRef(false);
  const setCanvas = useCallback((el: HTMLCanvasElement | null) => {
    canvas.current = el;
    if (!el) return;
    // The first canvas is drawn by the effect of the render that mounted it; a later one (after the table view) asks for a redraw.
    if (seen.current) setMounts((n) => n + 1);
    seen.current = true;
  }, []);
  const label = useChartLabel(title, "Each dot is one earnings report, year across and size of the move up. The lines are the median and the 90th percentile of each year. The arrow keys move from year to year; Enter steps through the largest moves of the year, Up and Down move between them, and Escape goes back to the year.");
  const wideTable = useMinWidth(480);

  // The dots: one fill each, so where they pile up they darken. Drawn when the size, the group or the theme changes, never
  // when a mark is picked.
  useEffect(() => {
    const el = canvas.current;
    if (!el || width === 0) return;
    const ctx = el.getContext("2d");
    if (!ctx) return;
    // Backing pixels for the screen's density (up to 3x, the densest phones) times the page scale, so the dots are as sharp as the vector marks over them.
    const dpr = Math.min(3, density) * scale;
    el.width = Math.round(width * dpr);
    el.height = Math.round(layout.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, layout.height);
    ctx.fillStyle = ink;
    for (const faded of lens === "all" ? [false] : [true, false]) {
      ctx.globalAlpha = faded ? layout.alpha * FIELD.fade : layout.alpha;
      for (const r of rows) {
        if (inLens(r, lens) === faded) continue;
        const m = layout.marks[r.i];
        if (!m) continue;
        ctx.beginPath();
        ctx.arc(m.x, m.y, layout.radius, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
  }, [mounts, layout, lens, rows, width, ink, scale, density]);

  // The visible reports of each year, largest move first: what Enter and the arrow keys walk through within a year.
  const yearTop = useMemo(() => {
    const map = new Map<number, number[]>();
    visible.forEach((rowIndex, pos) => {
      const r = rows[rowIndex];
      if (r) map.set(r.year, [...(map.get(r.year) ?? []), pos]);
    });
    for (const list of map.values()) list.sort((a, b) => (rows[visible[b] ?? 0]?.move ?? 0) - (rows[visible[a] ?? 0]?.move ?? 0) || a - b);
    return map;
  }, [visible, rows]);
  const pickedRow = index === null ? null : rows[visible[index] ?? -1];
  const shownYear = pickedRow ? pickedRow.year : year;
  const pickedMark = pickedRow ? layout.marks[pickedRow.i] : undefined;
  const tickX = pickedMark ? pickedMark.x : layout.x(shownYear) + layout.slot / 2;
  const current = useMemo(() => {
    if (!pickedRow || !pickedMark) return null;
    const near = grid.near(pickedMark.x, pickedMark.y, SHARED).filter((i) => i !== pickedRow.i);
    const also = near.slice(0, 2).flatMap((i) => (rows[i] ? [rows[i]] : []));
    const top = yearTop.get(pickedRow.year) ?? [];
    const place = index === null ? -1 : top.indexOf(index);
    return <ReportLines row={pickedRow} also={also} more={Math.max(0, near.length - 2)} {...(place >= 0 ? { rank: { place: place + 1, of: top.length } } : {})} />;
  }, [pickedRow, pickedMark, grid, rows, yearTop, index]);
  const yearStat = byYear.find((y) => y.year === shownYear);
  const readout = pickedRow ? current : yearStat ? <YearLines stat={yearStat} /> : null;
  // The tallest a readout gets: a long ticker with two others at the same spot.
  const sizer = useMemo(() => {
    const widest = rows.reduce<EventRow | undefined>((best, r) => (best === undefined || r.ticker.length > best.ticker.length ? r : best), undefined);
    return widest ? [<ReportLines key="s" row={widest} also={[widest, widest]} more={99} rank={{ place: 88, of: 99 }} />, <YearLines key="y" stat={{ year: 2000, n: 9999, median: 99.9, p90: 99.9, max: 99.9 }} />] : [];
  }, [rows]);

  // The keys: left and right move from year to year (Home and End to the first and last); Enter, or Down, steps into the year's
  // largest moves and on to the next smaller; Up goes to the next larger and, from the largest, back to the year; Escape goes back.
  const onKeyDown = (e: KeyboardEvent<SVGSVGElement>) => {
    const at = Math.max(0, years.indexOf(shownYear));
    const top = yearTop.get(shownYear) ?? [];
    const moveYear = (to: number) => {
      const next = years[Math.max(0, Math.min(years.length - 1, to))];
      if (next !== undefined) setYear(next);
      setIndex(null);
    };
    if (e.key === "ArrowLeft") moveYear(at - 1);
    else if (e.key === "ArrowRight") moveYear(at + 1);
    else if (e.key === "Home") moveYear(0);
    else if (e.key === "End") moveYear(years.length - 1);
    else if (e.key === "Escape") setIndex(null);
    else if ((e.key === "Enter" || e.key === "ArrowDown") && index === null) {
      if (top[0] !== undefined) setIndex(top[0]);
    } else if (e.key === "ArrowDown") {
      const next = top[top.indexOf(index ?? -1) + 1];
      if (next !== undefined) setIndex(next);
    } else if (e.key === "ArrowUp") {
      if (index === null) return;
      const rank = top.indexOf(index);
      setIndex(rank > 0 ? (top[rank - 1] ?? null) : null);
    } else return;
    e.preventDefault();
  };

  if (rows.length === 0) return <Figure wide state={<EmptyState title={title}>Reports appear here once earnings have been measured.</EmptyState>} />;

  const { plot, rail } = layout;
  const railMid = (rail.bottom - rail.top) / 2 + rail.top;
  const decimals = layout.yTicks.every((t) => Number.isInteger(t)) ? 0 : 1;
  return (
    <Figure
      wide
      title={title}
      headingLevel={headingLevel}
      subtitle="Each dot is one earnings report with a measured move: the year it came out across, the size of the day's move up. The lines are the median and the 90th percentile of each year. Pick a group to fade the others."
      source={sourceNote(
        <>
          Absolute adjusted close-to-close move on the reaction day, in percentage points: {formatCount(rows.length)} reports by {formatCount(new Set(rows.map((r) => r.ticker)).size)} companies, {layout.first} to {layout.last}.{" "}
          {events.unmeasured > 0 ? `${formatCount(events.unmeasured)} more had no clean move and are left out. ` : ""}
          {layout.railCount > 0 ? `${formatCount(layout.railCount)} ${layout.railCount === 1 ? "move" : "moves"} above ${layout.upper} points ${layout.railCount === 1 ? "sits" : "sit"} on the top rail; the largest is ${points(layout.railMax ?? 0)}. ` : ""}
          Tech is the Nasdaq‑100 Technology sector as of May 2026, applied to every year. Train, validation and test are the project's date splits.
          {LENS_WORD[lens] === "" ? null : ` Showing ${formatCount(visible.length)} ${LENS_WORD[lens]}reports at full strength; the other ${formatCount(rows.length - visible.length)} are faded. The lines still describe all ${formatCount(rows.length)}.`}
        </>,
        events.data_as_of,
        false,
      )}
      table={<Table caption="Median, 90th percentile and largest earnings-day move by year, in percentage points" columns={yearColumns(wideTable)} rows={byYear} rowKey={(y) => String(y.year)} fit numCol="l" />}
    >
      <Segmented
        label="Group shown"
        options={LENSES}
        value={lens}
        onChange={(next) => {
          setLens(next);
          // Back to the year, which is the same whichever group is on show.
          setIndex(null);
        }}
      />
      <div className="mt-4">
        <Readout noun="a dot" plural="reports" action="read that report" current={readout} sizers={sizer} />
      </div>
      <div ref={ref} className="mt-4">
        {label.description}
        <div className="relative">
          <svg aria-hidden {...frame(layout.height)} className="block">
            {width > 0 ? (
              <>
                <TickLabel x={0} y={12} anchor="start">
                  Size of the move, percentage points
                </TickLabel>
                <rect x={plot.left} y={rail.top} width={plot.right - plot.left} height={rail.bottom - rail.top} className="fill-surface" />
                {/* The picked year is a band behind the dots, one year wide (never a line through the plot, and too narrow to read as the span of the test years). */}
                {pickedRow ? null : <rect x={layout.x(shownYear)} y={rail.top} width={layout.slot} height={plot.bottom - rail.top} className="fill-hair" />}
                <HGrid ys={layout.yTicks.map((t) => layout.y(t))} left={plot.left} right={plot.right} />
                <line x1={plot.left} x2={plot.right} y1={plot.bottom} y2={plot.bottom} className="stroke-hair-strong" strokeWidth={1} />
                <line x1={plot.left} x2={plot.right} y1={rail.bottom} y2={rail.bottom} className="stroke-hair-strong" strokeWidth={1} />
                {[0, ...layout.yTicks].map((t) => (
                  <TickLabel key={t} x={plot.left - 6} y={layout.y(t) + 4} anchor="end">
                    {t.toFixed(decimals)}
                  </TickLabel>
                ))}
                {layout.xTicks.map((t) => (
                  <g key={t.year}>
                    <line x1={t.x} x2={t.x} y1={plot.bottom} y2={plot.bottom + 4} className="stroke-hair-strong" strokeWidth={1} />
                    <TickLabel x={t.x} y={plot.bottom + 20}>
                      {t.text}
                    </TickLabel>
                  </g>
                ))}
                <TickLabel x={plot.right + 8} y={railMid + 4} anchor="start">
                  {`Above ${layout.upper}`}
                </TickLabel>
              </>
            ) : null}
          </svg>
          <canvas ref={setCanvas} aria-hidden width={width} height={layout.height} className="pointer-events-none absolute inset-0 size-full" />
          <svg {...frame(layout.height)} role="group" {...label.svg} className="absolute left-0 top-0 block select-none" {...bind} onKeyDown={onKeyDown}>
            {width > 0 ? (
              <>
                {/* The pick, year or report, is marked on the axis by a short tick; the band or the ring marks it in the plot. */}
                <line x1={tickX} x2={tickX} y1={plot.bottom - 4} y2={plot.bottom + 8} className="stroke-ink" strokeWidth={2} />
                {layout.spans.map((s) => {
                  const y = layout.spansTop + layout.spanRows * FIELD.spanRow;
                  return (
                    <g key={s.split}>
                      <line x1={s.x1 + 1} x2={s.x2 - 1} y1={y} y2={y} className="stroke-hair-strong" strokeWidth={1} />
                      {[s.x1 + 1, s.x2 - 1].map((tx) => (
                        <line key={tx} x1={tx} x2={tx} y1={y} y2={y + 4} className="stroke-hair-strong" strokeWidth={1} />
                      ))}
                      {s.row > 0 ? <line x1={s.lx} x2={s.lx} y1={layout.spansTop + (layout.spanRows - s.row) * FIELD.spanRow - 2} y2={y} className="stroke-hair" strokeWidth={1} /> : null}
                      <text x={s.lx} y={layout.spansTop + (layout.spanRows - s.row) * FIELD.spanRow - 6} textAnchor="middle" className="fill-ink-2 font-sans text-12 font-semibold">
                        {s.text}
                      </text>
                    </g>
                  );
                })}
                {/* A 2px casing in the ground colour keeps each line readable over the mass of dots, in both themes. */}
                <polyline points={layout.p90Line.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" className="stroke-bg" strokeWidth={5.5} strokeLinejoin="round" />
                <polyline points={layout.p90Line.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" className="stroke-ink-2" strokeWidth={1.5} strokeDasharray="4 3" strokeLinejoin="round" />
                <polyline points={layout.medianLine.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" className="stroke-bg" strokeWidth={6} strokeLinejoin="round" />
                <polyline points={layout.medianLine.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" className="stroke-ink" strokeWidth={2} strokeLinejoin="round" />
                {layout.lineLabels.map((l) => (
                  <HaloText key={l.text} x={l.x} y={l.y} className={`font-sans text-12 font-semibold ${l.text === "Median" ? "fill-ink" : "fill-ink-2"}`}>
                    {l.text}
                  </HaloText>
                ))}
                {pickedMark ? (
                  <>
                    <circle cx={pickedMark.x} cy={pickedMark.y} r={9} fill="none" className="stroke-ink" strokeWidth={1.5} />
                    <circle cx={pickedMark.x} cy={pickedMark.y} r={2.5} className="fill-ink stroke-bg" strokeWidth={1} />
                  </>
                ) : null}
              </>
            ) : null}
          </svg>
        </div>
      </div>
    </Figure>
  );
}

