import { cx } from "../lib/cx";

export type MarkKind = "b0" | "v0" | "implied" | "real";

/** What each mark means; the label next to it says the same in words, so the mark itself is hidden from screen readers. */
export const MARK_MEANING: Record<MarkKind, string> = {
  b0: "circle: baseline B0",
  v0: "square: model v0",
  implied: "diamond: options-implied move",
  real: "bar: realized move",
};

const COLOR: Record<MarkKind, string> = { b0: "text-b0", v0: "text-v0", implied: "text-implied", real: "text-real" };

/** The shape that repeats each entity's colour, so nothing depends on hue alone: circle, square, diamond, bar. */
export function Mark({ kind, className }: { kind: MarkKind; className?: string }) {
  return (
    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden className={cx("shrink-0", COLOR[kind], className)}>
      {kind === "b0" && <circle cx="6" cy="6" r="5" fill="currentColor" />}
      {kind === "v0" && <rect x="1.5" y="1.5" width="9" height="9" fill="currentColor" />}
      {kind === "implied" && <path d="M6 0.5 11.5 6 6 11.5 0.5 6Z" fill="currentColor" />}
      {kind === "real" && <rect x="4.5" y="0.5" width="3" height="11" fill="currentColor" />}
    </svg>
  );
}
