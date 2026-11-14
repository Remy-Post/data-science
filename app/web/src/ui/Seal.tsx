import { formatMoment } from "../lib/format";

/**
 * The seal on a locked prediction: a gilt mark and "Locked Nov 12, 01:42 UTC" (day and time both UTC, and the
 * zone said). A seal always has its lock time. It is the only place gilt is used (DESIGN.md section 3): the
 * mark is gilt, the words are ink 2.
 */
export function Seal({ lockedAt }: { lockedAt: string }) {
  return (
    <p className="flex items-center gap-2 text-13 text-ink-2">
      <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden className="shrink-0 text-gilt">
        <circle cx="6" cy="6" r="6" fill="currentColor" />
        <circle cx="6" cy="6" r="2.5" className="fill-none stroke-bg" strokeWidth="1.25" />
      </svg>
      <span>Locked {formatMoment(lockedAt)}</span>
    </p>
  );
}
