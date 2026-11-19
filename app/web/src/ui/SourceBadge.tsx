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

/**
 * Says where the figures came from, the day the data covers and how old the copy is, in one fixed form everywhere:
 *
 * - live: "Data to Fri, Nov 13, checked 2 minutes ago" (nothing in bold: "live" is a claim the API makes by answering, and a figure
 *   that is days old is not made to look fresher by a bold word)
 * - offline copy: "Offline copy: data to Fri, Nov 13, saved 2 days ago"
 * - live data kept after the API stopped answering: "Last live data: data to Fri, Nov 13, checked 2 hours ago"
 *
 * The age comes from when the payload was built, so a five-minute-old copy and a three-day-old one differ even when they cover the same
 * day. Anything the payload does not say is left out: nothing is guessed.
 */
export function SourceBadge({ source, dataAsOf, generatedAt = null, now }: SourceBadgeProps) {
  const clock = useMinuteClock();
  const day = parseCalendarDate(dataAsOf);
  const moment = parseInstant(dataAsOf);
  const built = parseInstant(generatedAt);
  // With no build time, a timestamp "as of" stands in for it; a bare date says nothing about age.
  const ageFrom = built ?? moment;
  const age = ageFrom ? formatDuration((now ?? clock) - ageFrom.getTime()) : null;
  const verb = source === "offline" ? "saved" : "checked";
  const data = dataAsOf && day ? formatDay(dataAsOf) : dataAsOf && moment ? formatMoment(moment) : null;
  // "checked 2 minutes ago", capitalised when it starts the sentence.
  const when = (capital: boolean) =>
    age && ageFrom ? (
      <>
        {capital ? "Checked" : verb}{" "}
        <time dateTime={ageFrom.toISOString()} className="whitespace-nowrap">
          {age} ago
        </time>
      </>
    ) : null;
  const hasText = data !== null || age !== null;
  if (source === "live") {
    // Live: the sentence starts with a capital and nothing is bold.
    return (
      <p className="text-13 text-pretty text-ink-2">
        {data ? `Data to ${data}` : null}
        {data && age ? ", " : null}
        {when(data === null)}
        {hasText ? null : "Live data"}
      </p>
    );
  }
  return (
    <p className="text-13 text-pretty text-ink-2">
      <span className="font-semibold text-ink">{source === "offline" ? "Offline copy" : "Last live data"}</span>
      {hasText ? ": " : null}
      {data ? `data to ${data}` : null}
      {data && age ? ", " : null}
      {when(false)}
    </p>
  );
}
