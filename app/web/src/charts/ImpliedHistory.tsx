import { useMemo } from "react";
import { plainCompanyName } from "../lib/companyName";
import { useCurrentYear } from "../lib/clock";
import { formatDayIn, formatFixed } from "../lib/format";
import { claimGeometry } from "../lib/markShape";
import { EmptyState, Figure, RowHead, Table, type Column } from "../ui";
import { impliedFinding } from "./findings";
import { HGrid, HaloText, TickLabel, sourceNote, useChartLabel } from "./parts";
import { ClaimMark } from "./marks";
import { Readout } from "./Readout";
import { historyHit, historyPoints, impliedStat, layoutHistory, releaseOf, reportOf, type CompanyPayload, type HistPoint, type Release } from "./history";
import { tickDecimalsOf, tickText } from "./geometry";
import { useChartWidth } from "./useChartWidth";
import { useMinWidth } from "./useMinWidth";
import { usePick } from "./usePick";

const dash = "–";
const perDay = (v: number): string => `${formatFixed(v, 1)}% a day`;
/** What the readout says of the move to expiry: with one session to go it is the same number as the move a day, so it is said in words. */
const expiryText = (raw: number, dte: number): string => (dte === 1 ? "; the nearest expiry is one trading day away" : `, ${formatFixed(raw, 1)}% over the ${dte} trading days to expiry`);

function pointReadout(p: HistPoint, release: Release | null, year: number) {
  const isReport = release?.releaseIndex === p.index;
  return (
    <div className="grid">
      <p className="text-15 font-semibold">{formatDayIn(p.session, year)}</p>
      <p className="text-13 text-ink-2">{isReport ? `${release.text}.` : release?.reactionIndex === p.index ? "The first trading day after the report." : " "}</p>
      <p className="max-w-measure-13 text-13 text-pretty">
        {p.value === null ? (
          <span className="text-ink-2">{p.reason ?? "No value."}</span>
        ) : (
          <>
            <span className="font-semibold tnum">{perDay(p.value)}</span>
            {p.raw !== null && p.dte !== null ? <span className="text-ink-2">{expiryText(p.raw, p.dte)}</span> : null}
          </>
        )}
      </p>
      {p.theo ? <p className="text-12 text-ink-3">From Cboe's theoretical values, not quotes.</p> : null}
    </div>
  );
}

const columns = (release: Release | null, year: number): Column<HistPoint>[] => [
  { id: "session", header: "Day", kind: "text", cell: (p) => <RowHead main={formatDayIn(p.session, year)} sub={[release?.releaseIndex === p.index ? release.text : null, p.theo ? "theoretical values" : null, p.value === null ? p.reason : null]} /> },
  { id: "day", header: "A day", kind: "num", strong: true, cell: (p) => (p.value === null ? dash : `${formatFixed(p.value, 1)}%`) },
  { id: "expiry", header: "To expiry", kind: "num", cell: (p) => (p.raw === null ? dash : `${formatFixed(p.raw, 1)}%`) },
  { id: "dte", header: "Trading days to expiry", kind: "num", cell: (p) => (p.dte === null ? dash : String(p.dte)) },
];

/**
 * Chart 9, one company's implied history: how much did options price in each day, and what happened at the report? The
 * implied move per trading day by session, from zero; the report is a vertical hairline; a missing value is a gap.
 */
export function ImpliedHistory({ company, headingLevel = 2 }: { company: CompanyPayload; headingLevel?: 2 | 3 }) {
  const history = company.implied_history;
  const sessions = useMemo(() => history?.sessions ?? [], [history]);
  const points = useMemo(() => (history ? historyPoints(history) : []), [history]);
  const release = useMemo(() => releaseOf(reportOf(company), sessions), [company, sessions]);
  const stat = useMemo(() => impliedStat(points, release), [points, release]);
  const year = useCurrentYear();
  const title = impliedFinding(stat, year);
  const [ref, width] = useChartWidth();
  const phone = !useMinWidth(480);
  const layout = useMemo(() => layoutHistory(points, sessions, release, width, phone), [points, sessions, release, width, phone]);
  // Opens on the latest session, so the band is never an empty slot.
  const { index, bind } = usePick({ count: points.length, locate: (x, y) => historyHit(layout, x, y), initial: points.length - 1, keep: true });
  const label = useChartLabel(title, "A line of the implied move per trading day, day by day, from zero, with the company's report marked. The arrow keys move between trading days.");
  const readouts = useMemo(() => points.map((p) => <div key={p.session}>{pointReadout(p, release, year)}</div>), [points, release, year]);

  if (stat.kind === "none") return <Figure state={<EmptyState title={`${plainCompanyName(company.company) || "This company"} has no options prices in the data yet.`}>The history starts with the first option snapshot taken after a close.</EmptyState>} />;

  const { plot } = layout;
  const picked = index === null ? null : layout.points[index];
  const decimals = tickDecimalsOf(layout.yTicks);
  const hasGap = points.some((p) => p.value === null);
  return (
    <Figure
      headingLevel={headingLevel}
      title={title}
      subtitle={`The implied move per trading day, after each close, from zero.${release?.releaseIndex != null ? " The dashed line is the company's report." : release?.upcoming ? ` The company reports on ${formatDayIn(company.upcoming[0]?.report_date, year)}, after the last trading day shown.` : ""}`}
      source={sourceNote(
        `Implied move per trading day, in percent: the at\u2011the\u2011money straddle price over the forward price, to the nearest expiry, divided by the square root of the trading days to it${hasGap ? "; a gap is a trading day with no usable value" : ""}.`,
        // The day the chart itself reaches: the option snapshots can be a day ahead of the price files the company payload is dated by.
        points[points.length - 1]?.session ?? company.data_as_of,
        false,
      )}
      table={<Table caption="Implied move per trading day, in percent" columns={columns(release, year)} rows={points} rowKey={(p) => p.session} fit numCol="m" />}
    >
      <Readout noun="a trading day" plural="trading days" items={readouts} index={index} />
      <div ref={ref} className="mt-4">
        {label.description}
        <svg width={width || "100%"} height={layout.height} role="group" {...label.svg} className="block select-none" {...bind}>
          {width > 0 ? (
            <>
              <TickLabel x={0} y={12} anchor="start">
                Implied move a day, percent
              </TickLabel>
              <HGrid ys={layout.yTicks.map((t) => layout.y(t))} left={plot.left} right={plot.right} />
              <line x1={plot.left} x2={plot.right} y1={plot.bottom} y2={plot.bottom} className="stroke-hair-strong" strokeWidth={1} />
              {[0, ...layout.yTicks].map((t) => (
                <TickLabel key={t} x={plot.left - 6} y={layout.y(t) + 4} anchor="end">
                  {tickText(t, decimals)}
                </TickLabel>
              ))}
              {layout.xs.map((x) => (
                <line key={x} x1={x} x2={x} y1={plot.bottom} y2={plot.bottom + 4} className="stroke-hair-strong" strokeWidth={1} />
              ))}
              {layout.xTicks.map((t) => (
                <TickLabel key={t.text} x={t.x} y={plot.bottom + 20}>
                  {t.text}
                </TickLabel>
              ))}
              <TickLabel x={(plot.left + plot.right) / 2} y={plot.bottom + 42}>
                Trading days
              </TickLabel>
              {layout.marker ? (
                <g>
                  <line x1={layout.marker.x} x2={layout.marker.x} y1={plot.top - 16} y2={plot.bottom} className="stroke-ink" strokeWidth={1} strokeDasharray="3 3" />
                  <HaloText x={layout.marker.x + (layout.marker.anchor === "start" ? 6 : -6)} y={plot.top - 10} anchor={layout.marker.anchor} className="fill-ink-2 font-sans text-12 font-semibold">
                    {layout.marker.text}
                  </HaloText>
                </g>
              ) : null}
              {/* The pick is the ring on its point and a short tick across the axis: no full-height line, so it is never read as the report marker. */}
              {picked ? <line x1={picked.x} x2={picked.x} y1={plot.bottom - 4} y2={plot.bottom + 8} className="stroke-ink" strokeWidth={2} /> : null}
              <path d={layout.path} fill="none" className="stroke-implied" strokeWidth={1.5} strokeLinejoin="round" />
              {layout.points.map((p) => {
                if (p.y === null) return null;
                // A value from Cboe's theoretical values is a hollow diamond: the same size and place, drawn as an outline.
                const geometry = claimGeometry("implied", p.x, p.y);
                return p.theo && geometry.shape === "path" ? <path key={p.session} d={geometry.d} className="fill-bg stroke-implied" strokeWidth={1.5} /> : <ClaimMark key={p.session} kind="implied" x={p.x} y={p.y} picked={picked?.index === p.index} />;
              })}
              {picked?.y != null && picked.theo ? <circle cx={picked.x} cy={picked.y} r={9} fill="none" className="stroke-ink" strokeWidth={1.5} /> : null}
            </>
          ) : null}
        </svg>
      </div>
    </Figure>
  );
}

