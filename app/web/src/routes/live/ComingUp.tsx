import { useId } from "react";
import { useApiResource } from "../../api";
import { sessionText } from "../../charts/parts";
import { companyName } from "../../lib/companyName";
import { formatDay, formatMoment } from "../../lib/format";
import { splitUpcoming, upcomingByDay, type UpcomingDay, type UpcomingRow } from "../../lib/liveStatus";
import { EmptyState, ErrorState, Section, Seal, TickerLink } from "../../ui";

const TITLE = "Coming up";

function Row({ row }: { row: UpcomingRow }) {
  return (
    <li className="grid min-h-12 grid-cols-[3rem_minmax(0,1fr)] items-baseline gap-x-3 py-3">
      <TickerLink ticker={row.ticker} className="justify-self-start text-13" />
      <div>
        <p className="text-15">{row.company ? companyName(row.company) : "Company name not on file"}</p>
        <div className="flex flex-wrap items-center gap-x-3 text-13 text-ink-2">
          <span>{sessionText(row.session)}</span>
          {row.lockedAt ? <Seal lockedAt={row.lockedAt} /> : row.locked ? <span>Locked</span> : null}
        </div>
      </div>
    </li>
  );
}

/** One report day: its label row (as in the ledger), then its reports. A hairline separates it from the day above. */
function Day({ day, first }: { day: UpcomingDay; first: boolean }) {
  const labelId = useId();
  return (
    <li className={first ? undefined : "mt-3 border-t border-hair-strong pt-3"}>
      <p id={labelId} className="text-13 font-semibold text-ink-2">
        {formatDay(day.day)}
      </p>
      <ul aria-labelledby={labelId}>
        {day.rows.map((row) => (
          <Row key={row.ticker} row={row} />
        ))}
      </ul>
    </li>
  );
}

const Days = ({ days, first = true }: { days: readonly UpcomingDay[]; first?: boolean }) => (
  <ul>
    {days.map((d, i) => (
      <Day key={d.day} day={d} first={first && i === 0} />
    ))}
  </ul>
);

/** The shape of the list while it loads: two days, three reports each, in flat bars. */
function ListSkeleton() {
  return (
    <div role="status" className="max-w-chart">
      <span className="sr-only">Loading the reports to come</span>
      <div aria-hidden>
        {[0, 1].map((d) => (
          <div key={d} className={d === 0 ? undefined : "mt-3 border-t border-hair-strong pt-3"}>
            <p className="text-13">
              <span className="skeleton-bar w-24">&nbsp;</span>
            </p>
            {[0, 1, 2].map((r) => (
              <div key={r} className="grid min-h-12 grid-cols-[3rem_minmax(0,1fr)] items-baseline gap-x-3 py-3">
                <span className="text-13">
                  <span className="skeleton-bar w-10">&nbsp;</span>
                </span>
                <div>
                  <p className="text-15">
                    <span className="skeleton-bar w-3/5">&nbsp;</span>
                  </p>
                  <p className="text-13">
                    <span className="skeleton-bar w-24">&nbsp;</span>
                  </p>
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}

/**
 * "Coming up": the reports still to come in the window as a plain list grouped by report day, with the seal on the ones
 * already locked. The first three days are open; the rest are behind one disclosure. No chart.
 */
export function ComingUp() {
  const live = useApiResource("live");
  const result = live.data;
  const data = result?.data;

  if (live.isError && !data) {
    return (
      <Section title={TITLE}>
        <ErrorState title="Could not load the reports to come." onRetry={() => void live.refetch()} className="max-w-chart">
          The live API did not answer and there is no usable offline copy.
        </ErrorState>
      </Section>
    );
  }
  if (!data) {
    return (
      <Section title={TITLE}>
        <ListSkeleton />
      </Section>
    );
  }

  const days = upcomingByDay(data.upcoming, data.reports);
  const total = days.reduce((n, d) => n + d.rows.length, 0);
  if (total === 0) {
    return (
      <Section title={TITLE}>
        <EmptyState title="No reports are still to come in the test window." className="max-w-chart">
          Every company that reports in the window has reported.
        </EmptyState>
      </Section>
    );
  }

  const { open, later, laterReports } = splitUpcoming(days);
  const offline = result.source !== "live";
  return (
    <Section
      title={TITLE}
      lead={
        <>
          {total === 1 ? "1 report is" : `${total} reports are`} still to come. A seal marks a report whose prediction is already locked.
          {offline ? ` This copy was made ${formatMoment(result.generatedAt)}.` : null}
        </>
      }
    >
      <div className="max-w-chart">
        <Days days={open} />
        {later.length > 0 ? (
          <details className="group mt-3 border-t border-hair-strong pt-3">
            <summary className="inline-flex min-h-touch cursor-pointer list-none items-center rounded-control border border-control px-4 text-15 font-medium hover:bg-surface [&::-webkit-details-marker]:hidden">
              Later ({laterReports} {laterReports === 1 ? "report" : "reports"})
            </summary>
            <div className="mt-3">
              <Days days={later} first={false} />
            </div>
          </details>
        ) : null}
      </div>
    </Section>
  );
}
