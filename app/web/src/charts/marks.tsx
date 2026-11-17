import { BAR_HOLLOW_WIDTH, BAR_WIDTH, RING_RADIUS, claimGeometry, type ClaimKind } from "../lib/markShape";
import { MODELS, type ModelKey } from "./types";

// The entity marks (DESIGN.md section 6): B0 a blue circle, v0 a vermillion square, options a green diamond, all of equal
// area with a 1px outline in the ground colour; the realized move a 2px bar with no outline, drawn last. The geometry is
// shared with the legend (lib/markShape.ts). Set as SVG attributes and classes only: nothing here writes a style string,
// so it runs under the production CSP.

const FILL: Record<ClaimKind, string> = { b0: "fill-b0 stroke-bg", v0: "fill-v0 stroke-bg", implied: "fill-implied stroke-bg" };

/** A claim mark at (x, y); with `picked`, ringed in ink so the pick shows at any size. */
export function ClaimMark({ kind, x, y, picked = false }: { kind: ModelKey; x: number; y: number; picked?: boolean }) {
  const claim = claimGeometry(MODELS[kind].mark as ClaimKind, x, y);
  const common = { className: FILL[MODELS[kind].mark as ClaimKind], strokeWidth: 1 };
  return (
    <>
      {picked ? <circle cx={x} cy={y} r={RING_RADIUS} fill="none" className="stroke-ink" strokeWidth={1.5} /> : null}
      {claim.shape === "circle" ? <circle cx={claim.cx} cy={claim.cy} r={claim.r} {...common} /> : null}
      {claim.shape === "rect" ? <rect x={claim.x} y={claim.y} width={claim.width} height={claim.height} {...common} /> : null}
      {claim.shape === "path" ? <path d={claim.d} {...common} /> : null}
    </>
  );
}

/** The realized move: a 2px bar from y1 to y2, no outline; a hollow 5px-wide bar when the report day is not confirmed. */
export function OutcomeBar({ x, y1, y2, confirmed = true, picked = false }: { x: number; y1: number; y2: number; confirmed?: boolean; picked?: boolean }) {
  return (
    <>
      {picked ? <rect x={x - BAR_HOLLOW_WIDTH / 2 - 3} y={y1 - 3} width={BAR_HOLLOW_WIDTH + 6} height={y2 - y1 + 6} fill="none" className="stroke-ink" strokeWidth={1.5} /> : null}
      {confirmed ? (
        <rect x={x - BAR_WIDTH / 2} y={y1} width={BAR_WIDTH} height={y2 - y1} className="fill-real" />
      ) : (
        <rect x={x - BAR_HOLLOW_WIDTH / 2 + 0.5} y={y1 + 0.5} width={BAR_HOLLOW_WIDTH - 1} height={y2 - y1 - 1} className="fill-bg stroke-real" strokeWidth={1} />
      )}
    </>
  );
}

/** An ink dot with a ground outline (the validation chart's mark), the circle's size. */
export function InkDot({ x, y, picked = false }: { x: number; y: number; picked?: boolean }) {
  const { r } = claimGeometry("b0", x, y) as { r: number };
  return (
    <>
      {picked ? <circle cx={x} cy={y} r={RING_RADIUS} fill="none" className="stroke-ink" strokeWidth={1.5} /> : null}
      <circle cx={x} cy={y} r={r} className="fill-ink stroke-bg" strokeWidth={1} />
    </>
  );
}
