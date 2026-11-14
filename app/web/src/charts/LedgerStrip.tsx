import { useMemo } from "react";
import { formatDay, formatFixed } from "../lib/format";
import { EmptyState, Figure, Mark, Seal, Table, type Column } from "../ui";
import { ClaimMark, OutcomeBar } from "./marks";
import { LEDGER, layoutLedger, ledgerRowAt, ledgerRows, type LedgerRow, type LedgerRowLayout } from "./ledger";
import { ledgerFinding } from "./findings";
import { ROW_CHART_MAX, capWidth } from "./geometry";
import { Legend, TickLabel, VGrid, sessionText, sourceNote } from "./parts";
import { Readout } from "./Readout";
import { MODELS, MODEL_KEYS, type LivePayload } from "./types";
import { usePick } from "./usePick";
import { useChartWidth } from "./useChartWidth";

const HINT = "Select a row to read it. The arrow keys move between rows.";

const dash = "–";
const points = (v: number | null) => (v === null ? dash : formatFixed(v, 1));

export function ledgerColumns(): Column<LedgerRow>[] {
  return [
    { id: "ticker", header: "Ticker", kind: "id", sample: "NBIS", cell: (r) => r.report.ticker },
    { id: "realized", header: "Realized", kind: "num", strong: true, sample: "16.8", cell: (r) => points(r.realized) },
    { id: "B0", header: "B0", kind: "num", sample: "10.4", cell: (r) => points(r.values.B0) },
    { id: "v0", header: "v0", kind: "num", sample: "12.2", cell: (r) => points(r.values.v0) },
    { id: "implied", header: "Options", kind: "num", sample: "13.2", cell: (r) => points(r.values.implied) },
    { id: "report", header: "Report", kind: "text", sample: "Thu, Nov 12, before open", cell: (r) => `${formatDay(r.report.report_date)}, ${sessionText(r.report.session)}` },
    { id: "day", header: "Reaction day", kind: "text", sample: "Thu, Nov 12", cell: (r) => formatDay(r.report.reaction_day) },
    { id: "locked", header: "Locked", kind: "text", sample: "Locked Nov 12, 01:42 UTC", cell: (r) => <Seal lockedAt={r.report.locked_at_utc} /> },
    { id: "note", header: "Note", kind: "text", sample: "Confirmed by a filing", cell: (r) => (r.confirmed ? "Confirmed by a filing" : (r.report.basis_note ?? "The report day is not confirmed by a filing.")) },
  ];
}

function ReadoutRow({ row }: { row: LedgerRow }) {
  const r = row.report;
  return (
    <div className="grid gap-1">
      <p className="text-15 font-semibold">
        <span className="font-mono text-13 font-medium">{r.ticker}</span>
        {r.company ? <span className="font-normal text-ink-2"> {r.company}</span> : null}
      </p>
      <p className="text-13 text-ink-2">
        Report {formatDay(r.report_date)}, {sessionText(r.session)}. Reaction day {formatDay(r.reaction_day)}.
      </p>
      <ul className="flex flex-wrap gap-x-4 gap-y-1 text-13 tnum">
        {MODEL_KEYS.map((k) => (
          <li key={k} className="flex items-center gap-2">
            <Mark kind={MODELS[k].mark} />
            {MODELS[k].name} {points(row.values[k])}
          </li>
        ))}
        <li className="flex items-center gap-2 font-semibold">
          <Mark kind="real" />
          Realized {row.scored ? points(row.realized) : "not scored yet"}
        </li>
      </ul>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <Seal lockedAt={r.locked_at_utc} />
        {row.scored && !row.confirmed ? <p className="text-13 text-ink-2">Report day not confirmed by a filing.</p> : null}
      </div>
    </div>
  );
}

function Rows({ rows, picked }: { rows: readonly LedgerRowLayout[]; picked: number | null }) {
  return (
    <>
      {rows.map((r) => (
        <g key={r.row.report.ticker + r.row.report.report_date}>
          {r.dayLabel ? (
            <>
              <line x1={0} x2="100%" y1={r.top - LEDGER.dayRow + 1} y2={r.top - LEDGER.dayRow + 1} className="stroke-hair-strong" strokeWidth={1} />
              <text x={0} y={r.dayLabel.y} className="fill-ink-2 font-sans text-12 font-semibold">
                {r.dayLabel.text}
              </text>
            </>
          ) : null}
          {picked === r.index ? <rect x={0} y={r.top} width="100%" height={LEDGER.row} className="fill-surface" /> : null}
          <text x={0} y={r.cy} dy="0.32em" className={`fill-ink font-mono text-13 ${picked === r.index ? "font-bold" : "font-medium"}`}>
            {r.row.report.ticker}
          </text>
          {r.range ? <line x1={r.range.x1} x2={r.range.x2} y1={r.range.y} y2={r.range.y} className="stroke-hair-strong" strokeWidth={1} /> : null}
          {r.claims.map((c) => (
            <ClaimMark key={c.key} kind={c.key} x={c.x} y={c.y} />
          ))}
          {r.bar ? <OutcomeBar x={r.bar.x} y1={r.bar.y1} y2={r.bar.y2} confirmed={r.bar.confirmed} /> : null}
          <text x={r.value.x} y={r.value.y} dy="0.32em" textAnchor="end" className={`font-sans text-13 tnum ${r.bar ? "fill-ink font-bold" : "fill-ink-3"}`}>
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
export function LedgerStrip({ live, headingLevel = 2 }: { live: LivePayload; headingLevel?: 2 | 3 }) {
  const rows = useMemo(() => ledgerRows(live.reports), [live.reports]);
  const [ref, measured] = useChartWidth<HTMLDivElement>();
  const width = capWidth(measured, ROW_CHART_MAX);
  const layout = useMemo(() => layoutLedger(rows, width, formatDay), [rows, width]);
  const { index, bind } = usePick({ count: rows.length, locate: (_x, y) => ledgerRowAt(layout, y) });
  const title = ledgerFinding(live.reports);

  if (rows.length === 0) return <Figure state={<EmptyState title={title}>The first prediction is locked before the next company reports.</EmptyState>} />;

  const picked = index === null ? null : layout.rows[index];
  const anyUnconfirmed = rows.some((r) => r.scored && !r.confirmed);
  return (
    <Figure
      title={title}
      headingLevel={headingLevel}
      subtitle="Each row is one report: the marks are what each source predicted, the bar is what happened. Pending reports show the predictions only."
      source={sourceNote("Absolute move in percentage points; the outcome is measured on the reaction day.", live.data_as_of, live.provisional)}
      table={<Table caption="Predictions and outcomes, one row per report, in percentage points" columns={ledgerColumns()} rows={rows} rowKey={(r) => r.report.ticker + r.report.report_date} frozen={2} />}
    >
      <div className="max-w-chart">
        <Readout hint={HINT}>{picked ? <ReadoutRow row={picked.row} /> : null}</Readout>
        <div className="mt-4">
          <Legend
            extra={
              anyUnconfirmed ? (
                <li className="col-span-2 flex items-center gap-2">
                  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden className="shrink-0">
                    <rect x="4" y="0.5" width="4" height="11" className="fill-bg stroke-real" strokeWidth="1" />
                  </svg>
                  Outlined bar: report day not confirmed by a filing
                </li>
              ) : null
            }
          />
        </div>
        <div ref={ref} className="mt-4">
          <svg width={width || "100%"} height={layout.height} role="group" aria-label="Ledger of predictions and outcomes. The arrow keys move between rows." className="block select-none" {...bind}>
            {width > 0 ? (
              <>
                <VGrid xs={layout.ticks.map((t) => layout.x(t))} top={layout.plot.top} bottom={layout.plot.bottom} />
                <line x1={layout.x(0)} x2={layout.x(0)} y1={layout.plot.top} y2={layout.plot.bottom} className="stroke-hair-strong" strokeWidth={1} />
                {[0, ...layout.ticks]
                  .filter((t) => layout.x(t) + 12 <= layout.width - LEDGER.valueCol - LEDGER.gap)
                  .map((t) => (
                    <TickLabel key={t} x={layout.x(t)} y={LEDGER.top - 8}>
                      {t}
                    </TickLabel>
                  ))}
                <TickLabel x={layout.width} y={LEDGER.top - 8} anchor="end">
                  Realized
                </TickLabel>
                <Rows rows={layout.rows} picked={index} />
                <line x1={layout.plot.left} x2={layout.plot.right} y1={layout.plot.bottom} y2={layout.plot.bottom} className="stroke-hair-strong" strokeWidth={1} />
                {[0, ...layout.ticks].map((t) => (
                  <TickLabel key={t} x={layout.x(t)} y={layout.plot.bottom + 16}>
                    {t}
                  </TickLabel>
                ))}
                <TickLabel x={(layout.plot.left + layout.plot.right) / 2} y={layout.plot.bottom + 36}>
                  Move, percentage points
                </TickLabel>
              </>
            ) : null}
          </svg>
        </div>
      </div>
    </Figure>
  );
}
