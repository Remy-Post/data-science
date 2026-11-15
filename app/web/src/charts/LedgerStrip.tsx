import { useMemo } from "react";
import { formatDay, formatFixed } from "../lib/format";
import { companyName } from "../lib/companyName";
import { EmptyState, Figure, Mark, RowHead, Seal, Table, type Column } from "../ui";
import { ClaimMark, OutcomeBar } from "./marks";
import { LEDGER, filedShift, layoutLedger, ledgerHit, ledgerRows, type LedgerRow, type LedgerRowLayout } from "./ledger";
import { ledgerFinding } from "./findings";
import { Legend, TickLabel, VGrid, sessionText, sourceNote, useChartLabel } from "./parts";
import { Readout } from "./Readout";
import { shortDay } from "./running";
import { useMinWidth } from "./useMinWidth";
import { MODELS, MODEL_KEYS, type LivePayload } from "./types";
import { usePick } from "./usePick";
import { useChartWidth } from "./useChartWidth";

const dash = "–";
const points = (v: number | null) => (v === null ? dash : formatFixed(v, 1));

/** The 12px flag under a row's ticker in the table, for how the report day was settled; null when it needs none. */
export function dayFlag(row: LedgerRow, sessions: readonly string[], short = false): string | null {
  const shift = filedShift(row.report, sessions);
  // On a phone the flag is "filed later" / "filed earlier": the exact count is in the readout.
  if (shift) return short ? `filed ${shift.includes("earlier") ? "earlier" : "later"}` : `filed ${shift}`;
  return row.confirmed ? null : "not confirmed";
}

/**
 * The ledger's table view. It never scrolls sideways: the essential columns (ticker, realized, B0, v0, options) fit at
 * 320px, the lock time is added where there is room (from 768px). The report day (with its session from 480px) and any flag are a
 * 12px sub-line in the ticker cell: every row has the same two sub-lines, so all rows are one height.
 */
export function ledgerColumns(sessions: readonly string[], withLock: boolean, withSession = true): Column<LedgerRow>[] {
  const cols: Column<LedgerRow>[] = [
    {
      id: "ticker",
      header: "Ticker",
      kind: "id",
      cell: (r) => <RowHead mono main={r.report.ticker} sub={[withSession ? `${shortDay(r.report.report_date)}, ${sessionText(r.report.session)}` : shortDay(r.report.report_date), dayFlag(r, sessions, !withSession)]} />,
    },
    { id: "realized", header: "Realized", kind: "num", strong: true, cell: (r) => points(r.realized) },
    { id: "B0", header: "B0", kind: "num", cell: (r) => points(r.values.B0) },
    { id: "v0", header: "v0", kind: "num", cell: (r) => points(r.values.v0) },
    { id: "implied", header: "Options", kind: "num", cell: (r) => points(r.values.implied) },
  ];
  if (withLock) cols.push({ id: "locked", header: "Locked", kind: "text", nowrap: true, cell: (r) => <Seal lockedAt={r.report.locked_at_utc} /> });
  return cols;
}

/** The short note a readout adds when the report day was not simply the calendar's, or null. */
export function dayNote(row: LedgerRow, sessions: readonly string[]): string | null {
  const r = row.report;
  const shift = filedShift(r, sessions);
  if (shift) return `Calendar said ${formatDay(r.reaction_day_expected)}; filed ${shift}, so the reaction day is ${formatDay(r.reaction_day)}.`;
  if (row.scored && !row.confirmed) return "No 8-K on file; the reaction day is the calendar\u2019s.";
  return null;
}

/** The readout of a row: at most four short lines (what, when, the values on one grid, and a note only when needed). */
function ReadoutRow({ row, sessions }: { row: LedgerRow; sessions: readonly string[] }) {
  const r = row.report;
  const note = dayNote(row, sessions);
  const values: { key: string; kind: "b0" | "v0" | "implied" | "real"; name: string; value: string }[] = [
    ...MODEL_KEYS.map((k) => ({ key: k, kind: MODELS[k].mark, name: MODELS[k].name, value: points(row.values[k]) })),
    { key: "real", kind: "real" as const, name: "Realized", value: row.scored ? points(row.realized) : dash },
  ];
  return (
    <div className="grid">
      <p className="text-13">
        <span className="font-mono font-medium">{r.ticker}</span>
        {r.company ? <span className="text-ink-2"> {companyName(r.company)}</span> : null}
      </p>
      <div className="flex flex-wrap items-center gap-x-3 text-13 text-ink-2">
        <span>
          {shortDay(r.report_date)}, {sessionText(r.session)}
        </span>
        <Seal lockedAt={r.locked_at_utc} />
      </div>
      <dl className="grid max-w-measure-13 grid-cols-4 gap-x-2">
        {values.map((v) => (
          <div key={v.key}>
            <dt className="flex items-center gap-1 text-12 text-ink-3">
              <Mark kind={v.kind} />
              {v.name}
            </dt>
            <dd className={`text-15 tnum ${v.kind === "real" ? "font-bold" : "font-semibold"}`}>{v.value}</dd>
          </div>
        ))}
      </dl>
      {note ? <p className="max-w-measure-13 text-13 text-pretty text-ink-2">{note}</p> : null}
    </div>
  );
}

function Rows({ rows, picked, width }: { rows: readonly LedgerRowLayout[]; picked: number | null; width: number }) {
  return (
    <>
      {rows.map((r) => (
        <g key={r.row.report.ticker + r.row.report.report_date}>
          {r.dayLabel ? (
            <>
              {r.index > 0 ? <line x1={0} x2={width} y1={r.dayLabel.top + 0.5} y2={r.dayLabel.top + 0.5} className="stroke-hair-strong" strokeWidth={1} /> : null}
              <text x={0} y={r.dayLabel.y} className="fill-ink-2 font-sans text-12 font-semibold">
                {r.dayLabel.text}
              </text>
            </>
          ) : null}
          {picked === r.index ? <rect x={0} y={r.top} width={width} height={LEDGER.row} className="fill-surface" /> : null}
          <text x={0} y={r.cy} dy="0.32em" className={`fill-ink font-mono text-13 ${picked === r.index ? "font-bold" : "font-medium"}`}>
            {r.row.report.ticker}
          </text>
          {r.range ? <line x1={r.range.x1} x2={r.range.x2} y1={r.range.y} y2={r.range.y} className="stroke-hair-strong" strokeWidth={1} /> : null}
          {picked === r.index && r.range ? (
            <rect x={r.range.x1 - 12} y={r.cy - 16} width={r.range.x2 - r.range.x1 + 24} height={32} rx={16} fill="none" className="stroke-ink" strokeWidth={1.5} />
          ) : null}
          {r.claims.map((c) => (
            <ClaimMark key={c.key} kind={c.key} x={c.x} y={c.y} />
          ))}
          {r.bar ? <OutcomeBar x={r.bar.x} y1={r.bar.y1} y2={r.bar.y2} confirmed={r.bar.confirmed} /> : null}
          <text x={r.value.x} y={r.value.y} dy="0.32em" textAnchor="end" className={`fill-ink font-sans text-13 tnum ${r.bar ? "font-bold" : ""}`}>
            {r.value.text}
          </text>
        </g>
      ))}
    </>
  );
}

/**
 * Chart 1, the ledger strip: how did each call compare with what happened? One row per report, newest reaction day
 * first; the three claims in their own lanes and the outcome as a bar over them. Pending rows show claims only.
 */
/** `sessions` is the live window's trading sessions (`meta.live_window.session_dates`), for counting how many sessions late a filing was. */
export function LedgerStrip({ live, sessions = [], headingLevel = 2 }: { live: LivePayload; sessions?: readonly string[]; headingLevel?: 2 | 3 }) {
  const rows = useMemo(() => ledgerRows(live.reports), [live.reports]);
  const [ref, width] = useChartWidth<HTMLDivElement>();
  const layout = useMemo(() => layoutLedger(rows, width, formatDay), [rows, width]);
  const { index, bind } = usePick({ count: rows.length, locate: (x, y) => ledgerHit(layout, x, y) });
  const title = ledgerFinding(live.reports);
  const readouts = useMemo(() => rows.map((row) => <ReadoutRow key={row.report.ticker + row.report.report_date} row={row} sessions={sessions} />), [rows, sessions]);
  const withLock = useMinWidth(768);
  // Below 480px the sub-line is the day alone (the session is in the readout): "Nov 12, before open" does not fit beside five columns at 320px.
  const withSession = useMinWidth(480);
  const label = useChartLabel(title, "One row per report, newest first. The marks are what each source predicted, the bar is what happened. The arrow keys move between rows.");

  if (rows.length === 0) return <Figure state={<EmptyState title={title}>The first prediction is locked before the next company reports.</EmptyState>} />;

  const anyUnconfirmed = rows.some((r) => r.scored && !r.confirmed);
  const { plot } = layout;
  const tickLabels = [0, ...layout.ticks].filter((t) => layout.x(t) + 12 <= layout.width - LEDGER.valueCol - LEDGER.gap);
  return (
    <Figure
      title={title}
      headingLevel={headingLevel}
      subtitle="Each row is one report: the marks are what each source predicted, the bar is what happened. Pending reports show the predictions only."
      source={sourceNote("Absolute move in percentage points; the outcome is measured on the reaction day.", live.data_as_of, live.provisional)}
      table={<Table caption="Predictions and outcomes, one row per report, in percentage points" columns={ledgerColumns(sessions, withLock, withSession)} rows={rows} rowKey={(r) => r.report.ticker + r.report.report_date} fit />}
    >
      <Readout noun="a row" plural="rows" rest={<Legend />} items={readouts} index={index} />
      <div ref={ref} className="mt-4">
        {label.description}
        <svg width={width || "100%"} height={layout.height} role="group" {...label.svg} className="block select-none" {...bind}>
          {width > 0 ? (
            <>
              <TickLabel x={plot.left} y={LEDGER.titleY} anchor="start">
                Move, percentage points
              </TickLabel>
              <TickLabel x={layout.width} y={LEDGER.tickY} anchor="end">
                Realized
              </TickLabel>
              {/* The gridlines run through each day's rows only: a day label row is clear of them, and of both axes. */}
              {layout.groups.map((g) => (
                <g key={g.day}>
                  <VGrid xs={layout.ticks.map((t) => layout.x(t))} top={g.top} bottom={g.bottom} />
                  <line x1={layout.x(0)} x2={layout.x(0)} y1={g.top} y2={g.bottom} className="stroke-hair-strong" strokeWidth={1} />
                </g>
              ))}
              <line x1={plot.left} x2={plot.right} y1={plot.top} y2={plot.top} className="stroke-hair-strong" strokeWidth={1} />
              {tickLabels.map((t) => (
                <g key={`top${t}`}>
                  <line x1={layout.x(t)} x2={layout.x(t)} y1={plot.top} y2={plot.top + 4} className="stroke-hair-strong" strokeWidth={1} />
                  <TickLabel x={layout.x(t)} y={LEDGER.tickY}>
                    {t}
                  </TickLabel>
                </g>
              ))}
              <Rows rows={layout.rows} picked={index} width={layout.width} />
              {layout.bottomAxis ? (
                <>
                  <line x1={plot.left} x2={plot.right} y1={plot.bottom} y2={plot.bottom} className="stroke-hair-strong" strokeWidth={1} />
                  {tickLabels.map((t) => (
                    <TickLabel key={`bottom${t}`} x={layout.x(t)} y={plot.bottom + 16}>
                      {t}
                    </TickLabel>
                  ))}
                </>
              ) : null}
            </>
          ) : null}
        </svg>
        {anyUnconfirmed ? (
          <p className="mt-3 flex items-center gap-2 text-13 text-ink-2">
            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="shrink-0">
              <rect x="3.5" y="0.5" width="5" height="11" className="fill-bg stroke-real" strokeWidth="1" />
            </svg>
            An outlined bar is a report day not confirmed by a filing.
          </p>
        ) : null}
      </div>
    </Figure>
  );
}
