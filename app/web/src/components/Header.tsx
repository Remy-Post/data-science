// Page header: the title, the data-freshness status line and the tab navigation.
import { relative, truncate } from "../format";
import { VIEWS } from "../hooks";
import type { Snapshot, View } from "../types";

const LABELS: Record<View, string> = { live: "Live", results: "Results", data: "Data", runs: "Runs" };

interface Props {
  view: View;
  snapshot: Snapshot | null;
  /** Where the snapshot came from; null until the first load. */
  source: "live" | "static" | null;
  /** The newest refresh failed, but an older snapshot is still on screen. */
  refreshFailed: boolean;
  /** The shared clock (useNow), for the age in "data as of". */
  now: number;
}

/**
 * Title, status line and tab bar. The status line is `aria-live="polite"`, so a switch from live data to the
 * offline copy, or a failed refresh, is announced to screen readers without interrupting them. "Data as of" is
 * the snapshot's own build time, so an offline copy shows how old it is. The commit subject is cut to 72
 * characters (the full text is in the tooltip) to keep the status on one line.
 */
export function Header({ view, snapshot, source, refreshFailed, now }: Props) {
  const commit = snapshot?.meta.commit ?? null;
  return (
    <header className="masthead">
      <div className="nameplate">
        <h1>Earnings</h1>
        <p className="subtitle">Nasdaq-100 earnings-day moves, live test Nov 5 - Dec 11, 2026</p>
      </div>
      <p className="status" aria-live="polite">
        {source && (
          <span className={`source source-${source}`}>
            <span className="sq" aria-hidden="true" />
            {source === "live" ? "live" : "offline copy"}
          </span>
        )}
        {snapshot && (
          <span>
            data as of <time dateTime={snapshot.meta.generated_at_utc}>{relative(snapshot.meta.generated_at_utc, now)}</time>
          </span>
        )}
        {refreshFailed && <span className="warn">refresh failed</span>}
        {commit && (
          <span className="commit" title={`${commit.sha} ${commit.subject}`}>
            <code>{commit.sha}</code> <span className="subject">{truncate(commit.subject, 72)}</span>
          </span>
        )}
      </p>
      <nav className="tabs" aria-label="Sections">
        {VIEWS.map((v) => (
          <a key={v} href={`#/${v}`} aria-current={v === view ? "page" : undefined}>
            {LABELS[v]}
          </a>
        ))}
      </nav>
    </header>
  );
}
