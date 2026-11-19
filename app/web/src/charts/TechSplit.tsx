import { useMemo } from "react";
import { formatCount, formatFixed } from "../lib/format";
import { EmptyState, Figure, RowHead, Table, type Column } from "../ui";
import { eventRows, type EventsPayload } from "./events";
import { techFinding } from "./findings";
import { HGrid, HaloText, TickLabel, sourceNote, useChartLabel } from "./parts";
import { Readout } from "./Readout";
import { layoutTech, techGroups, techHit, techStats, techUpper, type Group } from "./tech";
import { useChartWidth } from "./useChartWidth";
import { usePick } from "./usePick";

const dash = "–";

const summaryColumns = (): Column<Group>[] => [
  { id: "group", header: "Group", kind: "text", cell: (g) => <RowHead main={g.name} sub={[`${formatCount(g.n)} reports`]} /> },
  { id: "median", header: "Median", kind: "num", strong: true, cell: (g) => (g.median === null ? dash : formatFixed(g.median, 1)) },
  { id: "p90", header: "90th percentile", kind: "num", cell: (g) => (g.p90 === null ? dash : formatFixed(g.p90, 1)) },
];

/** One row of the bins table: a 1-point bin and how many reports of each group fall in it. */
type BinRow = { label: string; tech: number; non: number };

function binRows(groups: readonly Group[], upper: number): BinRow[] {
  const [tech, non] = groups;
  const rows: BinRow[] = Array.from({ length: upper }, (_, b) => ({ label: `${b} to ${b + 1}`, tech: tech?.counts[b] ?? 0, non: non?.counts[b] ?? 0 }));
  rows.push({ label: `${upper} or more`, tech: tech?.over ?? 0, non: non?.over ?? 0 });
  return rows;
}

const binColumns = (): Column<BinRow>[] => [
  { id: "bin", header: "Move, points", kind: "text", nowrap: true, cell: (r) => r.label },
  { id: "tech", header: "Technology", kind: "num", cell: (r) => formatCount(r.tech) },
  { id: "non", header: "Non‑technology", kind: "num", cell: (r) => formatCount(r.non) },
];

/**
 * Chart 6, technology against the rest: do technology names move more? One histogram per group of the size of the
 * earnings-day move, 1-point bins, on one x axis; a bar is the share of its own group's reports. The median is the ink tick,
 * the 90th percentile the lighter one. All years: it describes moves and claims nothing about a model.
 */
export function TechSplit({ events, headingLevel = 2 }: { events: EventsPayload; headingLevel?: 2 | 3 }) {
  const rows = useMemo(() => eventRows(events), [events]);
  const [ref, width] = useChartWidth();
  const layout = useMemo(() => layoutTech(rows, width), [rows, width]);
  const stats = useMemo(() => techStats(rows), [rows]);
  const title = techFinding(stats.tech, stats.non);
  // No bar is picked at rest (a default pick would sit on the median tick and read as a bug): the band states the two medians instead.
  const { index, bind } = usePick({ count: layout.upper * 2, locate: (x, y) => techHit(layout, x, y), keep: true });
  const label = useChartLabel(title, "Two histograms of the size of the earnings-day move, technology above, the rest below, on one axis. Each bar is the share of its group's reports in a 1-point bin. The arrow keys move between bins.");
  const readouts = useMemo(
    () =>
      layout.groups.flatMap((g) =>
        g.counts.map((count, b) => (
          <div key={`${g.key}${b}`} className="grid">
            <p className="text-15 font-semibold">{g.name}</p>
            <p className="text-13 text-ink-2">Moves of {b} to {b + 1} points</p>
            <p className="text-13">
              {formatCount(count)} of {formatCount(g.n)} reports, {formatFixed(g.shares[b] ?? 0, 1)}%
            </p>
          </div>
        )),
      ),
    [layout.groups],
  );
  const tableGroups = useMemo(() => techGroups(rows, techUpper(rows)), [rows]);

  if (rows.length === 0) return <Figure state={<EmptyState title="There are no earnings reports to compare.">Reports appear here once earnings have been measured.</EmptyState>} />;

  const { plot } = layout;
  const pickedRow = index === null ? null : Math.floor(index / layout.upper);
  const pickedBin = index === null ? null : index % layout.upper;
  const over = layout.groups.map((g) => g.over);
  return (
    <Figure
      title={title}
      headingLevel={headingLevel}
      subtitle="Each bar is the share of a group's reports whose move falls in a 1-point step. The ink tick is the median, the lighter one the 90th percentile: one report in ten moves more."
      source={sourceNote(
        <>
          Absolute adjusted close-to-close move on the reaction day, in percentage points, all years ({formatCount(rows.length)} reports). A company counts as technology by its Nasdaq‑100 sector as of May 2026, applied to every year. {over[0] === 0 && over[1] === 0 ? "" : `${formatCount(over[0] ?? 0)} technology and ${formatCount(over[1] ?? 0)} non‑technology reports moved ${layout.upper} points or more and are off the right edge.`}
        </>,
        events.data_as_of,
        false,
      )}
      table={
        <div className="grid gap-8">
          <div>
            <p className="mb-3 text-15 font-semibold">Median and 90th percentile, in percentage points</p>
            <Table caption="Median and 90th percentile of the move, by group" columns={summaryColumns()} rows={tableGroups} rowKey={(g) => g.key} fit numCol="l" />
          </div>
          <div>
            <p className="mb-3 text-15 font-semibold">Reports in each 1-point bin</p>
            <Table caption="Reports in each 1-point bin of the move, by group" columns={binColumns()} rows={binRows(tableGroups, layout.upper)} rowKey={(r) => r.label} fit numCol="l" />
          </div>
        </div>
      }
    >
      <Readout
        noun="a bar"
        plural="bars"
        action="read it"
        items={readouts}
        index={index}
        rest={
          <div className="grid text-13">
            {layout.groups.map((g) => (
              <p key={g.key}>
                <span className="font-semibold">{g.name}</span>
                <span className="text-ink-2">: median {g.median === null ? dash : `${formatFixed(g.median, 1)}%`}, 90th percentile {g.p90 === null ? dash : `${formatFixed(g.p90, 1)}%`}.</span>
              </p>
            ))}
          </div>
        }
      />
      <div ref={ref} className="mt-4">
        {label.description}
        <svg width={width || "100%"} height={layout.height} role="group" {...label.svg} className="block select-none" {...bind}>
          {width > 0 ? (
            <>
              <TickLabel x={0} y={12} anchor="start">
                Share of the group's reports, %
              </TickLabel>
              {layout.rows.map((r, ri) => (
                <g key={r.group.key}>
                  <text x={plot.left} y={r.top + 14} className="fill-ink font-sans text-13 font-semibold">
                    {r.group.name}, {formatCount(r.group.n)} reports
                  </text>
                  <HGrid ys={layout.shareTicks.map((t) => r.barsBottom - (t / layout.shareMax) * (r.barsBottom - r.barsTop))} left={plot.left} right={plot.right} />
                  {[0, ...layout.shareTicks].map((t) => (
                    <TickLabel key={t} x={plot.left - 6} y={r.barsBottom - (t / layout.shareMax) * (r.barsBottom - r.barsTop) + 4} anchor="end">
                      {t}
                    </TickLabel>
                  ))}
                  <line x1={plot.left} x2={plot.right} y1={r.barsBottom} y2={r.barsBottom} className="stroke-hair-strong" strokeWidth={1} />
                  {r.bars.map((b) => (
                    <rect key={b.bin} x={b.x} y={b.y} width={b.width} height={b.height} className={pickedRow === ri && pickedBin === b.bin ? "fill-ink" : "fill-bar"} />
                  ))}
                  {pickedRow === ri && pickedBin !== null ? <rect x={layout.x(pickedBin)} y={r.barsTop - 2} width={layout.x(pickedBin + 1) - layout.x(pickedBin)} height={r.barsBottom - r.barsTop + 4} fill="none" className="stroke-ink" strokeWidth={1.5} /> : null}
                  {r.p90 ? (
                    <g>
                      <line x1={r.p90.x} x2={r.p90.x} y1={r.p90.y + 6} y2={r.p90.stemEnd} className="stroke-ink-3" strokeWidth={1.5} />
                      <circle cx={r.p90.x} cy={r.p90.stemEnd} r={3} className="fill-ink-3" />
                      <HaloText x={r.p90.labelX} y={r.p90.y} anchor={r.p90.anchor} className="fill-ink-2 font-sans text-12 font-semibold tnum">
                        {r.p90.text}
                      </HaloText>
                    </g>
                  ) : null}
                  {r.median ? (
                    <g>
                      <line x1={r.median.x} x2={r.median.x} y1={r.median.y + 6} y2={r.median.stemEnd} className="stroke-ink" strokeWidth={2} />
                      <circle cx={r.median.x} cy={r.median.stemEnd} r={3.5} className="fill-ink" />
                      <HaloText x={r.median.labelX} y={r.median.y} anchor={r.median.anchor} className="fill-ink font-sans text-12 font-semibold tnum">
                        {r.median.text}
                      </HaloText>
                    </g>
                  ) : null}
                </g>
              ))}
              <line x1={plot.left} x2={plot.right} y1={layout.axisY} y2={layout.axisY} className="stroke-hair-strong" strokeWidth={1} />
              {[0, ...layout.xTicks].map((t) => (
                <g key={t}>
                  <line x1={layout.x(t)} x2={layout.x(t)} y1={layout.axisY} y2={layout.axisY + 4} className="stroke-hair-strong" strokeWidth={1} />
                  <TickLabel x={layout.x(t)} y={layout.axisY + 18} anchor={t === 0 ? "start" : "middle"}>
                    {t}
                  </TickLabel>
                </g>
              ))}
              <TickLabel x={(plot.left + plot.right) / 2} y={layout.axisY + 38}>
                Size of the move, percentage points
              </TickLabel>
            </>
          ) : null}
        </svg>
      </div>
    </Figure>
  );
}

