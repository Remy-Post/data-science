import { useMemo } from "react";
import { formatCount, formatDay, formatFixed } from "../lib/format";
import { EmptyState, Figure, Mark, RowHead, Table, type Column } from "../ui";
import { ClaimMark } from "./marks";
import { scoreboardFinding } from "./findings";
import { VGrid, TickLabel, sourceNote, useChartLabel } from "./parts";
import { Readout } from "./Readout";
import { tickDecimalsOf, tickText } from "./geometry";
import { SCORE, SCORE_NAMES, layoutScores, scoreHit, scoreItems, type ScoreItem } from "./scores";
import { MODELS, RANKING_MINIMUM, type LivePayload } from "./types";
import { usePick } from "./usePick";
import { useChartWidth } from "./useChartWidth";

const dash = "–";
const score = (v: number | null) => (v === null ? dash : formatFixed(v, 2));

type ExcludedRow = LivePayload["scoreboard"]["common"]["excluded"][number];

/** What each predictor is, in a few words, for the table's sub-line. */
const SHORT_WHAT = { B0: "own history", v0: "linear model", implied: "options market" } as const;

export function scoreColumns(): Column<ScoreItem>[] {
  return [
    // The predictor's name, then a 12px line saying what it is, so every row has the same two lines.
    { id: "model", header: "Predictor", kind: "text", cell: (i) => <RowHead main={MODELS[i.key].name} sub={[SHORT_WHAT[i.key]]} /> },
    { id: "common", header: "All three called", kind: "num", strong: true, cell: (i) => score(i.mae) },
    { id: "own", header: "Its own reports", kind: "num", cell: (i) => score(i.own.mae) },
    { id: "n", header: "Reports", kind: "num", cell: (i) => formatCount(i.own.n) },
  ];
}

function ScoreNote({ live, className = "mt-4" }: { live: LivePayload; className?: string }) {
  const { common } = live.scoreboard;
  const left = common.excluded.length;
  return (
    <p className={`${className} max-w-measure-15 text-15 text-pretty text-ink-2`}>
      Averaged over the {common.n} {common.n === 1 ? "report" : "reports"} all three called.{" "}
      {left > 0 ? `${left} ${left === 1 ? "report is" : "reports are"} left out because a predictor made no prediction for ${left === 1 ? "it" : "them"}. ` : ""}
      {common.n_unconfirmed > 0 ? `${common.n_unconfirmed} of the ${common.n} ${common.n_unconfirmed === 1 ? "has" : "have"} no official filing, so the day comes from the earnings calendar.` : ""}
    </p>
  );
}

function ScoreTable({ live, items }: { live: LivePayload; items: ScoreItem[] }) {
  const excluded = live.scoreboard.common.excluded;
  const missing: Column<ExcludedRow>[] = [
    { id: "ticker", header: "Ticker", kind: "id", cell: (r) => r.ticker },
    { id: "date", header: "Report", kind: "text", nowrap: true, cell: (r) => formatDay(r.report_date) },
    { id: "missing", header: "No prediction from", kind: "text", nowrap: true, cell: (r) => r.missing.map((k) => (k in MODELS ? MODELS[k as keyof typeof MODELS].name : k)).join(", ") },
  ];
  return (
    // grid-cols-1 is a column that can shrink (minmax(0, 1fr)): a wide table scrolls inside it instead of widening the page.
    <div className="grid grid-cols-1 gap-8">
      <div className="min-w-0">
        <Table caption="Average miss per predictor in percentage points: on the reports all three called, and on every report each predicted" columns={scoreColumns()} rows={items} rowKey={(i) => i.key} fit numCol="m" />
      </div>
      {excluded.length > 0 ? (
        <div className="min-w-0">
          <h3 className="mb-3 text-15 font-semibold">Left out of the common set ({excluded.length})</h3>
          <Table caption="Reports left out of the common set" columns={missing} rows={excluded} rowKey={(r) => r.ticker + r.report_date} fit />
        </div>
      ) : null}
      <ScoreNote live={live} className="mt-0" />
    </div>
  );
}

function ScoreReadout({ item, n }: { item: ScoreItem; n: number }) {
  const same = item.own.n === n && item.own.mae !== null && item.mae !== null && Math.abs(item.own.mae - item.mae) < 1e-9;
  return (
    <div className="grid">
      <p className="flex items-center gap-2 text-15 font-semibold">
        <Mark kind={MODELS[item.key].mark} />
        {SCORE_NAMES[item.key]}
      </p>
      <p className="max-w-measure-13 text-13 text-pretty text-ink-2 tnum">
        {score(item.mae)} points on the {n} reports all three called
        {same ? ", which is every report it predicted." : `. On every report it predicted: ${score(item.own.mae)} points over ${item.own.n} ${item.own.n === 1 ? "report" : "reports"}${item.own.unconfirmed > 0 ? `, ${item.own.unconfirmed} not confirmed by a filing` : ""}.`}
      </p>
    </div>
  );
}

/**
 * Chart 2, the scoreboard: who is closest so far, like for like? Three rows on one axis from zero, best first once there
 * are twenty common reports: the mark and its name, a hairline from zero to the mark, and the score at the right.
 * Nothing is ranked under twenty.
 */
export function Scoreboard({ live, headingLevel = 2 }: { live: LivePayload; headingLevel?: 2 | 3 }) {
  const items = useMemo(() => scoreItems(live.scoreboard), [live.scoreboard]);
  const [ref, width] = useChartWidth<HTMLDivElement>();
  const layout = useMemo(() => layoutScores(items, width), [items, width]);
  const { common } = live.scoreboard;
  const title = scoreboardFinding(common);
  const { index, bind } = usePick({ count: layout.rows.length, locate: (x, y) => scoreHit(layout, x, y) });
  const readouts = useMemo(() => items.map((item) => <ScoreReadout key={item.key} item={item} n={common.n} />), [items, common.n]);
  const label = useChartLabel(title, "Three rows, one per predictor, on one axis that starts at zero: the shorter the line, the smaller the average miss. The arrow keys move between rows.");

  if (common.n === 0) return <Figure state={<EmptyState title={title}>Scores appear once a report has predictions from the baseline, the model and the options market.</EmptyState>} />;

  const ranked = common.n >= RANKING_MINIMUM;
  const pickedRow = index === null ? null : layout.rows[index];
  return (
    <Figure
      title={title}
      headingLevel={headingLevel}
      subtitle="The average miss of each predictor, in percentage points: the shorter the line, the closer. The axis starts at zero."
      source={sourceNote("Mean absolute error on the reports all three predicted. A report counts once its outcome is measured.", live.data_as_of, live.provisional)}
      table={<ScoreTable live={live} items={items} />}
    >
      <Readout noun="a row" plural="rows" items={readouts} index={index} />
      <div ref={ref} className="mt-4">
        {label.description}
        <svg width={width || "100%"} height={layout.height} role="group" {...label.svg} className="block select-none" {...bind}>
          {width > 0 ? (
            <>
              {layout.rows.map((r) => (
                <g key={r.item.key}>
                  {pickedRow === r ? <rect x={0} y={r.top} width={layout.width} height={SCORE.row} className="fill-surface" /> : null}
                  <g transform={`translate(0 ${r.nameY - 12})`}>
                    <Mark kind={MODELS[r.item.key].mark} />
                  </g>
                  <text x={20} y={r.nameY} className={`fill-ink font-sans text-15 ${pickedRow === r ? "font-semibold" : "font-medium"}`}>
                    {SCORE_NAMES[r.item.key]}
                  </text>
                  {/* Gridlines run through the strip only, never through the name above it. */}
                  <VGrid xs={layout.ticks.map((t) => layout.x(t))} top={r.cy - SCORE.strip / 2} bottom={r.cy + SCORE.strip / 2} />
                  <line x1={layout.x(0)} x2={layout.x(0)} y1={r.cy - SCORE.strip / 2} y2={r.cy + SCORE.strip / 2} className="stroke-hair-strong" strokeWidth={1} />
                  {r.mark ? (
                    <>
                      <line x1={layout.x(0)} x2={r.mark.x} y1={r.cy} y2={r.cy} className="stroke-ink-3" strokeWidth={1.5} />
                      <ClaimMark kind={r.item.key} x={r.mark.x} y={r.mark.y} picked={pickedRow === r} />
                    </>
                  ) : null}
                  <text x={layout.width} y={r.cy} dy="0.34em" textAnchor="end" className={`font-serif text-32 pnum ${ranked && !r.item.best ? "fill-ink-2" : "fill-ink"}`}>
                    {score(r.item.mae)}
                    <tspan dx={6} className="fill-ink-2 font-sans text-13 font-medium">
                      pts
                    </tspan>
                  </text>
                </g>
              ))}
              <line x1={layout.plot.left} x2={layout.plot.right} y1={layout.axisY} y2={layout.axisY} className="stroke-hair-strong" strokeWidth={1} />
              {[0, ...layout.ticks].map((t) => (
                <TickLabel key={t} x={layout.x(t)} y={layout.axisY + 18}>
                  {tickText(t, tickDecimalsOf(layout.ticks))}
                </TickLabel>
              ))}
              <TickLabel x={layout.plot.left} y={layout.axisY + 36} anchor="start">
                Average miss, percentage points
              </TickLabel>
            </>
          ) : null}
        </svg>
      </div>
      <ScoreNote live={live} />
    </Figure>
  );
}
