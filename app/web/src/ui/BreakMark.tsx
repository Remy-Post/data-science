import { cx } from "../lib/cx";

/**
 * The break: on a price chart, earnings day is where the line stops and resumes at a new level (DESIGN.md, "The break"). Two short
 * strokes, the second offset up and to the right of the first. It is the wordmark's mark; public/favicon.svg draws the same
 * two strokes. Drawn in `currentColor`, so it follows the ink token in both themes. Decorative: the word beside it names the site.
 */
export function BreakMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 16 20" width="16" height="20" aria-hidden className={cx("shrink-0 h-icon w-4", className)}>
      <path d="M0 14.5H6.5M9.5 5.5H16" fill="none" stroke="currentColor" strokeWidth="3.5" strokeLinecap="butt" />
    </svg>
  );
}
