import { LedgerStrip } from "../../charts";
import { ChartSkeleton, Figure, Section } from "../../ui";
import type { LiveTestView } from "../../lib/companyView";

/**
 * "In the live test": where this company stands in the pre-registered test. The computed sentence says it in words (a report not
 * locked yet, one that is out and not scored); the ledger strip shows each locked report with its seal, the outcome if scored and,
 * in its readout, the plain-word note when the results came on a different day or no filing was found.
 *
 * The strip waits for the live window (its wording of "a day later" counts sessions), as the live page's ledger does; if that
 * failed it draws with plainer words.
 */
export function LiveTest({ view, sessions, sessionsPending }: { view: LiveTestView; sessions: readonly string[]; sessionsPending: boolean }) {
  return (
    <Section title="In the live test" lead={view.lead} className="">
      {view.reports.length === 0 ? null : sessionsPending ? (
        <Figure loading>
          <ChartSkeleton rows={2} label="Loading the live test" />
        </Figure>
      ) : (
        <LedgerStrip live={{ reports: view.reports }} sessions={sessions} headingLevel={3} />
      )}
    </Section>
  );
}
