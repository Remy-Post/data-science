import type { ReactNode } from "react";
import { Header } from "./components/Header";
import { useHashView, useNow, useSnapshot } from "./hooks";
import type { View } from "./types";
import { Data } from "./views/Data";
import { Live } from "./views/Live";
import { Results } from "./views/Results";
import { Runs } from "./views/Runs";

function ViewBox({ id, view, label, children }: { id: View; view: View; label: string; children: ReactNode }) {
  return (
    <section className={`view view-${id}${id === view ? " is-active" : ""}`} aria-label={label}>
      {children}
    </section>
  );
}

export function App() {
  const view = useHashView();
  const { loaded, failed, loading, version, reload } = useSnapshot();
  const now = useNow();
  const snap = loaded?.snapshot ?? null;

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
