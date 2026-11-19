import { cx } from "../lib/cx";
import { BAR_WIDTH, claimGeometry } from "../lib/markShape";

export type MarkKind = "b0" | "v0" | "implied" | "real";

/** What each mark means; the label next to it says the same in words, so the mark itself is hidden from screen readers. */
export const MARK_MEANING: Record<MarkKind, string> = {
  b0: "circle: baseline B0",
  v0: "square: model v0",
  implied: "diamond: options-implied move",
  real: "bar: realized move",
};

const COLOR: Record<MarkKind, string> = { b0: "text-b0", v0: "text-v0", implied: "text-implied", real: "text-real" };

/**
 * The shape that repeats each entity's colour, so nothing depends on hue alone: circle, square, diamond, bar. The same
 * geometry the charts draw (lib/markShape.ts), centred in a 12px box.
 */
/** `inSvg`: the mark is drawn inside a chart's svg, in its units, so it takes no CSS size (that would size it in page rem). */
export function Mark({ kind, className, inSvg = false }: { kind: MarkKind; className?: string; inSvg?: boolean }) {
  const claim = kind === "real" ? null : claimGeometry(kind, 6, 6);
  return (
    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden className={cx("shrink-0", !inSvg && "size-3", COLOR[kind], className)}>
      {claim?.shape === "circle" && <circle cx={claim.cx} cy={claim.cy} r={claim.r} fill="currentColor" />}
      {claim?.shape === "rect" && <rect x={claim.x} y={claim.y} width={claim.width} height={claim.height} fill="currentColor" />}
      {claim?.shape === "path" && <path d={claim.d} fill="currentColor" />}
      {kind === "real" && <rect x={6 - BAR_WIDTH / 2} y="0" width={BAR_WIDTH} height="12" fill="currentColor" />}
    </svg>
  );
}
