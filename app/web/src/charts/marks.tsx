import type { ModelKey } from "./types";

// The entity marks (DESIGN.md section 6): B0 a blue circle, v0 a vermillion square, options a green diamond, each
// 8px with a 1px outline in the ground colour; the realized move a 2px bar with no outline. Set as SVG attributes and
// classes only: nothing here writes a style string, so it runs under the production CSP.

export const MARK_SIZE = 8;
const HALF = MARK_SIZE / 2;

const FILL: Record<ModelKey, string> = { B0: "fill-b0 stroke-bg", v0: "fill-v0 stroke-bg", implied: "fill-implied stroke-bg" };

/** The geometry of a claim mark at (x, y): a circle, a square or a diamond, each MARK_SIZE across. */
export function claimShape(key: ModelKey, x: number, y: number): { shape: "circle"; cx: number; cy: number; r: number } | { shape: "rect"; x: number; y: number; width: number; height: number } | { shape: "path"; d: string } {
  if (key === "B0") return { shape: "circle", cx: x, cy: y, r: HALF };
  if (key === "v0") return { shape: "rect", x: x - HALF, y: y - HALF, width: MARK_SIZE, height: MARK_SIZE };
  const r = (n: number) => Math.round(n * 100) / 100;
  return { shape: "path", d: `M${r(x)} ${r(y - HALF)}L${r(x + HALF)} ${r(y)}L${r(x)} ${r(y + HALF)}L${r(x - HALF)} ${r(y)}Z` };
}

export function ClaimMark({ kind, x, y }: { kind: ModelKey; x: number; y: number }) {
  const s = claimShape(kind, x, y);
  const common = { className: FILL[kind], strokeWidth: 1 };
  if (s.shape === "circle") return <circle cx={s.cx} cy={s.cy} r={s.r} {...common} />;
  if (s.shape === "rect") return <rect x={s.x} y={s.y} width={s.width} height={s.height} {...common} />;
  return <path d={s.d} {...common} />;
}

export const BAR_WIDTH = 2;
/** An unconfirmed outcome is an outline: the same bar, hollow, wide enough (4px) to show it. */
export const BAR_HOLLOW_WIDTH = 4;

/** The realized move: a 2px bar from y1 to y2, no outline; hollow (outlined, not filled) when the report day is not confirmed. */
export function OutcomeBar({ x, y1, y2, confirmed = true }: { x: number; y1: number; y2: number; confirmed?: boolean }) {
  return confirmed ? (
    <rect x={x - BAR_WIDTH / 2} y={y1} width={BAR_WIDTH} height={y2 - y1} className="fill-real" />
  ) : (
    <rect x={x - BAR_HOLLOW_WIDTH / 2 + 0.5} y={y1 + 0.5} width={BAR_HOLLOW_WIDTH - 1} height={y2 - y1 - 1} className="fill-bg stroke-real" strokeWidth={1} />
  );
}

/** An ink dot with a ground outline (the validation chart's mark). */
export function InkDot({ x, y }: { x: number; y: number }) {
  return <circle cx={x} cy={y} r={MARK_SIZE / 2} className="fill-ink stroke-bg" strokeWidth={1} />;
}
