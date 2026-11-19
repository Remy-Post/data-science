import { useId, useMemo } from "react";
import { formatCount, formatFixed } from "../lib/format";
import { EmptyState, Figure, RowHead, Table, type Column } from "../ui";
import { eventRows, type EventsPayload, type Split } from "./events";
import { TickLabel, sourceNote, useChartLabel } from "./parts";
import { SPLIT, layoutTimeSplit, reportsText, timeParts, fittedNote, timeSplitFinding, yearsText, type Part } from "./splitParts";
import { useChartWidth } from "./useChartWidth";

/** How each part is filled: two tones of ink for the parts that were used, a hatch for the years that are held back. */
const FILL: Record<Split, string> = { train: "fill-ink-2", val: "fill-ink-3", test: "" };

const columns = (): Column<Part>[] => [
  { id: "part", header: "Part", kind: "text", cell: (p) => <RowHead main={p.name} sub={[yearsText(p)]} /> },
  { id: "n", header: "Reports", kind: "num", strong: true, cell: (p) => formatCount(p.n) },
  { id: "share", header: "Share", kind: "num", cell: (p) => `${formatFixed(p.share, 1)}%` },
];

/**
 * The time split: one bar from the first year of the history to the last, cut where training ends and validation begins and where
 * validation ends and the test years begin, with the number of reports in each part. The bar's length is time (one scale, years
 * to pixels), so the sealed years are seen to be the newest and the validation years a short stretch between. The parts are named
 * in a short list under the bar because the two newest are too narrow to carry a label of their own.
 */
export function TimeSplit({ events, headingLevel = 2, fitted = null }: { events: EventsPayload; headingLevel?: 2 | 3; fitted?: { train: number; val: number } | null }) {
  const rows = useMemo(() => eventRows(events), [events]);
  const parts = useMemo(() => timeParts(rows), [rows]);
  const [ref, width, frame] = useChartWidth();
  const layout = useMemo(() => layoutTimeSplit(rows, width), [rows, width]);
  const title = timeSplitFinding(parts);
  const label = useChartLabel(title, "One bar from the first year of the history to the last. It is cut into the training years, the validation years and the sealed test years; the list under it gives each part's years and number of reports.");
  const hatch = useId();

  if (rows.length === 0) return <Figure state={<EmptyState title="There are no earnings reports to split.">The bar appears once earnings have been measured.</EmptyState>} />;

  const span = parts.length > 0 ? `${parts[0]?.firstYear} to ${parts[parts.length - 1]?.lastYear}` : "";
  return (
    <Figure
      title={title}
      headingLevel={headingLevel}
      subtitle={`One bar from ${span}, cut where each part begins. Its length is time, not the number of reports.`}
      source={sourceNote(
        <>
          Reports with a measured earnings-day move ({formatCount(rows.length)}), counted in the year the company reported. The cut-offs are the plan’s rule: training to the end of 2021, validation in 2022 and 2023, the final test from 2024.
          {fitted ? <> {fittedNote(fitted)}</> : null}
        </>,
        events.data_as_of,
        false,
      )}
      table={<Table caption="Reports in each part of the split" columns={columns()} rows={parts} rowKey={(p) => p.split} fit numCol="m" />}
    >
      <div ref={ref}>
        {label.description}
        <svg {...frame(layout.height)} role="img" {...label.svg} className="block">
          <defs>
            <pattern id={hatch} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <rect width="6" height="6" className="fill-bg" />
              <line x1="0" x2="0" y1="0" y2="6" className="stroke-ink-3" strokeWidth="2" />
            </pattern>
          </defs>
          {width > 0 ? (
            <>
              {layout.segments.map(({ part, x1, x2 }) => (
                <g key={part.split}>
                  <rect x={x1} y={layout.plot.y1} width={Math.max(0, x2 - x1)} height={layout.plot.y2 - layout.plot.y1} className={FILL[part.split]} fill={part.split === "test" ? `url(#${hatch})` : undefined} />
                  {/* The parts are separated by the page's own ground, not by a rule. */}
                  {part.split !== "train" ? <line x1={x1} x2={x1} y1={layout.plot.y1} y2={layout.plot.y2} className="stroke-bg" strokeWidth={2} /> : null}
                </g>
              ))}
              {layout.segments.filter((s) => s.part.split === "test").map(({ x1, x2 }) => (
                <rect key="test-edge" x={x1 + 0.75} y={layout.plot.y1 + 0.75} width={Math.max(0, x2 - x1 - 1.5)} height={layout.plot.y2 - layout.plot.y1 - 1.5} fill="none" className="stroke-ink-3" strokeWidth={1.5} />
              ))}
              <line x1={layout.plot.x1} x2={layout.plot.x2} y1={layout.plot.y2 + 0.5} y2={layout.plot.y2 + 0.5} className="stroke-hair-strong" strokeWidth={1} />
              {layout.ticks.map((t) => (
                <g key={t.year}>
                  <line x1={t.x} x2={t.x} y1={layout.plot.y2} y2={layout.plot.y2 + SPLIT.tick} className="stroke-hair-strong" strokeWidth={1} />
                  <TickLabel x={t.x} y={layout.plot.y2 + SPLIT.tick + 16} anchor={t.anchor}>
                    {t.year}
                  </TickLabel>
                </g>
              ))}
            </>
          ) : null}
        </svg>
        <ul className="mt-4 grid gap-3">
          {parts.map((p) => (
            <li key={p.split} className="flex items-start gap-3">
              <svg aria-hidden width="16" height="12" viewBox="0 0 16 12" className="mt-1 h-3 w-4 shrink-0">
                <rect width="16" height="12" className={FILL[p.split]} fill={p.split === "test" ? `url(#${hatch})` : undefined} />
                {p.split === "test" ? <rect x="0.75" y="0.75" width="14.5" height="10.5" fill="none" className="stroke-ink-3" strokeWidth="1.5" /> : null}
              </svg>
              <span className="block">
                <span className="block text-15 font-semibold">{p.name}</span>
                <span className="block text-13 text-ink-2">
                  {yearsText(p)}, {reportsText(p.n)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      </div>
    </Figure>
  );
}
