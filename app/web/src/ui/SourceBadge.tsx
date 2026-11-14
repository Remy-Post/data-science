import { useMinuteClock } from "../lib/clock";
import { formatDuration, formatUtc } from "../lib/format";

type SourceBadgeProps = {
  /** Where the data on screen came from. */
  source: "live" | "offline";
  /** When the data was generated (ISO 8601), if known. */
  generatedAt: string | null;
  /** The current time in ms, for tests and the styleguide. By default the page clock. */
  now?: number;
};

/** Says whether the figures are live or the offline copy, and how old they are. */
export function SourceBadge({ source, generatedAt, now }: SourceBadgeProps) {
  const clock = useMinuteClock();
  const generated = generatedAt ? new Date(generatedAt) : null;
  const valid = generated !== null && !Number.isNaN(generated.getTime());
  const age = valid ? formatDuration((now ?? clock) - generated.getTime()) : null;
  const isLive = source === "live";

  return (
    <p className="text-13 text-ink-2">
      <span className="font-semibold text-ink">{isLive ? "Live data" : "Offline copy"}</span>
      {valid && age ? (
        isLive ? (
          <>
            , updated <time dateTime={generated.toISOString()}>{age} ago</time>
          </>
        ) : (
          <>
            , saved <time dateTime={generated.toISOString()} className="font-mono text-12">{formatUtc(generated)}</time> ({age} old)
          </>
        )
      ) : (
        <>, time not known</>
      )}
    </p>
  );
}
