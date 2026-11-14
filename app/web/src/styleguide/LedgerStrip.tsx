import { Group } from "@visx/group";
import { scaleLinear } from "@visx/scale";
import { AxisBottom } from "@visx/axis";
import { useElementWidth } from "../lib/useElementWidth";
import { formatDay, formatFixed } from "../lib/format";
import { Mark } from "../ui";
import { axisMax, type LedgerRow } from "./ledger";

const MARGIN = { top: 8, right: 16, bottom: 56, left: 56 };
// Row height and the three claim lanes (docs/v1/CHARTS.md section 1): rows are 36px; B0 sits 8px above the row's
// centre line, v0 on it, options 8px below, at every width. The marks are 8px, so the lanes never touch and the
// claims can never hide one another. The realized bar is drawn last, with no outline: a claim that ties it shows on
// both sides of the bar.
const ROW = 36;
const LANE = 8;

/** x position of a value: the one scale the strip's marks, ticks and gridlines all use. */
export function ledgerScale(rows: readonly LedgerRow[], innerWidth: number) {
  return scaleLinear<number>({ domain: [0, axisMax(rows)], range: [0, innerWidth] });
}

/** A dot strip for the styleguide: per report, what each source predicted and the realized move, on one zero-based axis. */
export function LedgerStrip({ rows }: { rows: readonly LedgerRow[] }) {
  const [ref, width] = useElementWidth<HTMLDivElement>();
  const innerWidth = Math.max(0, width - MARGIN.left - MARGIN.right);
  const innerHeight = rows.length * ROW;
  const height = MARGIN.top + innerHeight + MARGIN.bottom;
  const x = ledgerScale(rows, innerWidth);
  const ticks = x.ticks(3);
  const summary = rows
    .map((r) => `${r.ticker}: baseline ${formatFixed(r.b0)}, model ${formatFixed(r.v0)}, options ${formatFixed(r.options)}, realized ${formatFixed(r.realized)}`)
    .join("; ");

  return (
    <div>
      <ul className="grid grid-cols-2 gap-x-6 gap-y-1 text-13 text-ink-2 md:flex md:flex-wrap">
        <li className="flex items-center gap-2"><Mark kind="b0" />Baseline B0</li>
        <li className="flex items-center gap-2"><Mark kind="v0" />Model v0</li>
        <li className="flex items-center gap-2"><Mark kind="implied" />Options</li>
        <li className="flex items-center gap-2"><Mark kind="real" />Realized move</li>
      </ul>
      <div ref={ref} className="mt-4">
        <svg width={width || "100%"} height={height} role="img" aria-label={`Predicted and realized moves in percentage points. ${summary}.`}>
          {width > 0 && (
            <Group left={MARGIN.left} top={MARGIN.top}>
              {ticks.map((t) => (
                <line key={t} x1={x(t)} x2={x(t)} y1={0} y2={innerHeight} className="stroke-hair" strokeWidth={1} />
              ))}
              {rows.map((r, i) => {
                const cy = i * ROW + ROW / 2;
                const values = [r.b0, r.v0, r.options, r.realized];
                return (
                  <Group key={r.ticker}>
                    <text x={-MARGIN.left + 0} y={cy} dy="0.32em" className="fill-ink font-mono text-13 font-medium">
                      {r.ticker}
                    </text>
                    <line x1={x(Math.min(...values))} x2={x(Math.max(...values))} y1={cy} y2={cy} className="stroke-hair-strong" strokeWidth={1} />
                    <circle cx={x(r.b0)} cy={cy - LANE} r={4} className="fill-b0 stroke-bg" strokeWidth={1} />
                    <rect x={x(r.v0) - 4} y={cy - 4} width={8} height={8} className="fill-v0 stroke-bg" strokeWidth={1} />
                    <path
                      d={`M${x(r.options)} ${cy + LANE - 4}L${x(r.options) + 4} ${cy + LANE}L${x(r.options)} ${cy + LANE + 4}L${x(r.options) - 4} ${cy + LANE}Z`}
                      className="fill-implied stroke-bg"
                      strokeWidth={1}
                    />
                    {/* The outcome spans the three lanes and is drawn last, with no outline. */}
                    <rect x={x(r.realized) - 1.5} y={cy - 12} width={3} height={24} className="fill-real" />
                    <title>{`${r.ticker}, ${formatDay(r.date)}, ${r.session}`}</title>
                  </Group>
                );
              })}
              <AxisBottom
                top={innerHeight}
                scale={x}
                tickValues={ticks}
                tickFormat={(v) => String(v)}
                hideAxisLine={false}
                axisLineClassName="stroke-hair-strong"
                hideTicks
                tickLabelProps={() => ({ className: "fill-ink-3 font-sans text-12", textAnchor: "middle" })}
                label="Percentage points"
                labelClassName="fill-ink-3 font-sans text-12"
                labelOffset={12}
              />
            </Group>
          )}
        </svg>
      </div>
    </div>
  );
}
