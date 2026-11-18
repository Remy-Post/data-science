import { useMemo } from "react";
import { formatDay, formatFixed } from "../lib/format";
import { ErrorState, Figure, Mark, RowHead, Table, type Column } from "../ui";
import { HGrid, HaloText, TickLabel, sourceNote, useChartLabel } from "./parts";
import { ClaimMark } from "./marks";
import { runningFinding } from "./findings";
import { Readout } from "./Readout";
import { WIDE_FROM, layoutRunning, runningDayLabel, runningHit, type RunningDay } from "./running";
import { MODELS, MODEL_KEYS, type LivePayload, type MetaPayload } from "./types";
import { usePick } from "./usePick";
import { useChartWidth } from "./useChartWidth";
import { useMinWidth } from "./useMinWidth";
import { tickDecimalsOf, tickText } from "./geometry";

const EMPTY_HEIGHT = 120;
const LINE: Record<(typeof MODEL_KEYS)[number], string> = { B0: "stroke-b0", v0: "stroke-v0", implied: "stroke-implied" };
const LABEL: Record<(typeof MODEL_KEYS)[number], string> = { B0: "fill-b0", v0: "fill-v0", implied: "fill-implied" };

const dash = "–";

export function runningColumns(): Column<RunningDay>[] {
  return [
    // The day, with how many reports it stands on as a 12px sub-line: no column of its own.
    { id: "day", header: "Reaction day", kind: "text", cell: (d) => <RowHead main={formatDay(d.day)} sub={[`${d.n} ${d.n === 1 ? "report" : "reports"}`]} /> },
    ...MODEL_KEYS.map((k): Column<RunningDay> => ({ id: k, header: MODELS[k].name, kind: "num", cell: (d) => (d.values[k] ? formatFixed(d.values[k].value, 2) : dash) })),
  ];
}

/**
 * Chart 3, the running error: how has the average miss changed as reports came in? The cumulative mean miss of the
 * three predictors, one point per day that added a report, across every session of the live window; each line is
 * named at its end, and the stretch before twenty reports says it is too few to rank.
 */
export function RunningError({ live, meta, headingLevel = 2 }: { live: LivePayload; meta: MetaPayload; headingLevel?: 2 | 3 }) {
  const sessions = meta.live_window.session_dates;
  const [ref, width] = useChartWidth();
  const wide = useMinWidth(WIDE_FROM);
  const beside = useMinWidth(768);
  const layout = useMemo(() => layoutRunning(live.running_error, sessions, width, wide, beside), [live.running_error, sessions, width, wide, beside]);
  const { index, bind } = usePick({ count: layout.days.length, locate: (x, y) => runningHit(layout, x, y), initial: layout.days.length - 1, keep: true });
  const title = runningFinding(live.running_error);
  const label = useChartLabel(title, "Three lines, one per predictor: the average miss so far, from zero, after each day that added a report. The shaded stretch is too early to rank. The arrow keys move between days.");
  const picked = index === null ? null : layout.days[index];
  const { plot } = layout;
  const readouts = useMemo(
    () =>
      layout.days.map((d) => (
        <div key={d.day} className="grid gap-1">
          <p className="text-15 font-semibold">{runningDayLabel(d)}</p>
          <dl className="grid max-w-measure-13 grid-cols-3 gap-x-2">
            {MODEL_KEYS.map((k) => (
              <div key={k}>
                <dt className="flex items-center gap-1 text-12 text-ink-3">
                  <Mark kind={MODELS[k].mark} />
                  {MODELS[k].name}
                </dt>
                <dd className="text-13 font-semibold tnum">{d.values[k] ? formatFixed(d.values[k].value, 2) : "no score"}</dd>
              </div>
            ))}
          </dl>
        </div>
      )),
    [layout.days],
  );

  if (layout.unplaced.length > 0) {
    return (
      <Figure state={<ErrorState title="Some scores fall outside the live window, so the chart cannot place them.">The days are {layout.unplaced.map((d) => formatDay(d)).join(", ")}. The table view has every score.</ErrorState>} />
    );
  }

  const narrow = !wide;
  // With no scores there is nothing to pick: no readout band, and the chart is not a tab stop.
  const empty = layout.days.length === 0;
  const { sessions: total, sessions_done: done } = meta.live_window;
  return (
    <Figure
      title={title}
      headingLevel={headingLevel}
      subtitle={`The average miss so far, in percentage points, after each day that added a report.${narrow ? ` ${done}\u00A0of\u00A0${total} trading sessions have passed.` : ""}`}
      source={sourceNote("Cumulative mean absolute error on the reports all three predicted, by reaction day.")}
      table={<Table caption="Cumulative average miss by reaction day, in percentage points" columns={runningColumns()} rows={layout.days} rowKey={(d) => d.day} fit />}
    >
      {empty ? null : <Readout noun="a day" plural="days" action="read the scores after it" items={readouts} index={index} />}
      <div ref={ref} className="mt-4">
        {label.description}
        <svg width={width || "100%"} height={empty ? EMPTY_HEIGHT : layout.height} role={empty ? "img" : "group"} {...label.svg} className="block select-none" {...(empty ? {} : bind)}>
          {width > 0 && layout.days.length === 0 ? (
            <text x={width / 2} y={EMPTY_HEIGHT / 2} dy="0.32em" textAnchor="middle" className="fill-ink-3 font-sans text-15">
              No scores yet
            </text>
          ) : null}
          {width > 0 && layout.days.length > 0 ? (
            <>
              <TickLabel x={0} y={12} anchor="start">
                Average miss, percentage points
              </TickLabel>
              {layout.tooFew ? (
                <>
                  <rect x={layout.tooFew.x1} y={plot.top} width={Math.max(0, layout.tooFew.x2 - layout.tooFew.x1)} height={plot.bottom - plot.top} className="fill-surface" />
                </>
              ) : null}
              <HGrid ys={layout.yTicks.map((t) => layout.y(t))} left={plot.left} right={plot.right} />
              <line x1={plot.left} x2={plot.right} y1={plot.bottom} y2={plot.bottom} className="stroke-hair-strong" strokeWidth={1} />
              {layout.sessionTicks.map((tx) => (
                <line key={tx} x1={tx} x2={tx} y1={plot.bottom} y2={plot.bottom + 4} className="stroke-hair-strong" strokeWidth={1} />
              ))}
              {/* A longer tick for each Monday, so the weeks can be counted. */}
              {layout.mondayTicks.map((tx) => (
                <line key={`m${tx}`} x1={tx} x2={tx} y1={plot.bottom} y2={plot.bottom + 9} className="stroke-ink-3" strokeWidth={1} />
              ))}
              {[0, ...layout.yTicks].map((t) => (
                <TickLabel key={t} x={plot.left - 6} y={layout.y(t) + 4} anchor="end">
                  {tickText(t, tickDecimalsOf(layout.yTicks))}
                </TickLabel>
              ))}
              {layout.xTicks.map((t) => (
                <TickLabel key={t.text} x={t.x} y={plot.bottom + 20} anchor={t.x - plot.left < 16 ? "start" : "middle"}>
                  {t.text}
                </TickLabel>
              ))}
              <TickLabel x={(plot.left + plot.right) / 2} y={plot.bottom + 40}>
                Trading sessions
              </TickLabel>
              {picked ? <line x1={picked.x} x2={picked.x} y1={plot.top} y2={plot.bottom} className="stroke-ink-3" strokeWidth={1} /> : null}
              {layout.tooFewLabel ? (
                <HaloText x={layout.tooFewLabel.x} y={layout.tooFewLabel.y} className="fill-ink-3 font-sans text-12 font-medium">
                  Too few to rank
                </HaloText>
              ) : null}
              {layout.series.map((s) => (
                <g key={s.key}>
                  <path d={s.path} fill="none" className={LINE[s.key]} strokeWidth={1.5} />
                  {s.marks.map((p) => (
                    <ClaimMark key={p.day} kind={s.key} x={p.x} y={p.y} />
                  ))}
                  {picked?.values[s.key] ? <ClaimMark kind={s.key} x={picked.x} y={picked.values[s.key]?.y ?? 0} picked /> : null}
                </g>
              ))}
              {layout.series.map((s) =>
                s.points.length > 0 ? (
                  <g key={s.key}>
                    {s.label.leader ? <line x1={s.label.leader.x1} y1={s.label.leader.y1} x2={s.label.leader.x2} y2={s.label.leader.y2} className="stroke-hair-strong" strokeWidth={1} /> : null}
                    <HaloText x={s.label.x} y={s.label.y} anchor={s.label.anchor} className={`${LABEL[s.key]} font-sans text-12 font-semibold tnum`}>
                      {s.label.text}
                    </HaloText>
                  </g>
                ) : null,
              )}
            </>
          ) : null}
        </svg>
      </div>
    </Figure>
  );
}
