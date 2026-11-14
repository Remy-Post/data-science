import type { ApiSource } from "../api/client";
import { useMinuteClock } from "../lib/clock";
import { formatDay, formatDuration, formatMoment, parseCalendarDate, parseInstant } from "../lib/format";

type SourceBadgeProps = {
  /** Where the data on screen came from: the live API, the offline copy, or live data kept after the API stopped answering. */
  source: ApiSource;
  /** The data's own "as of" (the payload's `data_as_of`): the New York day the figures cover, or a timestamp with a zone. Null when absent. */
  dataAsOf: string | null;
  /** When the payload was built (the payload's `generated_at_utc`): the age comes from this. Null when absent. */
  generatedAt?: string | null;
  /** The current time in ms, for tests and the styleguide. By default the page clock. */
  now?: number;
};

const LABEL: Record<ApiSource, string> = { live: "Live data", offline: "Offline copy", "last-live": "Last live data" };

/**
 * Says where the figures came from, the day the data covers and how old the copy is: "Offline copy, data to
 * Thu, Nov 12, 5 minutes old". A five-minute-old copy and a three-day-old one therefore differ, even when they
 * cover the same day. Anything the payload does not say is left out: nothing is guessed. "Live" is said only while the
 * API is answering.
 */
export function SourceBadge({ source, dataAsOf, generatedAt = null, now }: SourceBadgeProps) {
  const clock = useMinuteClock();
  const day = parseCalendarDate(dataAsOf);
  const moment = parseInstant(dataAsOf);
  const built = parseInstant(generatedAt);
  // With no build time, a timestamp "as of" stands in for it; a bare date says nothing about age.
  const ageFrom = built ?? moment;
  const age = ageFrom ? formatDuration((now ?? clock) - ageFrom.getTime()) : null;

  return (
    <p className="text-13 text-pretty text-ink-2">
      <span className="font-semibold text-ink">{LABEL[source]}</span>
      {dataAsOf && day ? <>, data to {formatDay(dataAsOf)}</> : null}
      {dataAsOf && moment ? <>, data to {formatMoment(moment)}</> : null}
      {age && ageFrom ? (
        <>
          ,{" "}
          <time dateTime={ageFrom.toISOString()} className="whitespace-nowrap">
            {age} old
          </time>
        </>
      ) : null}
    </p>
  );
}
