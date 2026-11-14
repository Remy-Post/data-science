import type { ApiSource } from "../api/client";
import { useMinuteClock } from "../lib/clock";
import { formatDay, formatDuration, formatMoment, parseCalendarDate, parseInstant } from "../lib/format";

type SourceBadgeProps = {
  /** Where the data on screen came from: the live API, the offline copy, or live data kept after the API stopped answering. */
  source: ApiSource;
  /** The moment the figures describe (the payload's `data_as_of`): a timestamp with a zone or a calendar date. Null when the payload has none. */
  dataAsOf: string | null;
  /** The current time in ms, for tests and the styleguide. By default the page clock. */
  now?: number;
};

const LABEL: Record<ApiSource, string> = { live: "Live data", offline: "Offline copy", "last-live": "Last live data" };

/**
 * Says where the figures came from and how old the data is, from the data's own "as of". With no "as of" it
 * says only where they came from: nothing is guessed. "Live" is said only while the API is answering.
 */
export function SourceBadge({ source, dataAsOf, now }: SourceBadgeProps) {
  const clock = useMinuteClock();
  const instant = parseInstant(dataAsOf);
  const calendar = parseCalendarDate(dataAsOf);

  let detail: React.ReactNode = null;
  if (instant) {
    const age = formatDuration((now ?? clock) - instant.getTime());
    detail =
      source === "live" ? (
        <>
          , <time dateTime={instant.toISOString()}>{age} old</time>
        </>
      ) : (
        <>
          , data as of <time dateTime={instant.toISOString()}>{formatMoment(instant)}</time> <span className="whitespace-nowrap">({age} old)</span>
        </>
      );
  } else if (calendar && dataAsOf) {
    detail = <>, data as of {formatDay(dataAsOf)}</>;
  }

  return (
    <p className="text-13 text-pretty text-ink-2">
      <span className="font-semibold text-ink">{LABEL[source]}</span>
      {detail}
    </p>
  );
}
