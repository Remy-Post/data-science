import { cx } from "../lib/cx";

/**
 * The break: on a price chart, earnings day is where the line stops and resumes at a new level (DESIGN.md 1a). Two short
 * strokes, the second offset up and to the right of the first. It is the wordmark's mark; public/favicon.svg draws the same
 * two strokes. Drawn in `currentColor`, so it follows the ink token in both themes. Decorative: the word beside it names the site.
 */
export function BreakMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 20 20" width="20" height="20" aria-hidden className={cx("shrink-0", className)}>
      <path d="M1 14.5H8M12 5.5H19" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="butt" />
    </svg>
  );
}
