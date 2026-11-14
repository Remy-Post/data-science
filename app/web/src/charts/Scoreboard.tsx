import { useMemo } from "react";
import { formatCount, formatDay, formatFixed } from "../lib/format";
import { EmptyState, Figure, Mark, Stat, Table, type Column } from "../ui";
import { ClaimMark } from "./marks";
import { scoreboardFinding } from "./findings";
import { VGrid, TickLabel, sourceNote } from "./parts";
import { Readout } from "./Readout";
import { SCORE_AXIS, layoutScoreAxis, scoreItems, type ScoreItem } from "./scores";
import { MODELS, RANKING_MINIMUM, type LivePayload } from "./types";
import { ROW_CHART_MAX, capWidth, nearestByX } from "./geometry";
import { usePick } from "./usePick";
import { useChartWidth } from "./useChartWidth";

const HINT = "Select a mark on the axis to read that predictor on all the reports it predicted. The arrow keys move between marks.";
const dash = "–";
const score = (v: number | null) => (v === null ? dash : formatFixed(v, 2));

type ExcludedRow = LivePayload["scoreboard"]["common"]["excluded"][number];

export function scoreColumns(): Column<ScoreItem>[] {
  return [
    { id: "model", header: "Predictor", kind: "text", sample: "Options", cell: (i) => MODELS[i.key].name },
    { id: "common", header: <>Common<br />set</>, kind: "num", strong: true, sample: "3.44", cell: (i) => score(i.mae) },
    { id: "own", header: <>Own<br />set</>, kind: "num", sample: "3.78", cell: (i) => score(i.own.mae) },
    { id: "n", header: <>Own<br />reports</>, kind: "num", sample: "19", cell: (i) => formatCount(i.own.n) },
    { id: "unconfirmed", header: <>Not<br />confirmed</>, kind: "num", sample: "2", cell: (i) => formatCount(i.own.unconfirmed) },
  ];
}

function ScoreNote({ live }: { live: LivePayload }) {
  const { common } = live.scoreboard;
  const left = common.excluded.length;
  return (
    <p className="mt-4 max-w-measure-15 text-15 text-pretty text-ink-2">
      Averaged over the {common.n} {common.n === 1 ? "report" : "reports"} all three called.{" "}
      {left > 0 ? `${left} ${left === 1 ? "report is" : "reports are"} left out because a predictor made no prediction for ${left === 1 ? "it" : "them"}. ` : ""}
      {common.n_unconfirmed > 0 ? `${common.n_unconfirmed} of the ${common.n} ${common.n_unconfirmed === 1 ? "is" : "are"} not confirmed by a filing: the report day comes from the earnings calendar.` : ""}
    </p>
  );
}

function ScoreTable({ live, items }: { live: LivePayload; items: ScoreItem[] }) {
  const excluded = live.scoreboard.common.excluded;
  const missing: Column<ExcludedRow>[] = [
    { id: "ticker", header: "Ticker", kind: "id", sample: "QCOM", cell: (r) => r.ticker },
    { id: "missing", header: "No prediction from", kind: "text", sample: "v0", cell: (r) => r.missing.map((k) => (k in MODELS ? MODELS[k as keyof typeof MODELS].name : k)).join(", ") },
    { id: "date", header: "Report", kind: "text", sample: "Wed, Nov 4", cell: (r) => formatDay(r.report_date) },
  ];
  return (
    <div className="grid gap-8">
      <Table caption="Average miss per predictor in percentage points: on the reports all three called, and on every report each predicted" columns={scoreColumns()} rows={items} rowKey={(i) => i.key} />
      {excluded.length > 0 ? <Table caption="Reports left out of the common set" columns={missing} rows={excluded} rowKey={(r) => r.ticker + r.report_date} /> : null}
    </div>
  );
}

/**
 * Chart 2, the scoreboard: who is closest so far, like for like? Three scores in one row and one axis from zero under
 * them, so the gaps show at their true size. Nothing is ranked under twenty common reports.
 */
export function Scoreboard({ live, headingLevel = 2 }: { live: LivePayload; headingLevel?: 2 | 3 }) {
  const items = useMemo(() => scoreItems(live.scoreboard), [live.scoreboard]);
  const [ref, measured] = useChartWidth<HTMLDivElement>();
  const width = capWidth(measured, ROW_CHART_MAX);
  const axis = useMemo(() => layoutScoreAxis(items, width), [items, width]);
  const { common } = live.scoreboard;
  const title = scoreboardFinding(common);
  const markXs = axis.marks.map((m) => m.x);
  const { index, bind } = usePick({ count: axis.marks.length, locate: (x) => nearestByX(markXs, x) });

  if (common.n === 0) return <Figure state={<EmptyState title={title}>Scores appear once a report has predictions from the baseline, the model and the options market.</EmptyState>} />;

  const ranked = common.n >= RANKING_MINIMUM;
  const pickedMark = index === null ? null : axis.marks[index];
  const pickedItem = pickedMark ? items.find((i) => i.key === pickedMark.key) : undefined;
  return (
    <Figure
      title={title}
      headingLevel={headingLevel}
      subtitle="The average miss of each predictor, in percentage points: the smaller, the closer. The axis starts at zero."
      source={sourceNote("Mean absolute error on the reports all three predicted. A report counts once its outcome is measured.", live.data_as_of, live.provisional)}
      table={<ScoreTable live={live} items={items} />}
    >
      <div className="max-w-chart">
        <div className="grid grid-cols-3 gap-x-4 md:gap-x-8">
          {items.map((i) => (
            <Stat key={i.key} size="sm" value={score(i.mae)} unit="pts" label={MODELS[i.key].name} mark={MODELS[i.key].mark} muted={ranked && !i.best} />
          ))}
        </div>
        <div className="mt-6">
          <Readout hint={HINT}>
            {pickedItem ? (
              <div className="grid gap-1">
                <p className="flex items-center gap-2 text-15 font-semibold">
                  <Mark kind={MODELS[pickedItem.key].mark} />
                  {MODELS[pickedItem.key].name}: {score(pickedItem.mae)} points on the {common.n} reports all three called
                </p>
                <p className="text-13 text-ink-2 tnum">
                  On every report it predicted: {score(pickedItem.own.mae)} points over {pickedItem.own.n} {pickedItem.own.n === 1 ? "report" : "reports"}
                  {pickedItem.own.unconfirmed > 0 ? `, ${pickedItem.own.unconfirmed} not confirmed by a filing` : ""}.
                </p>
              </div>
            ) : null}
          </Readout>
        </div>
        <div ref={ref} className="mt-4">
          <svg width={width || "100%"} height={SCORE_AXIS.height} role="group" aria-label="The three average misses on one axis from zero. The arrow keys move between them." className="block select-none" {...bind}>
            {width > 0 ? (
              <>
                <VGrid xs={axis.ticks.map((t) => axis.x(t))} top={0} bottom={SCORE_AXIS.axisBottom} />
                {pickedMark ? <line x1={pickedMark.x} x2={pickedMark.x} y1={0} y2={SCORE_AXIS.axisBottom} className="stroke-ink-3" strokeWidth={1} /> : null}
                <line x1={axis.plot.left} x2={axis.plot.right} y1={SCORE_AXIS.axisBottom} y2={SCORE_AXIS.axisBottom} className="stroke-hair-strong" strokeWidth={1} />
                {axis.marks.map((m) => (
                  <ClaimMark key={m.key} kind={m.key} x={m.x} y={m.y} />
                ))}
                {[0, ...axis.ticks].map((t) => (
                  <TickLabel key={t} x={axis.x(t)} y={SCORE_AXIS.axisBottom + 16} anchor={t === 0 ? "start" : "middle"}>
                    {t}
                  </TickLabel>
                ))}
                <TickLabel x={axis.plot.right} y={SCORE_AXIS.axisBottom + 32} anchor="end">
                  Average miss, percentage points
                </TickLabel>
              </>
            ) : null}
          </svg>
        </div>
        <ScoreNote live={live} />
      </div>
    </Figure>
  );
}
