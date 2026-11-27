// Chart marks for the Live table: the dot strip drawn in each row, and the legend above the table.
import type { LiveEvent } from "../types";
import { pct } from "../format";

/**
 * The per-row dot strip on one shared 0..max scale; marks are positioned in percent of the strip width.
 * `max` is the same for every row (see stripMax in Live.tsx), so strips compare across rows; a larger value is
 * clamped to the strip's end rather than drawn outside it. Only the models B0 and v0 are drawn. SVG paints in
 * source order, so the realized mark sits on top where marks coincide. The marks alone say nothing to a screen
 * reader, so the numbers are repeated as text in `aria-label` and <title>.
 */
export function DotStrip({ event, max }: { event: LiveEvent; max: number }) {
  const x = (v: number) => `${Math.min(100, Math.max(0, (v / max) * 100))}%`;
  // `!= null` also catches undefined: a model that made no prediction for this report has no key.
  const b0 = event.predictions["B0"];
  const v0 = event.predictions["v0"];
  const parts = [
    b0 != null ? `B0 ${pct(b0)}` : null,
    v0 != null ? `v0 ${pct(v0)}` : null,
    event.implied != null ? `implied ${pct(event.implied)}` : null,
    event.realized != null ? `realized ${pct(event.realized)}` : null,
  ].filter((s): s is string => s !== null);
  const label = `${event.ticker}: ${parts.join(", ")}`;
  return (
    <svg className="strip" role="img" aria-label={label}>
      <title>{label}</title>
      <line className="strip-axis" x1="0" x2="100%" y1="50%" y2="50%" />
      <line className="strip-end" x1="0" x2="0" y1="20%" y2="80%" />
      <line className="strip-end" x1="100%" x2="100%" y1="20%" y2="80%" />
      {event.implied != null && <rect className="mk mk-implied" x={x(event.implied)} y="50%" />}
      {b0 != null && <circle className="mk mk-b0" cx={x(b0)} cy="50%" />}
      {v0 != null && <rect className="mk mk-v0" x={x(v0)} y="50%" />}
      {event.realized != null && <rect className="mk mk-real" x={x(event.realized)} y="50%" />}
    </svg>
  );
}

/**
 * Legend, once above the table. Shapes as well as colours tell the series apart. `scaleMax` is the shared strip
 * scale as a fraction; stripMax rounds it up to a whole percent, which is why it prints without decimals.
 */
export function Legend({ scaleMax }: { scaleMax: number }) {
  const items: { cls: string; label: string; shape: "circle" | "rect" }[] = [
    { cls: "mk-b0", label: "B0 (own past moves)", shape: "circle" },
    { cls: "mk-v0", label: "v0 (frozen model)", shape: "rect" },
    { cls: "mk-implied", label: "implied move (options)", shape: "rect" },
    { cls: "mk-real", label: "realized", shape: "rect" },
  ];
  return (
    <ul className="legend" aria-label="Legend">
      {items.map((it) => (
        <li key={it.cls}>
          <svg className="legend-mark" aria-hidden="true">
            {it.shape === "circle" ? (
              <circle className={`mk ${it.cls}`} cx="50%" cy="50%" />
            ) : (
              <rect className={`mk ${it.cls}`} x="50%" y="50%" />
            )}
          </svg>
          {it.label}
        </li>
      ))}
      <li className="legend-scale">Strips run from 0 to {(scaleMax * 100).toFixed(0)}%</li>
    </ul>
  );
}
