import { Link } from "react-router";
import { LedgerStrip } from "../../charts";
import { ChartSkeleton, Figure, Section } from "../../ui";
import type { LiveTestView } from "../../lib/companyView";

/**
 * "In the live test": where this company stands in the pre-registered test. One computed sentence says it in words (how the newest report
 * compared with what each source said; a report locked and not scored yet; a report not locked yet), and the compact ledger strip under it
 * shows every locked report: its readout is always on show, with the seal and lock time, the three predictions, the outcome and, in plain
 * words, why the move is measured on another day or that no filing was found. Scoring is provisional, in the small note.
 *
 * The strip waits for the live window (its wording of "a day later" counts sessions), as the live page's ledger does; if that failed it
 * draws with plainer words.
 */
export function LiveTest({ view, sessions, sessionsPending }: { view: LiveTestView; sessions: readonly string[]; sessionsPending: boolean }) {
  const note = view.scored ? (
    <>
      Scoring is provisional. <Link to="/live#how-to-read">How to read this</Link>.
    </>
  ) : undefined;
  return (
    <Section title="In the live test" lead={view.lead} className="">
      {view.reports.length === 0 ? null : sessionsPending ? (
        <Figure loading>
          <ChartSkeleton rows={2} label="Loading the live test" />
        </Figure>
      ) : (
        <LedgerStrip live={{ reports: view.reports }} sessions={sessions} compact={{ label: "This company’s locked reports in the live test", ...(note ? { note } : {}) }} />
      )}
    </Section>
  );
}
