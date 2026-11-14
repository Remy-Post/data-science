import { cx } from "../lib/cx";

type SkeletonProps = {
  /** Text lines to stand in for (each keeps the body line height; the last is shorter). */
  lines?: number;
  /** A block of a given height instead of lines, for a graphic. Pass a height from the spacing scale, such as `h-28`. */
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
        <div aria-hidden className={cx("w-full rounded-control bg-surface", blockClassName)} />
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
