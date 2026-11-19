import { useId, useMemo, useState, type KeyboardEvent } from "react";
import { companyName } from "../lib/companyName";
import { formatDay, formatFixed } from "../lib/format";
import { Button, EmptyState, Figure, RowHead, Table, TickerLink, type Column } from "../ui";
import { heatmapFinding } from "./findings";
import { HEAT, STEP_LABELS, defaultCell, heatHit, heatRows, heatStat, layoutHeat, visibleRows, type HeatRow, type Step, type SurfacePayload } from "./heatmap";
import { TickLabel, sessionText, sourceNote, useChartLabel } from "./parts";
import { Readout } from "./Readout";
import { useChartWidth } from "./useChartWidth";
import { useMinWidth } from "./useMinWidth";
import { usePick } from "./usePick";

const dash = "–";
const STEP_FILL: Record<Step, string> = { 0: "fill-seq-0", 1: "fill-seq-1", 2: "fill-seq-2", 3: "fill-seq-3", 4: "fill-seq-4" };
const STEP_BG: Record<Step, string> = { 0: "bg-seq-0", 1: "bg-seq-1", 2: "bg-seq-2", 3: "bg-seq-3", 4: "bg-seq-4" };

/** The key under the title: the five steps with their thresholds, then what a notch, a hatch and a tick mean. */
function HeatLegend({ hasTheo, hasNull, hasReport }: { hasTheo: boolean; hasNull: boolean; hasReport: boolean }) {
  return (
    <div className="grid gap-2" data-legend>
      {/* The ramp on one row at every width: five equal columns, each a swatch with its threshold under it. */}
      <div>
        <p className="text-13 text-ink-3">Implied move a day, %</p>
        <ul className="mt-1 grid max-w-measure-13 grid-cols-5 text-12 text-ink-2">
          {STEP_LABELS.map((label, i) => (
            <li key={label} className="whitespace-nowrap">
              <span aria-hidden className={`block h-3 ${STEP_BG[i as Step]}`} />
              <span className="mt-1 block">{label}</span>
            </li>
          ))}
        </ul>
      </div>
      <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-13 text-ink-2">
        {hasReport ? (
          <li className="flex items-center gap-2 whitespace-nowrap">
            <svg aria-hidden width="16" height="12" viewBox="0 0 16 12" className="h-3 w-4 shrink-0">
              <rect x="0" y="0" width="16" height="12" className="fill-seq-1" />
              <rect x="0" y="0" width="16" height="2" className="fill-ink" />
            </svg>
            Report day
          </li>
        ) : null}
        {hasTheo ? (
          <li className="flex items-center gap-2 whitespace-nowrap">
            <svg aria-hidden width="16" height="12" viewBox="0 0 16 12" className="h-3 w-4 shrink-0">
              <rect x="0" y="0" width="16" height="12" className="fill-seq-1" />
              <path d="M10 0H16V6Z" className="fill-ink stroke-bg" strokeWidth="1" />
            </svg>
            From Cboe's theoretical values
          </li>
        ) : null}
        {hasNull ? (
          <li className="flex items-center gap-2 whitespace-nowrap">
            <svg aria-hidden width="16" height="12" viewBox="0 0 16 12" className="h-3 w-4 shrink-0">
              <rect x="0.5" y="0.5" width="15" height="11" className="fill-bg stroke-hair-strong" />
              <path d="M2 10L8 2M7 11L14 3" className="stroke-hair-strong" strokeWidth="1.25" />
            </svg>
            No value
          </li>
        ) : null}
      </ul>
    </div>
  );
}

const percentDay = (v: number): string => `${formatFixed(v, 1)}%`;

function CellReadout({ row, session, col, cell }: { row: HeatRow; session: string; col: number; cell: HeatRow["cells"][number] }) {
  const isReport = row.reportIndex === col;
  return (
    <div className="grid">
      <p className="text-13">
        <TickerLink ticker={row.ticker} company={row.company} />
        {row.company ? <span className="text-ink-2"> {companyName(row.company)}</span> : null}
      </p>
      <p className="text-13 text-ink-2">
        {formatDay(session)}
        {isReport && row.session ? `, report day, ${sessionText(row.session)}` : ""}
      </p>
      <p className="max-w-measure-13 text-13 text-pretty">
        {cell.value === null ? (
          <span className="text-ink-2">{cell.reason ?? "No value."}</span>
        ) : (
          <>
            <span className="font-semibold tnum">{percentDay(cell.value)} a day</span>
            {cell.raw !== null && cell.dte !== null ? <span className="text-ink-2">{cell.dte === 1 ? "; the nearest expiry is one trading day away" : `, ${percentDay(cell.raw)} over the ${cell.dte} trading days to expiry`}</span> : null}
          </>
        )}
      </p>
      {cell.theo ? <p className="text-12 text-ink-3">From Cboe's theoretical values, not quotes.</p> : null}
    </div>
  );
}

type TableRow = { row: HeatRow; before: number | null; after: number | null };

const columns = (): Column<TableRow>[] => [
  { id: "ticker", header: "Ticker", kind: "id", cell: (r) => <RowHead mono main={<TickerLink ticker={r.row.ticker} company={r.row.company} />} sub={[r.row.company ? companyName(r.row.company) : null]} /> },
  { id: "before", header: "Before the report", kind: "num", cell: (r) => (r.before === null ? dash : formatFixed(r.before, 1)) },
  { id: "after", header: "After the report", kind: "num", cell: (r) => (r.after === null ? dash : formatFixed(r.after, 1)) },
];

/**
 * Chart 8, the implied-move heatmap: where was the market expecting a move? Companies down in three groups, sessions across;
 * the colour is the implied move per trading day on a five-step ramp. A notch marks a value from Cboe's theoretical values, a
 * hatch a missing value, a tick on a cell's top edge the day of the company's report.
 */
export function ImpliedHeatmap({ surface, headingLevel = 2, collapseRest = false, caption }: { surface: SurfacePayload; headingLevel?: 2 | 3; collapseRest?: boolean; caption?: string }) {
  const all = useMemo(() => heatRows(surface), [surface]);
  const phone = !useMinWidth(HEAT.phoneBelow);
  const [showAll, setShowAll] = useState(false);
  // On a phone the grid shows the first two groups until "show all". With `collapseRest` (the story) it does at every width, and the
  // button says how many companies the rest are: the companies with no report in the window, which the page's finding is not about.
  const collapsed = phone || collapseRest;
  const rows = useMemo(() => visibleRows(all, collapsed, showAll), [all, collapsed, showAll]);
  const rest = all.filter((r) => r.group === "rest").length;
  const sessions = surface.meta.sessions;
  const [ref, width, frame] = useChartWidth();
  const layout = useMemo(() => layoutHeat(rows, sessions, width), [rows, sessions, width]);
  const stat = useMemo(() => heatStat(surface), [surface]);
  // Where a chapter states the finding itself, the figure's title is a caption that says something else: what the grid covers.
  const finding = heatmapFinding(stat);
  const title = caption ?? finding;
  const hatch = useId().replace(/[^A-Za-z0-9]/g, "");
  const cols = sessions.length;
  // Opens on the newest company to have reported, at its last session before the report.
  const { index, setIndex, bind } = usePick({ count: rows.length * cols, locate: (x, y) => heatHit(layout, x, y), initial: defaultCell(all, surface), keep: true });
  const label = useChartLabel(title, "A grid of companies by trading day, coloured by the implied move per trading day. The arrow keys move between cells.");
  const tableRows = useMemo<TableRow[]>(
    () =>
      all
        .filter((r) => r.group === "reported")
        .map((r) => {
          const t = surface.tickers.find((x) => x.ticker === r.ticker);
          const at = (i: number | null | undefined) => (i === null || i === undefined ? null : (r.cells[i]?.value ?? null));
          return { row: r, before: at(t?.last_pre_session_index), after: at(t?.reaction_session_index) };
        }),
    [all, surface.tickers],
  );
  // The band is as tall as the tallest readout any cell could show: the longest name with a value, a theoretical value and the report
  // day, and each plain reason a missing cell can give.
  const readouts = useMemo(() => {
    const widest = all.reduce<HeatRow | undefined>((best, r) => (best === undefined || r.ticker.length + (r.company?.length ?? 0) > best.ticker.length + (best.company?.length ?? 0) ? r : best), undefined);
    if (!widest) return [];
    const base = { ...widest, reportIndex: 0, session: "after_close" as const };
    const session = sessions[0] ?? "";
    const reasons = [...new Set(all.flatMap((r) => r.cells.flatMap((c) => (c.reason === null ? [] : [c.reason]))))];
    return [
      <CellReadout key="value" row={base} session={session} col={0} cell={{ value: 9.9, step: 4, raw: 99.9, dte: 99, theo: true, reason: null }} />,
      ...reasons.map((reason) => <CellReadout key={reason} row={base} session={session} col={1} cell={{ value: null, step: null, raw: null, dte: null, theo: false, reason }} />),
    ];
  }, [all, sessions]);

  if (all.length === 0 || cols === 0) return <Figure wide state={<EmptyState title={finding}>The grid fills in as option snapshots are taken after each close.</EmptyState>} />;

  const pickedRow = index === null ? null : Math.floor(index / cols);
  const pickedCol = index === null ? null : index % cols;
  const pickedCell = pickedRow === null || pickedCol === null ? null : rows[pickedRow]?.cells[pickedCol];
  const current = pickedRow === null || pickedCol === null || !pickedCell || !rows[pickedRow] ? null : <CellReadout row={rows[pickedRow]} session={sessions[pickedCol] ?? ""} col={pickedCol} cell={pickedCell} />;
  const hasTheo = all.some((r) => r.cells.some((c) => c.theo));
  const hasNull = all.some((r) => r.cells.some((c) => c.value === null));
  const hasReport = all.some((r) => r.reportIndex !== null);

  // Up and down move by a row, left and right by a cell (the picking hook's own order is one at a time).
  const onKeyDown = (e: KeyboardEvent<SVGSVGElement>) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const last = rows.length * cols - 1;
      setIndex(index === null ? (e.key === "ArrowDown" ? 0 : last) : Math.max(0, Math.min(last, index + (e.key === "ArrowDown" ? cols : -cols))));
      return;
    }
    bind.onKeyDown(e);
  };

  const hidden = all.length - rows.length;
  return (
    <Figure
      wide
      title={title}
      headingLevel={headingLevel}
      subtitle="Each row is a company, each column a trading day. The darker the cell, the bigger the daily move options priced. A company that has reported is marked on its report day."
      source={sourceNote(
        <>
          Implied move per trading day: the at-the-money straddle price over the forward price, to the nearest expiry, divided by the square root of the trading days to it (Cboe options snapshots after each close).{stat.skipped > 0 ? ` ${stat.skipped} of the reported companies lack a value on one side of the release and are left out of the count in the title.` : ""}
        </>,
        surface.data_as_of,
        false,
      )}
      table={
        <div>
          <p className="mb-3 max-w-measure-13 text-13 text-pretty text-ink-2">
            This lists {tableRows.length} of the {all.length} companies: the ones that have reported, with the implied move per trading day (percent) at their last close before the report and on the first trading day after it. It is a summary, not the whole grid; each company's own trading days are on its company page.
          </p>
          <Table caption="Implied move per trading day before and after each company's report, in percent" columns={columns()} rows={tableRows} rowKey={(r) => r.row.ticker} fit numCol="m" empty={<EmptyState title="No company has reported yet." />} />
        </div>
      }
    >
      <HeatLegend hasTheo={hasTheo} hasNull={hasNull} hasReport={hasReport} />
      <div className="mt-4">
        <Readout noun="a cell" plural="cells" current={current} sizers={readouts} />
      </div>
      <div ref={ref} className="mt-4">
        {label.description}
        <svg {...frame(layout.height)} role="group" {...label.svg} className="block select-none" {...bind} onKeyDown={onKeyDown}>
          {width > 0 ? (
            <>
              <defs>
                <pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                  <rect width="6" height="6" className="fill-bg" />
                  <line x1="0" y1="0" x2="0" y2="6" className="stroke-ink-3" strokeWidth="1.25" />
                </pattern>
              </defs>
              {layout.xLabels.map((l) => (
                <TickLabel key={l.text} x={l.x} y={16}>
                  {l.text}
                </TickLabel>
              ))}
              {layout.headings.map((h) => (
                <text key={h.group} x={0} y={h.top + 22} className="fill-ink-2 font-sans text-13 font-semibold">
                  {h.text}
                </text>
              ))}
              {layout.rows.map((r) => (
                <g key={r.row.ticker}>
                  <text x={0} y={r.top + HEAT.rowHeight / 2} dy="0.32em" className={`fill-ink font-mono text-12 ${pickedRow === r.index ? "font-bold" : "font-medium"}`}>
                    {r.row.ticker}
                  </text>
                  {r.row.cells.map((c, i) => {
                    const x = layout.gridLeft + i * layout.cellWidth;
                    const w = Math.max(1, layout.cellWidth - 1);
                    const h = HEAT.rowHeight - 1;
                    return (
                      <g key={i}>
                        {c.step === null ? <rect x={x} y={r.top} width={w} height={h} fill={`url(#${hatch})`} /> : <rect x={x} y={r.top} width={w} height={h} className={STEP_FILL[c.step]} />}
                        {c.theo ? <path d={`M${x + w - HEAT.notch} ${r.top}H${x + w}V${r.top + HEAT.notch}Z`} className="fill-ink stroke-bg" strokeWidth={1} /> : null}
                        {r.row.reportIndex === i ? <rect x={x} y={r.top} width={w} height={HEAT.tick} className="fill-ink" /> : null}
                      </g>
                    );
                  })}
                </g>
              ))}
              {pickedRow !== null && pickedCol !== null && rows[pickedRow] ? (
                <rect x={layout.gridLeft + pickedCol * layout.cellWidth - 1} y={(layout.rows[pickedRow]?.top ?? 0) - 1} width={layout.cellWidth + 1} height={HEAT.rowHeight + 1} fill="none" className="stroke-ink" strokeWidth={2} />
              ) : null}
            </>
          ) : null}
        </svg>
        {collapsed && (hidden > 0 || showAll) ? (
          <div className="mt-4">
            <Button
              aria-expanded={showAll}
              onClick={() => {
                setShowAll(!showAll);
                setIndex(defaultCell(all, surface));
              }}
            >
              {showAll ? "Show fewer companies" : collapseRest ? `Show the other ${rest} companies` : `Show all ${all.length} companies`}
            </Button>
          </div>
        ) : null}
      </div>
    </Figure>
  );
}
