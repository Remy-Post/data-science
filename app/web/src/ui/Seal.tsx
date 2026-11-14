import { formatUtcDay, formatUtcTime } from "../lib/format";

/**
 * The seal on a locked prediction: a small gilt mark and "Locked Thu, Nov 12, 01:42 UTC". It is the only
 * place gilt is used (DESIGN.md section 3): the mark is a fill, the words are gilt ink.
 */
export function Seal({ lockedAt }: { lockedAt: string | null }) {
  return (
    <p className="flex items-center gap-2 text-13 text-gilt-ink">
      <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden className="shrink-0 text-gilt">
        <circle cx="6" cy="6" r="5.5" fill="currentColor" />
        <circle cx="6" cy="6" r="2.5" className="fill-none stroke-bg" strokeWidth="1" />
      </svg>
      <span>
        Locked {formatUtcDay(lockedAt)}, <span className="font-mono text-12">{formatUtcTime(lockedAt)}</span>
      </span>
    </p>
  );
}
