import { useMinuteClock } from "../lib/clock";
import { formatDay, formatDuration, formatUtc } from "../lib/format";

type SourceBadgeProps = {
  /** Where the data on screen came from. */
  source: "live" | "offline";
  /** The moment the figures describe (the payload's `data_as_of`): a timestamp or a calendar date. Null when the payload has none. */
  dataAsOf: string | null;
  /** The current time in ms, for tests and the styleguide. By default the page clock. */
  now?: number;
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Says whether the figures are live or the offline copy, and how old they are, from the data's own "as of".
 * With no "as of" it says only live or offline: nothing is guessed.
 */
export function SourceBadge({ source, dataAsOf, now }: SourceBadgeProps) {
  const clock = useMinuteClock();
  const parsed = dataAsOf ? new Date(dataAsOf) : null;
  const valid = parsed !== null && !Number.isNaN(parsed.getTime());
  const isLive = source === "live";
  const label = isLive ? "Live data" : "Offline copy";

  let detail: React.ReactNode = null;
  if (valid && dataAsOf) {
    if (DATE_ONLY.test(dataAsOf)) {
      detail = <>, data as of {formatDay(dataAsOf)}</>;
    } else {
      const age = formatDuration((now ?? clock) - parsed.getTime());
      detail = isLive ? (
        <>
          , as of <time dateTime={parsed.toISOString()}>{age} ago</time>
        </>
      ) : (
        <>
          , data as of{" "}
          <time dateTime={parsed.toISOString()} className="font-mono text-12">
            {formatUtc(parsed)}
          </time>{" "}
          <span className="whitespace-nowrap">({age} old)</span>
        </>
      );
    }
  }

  return (
    <p className="text-13 text-pretty text-ink-2">
      <span className="font-semibold text-ink">{label}</span>
      {detail}
    </p>
  );
}
