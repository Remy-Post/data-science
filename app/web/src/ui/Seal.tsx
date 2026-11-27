import { formatMoment, parseInstant } from "../lib/format";

/** The seal's mark alone, for a definition of "locked" (gilt: it means locked and nothing else). */
export function SealMark() {
  return (
    <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden className="shrink-0 size-3 text-gilt">
      <circle cx="6" cy="6" r="6" fill="currentColor" />
      <circle cx="6" cy="6" r="2.5" className="fill-none stroke-bg" strokeWidth="1.25" />
    </svg>
  );
}

/**
 * The seal on a locked prediction: a gilt mark and "Locked Nov 12, 01:42 UTC" (day and time both UTC, and the
 * zone said). It needs a valid lock time and draws nothing without one. It is the only place gilt is used (DESIGN.md section 3): the
 * mark is gilt, the words are ink 2. `bare` leaves out the word "Locked" (a table whose column head already says it).
 */
export function Seal({ lockedAt, bare = false }: { lockedAt: string | null; bare?: boolean }) {
  // A seal without a valid lock time is not a seal: nothing is drawn.
  if (!parseInstant(lockedAt)) return null;
  return (
    <p className="flex items-center gap-2 text-13 text-ink-2">
      <SealMark />
      <span className="whitespace-nowrap">{bare ? "" : "Locked "}{formatMoment(lockedAt)}</span>
    </p>
  );
}
