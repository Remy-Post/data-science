// The geometry of the entity marks, in one place so the legend and the charts draw the same thing (DESIGN.md section 6).
// The three claim marks have equal area, about 56 square px: a circle 8.5px across, a square 7.5px, a diamond 10.6px
// corner to corner. The realized move is a 2px bar. A hollow bar (an outcome not confirmed by a filing) is 5px wide.

export type ClaimKind = "b0" | "v0" | "implied";

export const CIRCLE_DIAMETER = 8.5;
export const SQUARE_SIDE = 7.5;
export const DIAMOND_DIAGONAL = 10.6;
export const BAR_WIDTH = 2;
export const BAR_HOLLOW_WIDTH = 5;
/** How far a picked mark's ring stands off the mark's own outer edge. */
export const RING_GAP = 3;

const round = (n: number): number => Math.round(n * 100) / 100;

export type ClaimGeometry =
  | { shape: "circle"; cx: number; cy: number; r: number }
  | { shape: "rect"; x: number; y: number; width: number; height: number }
  | { shape: "path"; d: string };

/** The claim mark of `kind` centred at (x, y). */
export function claimGeometry(kind: ClaimKind, x: number, y: number): ClaimGeometry {
  if (kind === "b0") return { shape: "circle", cx: x, cy: y, r: CIRCLE_DIAMETER / 2 };
  if (kind === "v0") return { shape: "rect", x: round(x - SQUARE_SIDE / 2), y: round(y - SQUARE_SIDE / 2), width: SQUARE_SIDE, height: SQUARE_SIDE };
  const h = DIAMOND_DIAGONAL / 2;
  return { shape: "path", d: `M${round(x)} ${round(y - h)}L${round(x + h)} ${round(y)}L${round(x)} ${round(y + h)}L${round(x - h)} ${round(y)}Z` };
}

/** The radius of the ring around a picked mark: clear of the largest of the three (the diamond's tip). */
export const RING_RADIUS = DIAMOND_DIAGONAL / 2 + RING_GAP;

/** The area of a claim mark in square px, for the test that keeps them equal. */
export function claimArea(kind: ClaimKind): number {
  if (kind === "b0") return Math.PI * (CIRCLE_DIAMETER / 2) ** 2;
  if (kind === "v0") return SQUARE_SIDE ** 2;
  return DIAMOND_DIAGONAL ** 2 / 2;
}
