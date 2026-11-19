import type { ReactNode } from "react";
import { cx } from "../lib/cx";

type SkeletonProps = {
  /** Text lines to stand in for (each keeps the body line height; the last is shorter). */
  lines?: number;
  /** A block of a given height instead of lines, for a region with no structure of its own. Use a height from the spacing scale, such as `h-28`. */
  blockClassName?: string;
  /** What is loading, for screen readers. */
  label?: string;
  className?: string;
};

/** A flat placeholder that matches the layout it stands in for. It does not animate. */
export function Skeleton({ lines = 3, blockClassName, label = "Loading", className }: SkeletonProps) {
  return (
    <div role="status" className={className}>
      <span className="sr-only">{label}</span>
      {blockClassName ? (
        <div aria-hidden className={cx("w-full rounded-control border border-hair bg-surface", blockClassName)} />
      ) : (
        Array.from({ length: lines }, (_, i) => (
          <p key={i} aria-hidden className={cx("text-17", i === lines - 1 && lines > 1 ? "w-3/5" : "w-full")}>
            <span className="skeleton-bar w-full">&nbsp;</span>
          </p>
        ))
      )}
    </div>
  );
}

/**
 * The skeleton of a dot-strip chart: the same rows, the same axis and the same height as the finished chart
 * (8 px top, 36 px a row, 56 px for the axis), drawn in hairlines and flat bars.
 */
export function ChartSkeleton({ rows = 4, label = "Loading the chart" }: { rows?: number; label?: string }) {
  return (
    <div role="status">
      <span className="sr-only">{label}</span>
      <div aria-hidden className="pb-2 pt-2">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className="mb-1 flex h-8 items-center gap-2 pr-4">
            <span className="skeleton-bar h-3 w-12" />
            <span className="flex h-px flex-1 items-center justify-around bg-hair-strong">
              <span className="size-2 rounded-full bg-hair-strong" />
              <span className="size-2 bg-hair-strong" />
            </span>
          </div>
        ))}
        <div className="flex gap-2 pr-4">
          <span className="w-12 shrink-0" />
          <div className="flex h-12 flex-1 items-start justify-between border-t border-hair-strong pt-2">
            {[0, 1, 2, 3].map((i) => (
              <span key={i} className="skeleton-bar h-3 w-6" />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The skeleton of a sentence that arrives later, for a place where it sits inside a paragraph (a page's lede): a flat bar the
 * shape of text. `like` is a sentence of the usual length, set in the bar's own colour so only the bar shows; made of the same
 * letters as a real sentence, it wraps onto as many lines as the real one will at this width, and the page below does not move
 * when it arrives (blanks such as "x" are wider than real text and wrap differently). Hidden from assistive technology, which
 * hears the label. Made of spans, so it can sit inside a <p>.
 */
export function TextSkeleton({ like, label }: { like: string; label: string }) {
  return (
    <span role="status">
      <span className="sr-only">{label}</span>
      <span aria-hidden className="bg-hair box-decoration-clone text-hair select-none">
        {like}
      </span>
    </span>
  );
}

/**
 * A sentence that takes the place of a skeleton (a failure, or a line that says the data is not there) without pulling the page up. The
 * skeleton held the room of a sentence of the usual length; `room` is that sentence, laid out invisibly in the same cell, so the box stays as
 * tall as the longer of the two. Made of spans, so it can sit inside a <p>. Hidden from assistive technology: only `children` are read.
 */
export function HeldText({ room, children }: { room: string; children: ReactNode }) {
  return (
    <span className="grid">
      <span aria-hidden className="invisible col-start-1 row-start-1 select-none">
        {room}
      </span>
      <span className="col-start-1 row-start-1">{children}</span>
    </span>
  );
}
