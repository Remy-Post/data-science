import { useMemo } from "react";
import { formatDay, formatFixed } from "../lib/format";
import { Figure, Mark, Table, type Column } from "../ui";
import { HGrid, TickLabel, sourceNote } from "./parts";
import { ClaimMark } from "./marks";
import { runningFinding } from "./findings";
import { Readout } from "./Readout";
import { RUNNING, layoutRunning, runningDayLabel, windowSessions, type RunningDay } from "./running";
import { MODELS, MODEL_KEYS, RANKING_MINIMUM, type LivePayload, type MetaPayload } from "./types";
import { usePick } from "./usePick";
import { nearestByX } from "./geometry";
import { useChartWidth } from "./useChartWidth";

const HINT = "Select a day to read the scores after it. The arrow keys move between days.";
const LINE: Record<(typeof MODEL_KEYS)[number], string> = { B0: "stroke-b0", v0: "stroke-v0", implied: "stroke-implied" };
const LABEL: Record<(typeof MODEL_KEYS)[number], string> = { B0: "fill-b0", v0: "fill-v0", implied: "fill-implied" };

export function runningColumns(): Column<RunningDay>[] {
  return [
    { id: "day", header: "Reaction day", kind: "text", sample: "Fri, Nov 13", cell: (d) => formatDay(d.day) },
    { id: "n", header: "Reports", kind: "num", strong: true, sample: "15", cell: (d) => String(d.n) },
    ...MODEL_KEYS.map((k): Column<RunningDay> => ({ id: k, header: MODELS[k].name, kind: "num", sample: "3.44", cell: (d) => formatFixed(d.values[k].value, 2) })),
  ];
}

/**
 * Chart 3, the running error: how has the average miss changed as reports came in? The cumulative mean miss of the
 * three predictors, one point per day that added a report, across every session of the live window; each line is
 * named at its end, and the stretch before twenty reports says it is too few to rank.
 */
export function RunningError({ live, meta, headingLevel = 2 }: { live: LivePayload; meta: MetaPayload; headingLevel?: 2 | 3 }) {
  const sessions = useMemo(() => windowSessions(meta.live_window), [meta.live_window]);
  const [ref, width] = useChartWidth<HTMLDivElement>();
  const layout = useMemo(() => layoutRunning(live.running_error, sessions, width), [live.running_error, sessions, width]);
  const xs = layout.days.map((d) => d.x);
  const { index, bind } = usePick({ count: layout.days.length, locate: (x) => nearestByX(xs, x) });
  const picked = index === null ? null : layout.days[index];
  const { plot } = layout;

  return (
    <Figure
      title={runningFinding(live.running_error)}
      headingLevel={headingLevel}
      subtitle="The average miss so far, in percentage points, after each day’s reports. Each line starts at zero reports and runs to the end of the live test."
      source={sourceNote("Cumulative mean absolute error on the reports all three predicted, by reaction day.", live.data_as_of, live.provisional)}
      table={<Table caption="Cumulative average miss by reaction day, in percentage points" columns={runningColumns()} rows={layout.days} rowKey={(d) => d.day} />}
    >
      <Readout hint={HINT}>
        {picked ? (
          <div className="grid gap-1">
            <p className="text-15 font-semibold">{runningDayLabel(picked)}</p>
            <ul className="flex flex-wrap gap-x-4 gap-y-1 text-13 tnum">
              {MODEL_KEYS.map((k) => (
                <li key={k} className="flex items-center gap-2">
                  <Mark kind={MODELS[k].mark} />
                  {MODELS[k].name} {formatFixed(picked.values[k].value, 2)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </Readout>
      <div ref={ref} className="mt-4">
        <svg width={width || "100%"} height={RUNNING.height} role="group" aria-label="Running average miss of the three predictors across the live test. The arrow keys move between days." className="block select-none" {...bind}>
          {width > 0 ? (
            <>
              <TickLabel x={0} y={14} anchor="start">
                Average miss, percentage points
              </TickLabel>
              {layout.tooFew ? (
                <>
                  <rect x={layout.tooFew.x1} y={plot.top} width={Math.max(0, layout.tooFew.x2 - layout.tooFew.x1)} height={plot.bottom - plot.top} className="fill-surface" />
                  <TickLabel x={layout.tooFew.x1} y={30} anchor="start">
                    {`Fewer than ${RANKING_MINIMUM} reports: too few to rank`}
                  </TickLabel>
                </>
              ) : null}
              <HGrid ys={layout.yTicks.map((t) => layout.y(t))} left={plot.left} right={plot.right} />
              <line x1={plot.left} x2={plot.right} y1={plot.bottom} y2={plot.bottom} className="stroke-hair-strong" strokeWidth={1} />
              {[0, ...layout.yTicks].map((t) => (
                <TickLabel key={t} x={plot.left - 6} y={layout.y(t) + 4} anchor="end">
                  {t}
                </TickLabel>
              ))}
              {layout.xTicks.map((t) => (
                <TickLabel key={t.text} x={t.x} y={plot.bottom + 18} anchor={t.x - plot.left < 16 ? "start" : "middle"}>
                  {t.text}
                </TickLabel>
              ))}
              {picked ? <line x1={picked.x} x2={picked.x} y1={plot.top} y2={plot.bottom} className="stroke-ink-3" strokeWidth={1} /> : null}
              {layout.series.map((s) => (
                <g key={s.key}>
                  <path d={s.path} fill="none" className={LINE[s.key]} strokeWidth={1.5} />
                  {s.points.map((p) => (
                    <ClaimMark key={p.day} kind={s.key} x={p.x} y={p.y} />
                  ))}
                  {s.points.length > 0 ? (
                    <text x={s.label.x} y={s.label.y} dy="0.32em" textAnchor={s.label.anchor} className={`${LABEL[s.key]} font-sans text-12 font-semibold tnum`}>
                      {s.label.text}
                    </text>
                  ) : null}
                </g>
              ))}
            </>
          ) : null}
        </svg>
      </div>
    </Figure>
  );
}
