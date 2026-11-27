// App shell: the header and the four views (Live, Results, Data, Runs), driven by the URL hash and by one
// snapshot that is polled in the background.
import type { ReactNode } from "react";
import { Header } from "./components/Header";
import { useHashView, useNow, useSnapshot } from "./hooks";
import type { View } from "./types";
import { Data } from "./views/Data";
import { Live } from "./views/Live";
import { Results } from "./views/Results";
import { Runs } from "./views/Runs";

/**
 * One view's section. All four views stay mounted and only the one matching the hash gets `is-active` (the
 * stylesheets hide the rest), so switching tabs keeps scroll positions and open <details>, and a job output
 * stream started on the Runs tab keeps running while another tab is showing.
 * `id` is this section's view; `view` is the one currently selected.
 */
function ViewBox({ id, view, label, children }: { id: View; view: View; label: string; children: ReactNode }) {
  return (
    <section className={`view view-${id}${id === view ? " is-active" : ""}`} aria-label={label}>
      {children}
    </section>
  );
}

/**
 * Root component. Holds the page-wide state, the selected view (from the URL hash) and the latest snapshot,
 * and hands slices of the snapshot to the views, which only display it.
 * Once any snapshot has loaded the views stay on screen and a later failed refresh keeps the last good one;
 * the boot screen shows only while nothing has loaded yet.
 */
export function App() {
  const view = useHashView();
  const { loaded, failed, loading, version, reload } = useSnapshot();
  // One clock for the whole page, so every "12 min ago" ticks together.
  const now = useNow();
  const snap = loaded?.snapshot ?? null;

  // `refreshFailed` is only the header's small warning: until something has loaded, the boot screen shows
  // the error instead.
  return (
    <div className="app" data-view={view}>
      <Header view={view} snapshot={snap} source={loaded?.source ?? null} refreshFailed={failed !== null && loaded !== null} now={now} />
      <main id="main">
        {snap && loaded ? (
          <>
            <ViewBox id="live" view={view} label="Live">
              <Live live={snap.live} />
            </ViewBox>
            <ViewBox id="results" view={view} label="Results">
              <Results results={snap.results} source={loaded.source} />
            </ViewBox>
            <ViewBox id="data" view={view} label="Data">
              <Data health={snap.health} now={now} />
            </ViewBox>
            <ViewBox id="runs" view={view} label="Runs">
              <Runs online={loaded.source === "live"} runsEnabled={snap.runs_enabled} version={version} />
            </ViewBox>
          </>
        ) : (
          <div className="boot">
            {loading ? (
              <p className="muted">Loading</p>
            ) : (
              <>
                <p className="warn">No data: neither /api/snapshot nor /data/snapshot.json answered.</p>
                <p className="muted">{failed}</p>
                <button type="button" onClick={reload}>Try again</button>
              </>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
