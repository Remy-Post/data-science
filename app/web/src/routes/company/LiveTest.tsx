import { Link } from "react-router";
import { LedgerStrip } from "../../charts/LedgerStrip";
import { useCurrentYear } from "../../lib/clock";
import { shiftNote, type LiveTestView } from "../../lib/companyView";
import { formatMoment, parseInstant } from "../../lib/format";
import { ChartSkeleton, Figure, SealMark, Section } from "../../ui";

/**
 * "In the live test": where this company stands in the pre-registered test. One computed sentence says how the newest report compared
 * (or that it is locked, or not locked yet); one line with the seal says when it was locked and what it was locked before; one plain
 * sentence says why the day moved or that no filing was found, when that is so. The strip is the picture: the row, the key, no numbers
 * said a second time. Scoring is provisional, in the small note.
 *
 * The strip waits for the live window (the note counts sessions), as the live page's ledger does; if that failed it draws with plainer words.
 */
export function LiveTest({ view, sessions, sessionsPending }: { view: LiveTestView; sessions: readonly string[]; sessionsPending: boolean }) {
  const year = useCurrentYear();
  const newest = view.reports[0];
  const note = newest ? shiftNote(newest, sessions, year) : null;
  const sealed = view.lock && parseInstant(view.lock.lockedAt) ? view.lock : null;
  const provisional = view.scored ? (
    <>
      Scoring is provisional. <Link to="/live#how-to-read">How to read this</Link>.
    </>
  ) : undefined;
  return (
    <Section title="In the live test" lead={view.lead} className="">
      {view.reports.length === 0 ? null : (
        <>
          {sealed ? (
            <p className="flex max-w-measure-13 items-start gap-2 text-13 text-pretty text-ink-2">
              <span className="mt-1">
                <SealMark />
              </span>
              <span>
                Locked {formatMoment(sealed.lockedAt)}, {sealed.text}
              </span>
            </p>
          ) : null}
          {note ? <p className="mt-2 max-w-measure-13 text-13 text-pretty text-ink-2">{note}</p> : null}
          <div className="mt-6">
            {sessionsPending ? (
              <Figure loading>
                <ChartSkeleton rows={2} label="Loading the live test" />
              </Figure>
            ) : (
              <LedgerStrip live={{ reports: view.reports }} sessions={sessions} compact={{ label: "This company’s locked reports in the live test", ...(provisional ? { note: provisional } : {}) }} />
            )}
          </div>
        </>
      )}
    </Section>
  );
}
